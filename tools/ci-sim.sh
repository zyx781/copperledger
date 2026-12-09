#!/usr/bin/env bash
# 本地模拟 .github/workflows/ci.yml 里两个 shell: bash 的 step（在 Windows 的 Git bash 下跑，
# 这正是当初挂掉的环境）。用来验证"临时文件用相对路径"这条修法真的跨平台。
set -euo pipefail

echo "== step: 证据包打包与复算 =="
EV=.ci-ev.json
BAD=.ci-ev-bad.json
node bin/copperledger.js pack cases/case3-seeded/ir.json --drc cases/case3-seeded/drc.json --with-repair --out "$EV"
node bin/copperledger.js verify "$EV"
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));p.parts['results.verdict'].realCount+=1;fs.writeFileSync(process.argv[2],JSON.stringify(p));" "$EV" "$BAD"
if node bin/copperledger.js verify "$BAD" >/dev/null 2>&1; then
  echo "::error::被篡改的证据包竟然通过了校验"
  exit 1
fi
rm -f "$EV" "$BAD"
echo "ok: 篡改被拒绝"

echo "== step: verdict 对空 DRC 输入应退出 2 =="
echo '{}' > .ci-empty-drc.json
set +e
node bin/copperledger.js verdict cases/case1-driver/ir.json --drc .ci-empty-drc.json --fail-on real
code=$?
set -e
rm -f .ci-empty-drc.json
if [ "$code" != "2" ]; then
  echo "::error::verdict 对空 DRC 返回 $code，应为 2"
  exit 1
fi
echo "ok: 空 DRC 被拒绝（退出 2）"

echo "== step: 生成静态站点并检查自包含 =="
node bin/copperledger.js site --out .site-out
test -f .site-out/index.html
pages=$(ls .site-out/*.html | wc -l)
cases=$(ls -d cases/*/ | wc -l)
if [ "$pages" != "$((cases + 1))" ]; then
  echo "::error::站点页数 $pages，应为 $((cases + 1))"
  exit 1
fi
if grep -REl 'src="https?://|<link[^>]+href=' .site-out >/dev/null; then
  echo "::error::站点引用了外部资源"
  exit 1
fi
rm -rf .site-out
echo "ok: $pages 个页面、零外部引用"

echo "ALL OK"