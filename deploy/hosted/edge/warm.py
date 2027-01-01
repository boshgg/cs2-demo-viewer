"""One-shot preflight or prewarm on the node. Never fetches demos or API data."""
import argparse
import hashlib
import http.client
import json
import re
import shutil
import socket
import time

ORIGIN = "boshgg.com"
HOST = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}")
ART = re.compile(r"(?:offline-parser\.wasm|maps/[a-z0-9_]+\.png|icons/[a-z0-9_]+\.svg)")
CACHE = "/var/cache/boshgg-viewer-edge"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def metadata(path):
    conn = http.client.HTTPSConnection(ORIGIN, timeout=30)
    try:
        conn.request("GET", "/viewer/" + path)
        res = conn.getresponse()
        raw = res.read(1024 * 1024)
        require(res.status == 200 and len(raw) < 1024 * 1024,
                "Missing origin metadata for " + path + ". Check the staged version.")
        return raw.decode("utf-8")
    finally:
        conn.close()


def files(source, static):
    # Use JSON data only. Do not evaluate hosted-config or follow redirects.
    result = {}

    def add(prefix, item, suffix=""):
        digest, size = item["hash"], item["size"]
        require(re.fullmatch("[a-f0-9]{64}", digest) and
                type(size) is int and 0 < size <= 80 << 20, "Invalid asset metadata")
        result[prefix + "/" + digest + suffix] = (digest, size)

    for name, item in static.items():
        require(ART.fullmatch(name), "Unknown static filename")
        add("edge-v1/static", item, "/" + name)
    for key, folder in [("Packs", "maps"), ("Actors", "actors"), ("Detail", "detail")]:
        match = re.search(r"window\.ReplayScene" + key + r"=(\{.*?\});", source)
        require(match, "Missing scene metadata for " + key)
        for name, entry in json.loads(match[1]).items():
            require(re.fullmatch("[a-z0-9_]{1,56}", name), "Unknown scene name")
            for info in entry.values() if key == "Detail" else [entry]:
                add("scene-" + folder + "/" + name, info)
    require(0 < len(result) <= 512 and sum(size for _, size in result.values()) <= 1200 << 20,
            "Refusing to fill a cache beyond the warm-up budget")
    return result


def fetch(host, path, digest, size, hit):
    conn = http.client.HTTPSConnection(host, timeout=50)
    # Verify SNI and certificate for the dedicated domain but never transfer
    # bulk data over the user's connection or follow another DNS target.
    conn._create_connection = lambda _, timeout, *a, **kw: socket.create_connection(("127.0.0.1", 443), timeout)
    try:
        headers = {"Origin": "https://" + ORIGIN, "Accept-Encoding": "identity"}
        if hit:
            headers["Range"] = "bytes=0-0"
        conn.request("GET", "/viewer/" + path, headers=headers)
        response = conn.getresponse()
        status = response.getheader("X-Viewer-Cache")
        require(response.getheader("Access-Control-Allow-Origin") == headers["Origin"] and
                not response.getheader("Set-Cookie"), "Unexpected response policy")
        if hit:
            require(status == "HIT" and response.status == 206 and
                    response.getheader("Content-Range") == "bytes 0-0/" + str(size) and len(response.read(2)) == 1,
                    "No verified range cache hit for " + path)
            return status
        require(status in ("HIT", "MISS") and response.status == 200,
                "Unexpected origin response for " + path)
        total, sha = 0, hashlib.sha256()
        while chunk := response.read(256 << 10):
            total += len(chunk)
            require(total <= size, "Response too large")
            sha.update(chunk)
        require(sha.hexdigest() == digest and total == size, "Integrity failure for " + path)
        return status
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host")
    parser.add_argument("--warm", action="store_true", help="fetch local node objects, then verify cache hits")
    args = parser.parse_args()
    require(HOST.fullmatch(args.host) and len(args.host) <= 253 and not args.host.startswith("www."),
            "Specify a dedicated subdomain")
    listing = files(metadata("hosted-config.js"), json.loads(metadata("edge-v1/manifest.json")))
    size = sum(size for _, size in listing.values())
    print(f"Public assets: {len(listing)}, uncompressed transfer ceiling {size / 2**20:.1f} MiB")
    if not args.warm:
        return
    require(shutil.disk_usage(CACHE).free >= (10 << 30) + size, "Insufficient disk headroom")
    hits, added = 0, 0
    for path, (digest, size) in listing.items():
        require(shutil.disk_usage(CACHE).free >= 10 << 30, "Disk headroom exhausted")
        status = fetch(args.host, path, digest, size, False)
        if status == "MISS":
            added += size
        time.sleep(.12)
        fetch(args.host, path, digest, size, True)
        hits += 1
        time.sleep(.08)
    print(f"Verified {hits} range HITs, {added / 2**20:.1f} MiB new data")


if __name__ == "__main__":
    main()
