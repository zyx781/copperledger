#!/usr/bin/env node
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { loadPowerSample, powerSamples } from '../src/web/power-samples.js';
import { powerReport } from '../src/report/power.js';
import { reviewPower } from '../src/verdict/power.js';
import { buildConnectivity } from '../src/verdict/connect.js';
import { validateIR } from '../src/ir/schema.js';
import { kicadPcbToIr } from '../src/ir/kicadpcb.js';

const root = resolve(import.meta.dirname,'..');
const usage = 'node tools/power-review.mjs (--samples | --sample ID | --ir board.ir.json | --kicad board.kicad_pcb) [--config rules.json] [--out DIR]';
try {
  const { values:a } = parseArgs({ options: {
    samples:{type:'boolean'}, sample:{type:'string'}, ir:{type:'string'}, kicad:{type:'string'}, config:{type:'string'},
    out:{type:'string'}, help:{type:'boolean',short:'h'},
  }});
  if (a.help) { console.log(usage); process.exit(0); }
  if ([a.samples,a.sample,a.ir,a.kicad].filter(Boolean).length !== 1) throw new Error(usage);
  const options = a.config ? JSON.parse(readFileSync(a.config,'utf8')) : {};
  if (!options || Array.isArray(options) || typeof options !== 'object' ||
      Object.keys(options).some(k => !['limits','roles'].includes(k))) throw new Error('配置仅支持 limits 和 roles');
  const out = resolve(a.out ?? join(root, 'out/power'));
  const ids = a.samples ? powerSamples(root).map(s => s.id) : [a.sample];
  if (a.samples && ids.filter(s=>s.startsWith('oshwhub-')).length !== 3) throw new Error('需要完整包的三份电源样本，单板可指定 --sample');
  const summaries = [];
  for (const id of ids) {
    let sample;
    if (a.ir || a.kicad) {
      const bytes = readFileSync(a.ir || a.kicad);
      const decoded=a.kicad?kicadPcbToIr(bytes.toString('utf8'),{project:basename(a.kicad),withReferences:true}):null;
      const ir = decoded ? decoded.ir : JSON.parse(bytes);
      if(!ir.prims?.length) throw new Error('无可判定的铜图元，不能进行电源复核');
      sample = { ir, name:ir.project || basename(a.ir || a.kicad), notice:decoded?.warnings.join(' / '), uuid:ir.exportMeta?.docUuid,
        id:'board', hash:createHash('sha256').update(bytes).digest('hex') };
    } else sample = loadPowerSample(root,id);
    const errors = validateIR(sample.ir);
    if (errors.length) throw new Error(errors.slice(0,4).join(' / '));
    const conn = buildConnectivity(sample.ir, { topN:20000 });
    const power = reviewPower(sample.ir,conn,options);
    if (sample.notice) power.warnings.push(sample.notice);
    if (sample.badLines) power.warnings.push('源工程有 ' + sample.badLines + ' 行未解析，未进入 IR，请核对原始工程。');
    const source = { id:sample.id, name:sample.name, hash:sample.hash, uuid:sample.uuid, badLines:sample.badLines };
    mkdirSync(out,{recursive:true});
    const prefix = join(out,sample.id+'-power');
    if ([a.ir,a.kicad,a.config].filter(Boolean).some(f=>[prefix+'.json',prefix+'.html'].some(p=>p.toLowerCase()===resolve(f).toLowerCase()))) throw new Error('不能覆盖输入文件');
    writeFileSync(prefix+'.json',JSON.stringify({ source,...power },null,2));
    writeFileSync(prefix+'.html',powerReport(sample.name,power,source));
    summaries.push({ ...source, primitives:sample.ir.prims.length, networks:power.metrics.length, reviews:power.rows.length,
      stages:power.topology.stages.map(s=>[s.ref,s.type]),pending:power.topology.pending.length,
      priority:power.priority, pairs:power.measuredPairs, closestMm:power.closestMm, warnings:power.warnings });
  }
  console.log(JSON.stringify(summaries,null,2));
} catch(e) { console.error(e.message); process.exitCode = 2; }
