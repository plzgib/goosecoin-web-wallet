// Every whole sentence with which the page refuses something has words in every language pack of the pinned goosecoin. A
// sentence still waiting for its words stands in WAITING and shows in English; the list is empty again before the pin moves
// to a new wallet version (goosecoin's own test holds the screens and the wallet program to the same rule).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const WAITING = [];
const HERE = dirname(fileURLToPath(import.meta.url)), LANG = join(HERE, '..', 'goosecoin', 'node', 'crates', 'goose-wallet-app', 'ui', 'lang');
let ok = 0, bad = 0;
const check = (cond, what) => { if (cond) ok++; else { bad++; console.error('FAIL', what); } };
const REFUSALS = [...readFileSync(join(HERE, '..', 'src', 'goose-web.js'), 'utf8').matchAll(/fail\((['"])((?:(?!\1)[^`$\\])+)\1[,)]/g)].map((m) => m[2]);
const packs = readFileSync(join(LANG, 'index.js'), 'utf8').match(/(?<=GOOSE_I18N\.have\(')[^']+/g);
check(REFUSALS.length > 30, 'the sentences of the page');
check(packs.length >= 10, 'the list of packs');
for (const s of WAITING) check(REFUSALS.includes(s), `still in WAITING, no longer in the page: ${s}`);
for (const code of packs) {
  // a page with nothing on it: the engine only needs somewhere to hang its watcher
  const el = { classList: { add() {}, remove() {} }, nodeType: 1, closest: () => null, matches: () => false, getAttribute: () => null };
  const w = { document: { currentScript: null, documentElement: el, body: el, createTreeWalker: () => ({ nextNode: () => null }) }, setTimeout: () => 0, MutationObserver: class { observe() {} }, NodeFilter: {} };
  w.window = w; vm.createContext(w);
  for (const f of ['i18n.js', code + '.js']) vm.runInContext(readFileSync(join(LANG, f), 'utf8'), w);
  w.GOOSE_I18N.use(code);
  for (const s of new Set(REFUSALS)) check(WAITING.includes(s) || w.GOOSE_I18N.word(s) != null, `${code}: no words for: ${s}`);
}
console.log(`web wallet words: ${ok} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
