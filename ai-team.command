#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

# Finder can launch with a minimal PATH. Keep the caller's tools first.
EXTRA_PATHS=(
  "/opt/homebrew/bin"
  "/opt/homebrew/sbin"
  "/usr/local/bin"
  "$HOME/.local/bin"
  "$HOME/.npm-global/bin"
  "$HOME/.volta/bin"
  "$HOME/.fnm/current/bin"
)

for dir in "${EXTRA_PATHS[@]}"; do
  if [ -d "$dir" ] && [[ ":$PATH:" != *":$dir:"* ]]; then
    PATH="$PATH:$dir"
  fi
done
export PATH

pause_on_error() {
  local code=$?
  echo ""
  echo "AI 小队启动失败（退出码 $code）。请检查上方输出。"
  if [ -t 0 ]; then
    read -r -p "按回车键关闭窗口..." _ || true
  fi
  exit "$code"
}
trap pause_on_error ERR

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  for nvm_script in "$NVM_DIR/nvm.sh" /opt/homebrew/opt/nvm/nvm.sh /usr/local/opt/nvm/nvm.sh; do
    if [ -s "$nvm_script" ]; then
      # nvm's initialization expects unset variables to expand to empty strings.
      set +u
      if . "$nvm_script" --no-use; then
        nvm use --silent default || nvm use --silent 'node' || true
      fi
      set -u
      break
    fi
  done
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "未找到 Node.js 或 npm。请先安装包含 npm 的 Node.js 24。"
  false
fi

node "$ROOT_DIR/desktop/start.cjs" "$@"
