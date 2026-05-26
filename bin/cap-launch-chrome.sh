#!/usr/bin/env bash
# cap-launch-chrome.sh <端口> — 起一个隔离的无头 Chrome 调试实例，供并行抓取用
#
# 每个并行任务用不同端口起各自的 Chrome，互不抢浏览器。
# user-data-dir 在 /private/tmp 下，临时、可丢。
# 安全边界：端口限 9222-9299；端口已被占用则拒绝（杜绝踩占 / 并行抢同口）。
#
# 当前仅支持 macOS。Chrome 路径默认指向标准安装位置，可通过环境变量覆盖：
#   export BROWSER_CAP_CHROME="/path/to/Google Chrome"

set -euo pipefail

PORT="${1:?用法: bash cap-launch-chrome.sh <调试端口 9222-9299>}"
[[ "$PORT" =~ ^[0-9]+$ ]] || { echo "拒绝：端口须为数字 → $PORT" >&2; exit 2; }
if (( PORT < 9222 || PORT > 9299 )); then
  echo "拒绝：端口须在 9222-9299 → $PORT" >&2; exit 2
fi

# 端口已有 Chrome 在跑 → 拒绝，让调用方换端口
if curl -s --noproxy '*' --max-time 1 "http://127.0.0.1:$PORT/json/version" 2>/dev/null \
     | grep -q webSocketDebuggerUrl; then
  echo "拒绝：端口 $PORT 已有 Chrome 在跑，换一个端口" >&2; exit 2
fi

CHROME="${BROWSER_CAP_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
[[ -x "$CHROME" ]] || { echo "拒绝：未找到 Chrome → $CHROME（可设 BROWSER_CAP_CHROME 环境变量）" >&2; exit 2; }

PROFILE="/private/tmp/cap-chrome-$PORT"
mkdir -p "$PROFILE"

"$CHROME" \
  --remote-debugging-port="$PORT" \
  --user-data-dir="$PROFILE" \
  --headless=new \
  --no-first-run --no-default-browser-check \
  --disable-background-networking --disable-extensions \
  --window-size=1440,2400 \
  about:blank >/dev/null 2>&1 &

PID=$!
# 等调试端口真正就绪（最多 ~10s）
# 注意：若本机配置了 http_proxy / all_proxy 指向 127.0.0.1:xxxx，
# curl 默认会把 localhost 请求也走代理 → 返回空但退出码 0（假就绪）。
# 必须 --noproxy '*' 绕开，且校验响应体里确有 webSocketDebuggerUrl，才算真就绪。
for _ in $(seq 1 50); do
  if curl -s --noproxy '*' --max-time 1 "http://127.0.0.1:$PORT/json/version" 2>/dev/null \
       | grep -q webSocketDebuggerUrl; then
    echo "Chrome 就绪: port=$PORT pid=$PID profile=$PROFILE"
    exit 0
  fi
  sleep 0.2
done
echo "拒绝：Chrome 起了但 10s 内调试端口未真正就绪 (port=$PORT pid=$PID)" >&2
exit 3
