#!/usr/bin/env python3
"""build.py: the faucet's address is https and nothing but a page, or the build stops; the page's policy is the same with and
without it; and the desktop wallet's faucet scripts stay out of the page, whether the pin has them or not. Python 3 only:
python3 tests/test_build.py"""
import contextlib
import io
import json
import shutil
import sys
import tempfile
from pathlib import Path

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

    build.faucet_page(build.FAUCET)   # the address this repository holds now
    bare, linked = page(None), page(SITE)
    check(bare[1]["faucet"] is None, "no address: null in the page")
    check(linked[1]["faucet"] == SITE, "the address reaches the page")
    check(linked[0] == bare[0] and "faucet.example" not in linked[0], "index.html and its policy are the same with an address")
    rehearsal = page(SITE, "--net", "rehearsal", "--node", "http://127.0.0.1:18475")
    check(rehearsal[1]["faucet"] is None, "a rehearsal has no faucet")

    for bad in ("http://faucet.example/", "HTTPS://faucet.example/", "//faucet.example/", "javascript:alert(1)", "https://localhost/", "https://faucet.example:8443/",
                "https://me@faucet.example/", "https://faucet.example/?a=goose1", "https://faucet.example/#goose1", 'https://faucet.example/"x', "https://faucet.example/\n", ""):
        try:
            page(bad)
            stopped = ""
        except SystemExit as e:
            stopped = str(e)
        check("FAUCET" in stopped, f"the build stops for {bad!r}")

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
