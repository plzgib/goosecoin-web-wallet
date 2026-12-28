// The Faucet tab's link to the faucet's own site (src/faucet-link.js), on the wallet's own screens as the page has them, in
// goosecoin's tiny page (web/tests/dom.mjs) with a made-up wallet: its place, its exact shape with nothing of the wallet in
// it, and nothing at all while the build has no address. Nothing leaves this process.
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { runInContext } from 'node:vm';
import { El, page } from '../goosecoin/web/tests/dom.mjs';

El.prototype.getContext = () => null;   // Pool asks for a canvas, but the tiny page draws no frames
Object.defineProperty(El.prototype, 'parentNode', { get() { return this.parentElement; } });   // the dials in Settings

const SITE = 'https://faucet.example/goose', ADDRESS = 'goose1' + 'q'.repeat(58);
const NOTE = 'Opens another site that is not part of this wallet.';
let ok = 0, bad = 0;
const check = (cond, what) => { if (cond) ok++; else { bad++; console.error('FAIL', what); } };

// the link gets its net.js from the build: here the address is what follows "?" in this test's import of it, or null
const module = (code) => 'data:text/javascript,' + encodeURIComponent(code);
register(module(`export const resolve = (s, c, next) => (s === './net.js' && c.parentURL.includes('faucet-link.js?')
  ? { url: 'data:text/javascript,' + encodeURIComponent('export default ' + JSON.stringify({ net: 'goosecoin-main', chainId: 'ab', node: 'https://node.example',
    faucet: JSON.parse(decodeURIComponent(c.parentURL.split(/[?#]/)[1])) })), shortCircuit: true } : next(s, c));`));

const index = readFileSync(new URL('./.page/index.html', import.meta.url), 'utf8');
const SCRIPTS = [...index.matchAll(/<script defer src="([^"]+)"/g)].map((m) => m[1]);
const ANSWERS = {
  'settings.get': { language: 'en', schedule: [] }, 'wallet.activity': { items: [] },
  'wallet.balance': { balance_base: '0', balance_goose: '0', spendable_goose: '0', held_goose: '0', dripping_goose: '0', nonce: '0', height: 1, source: '' },
};
async function screens(faucet, wallet) {
  const watchers = [], info = { edition: 'mini', version: '0.0.0', net: 'goosecoin-main', wallet, protected: true, address: ADDRESS, links: {} };
  class MutationObserver {
    constructor(fn) { this.fn = fn; }
    observe(node, options) { watchers.push({ fn: this.fn, node, options }); }
    disconnect() {}
  }
  const goose = { on() {}, call: async (name) => { const v = name === 'app.info' ? info : ANSWERS[name]; if (v) return v; throw Object.assign(new Error('not here'), { code: 'web' }); } };
  const p = page('', { goose, MutationObserver, performance });
  Object.assign(globalThis, { document: p.document, MutationObserver });
  await import(`./.page/faucet-link.js?${encodeURIComponent(JSON.stringify(faucet ?? null))}#${wallet}`);
  if (faucet) check(watchers.some(({ node, options }) => node === p.document.getElementById('root')
    && options?.childList === true && options.subtree === true), `${wallet}: the faucet observes child changes throughout #root`);
  for (const f of SCRIPTS) p.run(f);
  // The module shares the page's global scope in a browser. Here art.js runs in the tiny page's own context.
  globalThis.ART = runInContext('ART', p.window);
  const drawn = async () => { await p.settle(); watchers.forEach(({ fn }) => fn([])); };
  await drawn();
  return { ...p, drawn, links: () => p.document.querySelectorAll(`a[href="${SITE}"]`) };
}

const p = await screens(SITE, 'open');
const doc = p.document;
check(doc.querySelector('.acts-hm') && !doc.querySelector('.w-faucet') && !doc.querySelector('#stage').innerHTML.includes(NOTE),
  'no old button or line on Wallet');
for (const id of ['tabbar', 'rail']) {
  const bar = doc.getElementById(id), tabs = bar.children;
  const pool = tabs.indexOf(bar.querySelector('[data-tab="pool"]')), a = tabs[pool + 1];
  const note = a.getAttribute('aria-describedby');
  check(pool >= 0 && a.tagName === 'A' && tabs[pool + 2]?.dataset.tab === 'leaderboard', `${id}: between Pool and Leaderboard`);
  check(isDeepStrictEqual(a.attrs, { class: 'nav', href: SITE, target: '_blank', rel: 'noopener noreferrer',
    referrerpolicy: 'no-referrer', title: NOTE, 'aria-describedby': note }), `${id}: only the plain link`);
  check(a.querySelector('span:not([hidden])')?.textContent === 'Faucet' && a.querySelector('svg[aria-hidden="true"]')?.querySelectorAll('path').length === 4,
    `${id}: label, egg in its nest and outward arrow`);
  check(note && doc.querySelectorAll('#' + note).length === 1 && a.querySelector('#' + note + '[hidden]')?.textContent === NOTE,
    `${id}: its own description`);
  const before = p.links();
  await p.drawn();
  const after = p.links();
  check(before.length === 2 && after.length === 2 && before.every((link, i) => link === after[i]), `${id}: the observer leaves its own links alone`);
  bar.innerHTML = bar.innerHTML.replace(a.outerHTML, '');
  await p.drawn();
  check(p.links().length === 2 && bar.querySelectorAll(`a[href="${SITE}"]`).length === 1, `${id}: back once after a redraw`);
}
for (const tab of ['pool', 'leaderboard', 'explorer', 'settings', 'wallet']) {
  p.go(tab); await p.drawn();
  check(doc.body.dataset.tab === tab && p.links().length === 2 && p.links().every(a => !a.matches('[data-tab],.on,[aria-current]')),
    `${tab}: neither link is selected`);
}

const locked = await screens(SITE, 'locked');
check(locked.document.querySelector('#u-pw') && locked.links().length === 0, 'not on the unlock screen');
const setup = await screens(SITE, 'new');
check(setup.document.querySelector('[data-act="g-new"]') && setup.links().length === 0, 'not on the setup screen');

const none = await screens(null, 'open');
check(none.document.querySelector('.acts-hm') && !/faucet/i.test(none.document.body.innerHTML)
  && !none.document.body.innerHTML.includes(NOTE), 'no address: no tab or words');

console.log(`web wallet faucet link: ${ok} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
