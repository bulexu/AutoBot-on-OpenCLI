#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
用法: ./build.sh [windows|mac]

省略平台时构建当前系统的客户端。
  windows  在 Windows x64 的 Git Bash 中生成 NSIS 安装包
  mac      在 macOS 上生成当前架构的 DMG 安装包

产物位于 dist/。需要 Node.js 24 或更新版本。
HELP
}

if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  ''|windows|mac) ;;
  *) usage >&2; exit 2 ;;
esac

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

if ! command -v node >/dev/null || ! command -v npm >/dev/null; then
  echo '请先安装 Node.js 24 或更新版本及 npm。' >&2
  exit 1
fi

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)'; then
  echo '构建需要 Node.js 24 或更新版本。' >&2
  exit 1
fi

platform=$(node -p 'process.platform')
arch=$(node -p 'process.arch')
target=${1:-}
if [[ -z "$target" ]]; then
  case "$platform" in
    win32) target=windows ;;
    darwin) target=mac ;;
  esac
fi

case "$target:$platform:$arch" in
  windows:win32:x64) builder_args=(--win nsis --x64) ;;
  mac:darwin:arm64) builder_args=(--mac dmg --arm64) ;;
  mac:darwin:x64) builder_args=(--mac dmg --x64) ;;
  *)
    echo '请在目标系统上使用对应架构的 Node.js 构建。内置 lark-cli 需要匹配该平台和架构。' >&2
    usage >&2
    exit 1
    ;;
esac

npm ci
npm run build:renderer

# npm ci 已安装当前平台的 Electron 时，复用本地分发包，避免打包器重复下载。
electron_dist="$PWD/node_modules/electron/dist"
case "$platform" in
  darwin) electron_binary="$electron_dist/Electron.app/Contents/MacOS/Electron" ;;
  win32) electron_binary="$electron_dist/electron.exe" ;;
esac
if [[ -f "$electron_binary" ]]; then
  builder_args+=("--config.electronDist=$electron_dist")
fi

npm exec -- electron-builder "${builder_args[@]}" --publish never
printf '构建完成，产物目录：%s/dist\n' "$PWD"
