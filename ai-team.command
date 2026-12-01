#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

# Finder double-click launches with a minimal PATH; prepend common macOS Node/CLI locations.
EXTRA_PATHS=(
  "/opt/homebrew/bin"
  "/opt/homebrew/sbin"
  "/usr/local/bin"
  "$HOME/.local/bin"
  "$HOME/.npm-global/bin"
  "$HOME/.volta/bin"
  "$HOME/.fnm/current/bin"
)

if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NVM="$(ls -1d "$HOME/.nvm/versions/node/"*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NVM" ]; then
    EXTRA_PATHS+=("$LATEST_NVM")
  fi
fi

for dir in "${EXTRA_PATHS[@]}"; do
  if [ -d "$dir" ] && [[ ":$PATH:" != *":$dir:"* ]]; then
    PATH="$dir:$PATH"
  fi
done
export PATH

pause_on_error() {
  local code=$?
  echo ""
  echo "AI 小队启动失败（退出码 $code）。请检查上方输出。"
  if [ -t 0 ]; then
    read -r -p "按回车键关闭窗口..." _
  fi
  exit "$code"
}
trap pause_on_error ERR

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js。请先安装 Node.js 22.5+（推荐 24 LTS，例如：brew install node）。"
  false
fi

node "$ROOT_DIR/desktop/start.cjs" "$@"
