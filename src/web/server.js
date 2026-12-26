/**
 * 本地工作台服务：把"判定"从终端搬到能点的界面上。
 *
 * 为什么不开第二个技术栈：本项目的主张是 clone 下来就能跑、零依赖、零构建。
 * 所以这里只用 `node:http`，静态页就是三个文件（html/css/js），
 * 没有 bundler、没有 dev server、没有 CDN。`copperledger ui` 一跑就能用。
 *
 * 边界（跟 CLI 一致）：
 *   · 全程只读——不上传、不回写工程；上传的板文件只落在本机临时目录里；
 *   · 服务只绑 127.0.0.1，不做局域网服务；
 *   · 判定语义只走 `classifyViolations` / `buildConnectivity`，前端不重算任何几何。
 *
 * API：
 *   GET  /api/health
 *   GET  /api/library                     案例库（含期望值断言的真实结果）
 *   POST /api/analyze   {slug} | {upload} 生成一份分析（返回视图模型）
 *   POST /api/upload?name=文件名          原始字节上传（落 .cl-ui/<id>/）
 *   GET  /api/export/:id/report.html
 *   GET  /api/export/:id/verdict.json
 *   GET  /api/export/:id/model.json
 *   GET  /api/export/:id/opens.csv
 */

import http from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat, rm } from 'node:fs/promises';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { extname, join, normalize, resolve, dirname, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

import { evaluateCases } from '../cli/cases.js';
import { classifyViolations } from '../verdict/classify.js';
import { buildConnectivity } from '../verdict/connect.js';
import { validateIR } from '../ir/schema.js';
import { identityWarnings, irSource, validateDrcInput } from '../verdict/inputs.js';
import { buildViewModel, compactItem } from './model.js';
import { reviewPower } from '../verdict/power.js';
import { powerReport } from '../report/power.js';
import { powerSamples, loadPowerSample } from './power-samples.js';
import { explainPower } from './power-assistant.js';
import { buildHtmlReport } from '../report/html.js';
import { annotateProjectBoard, annotateKicadBoard } from '../report/import-warnings.js';
import { regress } from '../verdict/regress.js';
import { packEvidence } from '../evidence/pack.js';
import { pruneUploads, usage as uploadUsage, sessionUsage } from './uploads.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(HERE, 'public');
const ROOT = resolve(HERE, '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

/** 上传上限：一块板导出的 .epro2 可能上百 MB，但再大就不是单块板了 */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function json(res, code, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  });
  res.end(buf);
}

function text(res, code, body, type = 'text/plain; charset=utf-8') {
  const buf = Buffer.from(body);
  res.writeHead(code, { 'content-type': type, 'content-length': buf.length, 'cache-control': 'no-store' });
  res.end(buf);
}

/** 读请求体（带上限），超限直接断开并报错 */
function readBody(req, limit = MAX_UPLOAD_BYTES) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error(`请求体超过上限 ${(limit / 1048576).toFixed(0)} MB`));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 单块板的完整判定：IR + 判词 → 归因 + 连通重建 → 视图模型。
 * @param {{ir:any, drc:any|null, meta:any}} p
 */
export function analyzeBoard({ ir, drc = null, meta = {} }) {
  const issues = validateIR(ir);
  if (issues.length) {
    const err = new Error(`IR 校验未通过：${issues.slice(0, 3).join('；')}`);
    err.code = 'IR_INVALID';
    err.issues = issues;
    throw err;
  }
  if (drc !== null) {
    const problems = validateDrcInput(drc, ir);
    if (problems.length) throw Object.assign(new Error('DRC 输入无效，' + problems[0]), { code: 'DRC_INVALID', issues: problems });
  }
  const t0 = Date.now();
  const verdict = drc ? classifyViolations(ir, drc) : null;
  if (verdict) verdict.warnings = identityWarnings(ir, drc);
  const tVerdict = Date.now();
  // 这里**必须**把 topN 抬高：`buildConnectivity` 默认只保留前 40 条断口/短路（那是给终端看的），
  // 而工作台要拿它导"完整清单"的 CSV。若沿用默认值，CSV 会静默少掉一半条目——
  // 正是本项目反复禁止的"把没列出来写成没有"（F25/F32/F49/F59/F60）。
  // 视图模型自己另有 400 条的展示上限，并在界面上写明"另有 N 个未列出"。
  const conn = buildConnectivity(ir, { topN: 20000 });
  const source = irSource(ir);
  conn.inputs = { ir: source };
  if (verdict) verdict.inputs = { ir: source };
  const tConn = Date.now();
  const model = buildViewModel({ ir, verdict, conn, meta });
  model.power = reviewPower(ir, conn);
  if (meta.notice) model.power.warnings.push(meta.notice);
  model.power.warnings = [...new Set([...model.power.warnings, ...model.warnings])];
  model.powerSource = { hash: meta.hash, uuid: ir.exportMeta?.docUuid };
  model.timing = { verdictMs: tVerdict - t0, connMs: tConn - tVerdict, totalMs: Date.now() - t0 };
  return { ir, drc, verdict, conn, model };
}

