/**
 * F40 的守护测试：`--open` 之后必须先等工程树就绪，再枚举 PCB。
 *
 * 为什么用"读源码断言"而不是跑测试：
 * 这三个入口脚本是在 EDA 编辑器命令空间里执行的（`lceda-pro invoke --code-file`），
 * 单测没有编辑器可跑。但这条缺陷的本质是**语句顺序**——`getAllPcbsInfo()` 之前
 * 有没有等树——顺序是静态可查的，所以这里查顺序。
 *
 * 改回旧写法（删掉等待调用、或把它挪到枚举之后）这些断言就红。
 * 注意：本文件刻意不用 `for` 循环生成用例——`tools/facts.mjs` 用静态方式数用例声明
 * （每出现一处声明算一项）来核对文档里的"测试 N 项"，循环生成的用例会让
 * 静态数与实际数对不上，那条纪律就失效了。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeBoardExport } from '../src/cli/ir.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const exportBoard = new ((async () => {}).constructor)('eda', '__CLI__', 'args', read('src/eda/exporter.entry.js'));
function editor(rules = {}) {
  const calls = [];
  let active;
  const eda = {
    dmt_Project: {
      getCurrentProjectInfo: () => ({ uuid: 'demo' }),
      waitForReady(uuid, ms) { calls.push([uuid, ms]); return true; },
    },
    dmt_Pcb: { getAllPcbsInfo: () => [{uuid:'A', name:'前板'}, {uuid:'B', name:'后板'}] },
    dmt_EditorControl: {
      openDocument(uuid) { active = uuid; calls.push(uuid); return 'tab'; },
      waitForDocumentReady: () => true,
    },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({uuid:active, tabId:'tab', parentProjectUuid:'demo'}) },
    pcb_Layer: { getAllLayers: () => [], getTheNumberOfCopperLayers: () => 2 },
    pcb_Net: { getAllNets: () => [{name:'GND'}] },
    pcb_PrimitiveLine: { getAll: () => [{primitiveId:'L1', net:'GND', layer:1, lineWidth:10}] },
    pcb_Drc: { getCurrentRuleConfiguration: () => rules },
  };
  return {eda, calls};
}

test('编辑器选板：优先读取 __CLI__.args，指定的板号、项目名和等待时间都要生效', async () => {
  const {eda, calls} = editor();
  const args = {pcbUuid:'B', projectName:'后板复查', projectWaitMs:1234, compressLarge:true};
  const result = await exportBoard(eda, {args}, {pcbUuid:'A'});
  assert.equal(result.ok, true);
  assert.equal(result.ir.project, args.projectName);
  assert.deepEqual(calls, [['demo', 1234], 'B']);
  assert.equal(decodeBoardExport(result, 'B').pcb.uuid, 'B');
  assert.throws(() => decodeBoardExport(result, 'A'), /板号不一致/);
  assert.equal((await exportBoard(eda, {args:{pcbUuid:'C'}})).ok, false);
  assert.equal((await exportBoard(eda, undefined, {pcbUuid:'A'})).pcb.uuid, 'A');
});

test('大板导出：超过 8 MiB 的中文 JSON 可无损往返，损坏和长度异常不能写入', async () => {
  const rules = { note: '板层复核'.repeat(750000) };
  const {eda} = editor(rules);
  const zipped = await exportBoard(eda, {args:{pcbUuid:'B', compressLarge:true}});
  assert.equal(zipped.encoding, 'gzip-base64');
  assert.ok(zipped.bytes > 8 * 1024 * 1024);
  const result = decodeBoardExport(zipped, 'B');
  assert.deepEqual(result.ir.rules, rules);
  assert.equal(result.ir.prims[0].net, 'GND');
  assert.throws(() => decodeBoardExport({...zipped, bytes:zipped.bytes + 1}), /长度不符/);
  assert.throws(() => decodeBoardExport({...zipped, data:zipped.data.slice(0, -100)}));
});

test('读图元或采集 DRC 时切走 PCB，不能把结果标到原板上', async () => {
  for (const file of ['exporter', 'drc']) {
    const {eda} = editor();
    let reads = 0;
    eda.dmt_SelectControl.getCurrentDocumentInfo = () => ({ uuid: reads++ ? 'A' : 'B', tabId:'tab' });
    eda.pcb_Drc.checkDetailed = () => ({state:'passed', totalCount:0, violations:[]});
    const collect = new ((async () => {}).constructor)('eda', '__CLI__', read(`src/eda/${file}.entry.js`));
    const result = await collect(eda, {args:{pcbUuid:'B'}});
    assert.equal(result.ok, false, file);
    assert.match(result.error, /采集期间画布/);
    assert.equal(result.ir, undefined);
    assert.equal(result.violations, undefined);
  }
});

test('DRC 采集器对无明细与明确的空数组作出不同判断', async () => {
  const AsyncFunction = (async () => {}).constructor;
  const collect = new AsyncFunction('eda', read('src/eda/drc.entry.js'));
  const run = result => collect({
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: 'project' }), waitForReady: () => true },
    dmt_Pcb: { getAllPcbsInfo: () => [{ uuid: 'pcb' }] },
    dmt_EditorControl: { openDocument: () => 'tab', waitForDocumentReady: () => true },
    pcb_Drc: { checkDetailed: () => result, getCurrentRuleConfiguration: () => ({}) },
  });
  const empty = { state: 'passed', totalCount: 0 };
  assert.equal((await run(empty)).ok, false);
  assert.equal((await run({ ...empty, violations: [] })).ok, true);
});

// 编辑器 API 替身只验证采集器的身份检查与输出结构。
const netCollector = new ((async () => {}).constructor)('eda','__CLI__',read('src/eda/netlist.entry.js'));
async function sampleInventory({refs=['U3'],components=['U3','R2'],pins=[{padNumber:0,net:'GND',primitiveId:'p0'}],
  switchDuringRead=false,projectUuid='proj'}={}){
  let board='pcb';
  return netCollector({
    dmt_Project:{getCurrentProjectInfo:()=>({uuid:'proj'}),waitForReady:()=>true},
    dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:'pcb'}]},
    dmt_EditorControl:{openDocument:()=>'tab',waitForDocumentReady:()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:board,parentProjectUuid:'proj'})},
    pcb_PrimitiveComponent:{getAll:()=>components.map((ref,i)=>({
      getState_Designator:()=>ref,getState_PrimitiveId:()=>'c'+i,getState_Pads:()=>pins
    }))},
    pcb_Net:{getAllNetName:()=>['GND'],getNetlist:()=>{if(switchDuringRead)board='other';return '(GND)';}}
  },{args:{bindings:true,projectUuid,pcbUuid:'pcb',padRefs:refs}});
}
test('网表采集仅读指定器件，拒绝重复位号、缺失器件和空焊盘记录',async()=>{
  const value=await sampleInventory();
  assert.equal(value.ok,true);
  assert.deepEqual(value.padInventory,[{ref:'U3',id:'c0',pads:[{num:'0',net:'GND',id:'p0'}]}]);
  for(const opts of [{components:['U3','U3']},{refs:['U4']},{pins:[]},{pins:[{}]}]){
    assert.equal((await sampleInventory(opts)).ok,false);
  }
});
test('绑定导出拒绝错误工程和读取中切换 PCB，未请求焊盘明细也核对身份',async()=>{
  for(const refs of [[],['U3']]){
    assert.equal((await sampleInventory({refs,projectUuid:'different'})).ok,false);
    assert.equal((await sampleInventory({refs,switchDuringRead:true})).ok,false);
    assert.equal((await sampleInventory({refs})).ok,true);
  }
});

/** 去掉注释再比对顺序：注释里提过 getAllPcbsInfo 不该算"枚举" */
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n');

