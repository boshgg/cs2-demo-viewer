"""Exercise the unpacked menu bar launcher without opening a browser."""

import json
import pathlib
import plistlib
import socket
import subprocess
import sys
import time
import urllib.request


def main(folder, version, arch):
    app = folder / "CS2 Demo Viewer.app"
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    launcher = app / "Contents/MacOS" / info["CFBundleExecutable"]
    if not info["LSUIElement"] or info["CFBundleShortVersionString"] != version:
        sys.exit("Incorrect menu bar app metadata")
    subprocess.run(["codesign", "--verify", "--strict", app], check=True)
    cpu = {"arm64": "arm64", "amd64": "x86_64"}[arch]
    subprocess.run(["lipo", launcher, "-verify_arch", cpu], check=True)

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def api(name):
        with client.open(f"http://127.0.0.1:{port}/api/{name}", timeout=2) as response:
            return json.load(response)

    args = [launcher, "-open=false", "-port", str(port)]
    process = subprocess.Popen(args, cwd="/")
    try:
        for _ in range(150):
            if process.poll() is not None:
                sys.exit("Menu bar app exited before starting the viewer")
            try:
                health = api("health")
                break
            except OSError:
                time.sleep(0.1)
        else:
            sys.exit("Menu bar app did not start the viewer")
        if health["app"] != "cs2-local-viewer" or health["version"] != version:
            sys.exit("Unexpected viewer version")
        if not (folder / "data/library.json").is_file():
            sys.exit("Library was not created in the portable directory")
        if pathlib.Path(api("library")["directory"]).resolve() != (folder / "demo").resolve():
            sys.exit("Wrong portable demo directory")
        update = api("update")
        if not update["supported"] or update["platform"] != "darwin/" + arch:
            sys.exit("Updater unavailable for the packaged platform")
        # A second launcher must reuse the same server and exit, leaving the
        # original app in control. Each server generates a fresh update token.
        subprocess.run(args, cwd="/", timeout=12, check=True)
        if process.poll() is not None or api("update")["token"] != update["token"]:
            sys.exit("The second launch replaced the running viewer")
    finally:
        process.terminate()
        try:
            code = process.wait(timeout=15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
    if code != 0:
        sys.exit(f"Menu bar app failed to exit gracefully ({code})")
    with socket.socket() as sock:
        if sock.connect_ex(("127.0.0.1", port)) == 0:
            sys.exit("Viewer still running after quitting the menu bar app")
    print("Verified macOS launcher, reuse and shutdown", version, arch)


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]).resolve(), sys.argv[2], sys.argv[3])