/**
 * 从上传目录里的材料生成一块板。支持三类材料：
 *   · ir.json（+ 可选 drc.json）—— 直接判定，最稳；
 *   · *.epro2 / *.epru —— 离线工程导出包，自己实例化封装生成 IR（没有 DRC 判词）；
 *   · *.kicad_pcb —— 外部通道，拿设计者网表当独立真值（同样没有 DRC 判词）。
 *
 * @param {string} dir
 */
async function boardFromUploadDir(dir) {
  const files = await readdir(dir);
  const lower = files.map((f) => [f, f.toLowerCase()]);
  const find = (re) => lower.find(([, l]) => re.test(l))?.[0] ?? null;

  const irName = find(/(?:^|\.)ir\.json$/);
  const drcName = find(/(?:^|\.)drc\.json$/);
  const proofs=lower.filter(([,name])=>/(?:^|[.-])net(?:list)?\.json$/.test(name));
  if(proofs.length>1 || (proofs.length && !find(/\.epro2$/)))
    throw Error('网表凭据需要与一个原始 EPRO2 一同拖入，只接受一份同板网表');
  const proof=proofs.length?readJson(join(dir,proofs[0][0])):null;
  if(proofs.length && !proof?.pcb?.uuid)throw Error('网表凭据缺少 PCB 文档标识');
  const boardFiles = lower.filter(([,name]) => /(?:^|\.)ir\.json$|\.(?:epro2|epru|kicad_pcb)$/.test(name));
  if (boardFiles.length > 1 || lower.filter(([,name]) => /(?:^|\.)drc\.json$/.test(name)).length > 1)
    throw new Error('一次请提交一份板文件和最多一份同板 DRC。两版比较请用对照页。');
  const drc = drcName ? readJson(join(dir, drcName)) : null;
  if (drcName && drc === null) throw Object.assign(new Error('DRC 输入无效，文件内容为 null'), { code: 'DRC_INVALID' });
  let ir = null;
  let sourceNote = '';
  let sourceSha256;

  if (irName) {
    ir = readJson(join(dir, irName));
    sourceNote = irName;
  } else {
    const epro = find(/\.(epro2|epru)$/);
    if (epro) {
      const { readProjectFile, indexDocs } = await import('../ir/project.js');
      const { pickBoardDoc } = await import('../ir/pcbdoc.js');
      const { linkedBoard } = await import('../ir/associate.js');
      const proj = readProjectFile(join(dir, epro));
      const { map } = indexDocs(proj.docs);
      const doc = pickBoardDoc(proj.docs, drc?.pcb?.uuid ?? proof?.pcb?.uuid);
      if (!doc) throw new Error(`${epro} 里没有匹配的 PCB 文档，请核对板号`);
      if(proof)sourceSha256=createHash('sha256').update(await readFile(join(dir,epro))).digest('hex');
      const { board } = linkedBoard(doc, proj.docs, map, { project: proj.title,proof,sourceSha256 });
      ir = annotateProjectBoard(board, proj);
      sourceNote = `${epro} · ${doc.uuid.slice(0, 8)}` + (proof?' · 已核对同板网表':'');
    } else {
      const kicad = find(/\.kicad_pcb$/);
      if (kicad) {
        const { kicadPcbToIr } = await import('../ir/kicadpcb.js');
        const text = await readFile(join(dir, kicad), 'utf8');
        const out = kicadPcbToIr(text, { project: basename(kicad).replace(/\.kicad_pcb$/i, ''), withReferences:true, reviewCopper:true });
        ir = annotateKicadBoard(out);
        sourceNote = kicad;
      }
    }
  }

  if (!ir) {
    throw new Error('这个上传里没找到可读的板：需要 ir.json、*.epro2/.epru 或 *.kicad_pcb');
  }

  return {
    ir,
    drc,
    meta: {
      slug: basename(dir),
      name: ir.project ?? basename(dir),
      title: sourceNote,
      hash:sourceSha256,
      sourceLabel: drc ? `${sourceNote} + drc.json` : `${sourceNote}（无 DRC 通道）`,
    },
  };
}