/**
 * 顺序断言：等待是否**被调用**、且在辅助函数之外那次枚举之前。
 * 只留函数定义、不调用，等于没修——所以找的是调用点。
 */
function guardBeforeEnumeration(rel) {
  const src = stripComments(read(rel));
  const guard = Math.max(src.indexOf('await waitProjectTree('), src.indexOf('await waitTree('));
  // 用最后一处枚举：等待函数自己内部也会枚举（那就是它等的方式），
  // 真正要看的是"辅助函数之外那次枚举"在不在等待之后。
  const enumAt = src.lastIndexOf('getAllPcbsInfo');
  assert.ok(guard >= 0, `${rel}：找不到等待工程树的调用`);
  assert.ok(enumAt >= 0, `${rel}：找不到 getAllPcbsInfo`);
  assert.ok(guard < enumAt, `${rel}：等待工程树必须发生在枚举 PCB 之前（现在在之后）`);
}

test('F40 exporter.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/exporter.entry.js');
});

test('F40 drc.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/drc.entry.js');
});

test('F40 gerber.entry：枚举 PCB 之前先等工程树', () => {
  guardBeforeEnumeration('src/eda/gerber.entry.js');
});

test('F40 exporter.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/exporter.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底（老版本没有 waitForReady 时靠它）');
});

test('F40 drc.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/drc.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底');
});

test('F40 gerber.entry：保留 waitForReady 与轮询兜底', () => {
  const src = read('src/eda/gerber.entry.js');
  assert.match(src, /dmt_Project\.waitForReady/, '丢了 waitForReady');
  assert.match(src, /setTimeout/, '丢了轮询兜底');
});

test('F40 导出器区分"没读到"与"真的没有 PCB"', () => {
  const src = read('src/eda/exporter.entry.js');
  assert.match(src, /工程树已就绪，但一块板都没有/, '缺少"真的没有"的表达');
  assert.match(src, /没就绪，读不到 PCB/, '缺少"没读到"的表达');
  assert.match(src, /--project-wait/, '缺少给用户的处置建议');
});

test('F40 CLI 把 --project-wait 透传给入口脚本', () => {
  for (const rel of ['src/cli/ir.js', 'src/cli/drc.js']) {
    const src = read(rel);
    assert.match(src, /projectWaitMs/, `${rel} 没有把 projectWaitMs 传进 invoke 参数`);
    assert.match(src, /\['project-wait'\]/, `${rel} 没有解析 --project-wait`);
  }
});

test('F40 --open 之后会提示怎么关闭会话（别堆窗口）', () => {
  for (const rel of ['src/cli/ir.js', 'src/cli/drc.js']) {
    const src = read(rel);
    assert.match(src, /session close --session/, `${rel} 没有打印关闭会话的命令`);
  }
});
