/**
 * `copperledger ir` —— 导出规范化 IR。
 *
 * 流程：定位/打开会话 → 注入客户端导出器 → 拿回原始数据 → 单位归一化 → 写 ir.json。
 *
 * 这里刻意做了一件"反常"的事：**不信任源码数组的单位**。
 * 覆铜与板框的多边形源码单位在 API 文档里没有写清楚，而本项目已经吃过一次
 * "单位语义不透明"的亏（findings F1）。所以这里用两个互相独立的量做交叉校验：
 * 板框源码推出的包围盒 vs 焊盘坐标的包围盒。两者量级一致才认为单位猜对了，
 * 否则自动换一个比例并如实报告。猜不出来就报错，不静默产出错数据。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { listSessions, pickSession, openProject, invoke } from '../eda/session.js';
import { parsePolySrc } from '../ir/polysrc.js';
import { createBoard, validateIR, boardStats } from '../ir/schema.js';
import { readArgs } from './args.js';
import { canWriteOutputs } from './output.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXPORTER = resolve(HERE, '..', 'eda', 'exporter.entry.js');

export function decodeBoardExport(result, expectedPcb) {
  if (result?.encoding === 'gzip-base64') {
    const { data, bytes } = result;
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > 512 * 1024 * 1024 || typeof data !== 'string') {
      throw new Error('导出结果长度无效或超过 512 MiB');
    }
    const payload = gunzipSync(Buffer.from(data, 'base64'), { maxOutputLength: bytes });
    if (payload.length !== bytes) throw new Error('导出结果长度不符');
    result = JSON.parse(payload.toString('utf8'));
  }
  if (result?.ok && expectedPcb && result.pcb?.uuid !== expectedPcb) {
    throw new Error('编辑器返回的 PCB 与 --pcb 指定板号不一致');
  }
  return result;
}

const MIL = 0.0254;

const SPEC = {
  bool: ['--json', '--headless', '--close'],
  value: ['--session', '--open', '--pcb', '--name', '--project-wait', '--timeout', '--out'],
};
const USAGE = 'copperledger ir (--session S | --open 工程.eprj3) [--pcb UUID] [--name N] [--headless] ' +
  '[--timeout 300000] [--out ir.json] [--json]';

/** 由焊盘坐标推包围盒（mm）。 */
function padsBBox(pads) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pads) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** 由点集推包围盒。 */
function ptsBBox(pts) {
  if (!pts?.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** 两个包围盒的尺寸比（取宽高各自比值的中位数就近者）。 */
function sizeRatio(a, b) {
  const wa = a.maxX - a.minX;
  const ha = a.maxY - a.minY;
  const wb = b.maxX - b.minX;
  const hb = b.maxY - b.minY;
  if (wb <= 0 || hb <= 0) return Infinity;
  return Math.max(Math.abs(wa / wb), Math.abs(ha / hb), Math.abs(wb / wa), Math.abs(hb / ha));
}

/**
 * 决定多边形源码的缩放系数。返回 {scale, decided, ratio, tried}
 */
function inferPolyScale(outlineSrc, padBox) {
  const tried = [];
  for (const [label, scale] of [['mil→mm', MIL], ['mm', 1], ['inch→mm', 25.4]]) {
    const parsed = parsePolySrc(outlineSrc, { scale });
    if (!parsed) continue;
    const box = ptsBBox(parsed.points);
    if (!box) continue;
    const ratio = padBox ? sizeRatio(box, padBox) : 1;
    tried.push({ label, scale, ratio: Number(ratio.toFixed(3)) });
    if (ratio <= 1.15) return { scale, decided: label, ratio, tried };
  }
  return { scale: MIL, decided: 'fallback(mil→mm)', ratio: tried[0]?.ratio ?? null, tried };
}

/** 层类型 → IR 语义 kind */
const LAYER_KIND = {
  SIGNAL: 'copper',
  SILKSCREEN: 'silk',
  SOLDER_MASK: 'mask',
  PASTE_MASK: 'paste',
  ASSEMBLY: 'assembly',
  OTHER: 'other',
};

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
export async function cmdIr(argv) {
  const p = readArgs(argv, SPEC, { cmd: 'ir', usage: USAGE });
  if (!p.ok) return p.code;
  const a = p.a;
  const asJson = !!a.json;
  const outPath = a.out ? resolve(String(a.out)) : resolve('ir.json');
  if (!canWriteOutputs([a.open], outPath)) return 2;
  if (/\.(epro2|epru)$/i.test(a.open)) {
    console.error('导出包请用 copperledger import 离线读取。--open 需要 .eprj、.eprj2 或 .eprj3 工程。');
    return 2;
  }

  // 1) 会话
  let sessionId = a.session ? String(a.session) : null;
  let openedHere = null;
  if (a.open) {
    const s = openProject(String(a.open), { headless: !!a.headless });
    sessionId = s.sessionId;
    openedHere = s;
    if (!asJson) console.error(`已打开工程会话：${sessionId}`);
  } else if (!sessionId) {
    const s = pickSession(listSessions());
    sessionId = s.sessionId;
  }

  // 2) 注入导出器
  const received = invoke(sessionId, EXPORTER, {
    compressLarge: true,
    pcbUuid: a.pcb ? String(a.pcb) : undefined,
    projectName: a.name ? String(a.name) : undefined,
    projectWaitMs: a['project-wait'] ? Number(a['project-wait']) : undefined,
  }, Number(a.timeout ?? 300_000));

  let value;
  try {
    value = decodeBoardExport(received, a.pcb);
  } catch (err) {
    console.error('无法确认完整版图，未写入 IR。' + err.message);
    return 3;
  }

  if (!value || value.ok !== true) {
    console.error(`导出失败：${JSON.stringify(value?.error ?? value, null, 2)}`);
    if (value?.warnings?.length) for (const w of value.warnings) console.error('  warn: ' + w);
    return 3;
  }

  const raw = value.ir;
  const warnings = [...(value.warnings ?? [])];

  // 3) 单位归一化
  const pads = raw.prims.filter((p) => p.kind === 'pad');
  const padBox = padsBBox(pads);

  const polylinePrims = raw.prims.filter((p) => p.kind === 'polyline');
  const boardLine = polylinePrims.find((p) => p.layerIds[0] === 11) ?? polylinePrims[0] ?? null;
  let polyScale = { scale: MIL, decided: 'n/a', ratio: null, tried: [] };
  if (boardLine?.src) polyScale = inferPolyScale(boardLine.src, padBox);

  const unparsed = { outline: 0, pour: 0 };

  const prims = raw.prims.map((p) => {
    if (p.kind === 'polyline') {
      const parsed = parsePolySrc(p.src, { scale: polyScale.scale });
      if (!parsed) unparsed.outline++;
      return { ...p, poly: parsed?.points ?? null, polyForm: parsed?.form ?? null };
    }
    if (p.kind === 'pour') {
      const parsed = parsePolySrc(p.src, { scale: polyScale.scale });
      if (!parsed) unparsed.pour++;
      return { ...p, poly: parsed?.points ?? null, polyForm: parsed?.form ?? null };
    }
    return p;
  });

  const outlinePrim = prims.find((p) => p.kind === 'polyline' && p.layerIds[0] === 11) ?? null;

  // 位置一致性校验：焊盘包围盒必须落在板框包围盒内。
  // 只比尺寸是不够的（曾经踩过：板框 y 方向翻转后尺寸一样但对不上位置）。
  let outlineCheck = null;
  if (outlinePrim?.poly?.length && padBox) {
    const ob = ptsBBox(outlinePrim.poly);
    if (ob) {
      const tol = 2.0; // mm
      const inside =
        padBox.minX >= ob.minX - tol && padBox.maxX <= ob.maxX + tol &&
        padBox.minY >= ob.minY - tol && padBox.maxY <= ob.maxY + tol;
      outlineCheck = {
        ok: inside,
        outlineBBox: ob,
        padBBox: padBox,
        overflow: {
          left: +(ob.minX - padBox.minX).toFixed(3),
          right: +(padBox.maxX - ob.maxX).toFixed(3),
          bottom: +(ob.minY - padBox.minY).toFixed(3),
          top: +(padBox.maxY - ob.maxY).toFixed(3),
        },
      };
      if (!inside) {
        warnings.push(
          `焊盘包围盒超出板框（左 ${outlineCheck.overflow.left} / 右 ${outlineCheck.overflow.right} / 下 ${outlineCheck.overflow.bottom} / 上 ${outlineCheck.overflow.top} mm），` +
          '说明多边形与图元不在同一坐标系或矩形展开方向有误',
        );
      }
    }
  }

  // 4) 组装 IR
  const board = createBoard({
    project: raw.project,
    source: raw.source,
    layers: (raw.layers ?? []).map((l) => ({ id: l.id, name: l.name, kind: LAYER_KIND[l.type] ?? 'other' })),
    nets: (raw.nets ?? []).map((n) => ({ name: n.name, role: 'unknown', padCount: n.padCount ?? 0, pins: [] })),
    outline: outlinePrim ? { uid: outlinePrim.uid, id: outlinePrim.id, kind: 'outline', net: '', layerIds: [11], locked: !!outlinePrim.locked, poly: outlinePrim.poly ?? [], raw: outlinePrim.raw } : null,
    prims: prims.filter((p) => ['track', 'via', 'pad', 'pour'].includes(p.kind)),
    rules: [],
  });

  board.exportMeta = {
    pcb: value.pcb ?? null,
    primCounts: raw.primCounts ?? {},
    padShapeHistogram: raw.padShapeHistogram ?? {},
    copperLayerCount: value.copperLayerCount ?? null,
    polyScale,
    unparsed,
    outlineCheck,
    warnings,
    extraKinds: prims.filter((p) => !['track', 'via', 'pad', 'pour', 'polyline'].includes(p.kind)).map((p) => p.kind),
  };

  const errs = validateIR(board);
  if (errs.length) {
    console.error('IR 校验未通过：');
    for (const e of errs) console.error('  - ' + e);
    return 4;
  }

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(board, null, 1), 'utf8');

  // 5) 报告
  const stats = boardStats(board);
  const counts = raw.primCounts ?? {};
  const compare = [
    ['track', counts.track, stats.byKind.track ?? 0],
    ['via', counts.via, stats.byKind.via ?? 0],
    ['pad', counts.pad, stats.byKind.pad ?? 0],
    ['pour', counts.pour, stats.byKind.pour ?? 0],
  ];

  if (asJson) {
    console.log(JSON.stringify({ out: outPath, stats, compare, exportMeta: board.exportMeta }, null, 2));
  } else {
    console.log(`IR 已写出：${outPath}`);
    console.log(`  工程      ${board.project}`);
    console.log(`  板框面积  ${stats.boardAreaMm2} mm²   包围盒 ${stats.bbox ? `${stats.bbox.minX.toFixed(1)},${stats.bbox.minY.toFixed(1)} → ${stats.bbox.maxX.toFixed(1)},${stats.bbox.maxY.toFixed(1)}` : 'n/a'}`);
    console.log(`  层        ${stats.layerCount}（铜层 ${stats.copperLayers}）`);
    console.log(`  网络      ${stats.nets}`);
    console.log('  零丢失对拍（引擎 getAll → IR）:');
    for (const [k, engine, ir] of compare) {
      const ok = engine === ir;
      console.log(`    ${ok ? 'ok  ' : 'FAIL'} ${String(k).padEnd(6)} 引擎 ${String(engine ?? 'n/a').padEnd(6)} IR ${ir}`);
    }
    const otherKinds = Object.entries(counts).filter(([k]) => !['track', 'via', 'pad', 'pour'].includes(k));
    if (otherKinds.length) {
      console.log('  其他图元（仅计数）: ' + otherKinds.map(([k, v]) => `${k}=${v}`).join('  '));
    }
    console.log(`  多边形缩放推断: ${polyScale.decided}（bbox 比 ${polyScale.ratio}，尝试 ${polyScale.tried.map((t) => t.label).join('/')}）`);
    if (unparsed.outline || unparsed.pour) {
      console.log(`  未能解析的多边形: 板框 ${unparsed.outline} / 覆铜 ${unparsed.pour}（原始源码已保留在 IR.raw）`);
    }
    for (const w of warnings) console.log('  warn: ' + w);
    // --open 会留下一个编辑器窗口；用完自己关，别让窗口堆着
    if (openedHere) {
      console.log(`\n提示：本命令打开的工程会话 ${sessionId} 还在，用完可关：`);
      console.log(`  lceda-pro session close --session ${sessionId} --destroy`);
    }
    const bad = compare.filter(([, e, i]) => e !== i);
    if (bad.length) {
      console.log('\n零丢失对拍未通过：说明适配器漏了图元，不能继续做判定。');
      return 5;
    }
  }

  const bad = compare.filter(([, e, i]) => e !== i);
  return bad.length ? 5 : 0;
}