/**
 * 构建服务器（不监听端口，便于单测用随机端口）。
 * @param {{root?:string, casesDir?:string, uploadsDir?:string, repoRoot?:string}} [opts]
 */
export function createServer(opts = {}) {
  const root = resolve(opts.repoRoot ?? ROOT);
  const casesDir = resolve(opts.casesDir ?? join(root, 'cases'));
  const uploadsDir = resolve(opts.uploadsDir ?? join(root, '.cl-ui'));

  // 启动时清一次过期会话：上传的是用户设计资料，只删自己命名形状的子目录，且只按 mtime 判断
  if (opts.prune !== false) {
    const pruned = pruneUploads(uploadsDir, { maxAgeMs: (opts.maxAgeDays ?? 7) * 24 * 3600 * 1000 });
    if (pruned.removed.length) {
      console.log(`  清理过期上传 ${pruned.removed.length} 个会话（${(pruned.bytesFreed / 1048576).toFixed(1)} MB）`);
    }
  }

  /** @type {Map<string, {ir:any,drc:any,verdict:any,conn:any,model:any,at:number,dir?:string}>} */
  const analyses = new Map();
  /** 案例库：首次请求时算一次（含真实断言结果），之后复用 */
  let library = null;

  function caseList() {
    if (!existsSync(casesDir)) return [];
    return readdirSync(casesDir)
      .map((n) => join(casesDir, n))
      .filter((p) => {
        try { return statSync(p).isDirectory() && existsSync(join(p, 'case.json')); } catch { return false; }
      })
      .sort()
      .map((dir) => {
        const meta = readJson(join(dir, 'case.json'));
        const irPath = join(dir, meta.inputs?.ir ?? 'ir.json');
        const drcPath = join(dir, meta.inputs?.drc ?? 'drc.json');
        return {
          slug: basename(dir),
          name: meta.name ?? basename(dir),
          title: meta.title ?? '',
          note: meta.note ?? '',
          source: meta.source ?? '',
          hasDrc: existsSync(drcPath) && meta.inputs?.drc !== null,
          hasGerber: existsSync(join(dir, 'gerber.zip')),
          regressBefore: meta.regressBefore ?? null,
          regressExpect: meta.regressExpect ?? null,
          inputs: {
            ir: existsSync(irPath) ? statSync(irPath).size : 0,
            drc: existsSync(drcPath) ? statSync(drcPath).size : 0,
          },
          expected: meta.expected ?? null,
        };
      });
  }

  function buildLibrary() {
    const items = caseList();
    // 断言结果必须来自真跑，不接受"照 case.json 翻译一遍"——那等于自己给自己发证
    let ev = null;
    try {
      ev = evaluateCases({ dir: casesDir });
    } catch (e) {
      ev = { results: [], reports: {}, allOk: false, passed: 0, total: 0, error: String(e?.message ?? e) };
    }
    const byName = new Map((ev.results ?? []).map((r) => [r.name, r]));
    for (const it of items) {
      const r = byName.get(it.slug) ?? byName.get(it.name);
      it.checks = r?.checks ?? [];
      it.checksPassed = (r?.checks ?? []).filter((c) => c.ok).length;
      it.checksTotal = (r?.checks ?? []).length;
      it.ok = r ? r.ok : null;
    }
    return {
      cases: items,
      powerSamples: powerSamples(root),
      assertions: { passed: ev.passed ?? 0, total: ev.total ?? 0, allOk: !!ev.allOk, error: ev.error ?? null },
      generatedAt: new Date().toISOString(),
    };
  }

  function analyzeSlug(slug) {
    if (slug.startsWith('power-')) {
      const { ir, drc, hash, name, version, notice } = loadPowerSample(root, slug.slice(6));
        const title = slug.startsWith('power-probe-')?'KiCad · 公开工程离线复核':version ? '立创开源硬件 · DRC ' + version : '立创开源硬件 · 原始工程离线复核';
      const out = analyzeBoard({ ir, drc, meta: { slug, name, title, hash, notice } });
      analyses.set(slug, { ...out, at: Date.now() });
      return out.model;
    }
    const casesRoot = resolve(casesDir);
    const dir = resolve(casesRoot, slug);
    // 案例名只能落在案例目录里：`../..` 之类的 slug 直接当不存在
    if (dir !== casesRoot && !dir.startsWith(casesRoot + sep)) {
      throw Object.assign(new Error(`没有这个案例：${slug}`), { code: 'NO_CASE' });
    }
    const casePath = join(dir, 'case.json');
    if (!existsSync(casePath)) throw Object.assign(new Error(`没有这个案例：${slug}`), { code: 'NO_CASE' });
    const meta = readJson(casePath);
    const irPath = join(dir, meta.inputs?.ir ?? 'ir.json');
    const drcPath = join(dir, meta.inputs?.drc ?? 'drc.json');
    if (!existsSync(irPath)) throw Object.assign(new Error(`案例缺 IR：${irPath}`), { code: 'NO_INPUT' });
    const ir = readJson(irPath);
    const drc = existsSync(drcPath) && meta.inputs?.drc !== null ? readJson(drcPath) : null;
    const lib = library ?? (library = buildLibrary());
    const entry = lib.cases.find((c) => c.slug === slug);
    const out = analyzeBoard({
      ir,
      drc,
      meta: {
        slug,
        name: meta.name ?? slug,
        title: meta.title ?? '',
        sourceLabel: [meta.source, drc ? 'DRC 判词' : '无 DRC 通道'].filter(Boolean).join(' · '),
        checks: entry?.checks ?? null,
        expected: meta.expected ?? null,
      },
    });
    analyses.set(slug, { ...out, at: Date.now(), dir });
    return out.model;
  }

  async function analyzeUpload(uploadId) {
    const dir = join(uploadsDir, uploadId);
    if (!existsSync(dir)) throw Object.assign(new Error(`没有这个上传：${uploadId}`), { code: 'NO_UPLOAD' });
    const { ir, drc, meta } = await boardFromUploadDir(dir);
    const out = analyzeBoard({ ir, drc, meta });
    analyses.set(uploadId, { ...out, at: Date.now(), dir });
    return out.model;
  }

  /** CSV 导出：未连接网络的断口清单（给人拿去排期修板的） */
  function opensCsv(a) {
    const rows = [['net', 'parts', 'prims', 'verdict', 'mechanism', 'gap_mm', 'fix_mm', 'fix_from_x', 'fix_from_y', 'fix_toward_x', 'fix_toward_y', 'actionable', 'x', 'y']];
    for (const o of a.conn?.opens ?? []) {
      const g = o.gap ?? {};
      const f = g.fix ?? {};
      rows.push([
        o.net, o.parts, o.prims, g.verdict ?? '', g.mechanism ?? '',
        g.gapMm ?? '', f.mm ?? '',
        f.from?.x ?? '', f.from?.y ?? '', f.toward?.x ?? '', f.toward?.y ?? '',
        f.actionable === undefined ? '' : (f.actionable ? 1 : 0),
        g.where?.x ?? '', g.where?.y ?? '',
      ]);
    }
    return rows.map((r) => r.map((v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')).join('\n');
  }

  function attachment(res, body, filename, type) {
    const buf = Buffer.from(body);
    res.writeHead(200, {
      'content-type': type,
      'content-length': buf.length,
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    });
    res.end(buf);
  }

  async function serveStatic(res, urlPath) {
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const abs = normalize(join(PUBLIC_DIR, rel));
    if (!abs.startsWith(PUBLIC_DIR)) return text(res, 403, 'forbidden');
    try {
      const buf = await readFile(abs);
      res.writeHead(200, {
        'content-type': MIME[extname(abs)] ?? 'application/octet-stream',
        'content-length': buf.length,
        'cache-control': 'no-store',
      });
      res.end(buf);
    } catch {
      text(res, 404, 'not found');
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    try {
      if (path === '/api/health') {
        return json(res, 200, {
          ok: true,
          service: 'copperledger-ui',
          node: process.version,
          cases: casesDir,
          uploads: uploadUsage(uploadsDir),
          at: new Date().toISOString(),
        });
      }

      if (path === '/api/library' && req.method === 'GET') {
        if (!library) library = buildLibrary();
        return json(res, 200, library);
      }

      if (path === '/api/upload' && req.method === 'POST') {
        const name = String(url.searchParams.get('name') ?? 'upload.bin');
        const safe = basename(name).replace(/[^\w.\-()\u4e00-\u9fa5]/g, '_');
        // 一次拖进来多个文件要落进**同一个**目录（ir.json + drc.json 必须待在一起），
        // 所以客户端先给一个 session，后续文件复用它。
        const session = String(url.searchParams.get('session') ?? '').replace(/[^\w\-]/g, '');
        const id = session || randomUUID().slice(0, 12);
        const dir = join(uploadsDir, id);
        await mkdir(dir, { recursive: true });
        const body = await readBody(req);
        await writeFile(join(dir, safe), body);
        // 同一批上传里替换了板或判词，旧分析不能继续用于导出和回归。
        analyses.delete(id);
        return json(res, 200, { uploadId: id, name: safe, bytes: body.length });
      }

      if (path === '/api/power/ask' && req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json') ||
            (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)) {
          return json(res, 403, { error: '请从本地工作台提交问题' });
        }
        const body = JSON.parse((await readBody(req, 8192)).toString('utf8'));
        const a = analyses.get(body.id);
        if (!a) return json(res, 404, { error: '请重新载入工程' });
        if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 300)
          return json(res, 400, { error: '请输入 1 到 300 字的问题' });
        return json(res, 200, await explainPower(a.model.power, body.question, body.selected, { useModel: body.useModel === true }));
      }

      if (path === '/api/analyze' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');
        if (body.slug) return json(res, 200, { model: analyzeSlug(String(body.slug)) });
        if (body.upload) {
          const model = await analyzeUpload(String(body.upload));
          // 把"这次上传到底落了几个文件、多大"如实带回去，界面上要显示，不能只留在磁盘上
          return json(res, 200, { model, upload: { id: String(body.upload), ...sessionUsage(uploadsDir, String(body.upload)) } });
        }
        return json(res, 400, { error: '需要 slug 或 upload' });
      }

      if (path === '/api/regress' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');

        /** 一侧的输入：案例名或上传会话 id；返回已分析的对象 */
        const side = async (slug, upload) => {
          if (upload) {
            const id = String(upload);
            if (!analyses.has(id)) await analyzeUpload(id);
            return { out: analyses.get(id), ref: { kind: 'upload', id } };
          }
          const id = String(slug ?? '');
          if (!id) return null;
          const model = analyzeSlug(id);
          return { out: analyses.get(id), ref: { kind: 'case', id, model } };
        };

        const b = await side(body.before, body.beforeUpload);
        const a = await side(body.after, body.afterUpload);
        if (!b || !a) return json(res, 400, { error: '需要 before/after（案例名）或 beforeUpload/afterUpload（上传会话 id）' });
        if (!b.out?.verdict || !a.out?.verdict) {
          return json(res, 422, { error: '对照需要两边都有 DRC 判词通道（只上传板文件时没有判词，无法对照）' });
        }

        const labelOf = (s) => {
          const m = s.out.model;
          const base = m.meta?.name || m.project || s.ref.id;
          // 上传的两版经常是同一工程名（"PCB1"），加个短 id 才分得清谁是谁
          return { ...s.ref, name: s.ref.kind === 'upload' ? `${base} · 上传 ${String(s.ref.id).slice(0, 4)}` : base };
        };
        const beforeRef = labelOf(b);
        const afterRef = labelOf(a);

        const r = regress(b.out.verdict, a.out.verdict, b.out.conn, a.out.conn, { requireConn: true });
        const trim = (list) => (list ?? []).slice(0, 60).map((it, i) => compactItem(it, i));
        return json(res, 200, {
          before: beforeRef,
          after: afterRef,
          verdict: r.verdict,
          failures: r.failures ?? [],
          diff: r.diff,
          transitions: r.transitions ?? {},
          scope: r.scope ?? null,
          connDiff: r.connDiff ?? null,
          fixed: trim(r.details?.fixed),
          introduced: trim(r.details?.introduced),
          becameReal: trim(r.details?.becameReal),
          becameUnresolved: trim(r.details?.becameUnresolved),
          counts: { fixed: (r.details?.fixed ?? []).length, introduced: (r.details?.introduced ?? []).length },
          stableDigest: r.stableDigest ?? null,
        });
      }

      if (path.startsWith('/api/export/')) {
        const rest = path.slice('/api/export/'.length);
        const slash = rest.lastIndexOf('/');
        const id = rest.slice(0, slash);
        const kind = rest.slice(slash + 1);
        const a = analyses.get(id);
        if (!a) return json(res, 404, { error: `没有这次分析：${id}（先 /api/analyze）` });
        const base = (a.model.meta?.slug || a.model.project || 'board').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
        if (kind === 'report.html') {
          return attachment(res, buildHtmlReport(a.ir, a.verdict, a.conn), `${base}-report.html`, MIME['.html']);
        }
        if (kind === 'power.html') {
          return attachment(res, powerReport(a.model.meta.name, a.model.power, a.model.powerSource), base + '-power.html', MIME['.html']);
        }
        if (kind === 'power.json') {
          return attachment(res, JSON.stringify({ source: a.model.powerSource, ...a.model.power }, null, 2), base + '-power.json', MIME['.json']);
        }
        if (kind === 'conn.json') {
          return attachment(res, JSON.stringify(a.conn, null, 1), `${base}-conn.json`, MIME['.json']);
        }
        if (kind === 'verdict.json') {
          return attachment(res, JSON.stringify(a.verdict ?? { note: '这次分析没有 DRC 通道，只有连通重建' }, null, 1), `${base}-verdict.json`, MIME['.json']);
        }
        if (kind === 'model.json') {
          return attachment(res, JSON.stringify(a.model, null, 1), `${base}-model.json`, MIME['.json']);
        }
        if (kind === 'opens.csv') {
          return attachment(res, opensCsv(a), `${base}-opens.csv`, 'text/csv; charset=utf-8');
        }
        if (kind === 'evidence.json') {
          // 证据包：内嵌规范化输入 + 参数 + 算法版本 + 结论 + 逐条证据 + 摘要，
          // 第三方可以用 `copperledger verify` 独立复算一遍。没有 DRC 时无从打包。
          if (!a.drc) return json(res, 422, { error: '没有 DRC 判词，证据包无从生成' });
          const pack = packEvidence(a.ir, a.drc, { withRepair: false });
          return attachment(res, JSON.stringify(pack, null, 1), `${base}-evidence.json`, MIME['.json']);
        }
        return json(res, 404, { error: `不认识的导出类型：${kind}` });
      }

      if (path.startsWith('/api/')) return json(res, 404, { error: `没有这个接口：${path}` });

      return serveStatic(res, path);
    } catch (e) {
      const code = e?.code === 'NO_CASE' || e?.code === 'NO_UPLOAD' ? 404 : ['IR_INVALID', 'DRC_INVALID'].includes(e?.code) ? 422 : 500;
      return json(res, code, { error: String(e?.message ?? e), issues: e?.issues ?? null });
    }
  });

  /** 清理：删掉本次会话的上传目录（只删自己建的 `.cl-ui/<id>`） */
  server.cleanupUploads = async (ids = []) => {
    for (const id of ids) {
      await rm(join(uploadsDir, id), { recursive: true, force: true });
    }
  };

  return server;
}

/**
 * 启动服务。端口被占时顺延，返回实际地址。
 * @param {{port?:number, host?:string, casesDir?:string, repoRoot?:string}} [opts]
 */
export function startServer(opts = {}) {
  const host = opts.host ?? '127.0.0.1';
  const port = Number(opts.port ?? 4318);
  const server = createServer(opts);
  return new Promise((resolvePromise, reject) => {
    let attempt = 0;
    const tryListen = (p) => {
      server.once('error', (e) => {
        if (e.code === 'EADDRINUSE' && attempt < 20) {
          attempt += 1;
          tryListen(p + 1);
        } else reject(e);
      });
      server.listen(p, host, () => {
        const addr = server.address();
        resolvePromise({ server, url: `http://${host}:${addr.port}`, port: addr.port });
      });
    };
    tryListen(port);
  });
}
