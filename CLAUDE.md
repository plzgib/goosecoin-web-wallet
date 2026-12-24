# The goosecoin web wallet: notes for agents and contributors

- **Public repository: write as if strangers read it.** Never commit keys, tokens, webhook links, hosting deployment hostnames or
  ids, private working paths or chat links, or e-mail addresses. No session links or model names in commits. An unfixed security
  problem is never described here, in an issue, a branch name or a commit. `goosecoin/tools/repo_policy.py` checks what it can.
- **`goosecoin/` is a pinned submodule.** Never edit it here and never copy a file out of it. Screens, languages, key code and
  vendored files change in plzgib/goosecoin.
- **Nothing here goes live by itself.** Publishing, tags and releases are the maintainer's, as README "Publishing" says. Ask first
  for those, for CI workflows, for the pin, and for anything touching keys or how a send is made.
- **Flow:** `type/words` branch, one small pull request on `main`, a second-model review, squash merge. `sh tests/run.sh` first.
- The wallet never censors: it never blocks an address or a send.
