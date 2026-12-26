#!/usr/bin/env python3
"""Builds the web wallet into one folder of static files (dist by default), ready to put on a web host.

    python3 build.py                      goosecoin-main, through the goose pool's node
    python3 build.py --net rehearsal --chain-id HEX --genesis-time T --node http://127.0.0.1:18475 --out /tmp/w   a test build

A rehearsal started with its own first block time T has its own CHAIN_ID: `goosenode --net goosecoin-main-rehearsal
--genesis-time T --chain-id` prints it.

goosecoin/ is the coin's own repository at one fixed commit (a git submodule: git submodule update --init goosecoin). From
there come the desktop wallet's screens (node/crates/goose-wallet-app/ui, without dev/), the shared browser code (web/src)
and the vendored JavaScript (checked against its VENDOR.json first). This adds the browser window.goose (src/) and an
index.html with the strict Content-Security-Policy of vercel.json: scripts only from the page's own site (plus the hash of its import map),
connections only to the node and optional --backup. Python 3 only; no npm, no network.
"""
import argparse
import base64
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

WEB = Path(__file__).resolve().parent
ROOT = WEB / "goosecoin"
SHARED = ROOT / "web"
UI = ROOT / "node" / "crates" / "goose-wallet-app" / "ui"
CARGO = ROOT / "node" / "crates" / "goose-wallet-app" / "Cargo.toml"

# The networks a web wallet can be built for: name, CHAIN_ID (the same pins as goosecoin/web/tests/vectors/wallet.jsonl), the
# default node and GENESIS_TIME (goose-rules pinned.rs and params.rs; the Explorer shows it as the first block's time).
# MIN_FEE is the same on both (goose-rules); the page uses it, never a node's word, for the fee.
NETS = {
    "main": ("goosecoin-main", "d573647720d59a061d9f9df3838f85980bce5f563dc4509a3df0f4a0d9afe810", "https://pool.plzgib.info", 1796864400),
    "rehearsal": ("goosecoin-main-rehearsal", "ffa5e089fd9ed2f3818943fc48015f22c2d789f9b7c879b13584417104e3dc2e", None, 1800000000),
}
MIN_FEE = 1_000_000
# The faucet's own page, on another site, which goosecoin-main's Wallet tab links to. None: no address yet, and no link shows.
FAUCET = "https://goosefaucet.specminer.com/"
# The screens' files that only the desktop wallet runs. app.js goes without them, and a pin that does not have them yet is fine.
DESKTOP_ONLY = ("faucet.js", "faucet-scene.js")
MARK = ".goose-web-build"   # in every folder this script builds: only such a folder (or an empty one) is replaced


def die(msg):
    sys.exit(f"build.py: {msg}")


def node_origin(url):
    m = re.fullmatch(r"(https://[a-z0-9.-]+(?::\d{1,5})?|http://(?:127\.0\.0\.1|localhost)(?::\d{1,5})?)", url)
    if not m:
        die(f"{url!r}: the node is https://host[:port] (or http:// on this computer, for tests), with no path")
    return url


def faucet_page(url):
    if url is not None and not re.fullmatch(r"https://(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*(?:/[A-Za-z0-9._~/-]*)?", url):
        die(f"FAUCET {url!r}: the faucet's page is https://host/path, with no port, query or fragment")
    return url


def check_vendor():
    v = json.loads((SHARED / "vendor" / "VENDOR.json").read_text())
    for pkg, info in v["packages"].items():
        for name, want in info["files"].items():
            got = hashlib.sha256((SHARED / "vendor" / pkg / name).read_bytes()).hexdigest()
            if got != want:
                die(f"vendor/{pkg}/{name} does not match VENDOR.json")
    return v["packages"]


