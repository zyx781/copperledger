/**
 * 网表绑定的三态判定（F116）。
 *
 * 背景见 `docs/findings.md` F115：同一份 `.epro2` 导入后，离线与在线两条通道的 PCB 网表都是
 * **0 个网络名 / 20 字符（只有 `PROTEL NETLIST 2.0` 表头）**，而同一工程里的健康板是
 * 72 个网络名 / 49236 字符。所以"在线 DRC 报 0 条 No Connection"不能读成"都连上了"。
 *
 * 这条判定以前是散的：`engine-drc` 里用"计数是否为 0"来近似。计数为 0 有两种完全不同的原因
 * （网表空 / 真的连通），所以现在改成看网表本身，并把三态钉在测试里。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeNetlistBinding } from '../src/eda/netlist-fingerprint.js';

test('网表有网络名且有正文 → bound、可比', () => {
  const v = judgeNetlistBinding({ netNames: 72, nonEmptyLines: 3397, chars: 49236 });
  assert.equal(v.state, 'bound');
  assert.equal(v.comparable, true);
  assert.match(v.reason, /72 个网络/);
});

test('导入板的真实读数（0 网络 / 1 非空行 / 20 字符）→ empty、不可比，且必须说清"没查"', () => {
  const v = judgeNetlistBinding({ netNames: 0, nonEmptyLines: 1, chars: 20 });
  assert.equal(v.state, 'empty');
  assert.equal(v.comparable, false);
  assert.match(v.reason, /没查/);
  assert.match(v.reason, /不是"都连上了"/);
});

test('有网络名但网表导出为空 → partial（不下结论，别说成"都连上了"）', () => {
  const v = judgeNetlistBinding({ netNames: 12, nonEmptyLines: 1, chars: 20 });
  assert.equal(v.state, 'partial');
  assert.equal(v.comparable, false);
  assert.match(v.reason, /矛盾/);
});

test('网表有正文但网络名读不到 → partial', () => {
  const v = judgeNetlistBinding({ netNames: 0, nonEmptyLines: 400, chars: 9000 });
  assert.equal(v.state, 'partial');
  assert.equal(v.comparable, false);
});

test('读数缺失（没读到）不等于空 → partial，并写明"没读到不是没有"', () => {
  for (const f of [{}, { netNames: null, nonEmptyLines: null }, { netNames: 5 }]) {
    const v = judgeNetlistBinding(f);
    assert.equal(v.state, 'partial', JSON.stringify(f));
    assert.equal(v.comparable, false, JSON.stringify(f));
    assert.match(v.reason, /没读到/);
  }
});

test('可比性只看网表三态，与判词条数无关（0 条也能是 bound）', () => {
  const bound = judgeNetlistBinding({ netNames: 3, nonEmptyLines: 40, chars: 800 });
  assert.equal(bound.comparable, true, '0 条判词但网表正常时，仍然是"查过了"');
});
