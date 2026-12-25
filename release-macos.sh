#!/bin/bash
# Build on the matching macOS runner so the exact archive can be launched here.
set -euo pipefail
cd "$(dirname "$0")"
arch=${1:-$(go env GOHOSTARCH)}
version=$(tr -d '\r\n' < RELEASE_VERSION)
commit=$(git rev-parse HEAD)
if [[ $(go env GOHOSTOS) != darwin || $(go env GOHOSTARCH) != "$arch" || ! "$arch" =~ ^(arm64|amd64)$ ]]; then
    echo "Use a native macOS arm64 or amd64 runner." >&2
    exit 1
fi
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || -n $(git status --porcelain) ]]; then
    echo "Expected a numeric RELEASE_VERSION and a clean Git checkout." >&2
    exit 1
fi

name="cs2-demo-viewer-v$version-darwin-$arch"
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/mac.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
folder="$stage/$name"
mkdir -p "$folder/bin" "$folder/demo"
go run ./tools/buildoffline
GOOS=darwin GOARCH="$arch" CGO_ENABLED=0 go build -trimpath -ldflags '-s -w' -o "$folder/bin/cs2-viewer" .
# Keep Git's LF line endings in the launcher. Only ship tracked documentation.
git archive HEAD 'Start Viewer.command' README.md ICON_SOURCES.md MAP_SOURCES.md docs licenses | tar -xf - -C "$folder"
chmod 755 "$folder/Start Viewer.command" "$folder/bin/cs2-viewer"
cp "$(go env GOROOT)/LICENSE" "$folder/licenses/Go-LICENSE.txt"
# Ad-hoc signing for local execution, without a Developer ID or notarization.
codesign --force --sign - "$folder/bin/cs2-viewer"
bash macos/build-launcher.sh "$folder" "$version" "$arch"
cat > "$folder/VERSION.txt" <<EOF
version=$version
commit=$commit
platform=darwin/$arch
toolchain=$(go version)
builtUTC=$(date -u +%Y-%m-%dT%H:%M:%SZ)
EOF
cat > "$folder/README.txt" <<EOF
CS2 Replay v$version · macOS $arch

将整个文件夹解压到可写目录，双击 CS2 Demo Viewer.app。浏览器会自动打开，无需终端。
从菜单栏的播放图标重新打开页面或退出。请保留完整目录，桌面快捷方式可用 Finder 的「制作替身」。
如需查看终端日志，可改用 Start Viewer.command 启动。
首次启动可能出现 macOS 安全提示。本版本使用临时签名，未经 Apple 公证。
将录像放入 demo 文件夹，或在录像库输入已有文件夹路径。data 文件夹在首次启动时创建。
以后可直接在本地 Viewer 内检查并安装更新。请保留 demo 和 data 两个文件夹。

Extract the entire folder to a writable location. Double-click CS2 Demo Viewer.app.
Use the menu bar play icon to reopen the page or quit. No Terminal window is needed.
Keep the app next to bin. Use a Finder alias for desktop access.
Start Viewer.command is available for troubleshooting.
macOS may warn on first launch. This build is ad-hoc signed
and has not been notarized by Apple. Use the demo folder or enter a folder path.
The local viewer can install updates in place. Keep the demo and data folders.
EOF
printf '%s\n' '将 .dem 或 .zip 录像放在这里。Place .dem or .zip recordings here.' > "$folder/demo/README.txt"
(cd "$stage" && zip -q -r -X "$name.zip" "$name")
CS2_VIEWER_UPDATE_ARCHIVE="$stage/$name.zip" go test -count=1 -run '^TestUpdatePackagedArchive$' .

# Exercise both entry points in the extracted ZIP, including a path with spaces.
unzip -q "$stage/$name.zip" -d "$stage/Launch test"
app="$stage/Launch test/$name"
codesign --verify --strict "$app/bin/cs2-viewer"
python3 macos/test-launcher.py "$app" "$version" "$arch"
python3 - "$app" "$version" "$arch" <<'PY'
import json, pathlib, socket, subprocess, sys, time, urllib.request

app = pathlib.Path(sys.argv[1])
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = str(sock.getsockname()[1])
client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
base = "http://127.0.0.1:" + port
process = subprocess.Popen([str(app / "Start Viewer.command"), "-open=false", "-port", port])
try:
    for _ in range(100):
        if process.poll() is not None:
            sys.exit("Packaged viewer exited early")
        try:
            with client.open(base + "/api/health", timeout=2) as response:
                health = json.load(response)
        except OSError:
            time.sleep(0.1)
            continue
        if health["app"] != "cs2-local-viewer" or health["version"] != sys.argv[2]:
            sys.exit("Unexpected packaged viewer version")
        if not (app / "data/library.json").is_file():
            sys.exit("Portable data directory missing")
        with client.open(base + "/api/update", timeout=2) as response:
            update = json.load(response)
        if not update["supported"] or update["platform"] != "darwin/" + sys.argv[3] or update["current"] != sys.argv[2]:
            sys.exit("Updater unavailable for the packaged platform")
        print("Verified packaged viewer", health)
        break
    else:
        sys.exit("Packaged viewer did not start")
finally:
    process.terminate()
    process.wait(timeout=10)
PY
mv "$stage/$name.zip" dist/
(cd dist && shasum -a 256 "$name.zip" > "$name.zip.sha256")
