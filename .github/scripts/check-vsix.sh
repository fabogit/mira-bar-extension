#!/usr/bin/env bash
# Checks a packaged VSIX against the exact list of entries it must hold for its target: any entry
# missing or extra fails. The list repeats the .vscodeignore allowlist on purpose, as vsce lays it out
# in the archive (README.md -> extension/readme.md, LICENSE -> extension/LICENSE.txt, ...): a change to
# the VSIX contents means changing both. darwin-arm64 also checks that the addon is an arm64 Mach-O.
#
#   bash .github/scripts/check-vsix.sh <linux-x64 | darwin-arm64> <file.vsix>
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <linux-x64 | darwin-arm64> <file.vsix>" >&2
  exit 2
fi
target="$1"
vsix="$2"

expected=(
  '[Content_Types].xml'
  'extension.vsixmanifest'
  'extension/LICENSE.txt'
  'extension/changelog.md'
  'extension/dist/extension.js'
  'extension/images/icon.png'
  'extension/package.json'
  'extension/readme.md'
)
addon='extension/dist/native/darwin_telemetry.node'
case "$target" in
  linux-x64) ;;
  darwin-arm64) expected+=("$addon") ;;
  *)
    echo "check-vsix: unknown target '$target'" >&2
    exit 2
    ;;
esac

if [ ! -f "$vsix" ]; then
  echo "check-vsix: no such file: $vsix" >&2
  exit 2
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' "${expected[@]}" | LC_ALL=C sort > "$tmp/expected"
unzip -Z1 "$vsix" | LC_ALL=C sort > "$tmp/actual"

status=0
if ! diff -u "$tmp/expected" "$tmp/actual" > "$tmp/diff"; then
  echo "check-vsix: $vsix ($target) does not hold the expected entries (- missing, + extra):" >&2
  sed -n '3,$p' "$tmp/diff" | grep -E '^[-+]' >&2 || true
  status=1
fi

if [ "$target" = darwin-arm64 ] && grep -qxF "$addon" "$tmp/actual"; then
  unzip -p "$vsix" "$addon" > "$tmp/addon.node"
  kind="$(file -b "$tmp/addon.node")"
  if [[ "$kind" != Mach-O* || "$kind" != *arm64* ]]; then
    echo "check-vsix: $addon is not an arm64 Mach-O: $kind" >&2
    status=1
  fi
fi

if [ "$status" -eq 0 ]; then
  echo "check-vsix: $vsix ($target): ${#expected[@]} entries, as expected"
fi
exit "$status"
