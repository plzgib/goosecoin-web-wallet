# The goosecoin web wallet

The goosecoin wallet as a web page: the desktop wallet's own screens with a browser `window.goose` in place of the app's
backend. Keys are made, kept and used only in the browser; only the sealed key file is stored, and nothing secret is ever
sent anywhere.

```
git clone https://github.com/plzgib/goosecoin-web-wallet && cd goosecoin-web-wallet
git submodule update --init goosecoin
python3 build.py            the page in dist/, ready for a static host (Python 3 only: no npm, no network)
sh tests/run.sh             the tests (Node 20 or newer)
```

## What is here, and what is goosecoin's

`goosecoin/` is the coin's own repository (<https://github.com/plzgib/goosecoin>) at one fixed commit, a git submodule. It is
used as it is and never copied. Its own submodules are not needed here.

| From `goosecoin/` | What |
|---|---|
| `node/crates/goose-wallet-app/ui` | the desktop wallet's screens and the ten languages |
| `node/crates/goose-wallet-app/UI-CONTRACT.md` | the commands the screens ask for |
| `web/src` | the key code, the block reader and the node's reader, tested there against the desktop wallet and the chain's vectors (the build takes the files that `src/goose-web.js` needs) |
| `web/vendor` | the outside JavaScript, unchanged, with the SHA-256 of every file |

| Here | What |
|---|---|
| `src/goose-web.js` | the browser `window.goose`: the wallet commands of UI-CONTRACT.md |
| `src/kdf-worker.js` | Argon2id for the key file, off the page's thread |
| `src/faucet-link.js` | adds the Faucet tab linking to the faucet's own site. When `FAUCET` in `build.py` is `None`, the script stays in the page and draws nothing. |
| `src/web.css` | hides what only the desktop does (mining, science, its own node, updates, reports, quit) |
| `build.py` | builds the page |
| `vercel.json` | the headers the host sends with every file |
| `check_live.py` | checks what a page's host sends this computer against a build |
| `RELEASE` | this page's own release count on the pinned wallet version (0: none yet) |
| `tests/` | sends, locks, tabs and Activity against a made-up node; the faucet link; the words; the build; the check of a live page; the page in Chromium |

A change to the screens, a language or the key code is made in goosecoin. A new sentence in `src/goose-web.js` or `src/faucet-link.js` needs its words
in goosecoin's language packs: until they are there it stands in `WAITING` in `tests/test_words.mjs` and shows in English.

## The page

`dist/` is the desktop's `ui/` (without `dev/` and the desktop's faucet game) plus the shared browser code, this repository's `src/`, `net.js` (the network,
its CHAIN_ID and the node, written by the build) and an `index.html` with a Content-Security-Policy: scripts and workers only
from the page's own site (and the hash of its import map), connections only to the one node, no frames, forms or base changes.
The policy is written once, in `vercel.json`, for the host to send as a header; the build puts the same policy in the page (for
`--node`, with that node), without `frame-ancestors 'none'`, which a page cannot set for itself. The build stops when the
policy does not fit, a vendored file is not the listed one, or a script imports a file that is not in the page. `SHA256SUMS`
lists every file.

Two builds of one commit are file for file the same, so anyone can compare a page on the internet with this code. Check out the
version the page shows (Settings; `1.0.6-1` is the tag `web-wallet-1.0.6-1`), then:

```
git submodule update --init goosecoin && python3 build.py && python3 check_live.py https://the.page.example/
```

A page that shows a version without a count, like `1.0.6`, was built in goosecoin, before this repository had releases. Compare
it there:

```
git clone --branch goosecoin-wallet-1.0.6 https://github.com/plzgib/goosecoin && cd goosecoin
python3 web/build.py && python3 web/check_live.py https://the.page.example/
```

(This repository asks the host for one header more, `Cross-Origin-Opener-Policy`, so its own check would miss that one there.)

The check fetches every file in `dist/SHA256SUMS` and fails if one is not the built file, is sent on from another address, has
the wrong content type, or does not come with each header of `vercel.json`, once. That shows what the host sent to this computer
just now. It does not show what the host sends to other people or at another time, and it does not look for files or headers
beyond those two lists.

