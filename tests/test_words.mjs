// Every whole sentence with which the page refuses something (written in fail('...'), in a constant below, or passed through
// from wallet-core), and the words of the faucet link, has words in every language pack of the pinned goosecoin. A
// sentence still waiting for its words stands in WAITING and shows in English; the list is empty again before the pin moves
// to a new wallet version (goosecoin's own test holds the screens and the wallet program to the same rule).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const WAITING = [
  'this device did not give the browser the 64 MiB of memory the key file needs: close other tabs and apps, then try again',
  'making or opening the key file took too long, so it was stopped and nothing was changed: keep this page on the screen, close other tabs and apps, then try again',
  'an earlier send has not shown up at the pool in use yet: wait until it does, then send this one (this can take 10 minutes, or longer while a pool does not answer)',
];
const HERE = dirname(fileURLToPath(import.meta.url)), LANG = join(HERE, '..', 'goosecoin', 'node', 'crates', 'goose-wallet-app', 'ui', 'lang');
let ok = 0, bad = 0;
const check = (cond, what) => { if (cond) ok++; else { bad++; console.error('FAIL', what); } };
const page = readFileSync(join(HERE, '..', 'src', 'goose-web.js'), 'utf8');
const REFUSALS = [...page.matchAll(/fail\((['"])((?:(?!\1)[^`$\\])+)\1[,)]/g)].map((m) => m[2]);
REFUSALS.push('a passphrase needs at least 10 characters: a short one can be guessed quickly if the 24 words are found');
for (const name of ['OWN_ADDRESS', 'WHY', 'DESKTOP', 'NO_MEMORY', 'TOO_LONG']) {
  const said = [...(page.match(new RegExp(`^const ${name} = [^;]+;`, 'm')) || [''])[0].matchAll(/(['"])((?:(?!\1).)+)\1/g)].map((m) => m[2]);
  check(said.length > 0, `the sentences in ${name}`);
  REFUSALS.push(...said);
}
const link = [...readFileSync(join(HERE, '..', 'src', 'faucet-link.js'), 'utf8').matchAll(/^const (?:LABEL|NOTE) = '([^']+)';$/gm)].map((m) => m[1]);
check(link.length === 2, 'the words of the faucet link');
REFUSALS.push(...link);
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
  for (const s of ['Earned today', 'MINING · RANDOMX', 'MINERS ONLINE', 'BLOCKS TODAY', 'LUCK, 24 H',
    'PAID TODAY', 'No active workers are listed for the last 3 days.']) {
    check(w.GOOSE_I18N.word(s) != null, `${code}: no words for: ${s}`);
  }
  check(w.GOOSE_I18N.t('MH/s') === 'MH/s', `${code}: keep the hash rate unit`);
  for (const s of new Set(REFUSALS)) check(WAITING.includes(s) || w.GOOSE_I18N.word(s) != null, `${code}: no words for: ${s}`);
}
console.log(`web wallet words: ${ok} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