def check_imports(out):
    """Every file a script of the page imports is in the page: a pin with other shared files fails here, not in a browser."""
    names = json.loads((SHARED / "vendor" / "importmap.json").read_text())["imports"]
    for f in out.rglob("*.js"):
        for spec in re.findall(r"""(?:^|;)\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]|(?:^|;)\s*import\s*['"]([^'"]+)['"]""", f.read_text("utf-8"), re.M):
            spec = next(s for s in spec if s)
            base = next((k for k in names if spec.startswith(k)), None)
            to = out / names[base] / spec[len(base):] if base else f.parent / spec
            if (spec[0] != "." and not base) or not to.is_file():
                die(f"{f.relative_to(out).as_posix()} imports {spec}, which is not in the page")
    # a worker is a file of the page too, and an import map does not reach into it: all it loads is named by its place
    page = (out / "goose-web.js").read_text("utf-8")
    workers = re.findall(r"new Worker\(\s*new URL\(\s*['\"]\./([^'\"]+)", page)
    if len(workers) != page.count("new Worker("):
        die("goose-web.js starts a worker in a way this check cannot read")
    for name in workers:
        todo, seen = [out / name], set()
        while todo:
            f = todo.pop().resolve()
            if f in seen:
                continue
            seen.add(f)
            if not f.is_file():
                die(f"the worker {name} needs {f.name}, which is not in the page")
            if re.search(r"\bimport(?:Scripts)?\s*\(", f.read_text("utf-8")):
                die(f"the worker {name} loads something while it runs, in {f.name}, which this check cannot read")
            for spec in re.findall(r"""(?:^|;)\s*(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|;)\s*import\s*['"]([^'"]+)['"]""", f.read_text("utf-8"), re.M):
                spec = spec[0] or spec[1]
                if spec[0] != ".":
                    die(f"the worker {name} loads {spec} by a name, which a worker cannot find")
                todo.append(f.parent / spec)


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--net", choices=sorted(NETS), default="main")
    ap.add_argument("--node", help="the node the page talks to (default: the goose pool's, for main)")
    ap.add_argument("--backup", help="a second node the page can read and offer saved sends to")
    ap.add_argument("--chain-id", help="the rehearsal's CHAIN_ID, when it has its own first block time")
    ap.add_argument("--genesis-time", type=int, help="that first block time (with --chain-id)")
    ap.add_argument("--out", default=str(WEB / "dist"))
    a = ap.parse_args()
    if not CARGO.is_file():
        die("goosecoin/ is empty: git submodule update --init goosecoin")
    net, chain_id, default_node, genesis_time = NETS[a.net]
    if a.chain_id or a.genesis_time is not None:
        if a.net != "rehearsal" or not re.fullmatch(r"[0-9a-f]{64}", a.chain_id or "") or a.genesis_time is None:
            die("--chain-id (64 hex digits) and --genesis-time go together, for a rehearsal only: goosecoin-main's are pinned")
        if not 0 < a.genesis_time < 2**32:
            die("--genesis-time is a UNIX time in seconds")
        chain_id, genesis_time = a.chain_id, a.genesis_time
    node = node_origin(a.node or default_node or die(f"--node is needed for {a.net}"))
    backup = node_origin(a.backup) if a.backup is not None else None
    if backup == node:
        die("--backup must differ from --node")
    faucet = faucet_page(FAUCET) if a.net == "main" else None   # test GOOSE has no faucet
    version = re.search(r'^version\s*=\s*"([^"]+)"', CARGO.read_text(), re.M).group(1)
    count = (WEB / "RELEASE").read_text().strip()   # this page's own releases on that wallet version: 1.0.6, then 1.0.6-1, 1.0.6-2
    if not re.fullmatch(r"0|[1-9]\d{0,3}", count):
        die("RELEASE holds one whole number")
    version += "" if count == "0" else f"-{count}"
    packages = check_vendor()
    importmap = json.dumps(json.loads((SHARED / "vendor" / "importmap.json").read_text()), separators=(",", ":"))
    digest = base64.b64encode(hashlib.sha256(importmap.encode()).digest()).decode()
    # The policy is written once, in vercel.json, as the host sends it. The page's own tag is the same policy for
    # this build's nodes, without frame-ancestors (only a header can set that).
    main_node = NETS["main"][2]
    header = next(h["value"] for h in json.loads((WEB / "vercel.json").read_text())["headers"][0]["headers"] if h["key"] == "Content-Security-Policy")
    rules = {d.split()[0]: d.split()[1:] for d in header.split("; ")}
    if f"'sha256-{digest}'" not in rules.get("script-src", ()) or main_node not in rules.get("connect-src", ()):
        die(f"vercel.json's Content-Security-Policy needs script-src 'self' 'sha256-{digest}' and connect-src {main_node}")
    if node == main_node and backup and backup not in rules["connect-src"]:
        die(f"vercel.json's Content-Security-Policy needs {backup} in connect-src")
    connect = f"connect-src {node}" + (f" {backup}" if backup else "")
    csp = "; ".join(connect if d.split()[0] == "connect-src" else d
                    for d in header.split("; ") if not d.startswith("frame-ancestors"))

    final = Path(a.out).resolve()
    if any(final == p or final in p.parents for p in (ROOT, WEB, UI, Path.cwd().resolve())):
        die(f"{final} holds the source or this folder: choose another --out")
    if final.exists() and (not final.is_dir() or (any(final.iterdir()) and not (final / MARK).is_file())):
        die(f"{final} is not empty and is not an earlier build: choose another --out")
    # built beside it first, then swapped in: a build that fails half way never leaves a page that looks finished
    out = final.with_name(final.name + ".building")
    if out.exists():
        if not (out / MARK).is_file():
            die(f"{out} is in the way")
        shutil.rmtree(out)
    shutil.copytree(UI, out, ignore=shutil.ignore_patterns("dev", "vercel.json", *DESKTOP_ONLY))
    (out / MARK).write_bytes(b"built by web/build.py\n")   # bytes, here and below: the same files on Windows (no CRLF)
    for pkg, info in packages.items():
        (out / "vendor" / pkg).mkdir(parents=True, exist_ok=True)
        for name in info["files"]:
            dst = out / "vendor" / pkg / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SHARED / "vendor" / pkg / name, dst)
    for name in ("goose-web.js", "kdf-worker.js", "faucet-link.js", "web.css"):
        shutil.copyfile(WEB / "src" / name, out / name)
    todo = ["goose-web.js"]   # and the shared files it imports, with the ones they import (net.js is written below)
    while todo:
        for name in re.findall(r"(?:^|;)\s*(?:import|export)\b[^;'\"]*\bfrom '\./([\w-]+\.js)'", (out / todo.pop()).read_text("utf-8"), re.M):
            if not (SHARED / "src" / name).is_file():
                continue
            if (UI / name).exists():
                die(f"{name} is both a screen's file and a shared one")
            if not (out / name).exists():
                shutil.copyfile(SHARED / "src" / name, out / name)
                todo.append(name)
    (out / "net.js").write_bytes((
        "// Written by web/build.py: the network, node, backup node and faucet (null: none).\n"
        f"export default {json.dumps({'net': net, 'chainId': chain_id, 'node': node, 'backup': backup, 'minFee': str(MIN_FEE), 'genesisTime': genesis_time, 'version': version, 'faucet': faucet})};\n"
    ).encode())

    page = (UI / "index.html").read_text("utf-8")
    scripts = re.findall(r'<script src="([^"]+)"></script>', page)
    if "app.js" not in scripts:
        die("ui/index.html has no app.js script")
    # the scripts run in order once the page is read: goose-web.js (a module) first, so window.goose is there for app.js
    body = "\n".join(
        [f'<script type="importmap">{importmap}</script>', '<script type="module" src="goose-web.js"></script>', '<script type="module" src="faucet-link.js"></script>']
        + [f'<script defer src="{s}"></script>' for s in scripts if s not in DESKTOP_ONLY]
    )
    page = re.sub(r'(?:<script src="[^"]+"></script>\n?)+', body + "\n", page, count=1)
    head = (
        f'<meta http-equiv="Content-Security-Policy" content="{csp}">\n'
        '<meta name="referrer" content="no-referrer">\n'
    )
    page = page.replace('<meta charset="utf-8">\n', '<meta charset="utf-8">\n' + head, 1)
    page = page.replace('<link rel="stylesheet" href="app.css">', '<link rel="stylesheet" href="app.css">\n<link rel="stylesheet" href="web.css">', 1)
    if "web.css" not in page or "Content-Security-Policy" not in page:
        die("ui/index.html is not in the shape this script knows")
    (out / "index.html").write_bytes(page.encode())
    check_imports(out)
    # every file of the page and its SHA-256, as sha256sum writes them: `sha256sum -c SHA256SUMS` in the folder checks a copy
    names = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file() and p.name != MARK)
    (out / "SHA256SUMS").write_bytes("".join(f"{hashlib.sha256((out / n).read_bytes()).hexdigest()}  {n}\n" for n in names).encode())
    if final.exists():
        shutil.rmtree(final)
    out.rename(final)
    print(f"built {net} web wallet {version} for {node} in {final}")


if __name__ == "__main__":
    main()
