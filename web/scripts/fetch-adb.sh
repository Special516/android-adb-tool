#!/usr/bin/env bash
# 下载官方 Android platform-tools 到 vendor/ 目录，供本项目自带 adb 使用。
# 用法：bash scripts/fetch-adb.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor"

case "$(uname -s)" in
  Darwin) ZIP="platform-tools-latest-darwin.zip" ;;
  Linux)  ZIP="platform-tools-latest-linux.zip" ;;
  *) echo "不支持的系统：$(uname -s)，请手动下载 platform-tools" >&2; exit 1 ;;
esac

mkdir -p "$VENDOR"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "下载 $ZIP ..."
curl -fL --retry 3 -o "$TMP/platform-tools.zip" "https://dl.google.com/android/repository/$ZIP"

echo "解压到 $VENDOR ..."
unzip -q -o "$TMP/platform-tools.zip" -d "$VENDOR"
chmod +x "$VENDOR/platform-tools/adb"

if [[ "$(uname -s)" == "Darwin" ]]; then
  xattr -dr com.apple.quarantine "$VENDOR/platform-tools" 2>/dev/null || true
fi

"$VENDOR/platform-tools/adb" version | head -1
echo "完成。"
