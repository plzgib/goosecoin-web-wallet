#!/usr/bin/env python3
"""build.py: checks the faucet address and leaves desktop faucet scripts out of the page. Checks the backup node and the
page's policy. Python 3 only:
python3 tests/test_build.py"""
import contextlib
import io
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import build

UI, SITE = build.UI, "https://faucet.example/goose"


def main():
    tmp = Path(tempfile.mkdtemp())
    passed = 0

    def check(cond, what):
        nonlocal passed
        if not cond:
            sys.exit(f"FAILED: {what}")
        passed += 1

    def page(faucet, *args):
        """The page's index.html, its net.js as values, and its files' names, built with that address."""
        build.FAUCET, sys.argv = faucet, ["build.py", "--out", str(tmp / "page"), *args]
        with contextlib.redirect_stdout(io.StringIO()):
            build.main()
        net = (tmp / "page" / "net.js").read_text("utf-8").split("export default ")[1].rstrip(";\n")
        return (tmp / "page" / "index.html").read_text("utf-8"), json.loads(net), {p.name for p in (tmp / "page").rglob("*")}

    def policy(index):
        csp = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', index).group(1)
        return dict(d.split(maxsplit=1) for d in csp.split("; "))

    def stopped(faucet, *args):
        try:
            page(faucet, *args)
        except SystemExit as e:
            return str(e)
        return ""

    build.faucet_page(build.FAUCET)   # the address this repository holds now
    bare, linked = page(None), page(SITE)
    version = re.search(r'^version\s*=\s*"([^"]+)"', build.CARGO.read_text(), re.M).group(1)
    release = (build.WEB / "RELEASE").read_text().strip()
    check(bare[1]["version"] == (version if release == "0" else f"{version}-{release}"), "net.js version follows the pinned wallet and RELEASE")
    check(bare[1]["faucet"] is None, "no address: null in the page")
    check(linked[1]["faucet"] == SITE, "the address reaches the page")
    check(linked[0] == bare[0] and "faucet.example" not in linked[0], "index.html and its policy are the same with an address")
    live = build.NETS["main"][2]
    check(bare[1]["backup"] is None and policy(bare[0])["connect-src"] == live, "no backup: null and only the node in connect-src")
    node, backup = "http://127.0.0.1:18475", "http://127.0.0.1:18476"
    local = ("--net", "rehearsal", "--node", node)
    rehearsal = page(SITE, *local)
    check(rehearsal[1]["faucet"] is None, "a rehearsal has no faucet")
    dual = page(SITE, *local, "--backup", backup)
    check((dual[1]["node"], dual[1]["backup"]) == (node, backup), "both rehearsal nodes reach net.js")
    one, two = policy(rehearsal[0]), policy(dual[0])
    check(one.pop("connect-src") == node and two.pop("connect-src") == f"{node} {backup}", "connect-src lists only the rehearsal nodes")
    check(one == two, "the rest of the rehearsal policy is the same")

    for bad in ("https://backup.example/path", "http://backup.example"):
        check("with no path" in stopped(SITE, *local, "--backup", bad), f"the build stops for backup {bad!r}")
    check("--backup must differ" in stopped(SITE, *local, "--backup", node), "the build stops for the same node twice")
    spare = "https://backup.example"
    denied = stopped(SITE, "--backup", spare)
    check(all(s in denied for s in ("vercel.json", "connect-src", spare)), "the build names the backup missing from the live header")

    web = tmp / "web"
    shutil.copytree(build.WEB / "src", web / "src")
    shutil.copyfile(build.WEB / "RELEASE", web / "RELEASE")
    vercel = (build.WEB / "vercel.json").read_text()
    (web / "vercel.json").write_text(vercel.replace(f"connect-src {live};", f"connect-src {live} {spare} https://other.example;"))
    with patch.object(build, "WEB", web):
        listed = page(SITE, "--backup", spare)
    check(listed[1]["backup"] == spare and policy(listed[0])["connect-src"] == f"{live} {spare}", "a backup listed by the live header reaches the page")

    for bad in ("http://faucet.example/", "HTTPS://faucet.example/", "//faucet.example/", "javascript:alert(1)", "https://localhost/", "https://faucet.example:8443/",
                "https://me@faucet.example/", "https://faucet.example/?a=goose1", "https://faucet.example/#goose1", 'https://faucet.example/"x', "https://faucet.example/\n", ""):
        check("FAUCET" in stopped(bad), f"the build stops for {bad!r}")

    # the screens without the desktop's faucet game, and with it, as a later pin has them: one page
    without, game = tmp / "without", tmp / "with"
    shutil.copytree(UI, without, ignore=shutil.ignore_patterns(*build.DESKTOP_ONLY))
    tags = "".join(f'<script src="{n}"></script>\n' for n in build.DESKTOP_ONLY)
    index = (without / "index.html").read_text("utf-8")
    for n in build.DESKTOP_ONLY:
        index = index.replace(f'<script src="{n}"></script>\n', "")
    (without / "index.html").write_bytes(index.encode())
    shutil.copytree(without, game)
    for n in build.DESKTOP_ONLY:
        (game / n).write_text("'use strict';\n")
    (game / "index.html").write_bytes(index.replace('<script src="app.js">', tags + '<script src="app.js">').encode())
    build.UI = without
    a = page(None)
    build.UI = game
    b = page(None)
    check(a == b and "app.js" in b[2] and not b[2] & set(build.DESKTOP_ONLY), "the faucet game's scripts are not in the page")
    shutil.rmtree(tmp)
    print(f"web wallet build: {passed} checks passed, 0 failed")


if __name__ == "__main__":
    main()
