#!/bin/bash
# Build on the same native runner as the Go binary. Only the launcher is
# sealed in the app so in-place viewer updates never invalidate its signature.
set -euo pipefail
folder=$1
version=$2
case "$3" in
    arm64) cpu=arm64 ;;
    amd64) cpu=x86_64 ;;
    *) echo "Expected arm64 or amd64" >&2; exit 1 ;;
esac
src=$(cd "$(dirname "$0")" && pwd)
bundle="$folder/CS2 Demo Viewer.app"
contents="$bundle/Contents"
[[ -x "$folder/bin/cs2-viewer" && "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$contents/MacOS" "$contents/Resources" "$work/Viewer.iconset"
cp "$src/Info.plist" "$contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$version" "$contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$contents/Info.plist"

flags=(-fobjc-arc -O2 -Wall -mmacosx-version-min=12.0 -framework Cocoa)
xcrun clang "${flags[@]}" "$src/Icon.m" -o "$work/icon"
"$work/icon" "$work/Viewer.iconset"
iconutil -c icns -o "$contents/Resources/Viewer.icns" "$work/Viewer.iconset"
xcrun clang "${flags[@]}" -arch "$cpu" "$src/ViewerLauncher.m" -o "$contents/MacOS/ViewerLauncher"
codesign --force --sign - "$bundle"
codesign --verify --strict "$bundle"
