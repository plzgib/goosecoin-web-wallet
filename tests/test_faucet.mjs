// The Wallet tab's link to the faucet's own site (src/faucet-link.js), on the wallet's own screens as the page has them, in
// goosecoin's tiny page (web/tests/dom.mjs) with a made-up wallet: its place, its exact shape with nothing of the wallet in
// it, and nothing at all while the build has no address. Nothing leaves this process.
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { page } from '../goosecoin/web/tests/dom.mjs';

const SITE = 'https://faucet.example/goose', ADDRESS = 'goose1' + 'q'.repeat(58);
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
  class MutationObserver { constructor(fn) { this.fn = fn; } observe() { watchers.push(this.fn); } disconnect() {} }
  const goose = { on() {}, call: async (name) => { const v = name === 'app.info' ? info : ANSWERS[name]; if (v) return v; throw Object.assign(new Error('not here'), { code: 'web' }); } };
  const p = page('', { goose, MutationObserver });
  Object.assign(globalThis, { document: p.document, MutationObserver });
  await import(`./.page/faucet-link.js?${encodeURIComponent(JSON.stringify(faucet ?? null))}#${wallet}`);
  for (const f of SCRIPTS) p.run(f);
  const drawn = async () => { await p.settle(); watchers.forEach((fn) => fn([])); };
  await drawn();
  return { ...p, drawn, links: () => p.document.querySelectorAll('.w-faucet') };
}

const p = await screens(SITE, 'open');
check(p.links().length === 1 && p.links()[0].outerHTML === `<p class="w-faucet"><a class="btn sm" href="${SITE}" target="_blank" rel="noopener noreferrer" `
  + 'referrerpolicy="no-referrer" aria-describedby="w-faucet-note">Faucet</a><span id="w-faucet-note">Opens another site that is not part of this wallet.</span></p>',
`the link is the build's address and nothing more: ${p.links().map((x) => x.outerHTML)}`);
const near = p.links()[0]?.parentElement.children ?? [];
check(near[near.indexOf(p.links()[0]) - 1]?.querySelector('[data-act="receive"]'), 'it stands right under Receive');
await p.drawn();
check(p.links().length === 1, 'once, however often the screen changes');
p.go('explorer'); await p.drawn();
check(p.document.body.dataset.tab === 'explorer' && p.links().length === 0, 'not on another tab');
p.go('wallet'); await p.drawn();
check(p.links().length === 1, 'there again when the Wallet tab opens again');

const locked = await screens(SITE, 'locked');
check(locked.document.querySelector('#u-pw') && locked.links().length === 0, 'not on the unlock screen');

const none = await screens(null, 'open');
check(none.document.querySelector('.acts-hm') && none.links().length === 0 && !/faucet/i.test(none.document.body.innerHTML), 'no address: no button and no line');

console.log(`web wallet faucet link: ${ok} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
