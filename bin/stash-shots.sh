#!/usr/bin/env bash
# stash-shots.sh — 把临时暂存目录里的截图拷进笔记 / 验收目录
#
# 用法: bash stash-shots.sh <源(可含通配符)> <目标目录>
# 例:   bash stash-shots.sh "/var/folders/.../T/cap-shots/N0*.png" \
#                            "$HOME/work/acceptance/2026-05-26-agent-list/screenshots/"
#
# 这个脚本通常加进 Claude Code 的「免确认白名单」（settings.json 的 permissions.allow），
# 所以真正的安全边界写在脚本内部：源必须在临时暂存目录下，目标必须在
# 用户允许的笔记目录下（通过环境变量 BROWSER_CAP_DEST_ROOTS 配置，冒号分隔）。
#
# 在 shell 启动文件（~/.zshrc / ~/.bashrc）里配置：
#   export BROWSER_CAP_DEST_ROOTS="$HOME/work/acceptance:$HOME/work/research"
#
# 未配置 BROWSER_CAP_DEST_ROOTS 时，脚本直接拒绝执行（防误写）。

set -euo pipefail

SRC="${1:?用法: bash stash-shots.sh <源> <目标目录>}"
DEST="${2:?用法: bash stash-shots.sh <源> <目标目录>}"

# 允许的源根（临时暂存，低敏，可丢）
ALLOWED_SRC_ROOTS=(
  "/var/folders/"
  "/private/var/folders/"
  "/tmp/"
  "/private/tmp/"
)

# 允许的目标根（从环境变量读取，冒号分隔）
if [[ -z "${BROWSER_CAP_DEST_ROOTS:-}" ]]; then
  echo "拒绝：未配置 BROWSER_CAP_DEST_ROOTS 环境变量。" >&2
  echo "示例：export BROWSER_CAP_DEST_ROOTS=\"\$HOME/work/acceptance:\$HOME/work/research\"" >&2
  exit 2
fi

IFS=':' read -r -a ALLOWED_DEST_ROOTS <<< "$BROWSER_CAP_DEST_ROOTS"

starts_with_any() {
  local val="$1"; shift
  local p
  for p in "$@"; do [[ "$val" == "$p"* || "$val" == "$p/"* ]] && return 0; done
  return 1
}

if ! starts_with_any "$SRC" "${ALLOWED_SRC_ROOTS[@]}"; then
  echo "拒绝：源不在允许的临时暂存目录下 → $SRC" >&2
  exit 2
fi
if ! starts_with_any "$DEST" "${ALLOWED_DEST_ROOTS[@]}"; then
  echo "拒绝：目标不在 BROWSER_CAP_DEST_ROOTS 允许的目录下 → $DEST" >&2
  echo "当前允许：${ALLOWED_DEST_ROOTS[*]}" >&2
  exit 2
fi

mkdir -p "$DEST"
# 源含通配符，故意不加引号让 shell 展开；其余路径都已校验
# shellcheck disable=SC2086
cp $SRC "$DEST"

echo "已拷贝 → $DEST"
ls "$DEST" | sort
