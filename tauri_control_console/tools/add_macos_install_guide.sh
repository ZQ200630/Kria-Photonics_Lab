#!/usr/bin/env bash
# Add the unsigned-preview first-launch guide before publishing the macOS DMG.
set -euo pipefail
if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <dmg> <guide>" >&2
  exit 2
fi
image=$1
guide=$2
[ -f "$image" ] && [ -f "$guide" ]
scratch=$(mktemp -d "${RUNNER_TEMP:-/tmp}/kria-macos-guide.XXXXXX")
mountpoint="$scratch/mount"
mkdir "$mountpoint"
mounted=0
cleanup() {
  if [ "$mounted" = 1 ]; then hdiutil detach "$mountpoint" -quiet || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT
hdiutil convert "$image" -format UDRW -o "$scratch/writable.dmg" -quiet
hdiutil attach "$scratch/writable.dmg" -mountpoint "$mountpoint" -nobrowse -noverify -quiet
mounted=1
test -d "$mountpoint/Kria Remote Control.app"
cp "$guide" "$mountpoint/README-START-HERE.txt"
cmp "$guide" "$mountpoint/README-START-HERE.txt"
hdiutil detach "$mountpoint" -quiet
mounted=0
hdiutil convert "$scratch/writable.dmg" -format UDZO -o "$scratch/with-guide.dmg" -quiet
hdiutil attach "$scratch/with-guide.dmg" -mountpoint "$mountpoint" -nobrowse -readonly -quiet
mounted=1
test -d "$mountpoint/Kria Remote Control.app"
cmp "$guide" "$mountpoint/README-START-HERE.txt"
hdiutil detach "$mountpoint" -quiet
mounted=0
mv "$scratch/with-guide.dmg" "$image"
