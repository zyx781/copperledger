#!/usr/bin/env node
// 固定清单采集或原样回放。每份输入复制到独立目录，防止意外读取同名项目规则。
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {parseArgs} from 'node:util';
import {runBatch} from './lib/kicad-batch.mjs';

const root=resolve(import.meta.dirname,'..');
try {
  const {values:a}=parseArgs({options:{
    out:{type:'string'},replay:{type:'boolean'},topology:{type:'boolean'},main:{type:'boolean'},
    only:{type:'string',multiple:true},
    'collect-only':{type:'boolean'},'fail-on-mismatch':{type:'boolean'},'all-track-errors':{type:'boolean'},
  }});
  if(!a.out?.trim() || (a['collect-only'] && (a.replay || a['fail-on-mismatch'])) || (a.main && a.topology)) {
    throw Error('用法 node tools/kicad-batch.mjs --out DIR [--main | --topology] [--only ID ...] [--collect-only | --replay] [--all-track-errors] [--fail-on-mismatch]');
  }
  const [manifest,cache]=a.main ? ['manifest','datasets/cache'] : a.topology ?
    ['topology','out/verify-v2/topology'] : ['extended','out/wide/cache'];
  const sources=JSON.parse(readFileSync(join(root,'datasets',manifest+'.json'))).sources
    .filter(s=>(!a.main || s.format==='kicad_pcb') && (!a.only || a.only.includes(s.id)));
  if(a.only && sources.length!==a.only.length) throw Error('选择的样本不在清单中或重复');
  const result=runBatch({sources,cache:join(root,cache),out:resolve(a.out),replay:a.replay,
    subset:!!a.only,collectOnly:a['collect-only'],allTracks:a['all-track-errors'],failOnMismatch:a['fail-on-mismatch']});
  console.log(result.file,result.stats);
  process.exitCode=result.exitCode;
} catch (e) {
  console.error('批量对账未完成。'+e.message);
  process.exitCode=2;
}