What the page keeps, in this browser's localStorage only: the sealed key file (the same file as the desktop's), the
address book, and the wallet's own sends (signed bytes and status). The key is opened into memory on unlock and dropped
on lock (in every tab of the wallet at once), after 15 minutes without use (always on; a device that slept through them
locks at the first touch, and setting the clock back does not hold the lock off), when the page is left or the tab
closes, and when another tab changes the key file. A password of at least 10 characters is required: there is no wallet
without one on the web.

It talks to one node (the goose pool's, as the desktop's light mode does) and checks its CHAIN_ID before trusting an
answer: `/api/status`, `/api/account`, `/api/tx`, `/api/block`, `/api/history`, `/api/stats`, and the goose pool's own read-only
pages `/pool/stats`, `/pool/team` and `/pool/science`. The fee is the rules' MIN_FEE, pinned by the build, never a
node's word, and whether the balance the node reports is enough for a send is worked out in the page. A send is
written down before it goes out and is offered again every minute until the node shows it. The page does not read the
node's yes or no to a send (a node from before 1.0.6 gives no CORS on its answer to `POST /api/tx`). It asks `GET
/api/tx` where the send is instead, and so:

- a new send goes out only behind sends the node shows at that moment (never behind one it may have refused or lost);
- a send that a node which is up to date has not shown for ten minutes (since it was made, or since it was last shown)
  is marked refused (`not_taken`) and its bytes dropped, also when the account has passed its number. It is always
  offered in the minute before: after a closed page the first look offers it, and only a later one can refuse it. It is
  still looked for in a block, at every look for 120 blocks and then every half hour for as long as the list holds it;
- "You can spend" and the quote take off this wallet's own sends that the balance has not paid for yet;
- a send whose number the account has passed is not called refused at once for that: it may be the send that used the
  number. It is (`nonce_used_elsewhere`) when another send of this wallet with that number is in a block;
- the next send takes the lowest number that no open send of this wallet holds (open: on its way, or in a block less
  than 2,880 blocks down), so the number of a refused send is the first to be used again, and of two sends with one
  number only one can land. A new send to the same address with another number than a refused one could land beside
  it, so the person is asked first, also when that one is back, until a send to that address past that number was made;
- a node that has not reached a send's block does not take the send out of it, and a block above the node's own tip is
  not believed;
- a send in a block is looked at until it is seen 2,880 blocks down, also when the wallet was away longer than that.

A send whose number was used by a send made elsewhere with the same key (another browser, the desktop wallet) is refused
like any other the node does not show; the send that used the number has a line of its own (Activity, below).

Sends and their list are changed under one Web Lock shared by every tab of the wallet, so two tabs never sign the same
number and never write over each other's list. A browser without Web Locks sends nothing and leaves the list as it is;
everything else works there. A public node from 1.0.6 on lets a page read its answer to `POST /api/tx`: reading it would
show a refusal at once.

The Explorer shows a block only when its id is the hash of its own header, its body is the one the header's body
root names (a check the desktop's light mode does not make), its content is in range (as the desktop's `decode_block`)
and it is the block asked for. That ties what it shows to the block id the node gives; it does not prove the block is
on the real chain (no proof of work, parent or signature is checked, as in the desktop's light mode), so the Explorer,
like the balance, is what the goose pool's node says. From the pool's pages only numbers, addresses that read and
short cleaned team and worker names reach the screens, cut down as the desktop wallet does (goosecoin's `web/src/reads.js`, ported from
`backend.rs`). Two small differences come from the browser's JSON reader: a whole number written as `5.0` reads 5
(the desktop reads 0), and a number too big for a double reads as missing (the desktop refuses the whole page).

A public node from 1.0.6 on sends CORS headers on all its answers under `/api/` and `/pool/`, its refusals too. With an
older node the browser hides a refusal (too busy, or a node with no pool pages), and the web wallet says "did not
answer" where the desktop names it. One is told apart: a node that answers for its status, but twice hides its answer for an
address's `/api/history` in the Explorer, is one from before 1.0.6, and the page says so.

Signed messages (Settings) are made and checked in the page, in the desktop's format (`goosecoin/node/docs/SIGNED-MESSAGES.md`):
the same proof, byte for byte, from the same key and random bytes. Nothing is sent anywhere.

Activity joins the newest 30 blocks that hold a send from or to the wallet's address with this wallet's own sends as
this browser keeps them. A send in one of those blocks has the block's line and time, whatever this browser's list says
of it, so every device shows it the same. The node names those blocks (`GET /api/history`, nodes from 1.0.6; with an
older node Activity is the browser's own sends) and the page reads and checks each as the Explorer does. A node can
leave one out, and a node that lies can make up a whole block with sends in it: Activity trusts the node as the balance
does. What was in the chain already when the wallet first read that list is marked `old`: the screens show it, and never
announce it as new, however late it is read. Sends of another wallet that used this browser before are not shown.
Payouts of the goose pool and the science vault are part of a block, not sends: the balance counts them, and Activity
has no line for them. **Earned today** counts pool and vault payments observed between confirmed account snapshots while this
wallet is open. The first reading after opening or after local midnight starts the count. The page has no record
of earlier payments, and a payout that starts and finishes between readings can be missed.

Known issue, display only: after a chain fork, **Earned today** can be off by about 1 GOOSE, usually low, until the next day.
It affects the display only, not the balance or sends.

- The wallet is opened late, one block after a fork: it shows +0.00, +0.05, +0.10 where +0.05, +0.10, +0.15 is right.
- A final pool payment lands on a fork: it shows +0.04 where +0.10 is right.
- A holding is replaced on a proven fork after 0.05 was paid: it shows +0.00 where 0.0993 was earned.
- When the block lookup fails, the old branch's 0.02 can stay in the total.

With an address in `FAUCET`, the Faucet tab sits between Pool and Leaderboard on the bottom bar and the side rail.
It opens the faucet's own site in a new browser tab. Everyone gets the same plain link (https, no query).
It sends no wallet details or referrer. The wallet page itself never connects to the faucet.

Not on the web yet: mining, science, updates and bug reports stay in the desktop wallet; the Pool tab shows the pool,
not this computer.

## Publishing (the maintainer's yes, each time)

- **Only from a release tag of this repository**, `web-wallet-<wallet version>-<count>`, made by the maintainer. `RELEASE` holds
  the same count. The tag's commit is on `main`, or on a `fix/` branch for one wallet version.
- **The pin is a wallet release:** `goosecoin/` stands at the commit of the tag `goosecoin-wallet-<version>`, and that release is
  in goosecoin's signed release log and not withdrawn. Between releases `main` may stand at another commit of goosecoin's `main`;
  it is never published like that. The release workflow checks all of it before it makes a draft release.
- The host builds from that tag, never from a branch, and is not linked to this repository: a merge changes no page.
- Give the page an origin of its own (its own host name). localStorage, and so the sealed key file, is shared by every page of
  an origin: other pages on the same site could read the sealed file and try passwords offline.
- The host must send the headers of `vercel.json`: a page cannot forbid framing itself (the page also refuses to run in a
  frame).
- Browsers may clear a site's storage (Safari after some weeks without a visit). The page asks to keep it, but the 24 words and
  a key file copy are the way back: the screens already ask for both.
- After publishing: the check above, from another computer.

## Moving to another goosecoin

```
git -C goosecoin fetch --tags && git -C goosecoin checkout goosecoin-wallet-X && git add goosecoin && sh tests/run.sh
```

In a pull request of its own, with `RELEASE` back to 0 and, when the pin is a new wallet version, `WAITING` empty.

To test a build in a browser (never against goosecoin-main), after `sh tests/run.sh`, with Playwright's Chromium and a
`goosenode` built from goosecoin:

```
T=$(( $(date +%s) - 3600 ))
CID=$(goosenode --net goosecoin-main-rehearsal --genesis-time $T --data /tmp/n --chain-id)
python3 build.py --net rehearsal --chain-id $CID --genesis-time $T --node http://127.0.0.1:18475 --out /tmp/w
python3 -m http.server 18081 --bind 127.0.0.1 -d /tmp/w &
node tests/browser.mjs http://127.0.0.1:18081/ http://127.0.0.1:18475 goosenode --net goosecoin-main-rehearsal \
  --genesis-time $T --data /tmp/n --listen 127.0.0.1:18475 --public --alone --mine {MINE} --threads 3 \
  --pool-name 127.0.0.1 --pool-operator {MINE}
```
