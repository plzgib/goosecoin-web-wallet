// The web wallet's sends, locks and Activity against a node that can be wrong, in plain Node: the real goose-web.js with
// stand-ins for the browser, the FakeNode behind fetch, and a clock the test moves. (The screens have their tests in goosecoin.)
// Each tab is its own copy of the page; all of them share the storage, the Web Locks and the node.
//
//   sh tests/run.sh          or, against another built page:  node tests/test_safer_sends.mjs PAGE
import { AsyncLocalStorage } from 'node:async_hooks';
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as W from './.page/wallet-core.js';
import { FakeNode } from './fake-node.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..', 'goosecoin');
const SRC = process.argv[2] || join(HERE, '.page');
const NET = 'goosecoin-3-test', CHAIN = '11'.repeat(32), PW = 'correct horse battery', COIN = 100000000n, MIN = 60000;
const PRIMARY = 'https://node.example', BACKUP = 'https://backup.example';
const KEY = (k) => `goose-web/${NET}/${k}`;

let ok = 0, bad = 0;
const check = (cond, what) => { if (cond) ok++; else { bad++; console.error('FAIL', what); } };

// ------------------------------------------------------------------ the browser, as far as goose-web.js uses it
const real = { setTimeout, now: Date.now };
let now = 1800000000000;
Date.now = () => now;
globalThis.setTimeout = (fn, ms, ...a) => real.setTimeout(fn, 0, ...a);   // the page's waits pass at once
const settle = () => new Promise((r) => real.setTimeout(r, 25));   // lets everything already started finish

const here = new AsyncLocalStorage();   // which tab the running code belongs to
let tabs = [], data = new Map(), tails = new Map();
let node, route = () => node;   // which node answers a request
let dropped = () => false;      // requests that never arrive
let outage = () => 0;           // 0 answers normally, -1 is silent, otherwise an HTTP status
let argon = 0, noMemory = false, whileArgon = () => {};   // whileArgon: something that happens while a key file opens

const fire = (t, ev, e = {}) => here.run(t, () => (t.on[ev] || []).forEach((fn) => fn(e)));
globalThis.document = { documentElement: { classList: { add() {} } } };
Object.defineProperty(globalThis, 'window', { get: () => here.getStore().window });
globalThis.addEventListener = (ev, fn) => { const t = here.getStore(); (t.on[ev] = t.on[ev] || []).push(fn); };
globalThis.setInterval = (fn, ms) => { here.getStore().timers[ms] = fn; return 0; };
globalThis.localStorage = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => { data.set(k, String(v)); for (const t of tabs) if (t !== here.getStore()) fire(t, 'storage', { key: k }); },
};
const locks = { request: (name, fn) => { const p = (tails.get(name) || Promise.resolve()).then(() => fn({})); tails.set(name, p.catch(() => {})); return p; } };
Object.defineProperty(globalThis, 'navigator', { value: { locks } });
// Argon2id's stand-in: quick, the same key for the same question, and it counts how often it is asked
globalThis.Worker = class {
  postMessage(d) {
    argon++; whileArgon();
    const key = W.taggedHash(NET, 'test-kdf', W.concat(d.pw, d.salt, Uint8Array.of(d.t, d.p), new TextEncoder().encode(String(d.m))));
    queueMicrotask(() => this.onmessage({ data: noMemory ? {} : { key } }));
  }
  terminate() {}
};
globalThis.fetch = async (url, o = {}) => {
  url = String(url);
  const status = outage(url, o);
  if (status === -1 || dropped(url, o)) throw new TypeError('fetch failed');
  if (status) return new Response(null, { status });
  const v = route(url, o).answer(url, o.body);
  return new Response(o.mode === 'no-cors' ? '' : JSON.stringify(v || { error: 'not_found' }), { status: v ? 200 : 404 });
};

const stage = mkdtempSync(join(tmpdir(), 'goose-web-sends-'));
const modules = ['goose-web.js', 'node.js', 'wallet-core.js', 'core.js', 'message.js', 'reads.js'];
const net = { net: NET, chainId: CHAIN, node: PRIMARY, minFee: '1000000', genesisTime: 1700000000, version: 'test' };
const writeNet = (dir, config) => writeFileSync(join(dir, 'net.js'), `export default ${JSON.stringify(config)};\n`);
writeFileSync(join(stage, 'package.json'), '{"type":"module"}\n');
for (const f of modules) cpSync(join(SRC, f), join(stage, f));
writeNet(stage, net);
symlinkSync(join(ROOT, 'web', 'vendor'), join(stage, 'node_modules'), 'junction');

// One more tab of the wallet. call() answers the command's answer, or { error, code } when it is refused.
async function tab(backup = false) {
  const dir = backup ? mkdtempSync(join(stage, 'tab-')) : stage;
  if (backup) {
    for (const f of modules) cpSync(join(stage, f), join(dir, f));
    writeNet(dir, { ...net, backup: BACKUP });
  }
  const location = { hash: '#mine' };
  const history = { replaceState: (_, title, hash) => { location.hash = hash; } };
  const t = { on: {}, timers: {}, window: { location, history }, events: [] };
  t.window.top = t.window.self = t.window;
  tabs.push(t);
  await here.run(t, () => import(`${pathToFileURL(join(dir, 'goose-web.js')).href}?tab=${Math.random()}`));
  const G = t.window.goose;
  for (const ev of ['locked', 'refused', 'landed']) G.on(ev, (e) => t.events.push({ ev, ...e }));
  t.call = (name, args = {}) => here.run(t, () => G.call(name, args).catch((e) => ({ error: e.message, code: e.code })));
  t.tick = async () => { await here.run(t, () => t.timers[15000]()); await settle(); };
  t.idleTimer = () => here.run(t, () => t.timers[10000]());
  t.wallet = async () => (await t.call('app.info')).wallet;
  return t;
}
// A new world: one tab with a new wallet that holds 100 GOOSE.
async function start(backup, fixture) {
  tabs = []; data = new Map(); tails = new Map(); dropped = () => false; outage = () => 0; noMemory = false; navigator.locks = locks;
  node = new FakeNode(NET, CHAIN);
  if (fixture) {
    node.height = fixture.height;
    onAccount((addr) => Object.assign(node.account(addr), { balance: 100n * COIN, ...fixture.fields }));
  }
  route = (url) => backup && new URL(url).origin === BACKUP ? backup : node;
  const t = await tab(!!backup);
  t.address = (await t.call('wallet.create', { password: PW })).address;
  t.me = W.hex(W.decodeAddress(t.address));
  node.account(t.me).balance = fixture?.fields.balance ?? 100n * COIN;
  if (backup) backup.account(t.me).balance = 100n * COIN;
  await settle();
  return t;
}
const to = W.keysFromSecret(new Uint8Array(32).fill(9)).address, toHex = W.hex(W.decodeAddress(to));
const got = (n = node) => n.account(toHex).balance / COIN;   // whole GOOSE the other side received
const send = (t, amount = '1') => t.call('wallet.send', { to, amount });
const kept = () => JSON.parse(data.get(KEY('sends'))).map((x) => x.status).join();   // this browser's own list, whatever the blocks show
const statuses = async (t) => (await t.call('wallet.activity')).items.map((x) => x.status).reverse();   // oldest first
const minutes = async (t, n) => { for (let i = 0; i < n; i++) { now += MIN; await t.tick(); } };
const posts = (o) => o.method === 'POST';

async function pools() {
  const b = new FakeNode(NET, CHAIN), t = await start(b), a = node, requests = [];
  outage = (url, o) => {
    const pool = route(url), path = new URL(url).pathname;
    const body = posts(o) ? o.body : undefined;
    requests.push({ pool, path, body, saved: body === undefined ? null : data.get(KEY('sends')) });
    return pool.down || (!body && pool.broken?.[path]) || 0;   // broken: the reads that fail, by path, with their HTTP status
  };
  const bodies = (pool) => requests.filter((r) => r.body !== undefined && (!pool || r.pool === pool)).map((r) => r.body);
  const finish = (what, count = 1, sent = bodies()) => {
    check(paid(a, b) === count, `${what}: ${count ? 'paid exactly once' : 'never paid'}`);
    check(new Set(sent).size === 1, `${what}: only one signed payment was ever made`);
  };
  return { t, a, b, requests, bodies, finish };
}
function paid(...pools) {
  const sends = pools.flatMap((n) => [...n.blocks.values()].flat());
  return new Set(sends.filter((s) => s.to === toHex).map((s) => s.id)).size;
}
function pass(from, to) {
  to.height = from.height;
  to.accounts = new Map([...from.accounts].map(([addr, a]) => [addr, { ...a }]));
  for (const key of ['blocks', 'mined', 'waiting']) to[key] = new Map(from[key]);
}

const tranche = (orig, left = orig) => ({ orig: String(orig), left: String(left) });
const heldTranche = (gross, release) => ({ gross: String(gross), release: String(release) });
const poolOrig = 144n * COIN;
const poolAt = (paid = 0n) => [tranche(poolOrig, poolOrig - paid)];
const earned = async (t, pool, vault, what) => {
  const { totals } = await t.call('wallet.activity');
  const today = totals?.today;
  check(today?.pool === pool && today?.vault === vault,
    `${what}: expected pool ${pool}, vault ${vault}, got ${JSON.stringify(today)}`);
};
async function look(t) {
  await t.call('wallet.balance');
  await settle();
}
async function earningsWallet(height, fields, backup) {
  const t = await start(backup, { height, fields });
  await look(t);
  return { t, a: node.account(t.me) };
}
// Change the node after the first status has answered, just as it is about to read the account.
function onAccount(change) {
  outage = (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/account') {
      outage = () => 0;
      change(searchParams.get('addr'));
    }
    return 0;
  };
}
// Capture the first status response requested after the account read, then control when it arrives.
function holdConfirmation() {
  const fetch = globalThis.fetch;
  let sawAccount = false, finish;
  globalThis.fetch = async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === '/api/account') sawAccount = true;
    const response = fetch(url, opts);
    if (path !== '/api/status' || !sawAccount) return response;
    globalThis.fetch = fetch;
    return new Promise((resolve, reject) => {
      finish = (status) => resolve(status ? new Response(null, { status }) : response);
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
    });
  };
  return { get started() { return !!finish; }, release: (status) => finish?.(status), restore: () => { globalThis.fetch = fetch; } };
}
async function within(p) {
  let timer;
  try {
    return await Promise.race([p, new Promise((resolve) => { timer = real.setTimeout(resolve, 1000); })]);
  } finally { clearTimeout(timer); }
}

async function earnedBranchChanges() {
  for (const branch of ['fork', 'unknown', 'same']) {
    const { t, a } = await earningsWallet(5760, { vesting: poolAt() });
    node.height = 5761;
    if (branch === 'same') node.tips.set(node.height, node.tip);   // the node can answer which block is still best
    a.vesting = poolAt(4998611n);
    await look(t);
    await earned(t, '0.04998611', '0', '2,879 presence heights on the old branch');
    if (branch === 'fork') node.tip = 'ab'.repeat(32);   // the old tip at 5761 is no longer best
    for (const [height, paid, expected, impossible] of [
      [5762, 10000000n, '0.1', '0.04998611'],
      [5763, 15000000n, '0.15', '0.09998611'],
      [5764, 20000000n, '0.2', '0.14998611'],
    ]) {
      node.height = height;
      a.vesting = poolAt(paid);
      await look(t);
      await earned(t, branch === 'same' ? impossible : expected, '0', `presence payment at ${height}, branch ${branch}`);
    }
  }
  for (const known of [true, false]) {
    const { t, a } = await earningsWallet(5760, { vesting: poolAt() });
    node.height = 5761;
    a.vesting = poolAt(2000000n);
    await look(t);
    await earned(t, '0.02', '0', 'payment from the old 144 GOOSE holding');
    if (known) node.tip = 'ab'.repeat(32);   // without a block answer, the orphaning is ambiguous
    const orig = 143n * COIN;
    for (const [height, paid, expected] of [
      [5763, 3972222n, known ? '0.03972222' : '0.05972222'],
      [5764, 5958333n, known ? '0.05958333' : '0.07958333'],
    ]) {
      node.height = height;
      a.vesting = [tranche(orig, orig - paid)];
      await look(t);
      await earned(t, expected, '0', `paid holding replaced at ${height}, fork ${known ? 'proven' : 'unknown'}`);
    }
  }
  for (const rollback of [5760, 5759]) {
    const { t, a } = await earningsWallet(5760, { vesting: poolAt() });
    node.height = 5762;
    a.vesting = poolAt(6000000n);
    const held = holdConfirmation();
    try {
      const older = t.call('wallet.balance');
      await settle();
      node.height = rollback;
      a.vesting = poolAt();
      await look(t);
      held.release();
      await older;
      await settle();
      await earned(t, '0', '0', `rollback to ${rollback} invalidates a pending confirmation`);
      node.height = 5763;
      await look(t);
      await earned(t, '0', '0', `no earnings at 5763 after rollback to ${rollback}`);
    } finally { held.release(); held.restore(); }
  }
}

async function earnedSnapshots() {
  {
    const { t, a } = await earningsWallet(5000, { vesting: poolAt() });
    node.height++;
    a.balance += 1986110n;
    a.vesting = [tranche(143n * COIN, 143n * COIN - 1986110n)];
    await look(t);
    await earned(t, '0.0198611', '0', 'replacement credits the new tranche payment');
    node.height++;
    await look(t);
    await earned(t, '0.0198611', '0', 'unchanged holdings at a later height');
    for (const orig of [142n * COIN, 141n * COIN]) {
      node.height++;
      a.vesting = [tranche(orig, orig - COIN)];
      await look(t);
      await earned(t, '0.0198611', '0', `replacement with impossible payments (orig ${orig})`);
    }
  }
  {
    const { t, a } = await earningsWallet(2977, { held: [heldTranche(288n * COIN, 100)] });
    node.height = 2978;
    onAccount(() => { node.height = 2979; a.held = []; a.balance += COIN / 5n; });
    await look(t);
    await earned(t, '0', '0', 'split vault read leaves the baseline in place');
    await look(t);
    await earned(t, '0', '0.2', 'next consistent read counts both vault payments');
    node.height += 3;
    await look(t);
    await earned(t, '0', '0.2', 'final vault payment remains counted three blocks later');
  }
  {
    const { t, a } = await earningsWallet(2880, { vesting: poolAt() });
    node.height = 2881;
    onAccount(() => { node.height = 2882; a.vesting = poolAt(6000000n); a.balance += 6000000n; });
    await look(t);
    await earned(t, '0', '0', 'split pool read leaves the baseline in place');
    await look(t);
    await earned(t, '0.06', '0', 'next consistent read counts both pool payments');
    node.height += 2;
    a.vesting = poolAt(12000000n);
    a.balance += 6000000n;
    await look(t);
    await earned(t, '0.12', '0', 'two pool payments between consistent reads');
    node.height++;
    await look(t);
    await earned(t, '0.12', '0', 'no change at a later height');
    node.height++;
    a.vesting = poolAt(22000000n);
    await look(t);
    await earned(t, '0.12', '0', 'impossible drop in a matching pool tranche');
  }
  {
    const { t, a } = await earningsWallet(2880, { vesting: poolAt() });
    node.height++;
    a.vesting = poolAt(3000000n);
    onAccount(() => { node.tip = 'ab'.repeat(32); });
    await look(t);
    await earned(t, '0', '0', 'a tip change at the same height drops the look');
    a.vesting = poolAt(2000000n);
    await look(t);
    await earned(t, '0.02', '0', 'same height on the new tip can confirm');
    const statusReads = () => node.asked.filter((path) => path === '/api/status').length;
    for (const [height, vesting, label, status] of [
      [2881, poolAt(), 'duplicate look'],
      [2880, poolAt(), 'older reply'],
      [2882, undefined, 'missing vesting'],
      [2882, [tranche(poolOrig, poolOrig + 1n)], 'malformed vesting'],
      [2882, poolAt(), 'missing tip', { tip: '' }],
      [2882, poolAt(), 'not ready', { ready: false }],
      [2882, poolAt(), 'missing DAY_BLOCKS', { rules: { VAULT_DRIP_BLOCKS: '2880' } }],
      [2882, poolAt(), 'missing vault drip length', { rules: { DAY_BLOCKS: '2880' } }],
    ]) {
      node.height = height;
      a.vesting = vesting;
      const before = statusReads(), rules = node.rules, tip = node.tip;
      Object.assign(node, status);
      await look(t);
      check(statusReads() === before + 1, `${label} needs no confirming read`);
      Object.assign(node, { ready: true, rules, tip });
    }
    await earned(t, '0.02', '0', 'unusable samples leave the baseline in place');
  }
  {
    const { t, a } = await earningsWallet(2880, { held: [heldTranche(288n * COIN, 2880)] });
    node.height++;
    a.held = [];
    await look(t);
    await earned(t, '0', '0', 'vault tranche disappears before it can finish');
    node.height += 2880;
    await look(t);
    await earned(t, '0', '0', 'vanished vault tranche is not credited later');
  }
  {
    const { t, a } = await earningsWallet(2880, { held: [heldTranche(288n * COIN, 2880)] });
    node.height++;
    a.held = [heldTranche(576n * COIN, 2880)];
    await look(t);
    await earned(t, '0', '0.2', 'a vault tranche changing gross at the same release is a different tranche');
  }
  for (const reorg of [false, true]) {
    const { t, a } = await earningsWallet(2880, { vesting: poolAt() });
    node.height = reorg ? 2883 : 2882;
    a.vesting = poolAt(reorg ? 9000000n : 6000000n);
    const held = holdConfirmation();
    try {
      const older = t.call('wallet.balance');
      await settle();
      check(held.started, `older observation has a pending confirmation (reorg=${reorg})`);
      held.restore();   // only the old reply is delayed
      node.height = reorg ? 2882 : 2883;
      if (reorg) node.tip = 'cd'.repeat(32);
      a.vesting = poolAt(2000000n);
      await look(t);
      held.release();
      await older;
      await settle();
      await earned(t, '0.02', '0', `late observation cannot replace the newer baseline (reorg=${reorg})`);
      node.height++;
      a.vesting = poolAt(3000000n);
      await look(t);
      await earned(t, '0.03', '0', `next observation uses the newer baseline (reorg=${reorg})`);
    } finally { held.release(); held.restore(); }
  }
  for (const backgroundFirst of [true, false]) {
    const { t, a } = await earningsWallet(2880, { vesting: poolAt() });
    const label = backgroundFirst ? 'background first' : 'foreground first';
    const published = [];
    t.window.goose.on('balance', (b) => published.push(b.spendable_goose));
    const foreground = () => Promise.all([t.call('wallet.balance'), t.call('wallet.activity')]).then(([b, activity]) => {
      published.push(b.spendable_goose);
      return !activity.error && b.spendable_goose;
    });
    const background = () => t.tick().then(() => published.at(-1));
    node.height = 2882;
    Object.assign(a, { balance: 10006000000n, vesting: poolAt(6000000n) });
    const held = holdConfirmation();
    try {
      const older = (backgroundFirst ? background : foreground)();
      await settle();
      check(held.started, `${label}: confirmation is held open`);
      held.restore();
      check(await within(older) === '100.06', `${label}: older balance and Activity or tick event finish before confirmation`);
      node.height++;
      Object.assign(a, { balance: 10009000000n, vesting: poolAt(9000000n) });
      const newer = (backgroundFirst ? foreground : background)();
      check(await within(newer) === '100.09', `${label}: newer balance and Activity or tick event finish before confirmation`);
      held.release();
      await Promise.all([older, newer]);
      await settle();
      check(published.join() === '100.06,100.09', `${label}: published Available in order, got ${published.join()}`);
    } finally { held.release(); held.restore(); }
  }
  for (const failure of [503, 'silent']) {
    const { t, a } = await earningsWallet(2880, { vesting: poolAt() }, new FakeNode(NET, CHAIN));
    node.height++;
    Object.assign(a, { balance: 10003000000n, vesting: poolAt(3000000n) });
    const held = holdConfirmation();
    try {
      const balance = t.call('wallet.balance'), activity = t.call('wallet.activity');
      const result = await within(Promise.all([balance, activity]));
      check(held.started, `${failure}: the confirmation was requested`);
      check(result?.[0].spendable_goose === '100.03' && !result[1].error,
        `${failure}: balance and Activity answer while confirmation is still open`);
      if (failure === 503) held.release(failure);
      held.restore();
      await settle();
      await earned(t, '0', '0', `${failure}: unconfirmed earnings leave the baseline in place`);
      node.asked.length = 0;
      const quote = await t.call('wallet.quote', { to, amount: '1' });
      check(quote.enough && node.asked.join() === '/api/status,/api/status,/api/account',
        `${failure}: same quote requests as fccca1b, got ${node.asked.join()}`);
      node.asked.length = 0;
      const sent = await send(t);
      check(!sent.error && node.asked.join() === '/api/status,/api/status,/api/account,/api/status,/api/account,/api/tx,/api/tx',
        `${failure}: same send requests as fccca1b, got ${node.asked.join()}`);
      node.height++;
      a.vesting = poolAt(4000000n);
      await look(t);
      await earned(t, '0.04', '0', `${failure}: next confirmed look counts the whole interval`);
    } finally { if (failure === 503) held.release(failure); held.restore(); }
  }
}

try {
  {
    const t = await start(), { location } = t.window;
    check(location.hash === '#pool', 'a mining bookmark opens the pool on the web');
    for (const hash of ['#science', '#mine/details', '#explorer/blocks']) {
      location.hash = hash;
      fire(t, 'hashchange');
      check(location.hash === (hash.startsWith('#explorer') ? hash : '#pool'), `web destination for ${hash}`);
    }
  }

  // The wallet screen requests both at once. Only drip payments count, never the balance or a transfer.
  {
    const initial = now;
    now = new Date(2026, 11, 30, 23, 55).getTime();
    const t = await start(), a = node.account(t.me);
    node.rules.DAY_BLOCKS = '10';
    const sample = async (height, left, pool, vault, what) => {
      node.height = height;
      a.vesting = left == null ? undefined : left === 0 ? [] : [{ orig: String(10n * COIN), left: String(BigInt(left) * COIN) }];
      const [balance] = await Promise.all([t.call('wallet.balance'), t.call('wallet.activity')]);
      await settle();
      const activity = await t.call('wallet.activity');
      const day = activity.totals?.today;
      check(!balance.error && day?.pool === String(pool) && day?.vault === String(vault) && day?.mining === '0' &&
        activity.items.length === 0, `${what}: expected pool ${pool}, vault ${vault}, got ${JSON.stringify(day)}`);
    };
    a.balance = 59n * COIN;
    await sample(4, 10, 0, 0, 'unpaid pool holding');
    a.balance += COIN;
    await sample(5, 9, 1, 0, 'one GOOSE unlocked');
    await sample(5, 9, 1, 0, 'duplicate look');
    await sample(4, 10, 1, 0, 'older reply');
    await sample(6, null, 1, 0, 'missing vesting list is not a final payment');
    a.balance += 8n * COIN;
    a.held = [{ gross: String(2880n * COIN), release: '7' }];
    await sample(7, 8, 2, 1, 'both drips and an unrelated credit');
    now = new Date(2026, 11, 31, 0, 0).getTime();
    const midnight = await t.call('wallet.activity');
    check((midnight.totals?.today?.pool ?? '0') === '0',
      'yesterday is not shown while waiting for the first look after midnight');
    await sample(8, 7, 0, 0, 'first look of the local day establishes the baseline');
    await sample(9, 6, 1, 1, 'new day');
    await sample(15, 0, 7, 7, 'last pool payment removes its tranche');
    now = initial;
  }
  await earnedSnapshots();
  await earnedBranchChanges();

  // A POST can reach a node even when the browser cannot read its reply. Only a lookup can confirm it.
  for (const result of ['accepted', 'refused', 'malformed', 'ambiguous', 'delayed']) {
    const { t, a, b, bodies } = await pools(), fetch = globalThis.fetch, timeout = AbortSignal.timeout;
    const delayed = result === 'delayed', accepted = result === 'accepted';
    const alarms = new Map();
    AbortSignal.timeout = (ms) => {
      const timer = new AbortController();
      alarms.set(timer.signal, { timer, ms });
      return timer.signal;
    };
    let failRead = false;
    globalThis.fetch = async (url, o) => {
      const path = new URL(url).pathname;
      if (path !== '/api/tx' && !(failRead && path === '/api/account')) return fetch(url, o);
      if (accepted) return fetch(url, o);
      if (posts(o)) {
        if (result === 'refused') a.account(t.me).balance = 0n;
        await fetch(url, o);
      }
      if (delayed) {
        const { timer, ms } = alarms.get(o.signal);
        check(ms === 15000, 'a stalled request has a 15 second deadline');
        return new Promise((_, reject) => {
          o.signal.addEventListener('abort', () => reject(o.signal.reason), { once: true });
          queueMicrotask(() => timer.abort(new DOMException('late', 'TimeoutError')));
        });
      }
      if (result === 'refused') return Response.json({ error: 'refused' }, { status: 400 });
      return result === 'malformed' ? new Response('{') : Response.json({ status: 'maybe' });
    };
    try {
      const s = await send(t);
      check(s.status === 'on its way' && (accepted ? !s.warnings.length : /do not send it again/.test(s.warnings[0])),
        `${result}: the screen distinguishes a witnessed send from an uncertain one`);
      failRead = true;
      const balance = await t.call('wallet.balance');
      check(accepted ? balance.balance_goose === '100' : !!balance.error, `${result}: never invent a balance`);
      check(bodies(a).length === 1 && bodies(b).length === 0, `${result}: no POST replay on a failed reply`);
    } finally {
      globalThis.fetch = fetch;
      AbortSignal.timeout = timeout;
    }
    if (result === 'refused') {
      await minutes(t, 11);
      check((await statuses(t)).join() === 'refused (not_taken)', 'only repeated unknown replies establish refusal');
    } else {
      a.mine(); await t.tick();
      check((await statuses(t)).join() === 'in block 4' && got(a) === 1n, `${result}: a later block settles exactly once`);
    }
  }
  for (const code of [502, 503, 504]) {
    const { t, a, b, bodies } = await pools();
    await send(t);
    a.down = code;
    check((await t.call('chain.status')).source === BACKUP, `${code}: read moves to the backup`);
    a.down = 0; b.down = code;
    check((await t.call('chain.status')).source === PRIMARY && bodies().length === 1,
      `${code}: reads return to the primary without replaying a send`);
  }

  // The screen reads pool health after looking for the chain.
  const health = async (t) => (await t.call('pool.health')).warning;
  const look = async (t, ms = 0) => {
    now += ms;
    const chain = await t.call('chain.status');
    await health(t);
    await settle();
    return chain;
  };
  for (const dual of [false, true]) {
    const t = await start(dual ? new FakeNode(NET, CHAIN) : null);
    const where = dual ? 'both pools' : 'one pool';
    outage = (url) => new URL(url).origin === BACKUP ? 504 : dual ? -1 : 503;
    await look(t);
    check(await health(t) === null, `${where}: the first miss does not warn`);
    await look(t, 59000);
    check(await health(t) === null, `${where}: no warning at 59 seconds`);
    await look(t, 1000);
    check(await health(t) === 'light', `${where}: a warning at 60 seconds of misses`);
    if (dual) {
      outage = (url) => new URL(url).origin === PRIMARY ? -1 : 0;
      check((await look(t, 15000)).source === BACKUP && await health(t) === null,
        'an answer at the backup clears the warning and moves the page');
      for (let i = 0; i < 5; i++) await look(t, 15000);
      check(await health(t) === null, 'no warning while the backup answers');
    } else {
      outage = () => 0;
      await look(t, 15000);
      check(await health(t) === null, 'a reply clears the warning');
    }
  }
  {
    const t = await start(new FakeNode(NET, CHAIN)), fetch = globalThis.fetch;
    outage = () => 502;
    await look(t); await look(t, MIN);
    check(await health(t) === 'light', 'both pools silent before a refusal');
    globalThis.fetch = async (url, options) => new URL(url).origin === BACKUP
      ? new Response('{"error":"not_ready"}', { status: 429 }) : fetch(url, options);
    try {
      await look(t);
      check(await health(t) === null, 'a named refusal at the backup clears the warning');
    } finally { globalThis.fetch = fetch; }
    await look(t); await look(t, 45000); await look(t, MIN + 1);
    check(await health(t) === null, 'a gap over a minute starts the wait again');
    await look(t, 59000); await look(t, 1000);
    check(await health(t) === 'light', 'the warning returns after a full minute of new misses');
    await look(t, -1000);
    check(await health(t) === null, 'setting the clock back starts the wait again');
    await look(t, MIN);
    await t.call('wallet.lock');
    check(await health(t) === null, 'a locked wallet has no warning');
    await t.call('wallet.unlock', { password: PW });
    check(await health(t) === null, 'an unlock does not bring back the old warning');
  }
  for (const lock of [false, true]) {
    const t = await start(), fetch = globalThis.fetch;
    outage = () => 503;
    await look(t);
    now += MIN;
    await t.call('chain.status');
    let finish;
    globalThis.fetch = () => new Promise((resolve) => { finish = resolve; });
    try { await health(t); } finally { globalThis.fetch = fetch; }
    outage = () => 0;
    if (lock) {
      await t.call('wallet.lock');
      await t.call('wallet.unlock', { password: PW });
      await settle();
    } else await look(t);
    finish(new Response(null, { status: 503 }));
    outage = () => 503;
    await settle();
    await look(t, MIN);
    check(await health(t) === null, lock ? 'a late check cannot seed misses after unlock'
      : 'a chain reply discards a late miss from a check already running');
  }
  // The pool hangs right after a look. The screen looks every 15 s and reads health when a look ends. `late` is how
  // late a timeout fires; when a look and a check end in one moment, `lookFirst` says which ends first.
  for (const dual of [false, true]) for (const [how, lookFirst, late] of [['check first', false, () => 0],
    ['look first', true, () => 0], ['uneven timers', false, (ms) => ms < 45000 ? 8 : 4]]) {
    const t = await start(dual ? new FakeNode(NET, CHAIN) : null);
    const fetch = globalThis.fetch, timeout = AbortSignal.timeout, alarms = new Map();
    const startAt = now, drain = () => new Promise((r) => setImmediate(r));
    let warnedAt = null, asked = 0, next = 15000;
    const read = async () => { if (await health(t) === 'light') warnedAt ??= now - startAt; };
    await look(t);
    AbortSignal.timeout = (ms) => {
      const timer = new AbortController();
      alarms.set(timer, now + ms + late(now - startAt));
      return timer.signal;
    };
    globalThis.fetch = (url, { signal }) => {
      asked++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    };
    try {
      while (warnedAt === null && now - startAt < 180000) {
        const [timer, at] = [...alarms].sort((a, b) => a[1] - b[1])[0] || [null, Infinity];
        if (startAt + next < at || (lookFirst && startAt + next === at)) {
          now = startAt + next;
          next += 15000;
          t.call('chain.status').then(read, read);
        } else {
          now = at;
          alarms.delete(timer);
          timer.abort();
        }
        await drain();
      }
      const what = `${dual ? 'two hanging pools' : 'a hanging pool'}, ${how}`;
      check(warnedAt !== null && warnedAt <= 120000, `${what}: warns within two minutes (${warnedAt} ms)`);
      const before = asked;
      check(await health(t) === 'light' && await health(t) === 'light', `${what}: the warning stays while the next check runs`);
      check(asked - before <= (dual ? 2 : 1), `${what}: one check at a time`);
    } finally {
      for (const timer of alarms.keys()) timer.abort();
      await drain();
      globalThis.fetch = fetch;
      AbortSignal.timeout = timeout;
    }
  }

  // ---------------------------------------------------------------- sends
  { // the account's number is used and the node does not show the send (its lookup is behind its accounts): the send
    // landed. It is never called refused on that, so nobody is told to send it again.
    const t = await start();
    await send(t);
    node.mine();
    node.blind = true;
    await t.tick();
    check(kept() === 'on its way', `a used number alone is no refusal (${kept()})`);
    check(!t.events.some((e) => e.ev === 'refused'), 'no refused event for a send that landed');
    node.blind = false;
    await t.tick();
    check((await statuses(t))[0] === 'in block 4' && got() === 1n, `it shows in its block once the node shows it (${await statuses(t)})`);
  }
  { // shown by the node, then dropped by it for good: ten minutes after it was last shown it is refused, and the
    // next send takes its number and lands
    const t = await start();
    await send(t, '50');
    await minutes(t, 5);
    node.waiting.clear();
    node.account(t.me).balance = 10n * COIN;   // the node will not take it again
    await minutes(t, 9);
    check((await statuses(t))[0] === 'on its way', 'nine minutes after it was last shown it is still on its way');
    await minutes(t, 3);
    check((await statuses(t))[0] === 'refused (not_taken)', `a send the node dropped is refused ten minutes after it was last shown (${await statuses(t)})`);
    const s = await send(t, '1');
    node.mine();
    await t.tick();
    check(!s.error && node.posts.at(-1).nonce === 0n && got() === 1n, `the next send takes the freed number and lands (${s.error || node.posts.at(-1).nonce})`);
  }
  { // number 0 was refused, number 1 is still on its way: the next send takes 0, the lowest free one, and with that
    // number it cannot land beside the refused send, so nobody is asked
    const t = await start();
    const item = (n, more) => ({ id: `${n}`.repeat(64), from: t.address, nonce: `${n}`, amount: '100000000', fee: '1000000', other: to, time: now / 1000, height: null, ...more });
    data.set(KEY('sends'), JSON.stringify([item(0, { status: 'refused (not_taken)', refusedAt: 3, ask: true }), item(1, { status: 'on its way' })]));
    node.waiting.set('1'.repeat(64), {});
    const s = await send(t);
    check(!s.error && node.posts.at(-1).nonce === 0n, `the next number is the lowest free one (${s.error || node.posts.at(-1).nonce})`);
  }
  { // the same key sent from somewhere else meanwhile (the account is at 5): a send of this page whose number went that
    // way is refused like any other the node does not show, and the next send, asked about, takes the account's number
    const t = await start();
    await send(t);
    node.waiting.clear();
    node.account(t.me).nonce = 5n;
    await minutes(t, 9);
    const nine = kept();
    await minutes(t, 3);
    check(nine === 'on its way' && kept() === 'refused (not_taken)', `a number used elsewhere: refused after ten minutes, not on its way for ever (${nine}, ${kept()})`);
    const asked = await send(t), s = await t.call('wallet.send', { to, amount: '1', again_ok: true });
    check(/may have arrived/.test(asked.error || '') && !s.error && node.posts.at(-1).nonce === 5n, `the next send asks, then takes the account's number (${asked.error || 'sent unasked'}; ${s.error || node.posts.at(-1).nonce})`);
  }
  for (const how of ['mined', 'waiting', 'stays refused']) { // the review showed nothing to ask, as the refused send's number was free. Then that
    // send is back while the review is open: what the person confirmed is not a second send
    const t = await start();
    await send(t, '50');
    const lost = [...node.waiting];
    node.waiting.clear();
    node.account(t.me).balance = 10n * COIN;
    await minutes(t, 12);
    const was = kept(), q = await t.call('wallet.quote', { to, amount: '1' });
    node.account(t.me).balance = 100n * COIN;
    if (how !== 'stays refused') { for (const [id, x] of lost) node.waiting.set(id, x); if (how === 'mined') node.mine(); await minutes(t, 1); }
    // Back, or a late timer: a newer quote does not change what the open review showed
    const asked = await t.call('wallet.quote', { to, amount: '1' }), s = await send(t), again = await send(t);
    if (how === 'stays refused') { check(!s.error, `a refused send that stays refused stops nothing (${s.error || 'sent'})`); continue; }
    check(was === 'refused (not_taken)' && q.maybe_paid === null && /may have arrived/.test(s.error || '') && /may have arrived/.test(again.error || ''),
      `a refused send that is back (${how}) stops the one being confirmed (${was}, ${q.maybe_paid}, ${s.error || 'sent'})`);
    const sure = await t.call('wallet.send', { to, amount: '1', again_ok: true }), after = await t.call('wallet.quote', { to, amount: '1' });
    check(typeof asked.maybe_paid === 'string' && !sure.error && after.maybe_paid === null, `the new review asks, a yes sends it, and it is asked once (${sure.error || 'sent'}, ${after.maybe_paid})`);
  }
  { // refused, then another send takes its number and is in no block yet: the refused one can still land in its place, so
    // the person is asked before a third send, which would land beside it
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t, '1');
    await minutes(t, 11);
    dropped = () => false;
    check(!(await send(t, '2')).error, 'a send with the refused one\'s own number goes unasked');
    const again = await send(t, '1');
    node.waiting.clear(); node.offer(W.unhex(lost[0])); node.mine();
    await minutes(t, 2); node.mine();
    check(/may have arrived/.test(again.error || '') && got() === 1n, `asked before a send that can land beside a refused one (${again.error || 'sent unasked'}; paid ${got()})`);
  }
  { // the question is about the person who may be paid twice: sends to somebody else neither bring it up nor use it up
    const t = await start();
    dropped = (url, o) => posts(o);
    await send(t, '1');
    await minutes(t, 12);
    dropped = () => false;
    const them = W.keysFromSecret(new Uint8Array(32).fill(7)).address;
    const else1 = await t.call('wallet.send', { to: them, amount: '1' }), else2 = await t.call('wallet.send', { to: them, amount: '2' });
    node.mine(); await t.tick();   // also when a block holds its number: that block can leave the chain
    const again = await send(t, '1');
    check(!else1.error && !else2.error && /may have arrived/.test(again.error || ''), `sends to others go unasked, one to the same person asks (${else1.error || else2.error || again.error || 'sent unasked'})`);
  }
  { // two sends refused, the second made again first: it takes the first one's number, and the second's own bytes can
    // land right behind it, so the person is asked
    const t = await start();
    const lost = [];
    await send(t, '1');
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t, '2');
    node.waiting.clear();
    await minutes(t, 12);
    dropped = () => false;
    const again = await send(t, '2');
    node.mine(); node.offer(W.unhex(lost[0])); node.mine();
    check(/may have arrived/.test(again.error || '') && got() === 0n, `asked before a send below a refused one's number (${again.error || 'sent unasked'}; paid ${got()})`);
  }
  { // shown once, then no longer: the next send waits until the node shows it again, or it is refused and its number free
    const t = await start();
    await send(t);
    const raw = node.posts[0].raw;
    node.waiting.clear(); node.blind = true;
    now += 30 * MIN;   // the computer slept: no look since
    const next = await send(t), n = node.posts.filter((p) => p.nonce === 1n).length;
    check(/not shown up/.test(next.error || '') && n === 0, `nothing goes out behind a send the node no longer shows (${next.error || 'sent unasked'}, ${n} signed, ${kept()})`);
    node.blind = false; node.offer(raw);
    await minutes(t, 1);
    const then = await send(t, '2');
    node.mine();
    check(!then.error && got() === 3n, `shown again, the next one goes (${then.error || got()})`);
  }
  { // a refused send that may land keeps its line, and its question, however many sends come after it
    const t = await start();
    const item = (n, more) => ({ id: n.toString(16).padStart(64, '0'), from: t.address, nonce: `${n}`, amount: '100000000', fee: '1000000', time: now / 1000, height: 3, ...more });
    data.set(KEY('sends'), JSON.stringify([item(0, { other: to, status: 'refused (not_taken)', height: null, refusedAt: 3, ask: true }),
      ...Array.from({ length: 200 }, (_, i) => item(i + 1, { other: t.address, status: 'in block 3' }))]));
    node.account(t.me).nonce = 201n;
    await minutes(t, 1);
    const s = await send(t);
    check(/may have arrived/.test(s.error || ''), `asked about a refused send 200 sends ago (${s.error || 'sent unasked'})`);
  }
  { // at most 16 sends are on their way at once, and a number no account can have reached is not believed
    const t = await start();
    for (let i = 0; i < 16; i++) await send(t);
    const more = await send(t);
    check(/16 sends/.test(more.error || '') && node.posts.length === 16, `the 17th send waits (${more.error || 'sent'})`);
    node.account(t.me).nonce = 2n ** 60n;
    const far = await send(t);
    check(/not believable/.test(far.error || '') && node.posts.length === 16, `nothing is signed with such a number (${far.error || 'sent'})`);
  }
  { // a new send does not go out behind one the node has not shown
    const t = await start();
    dropped = (url, o) => posts(o);
    await send(t);
    dropped = () => false;
    const next = await send(t, '2');
    check(/not shown up/.test(next.error || '') && node.posts.length === 0, `nothing goes out behind a send the node has not shown (${next.error || 'sent'})`);
  }
  { // a lookup that names a block above the node's own tip is not believed: the send stays on its way and lands
    const t = await start();
    const s = await send(t);
    node.mined.set(s.id, 10 ** 12); node.waiting.delete(s.id);
    await t.tick();
    const then = kept();
    node.mined.delete(s.id);
    await minutes(t, 2); node.mine(); await t.tick();
    check(then === 'on its way' && kept() === 'in block 4' && got() === 1n, `a block above the node's tip is not the send's block (${then}, ${kept()}; paid ${got()})`);
  }
  { // in a block that left the chain while the wallet was away for more than 2,880 blocks: one more look finds that out,
    // and the send is offered again. In its block that deep, it is settled: that look was the last
    const t = await start();
    const s = await send(t);
    node.mine(); await t.tick();
    node.mined.delete(s.id); node.blocks.set(4, []);
    Object.assign(node.account(t.me), { balance: 100n * COIN, nonce: 0n }); node.account(toHex).balance = 0n;
    node.height += 3000; now += 1500 * MIN;
    await minutes(t, 3); node.mine(); await t.tick();
    check(kept() === `in block ${node.height}` && got() === 1n, `a send whose block went while the wallet was away is offered again (${kept()}; paid ${got()})`);
    const looks = async () => { node.asked.length = 0; now += 31 * MIN; await t.tick(); return node.asked.filter((p) => p === '/api/tx').length; };
    node.height += 2880;
    check(await looks() === 1 && await looks() === 0, 'a send seen 2,880 blocks down is not asked about again');
  }
  { // a send that never reached the node, and the page was closed for longer than ten minutes: the first look offers it
    // again, and only a later one may call it refused
    const t = await start();
    dropped = (url, o) => posts(o);
    await send(t);
    const u = async () => { tabs = []; const v = await tab(); await v.call('wallet.unlock', { password: PW }); await settle(); return v; };
    now += 60 * MIN;
    const away = await u(), first = kept();
    await away.tick();
    check(first === 'on its way' && kept() === 'refused (not_taken)', `after an hour away: offered first, refused at a later look (${first}, ${kept()})`);
    dropped = () => false;
    await send(away, '2');   // the refused one's number, so nothing is asked
    node.waiting.clear();
    now += 60 * MIN;
    await u();
    check(node.waiting.size === 1 && kept().endsWith('on its way'), `the first look brings it to the node (${node.waiting.size} waiting, ${kept()})`);
  }
  { // a send the node never got is refused after ten minutes. Its bytes reach a block later after all. A send made
    // again would be a second payment: the person is asked first, also once the wallet has seen the send in its block, as
    // that can be while the new one is being confirmed.
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t);
    await minutes(t, 11);
    check((await statuses(t))[0] === 'refused (not_taken)', `never shown for ten minutes: refused (${await statuses(t)})`);
    dropped = () => false;
    node.offer(W.unhex(lost[0]));
    node.mine();
    const again = await send(t);
    node.mine();
    check(/may have arrived/.test(again.error || '') && got() === 1n, `nothing is signed unasked while a refused send may be what used its number (${again.error || 'sent'}; paid ${got()})`);
    await t.tick();
    check((await statuses(t))[0] === 'in block 4' && t.events.some((e) => e.ev === 'landed'), `the refused send shows as landed (${await statuses(t)})`);
    const next = await send(t, '2'), sure = await t.call('wallet.send', { to, amount: '2', again_ok: true }), then = await send(t, '3');
    node.mine();
    check(/may have arrived/.test(next.error || '') && !sure.error && !then.error && node.posts.at(-1).nonce === 2n && got() === 6n,
      `asked once more after that, then the next sends go unasked, with the next numbers (${next.error || 'sent unasked'}; ${sure.error || then.error || node.posts.at(-1).nonce})`);
  }
  { // the same, but the wallet was away while 200 blocks went by, and the node's lookup is wrong when it comes back: one
    // wrong answer does not end the looking
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t);
    await minutes(t, 11);
    dropped = () => false;
    node.offer(W.unhex(lost[0]));
    node.mine();
    node.height += 200; now += 100 * MIN;
    node.blind = true;
    await t.tick();
    node.blind = false;
    now += 31 * MIN;
    await t.tick();
    check((await statuses(t))[0] === 'in block 4', `a refused send is looked for again after a long time away, and not once only (${await statuses(t)})`);
  }
  { // a send that stays refused is looked for always, once every half hour: whenever it lands, the list shows it
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t);
    await minutes(t, 11);
    dropped = () => false;
    const looks = async (min) => { node.asked.length = 0; now += min * MIN; await t.tick(); return node.asked.filter((p) => p === '/api/tx').length; };
    node.height += 5000;
    const seen = [await looks(31), await looks(1), await looks(31)];
    check(seen.join() === '1,0,1', `a refused send is asked about every half hour, however old (${seen})`);
    node.offer(W.unhex(lost[0])); node.mine();
    await looks(31);
    check(kept() === `in block ${node.height}` && got() === 1n, `and shows in its block when it lands after all (${kept()})`);
  }
  { // refused, then made again with other numbers in it, and the refused one lands after all: the new one can never
    // land, and says so; the same refused send made again is one send, not two
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t, '1');
    await minutes(t, 11);
    const same = await send(t, '1');
    check(!same.error && (await statuses(t)).join() === 'on its way', `a refused send made again takes its place (${same.error || await statuses(t)})`);
    await minutes(t, 11);
    await send(t, '2');
    dropped = () => false;
    node.offer(W.unhex(lost[0]));
    node.mine();
    await t.tick();
    check((await statuses(t)).join() === 'in block 4,refused (nonce_used_elsewhere)' && got() === 1n, `only one of two sends with one number lands (${await statuses(t)}; paid ${got()})`);
    const next = await send(t, '3'), sure = await t.call('wallet.send', { to, amount: '3', again_ok: true });
    check(/may have arrived/.test(next.error || '') && !sure.error, `the next send to the same person asks, and a yes sends it (${next.error || 'sent unasked'}; ${sure.error || 'sent'})`);
  }
  { // a node that says it is not up to date is not believed when it shows nothing
    const t = await start();
    dropped = (url, o) => posts(o);
    node.ready = false;
    await send(t);
    await minutes(t, 11);
    check((await statuses(t))[0] === 'on its way', `no refusal on the word of a node that is catching up (${await statuses(t)})`);
    node.ready = true;
    await t.tick();
    check((await statuses(t))[0] === 'refused (not_taken)', 'once it is up to date and still shows nothing, the send is refused');
  }
  { // two nodes behind one name, one of them a block behind
    const t = await start();
    const ahead = node, behind = new FakeNode(NET, CHAIN);
    behind.account(t.me).balance = 100n * COIN;
    await send(t);
    ahead.mine();
    route = (url) => (url.includes('/api/tx?') ? behind : ahead);
    await t.tick();
    check(kept() === 'on its way', `the number from the node ahead, the lookup from the node behind: no refusal (${kept()})`);
    route = () => ahead;
    await t.tick();
    check((await statuses(t))[0] === 'in block 4', 'the node ahead shows the block');
    route = () => behind;
    await t.tick();
    check((await statuses(t))[0] === 'in block 4', 'the node behind takes nothing back');
    route = (url) => (url.includes('/api/account') ? behind : ahead);
    const s = await send(t);
    ahead.mine();
    check(!s.error && ahead.posts.at(-1).nonce === 1n && got(ahead) === 2n, `a send in a block keeps its number, whatever a node behind says of the account (${s.error || ahead.posts.at(-1).nonce})`);
  }
  { // a block with a send in it leaves the chain long after the send was made: it is offered again, not given up, and
    // gets its ten minutes from then on
    const t = await start();
    const s = await send(t);
    node.mine();
    await t.tick();
    now += 30 * MIN;
    node.mined.delete(s.id); node.blocks.set(4, []);
    dropped = (url, o) => posts(o);
    Object.assign(node.account(t.me), { balance: 100n * COIN, nonce: 0n });
    node.account(toHex).balance = 0n;
    await t.tick();
    check((await statuses(t))[0] === 'on its way', `out of its block again: on its way (${await statuses(t)})`);
    await minutes(t, 5);
    check(kept() === 'on its way', `and not given up five minutes later (${kept()})`);
    dropped = () => false;
    await minutes(t, 2);
    node.mine();
    await t.tick();
    check((await statuses(t))[0] === 'in block 5' && got() === 1n, `and it lands again, once (${await statuses(t)}; paid ${got()})`);
  }
  { // the tab goes away right after the send was written down and before the node got it: the next visit offers it
    const t = await start();
    dropped = (url, o) => posts(o);
    const s = await send(t);
    dropped = () => false;
    tabs = [];
    const u = await tab();
    await u.call('wallet.unlock', { password: PW });
    await settle();
    await minutes(u, 2);
    node.mine();
    await u.tick();
    check(!s.error && (await statuses(u)).join() === 'in block 4' && got() === 1n, `a send written down is sent, once (${await statuses(u)}; paid ${got()})`);
  }
  { // two tabs send at the same moment: two numbers, two sends, both kept
    const t = await start(), u = await tab();
    await u.call('wallet.unlock', { password: PW });
    await settle();
    const [a, b] = await Promise.all([send(t, '1'), send(u, '2')]);
    node.mine();
    await t.tick();
    check(!a.error && !b.error && node.posts.map((x) => x.nonce).join() === '0,1' && got() === 3n, `two tabs never sign one number (${a.error || b.error || node.posts.map((x) => x.nonce)})`);
    check((await statuses(u)).join() === 'in block 4,in block 4', 'both tabs keep both sends');
  }
  { // a browser without Web Locks cannot keep two tabs apart: it sends nothing and writes over no list; the rest works
    const t = await start(), u = await tab();
    await u.call('wallet.unlock', { password: PW });
    await send(t);
    const list = data.get(KEY('sends'));
    delete navigator.locks;
    const s = await send(u, '2');
    check(/two tabs/.test(s.error || '') && node.posts.length === 1, `without Web Locks nothing is sent, and the wallet says why (${s.error || 'sent'})`);
    node.mine();
    await u.tick();
    check(data.get(KEY('sends')) === list, 'and a look changes nothing in the list');
    const b = await u.call('wallet.balance'), q = await u.call('wallet.quote', { to, amount: '1' });
    check(b.balance_goose === '98.99' && q.enough === true && (await statuses(u)).length === 1, `the balance, the quote and Activity still answer (${b.balance_goose}, ${q.enough})`);
  }
  { // the key file is replaced from another tab: this tab locks, and signs nothing with the key it still held
    const t = await start(), u = await tab();
    const other = W.sealKeyfile(W.keysFromSecret(new Uint8Array(32).fill(5)), NET, PW);
    const mine = data.get(KEY('keyfile'));
    here.run(u, () => localStorage.setItem(KEY('keyfile'), other));
    check(await t.wallet() === 'locked' && t.events.some((e) => e.ev === 'locked' && e.why === 'elsewhere'), 'a key file put in place by another tab locks this one');
    data.set(KEY('keyfile'), mine);
    await t.call('wallet.unlock', { password: PW });
    data.set(KEY('keyfile'), other);   // and the browser has not told this tab yet
    const s = await send(t);
    check(s.code === 'locked' && node.posts.length === 0 && await t.wallet() === 'locked', `nothing is signed with the key of a key file that is gone (${s.error || 'sent'})`);
    data.set(KEY('keyfile'), mine);
    whileArgon = () => { whileArgon = () => {}; data.set(KEY('keyfile'), other); };   // while the password is checked
    await t.call('wallet.unlock', { password: PW });
    check((await send(t)).code === 'locked' && node.posts.length === 0, 'a wallet opened from a key file that was replaced meanwhile sends nothing');
    data.set(KEY('keyfile'), mine);
    await t.call('wallet.unlock', { password: PW });
    const pw = await t.call('wallet.password', { password: PW, new_password: PW + '2' });
    check(!pw.error && !(await send(t)).error && node.posts.length === 1, `the wallet's own new password locks nothing (${pw.error || 'ok'})`);
    data.clear();
    fire(t, 'storage', { key: null });
    check(await t.wallet() === 'none' && t.events.at(-1).why === 'elsewhere', `a storage cleared from another tab locks this one (${await t.wallet()})`);
  }
  { // what this browser kept as the sends or the contacts is no list any more: it counts as empty, and the wallet works
    const t = await start();
    for (const raw of ['{"a":1}', '42', '"text"', 'null', 'not JSON', '[null,7,{"id":5}]']) {
      data.set(KEY('sends'), raw);
      data.set(KEY('contacts'), raw);
      const said = [await t.call('wallet.balance'), await t.call('wallet.activity'), await t.call('contacts.list')];
      check(!said.some((x) => x.error) && !said[1].items.length && !said[2].contacts.length, `kept lists that read ${raw} stop nothing (${said.map((x) => x.error || 'ok')})`);
    }
    data.set(KEY('sends'), '{}');
    data.set(KEY('contacts'), '{}');
    const s = await send(t), c = await t.call('contacts.save', { name: 'Friend', address: to });
    check(!s.error && !c.error && kept() === 'on its way' && c.contacts.length === 1, `and new ones are kept again (${s.error || c.error || 'ok'})`);
  }
  { // another wallet used this browser before: its refused send does not hold this wallet's sends back
    const t = await start();
    node.account(t.me).nonce = 1n;
    data.set(KEY('sends'), JSON.stringify([{ id: '3'.repeat(64), from: W.keysFromSecret(new Uint8Array(32).fill(5)).address, nonce: '0', amount: '100000000', fee: '1000000', other: to, time: now / 1000, height: null, status: 'refused (not_taken)', refusedAt: 3, ask: true }]));
    const s = await send(t);
    check(!s.error && node.posts.at(-1).nonce === 1n, `another wallet's refused send is not this wallet's doubt (${s.error || node.posts.at(-1).nonce})`);
  }
  { // a line from before the sender was written down counts as this wallet's: refused, and its number used since, it is
    // asked about like any other, once
    const t = await start(), ask = () => t.call('wallet.quote', { to, amount: '1' }).then((q) => typeof q.maybe_paid);
    node.account(t.me).nonce = 1n;
    data.set(KEY('sends'), JSON.stringify([{ id: '4'.repeat(64), nonce: '0', amount: '100000000', fee: '1000000', other: to, time: now / 1000, height: null, status: 'refused (not_taken)', ask: true }]));
    const before = await ask(), s = await t.call('wallet.send', { to, amount: '1', again_ok: true });
    check(before === 'string' && !s.error && await ask() === 'object', `an old line that was refused is asked about too, once (${before}, ${s.error || 'sent'})`);
  }
  { // enough or not is decided in the page: the node's quote is not asked, and its word is not needed
    const t = await start();
    const q = await t.call('wallet.quote', { to, amount: '1' }), much = await t.call('wallet.quote', { to, amount: '1000' });
    check(q.enough === true && !node.asked.includes('/api/quote'), 'the quote does not ask the node whether it is enough');
    check(much.enough === false && /not enough GOOSE/.test(much.why || ''), `more than the balance is not enough, whatever a node says (${much.enough}, ${much.why})`);
    check((await t.call('wallet.quote', { to, amount: '0' })).enough === false, 'nothing is not an amount');
  }

  // ---------------------------------------------------------------- Activity
  const other = W.keysFromSecret(new Uint8Array(32).fill(7)), otherHex = W.hex(W.decodeAddress(other.address));
  const signed = (toAddr, nonce, n) => W.buildSend({ netId: NET, chainId: W.unhex(CHAIN) }, other, W.unhex(toAddr), n * COIN, 1000000n, nonce);
  const pay = (t, nonce, n) => { node.account(otherHex).balance += 100n * COIN; node.offer(W.unhex(signed(t.me, nonce, n).tx)); node.mine(); };
  const lines = async (x) => (await x.call('wallet.activity')).items.map((i) => `${i.kind} ${i.amount_goose} ${i.other === other.address ? 'other' : i.other === to ? 'to' : '?'} ${i.status}`).join(', ');
  { // GOOSE from someone else shows in Activity with its sender, once; still there after a reload, and with a node from
    // before 1.0.6 Activity is this browser's own sends
    const t = await start();
    pay(t, 0n, 3n);
    await send(t); node.mine(); await t.tick();
    const both = 'sent 1 to in block 5, received 3 other in block 4';
    check((await lines(t)) === both, `received and sent, newest first, each once (${await lines(t)})`);
    const again = await tab();
    await again.call('wallet.unlock', { password: PW });
    check((await lines(again)) === both, `the same after a reload (${await lines(again)})`);
    data.delete(KEY('sends'));
    check((await lines(again)) === both, `a send this browser has no record of (another device) shows too (${await lines(again)})`);
    // a reorganisation takes block 4 and puts another payment in its place
    const gone = node.blocks.get(4)[0];
    node.blocks.set(4, []); node.mined.delete(gone.id); node.account(otherHex).nonce = 0n;
    pay(t, 0n, 2n);
    check((await lines(again)) === 'received 2 other in block 6, sent 1 to in block 5', `a payment whose block left the chain goes (${await lines(again)})`);
    // a block that does not check shows nothing, and the rest stays
    const honest = node.block.bind(node);
    node.block = (h) => { const b = honest(h); return h === 6 ? { ...b, block: b.block.slice(0, -2) + (b.block.endsWith('00') ? '01' : '00') } : b; };
    const third = await tab();
    await third.call('wallet.unlock', { password: PW });
    check((await lines(third)) === 'sent 1 to in block 5', `a block that does not check is left out (${await lines(third)})`);
    node.block = honest;
    check((await lines(third)).startsWith('received 2 other'), 'and is read at the next look');
    node.history = false;
    const old = await tab();
    await old.call('wallet.unlock', { password: PW });
    check((await lines(old)) === '', `a node without the list: this browser's own sends only (${await lines(old)})`);
  }
  { // another payment takes the place of one in the same block (a reorganisation): the newest blocks are read again
    const t = await start();
    pay(t, 0n, 3n);
    await lines(t);
    node.height--; node.account(otherHex).nonce = 0n;
    pay(t, 0n, 2n);
    check((await lines(t)) === 'received 2 other in block 4', `a block that changed is read again (${await lines(t)})`);
  }
  { // a refused send landed after all, and the list has not looked yet: Activity shows the block's line, not "refused"
    const t = await start();
    const lost = [];
    dropped = (url, o) => posts(o) && lost.push(JSON.parse(o.body).tx) > 0;
    await send(t);
    await minutes(t, 11);
    dropped = () => false;
    node.offer(W.unhex(lost[0])); node.mine();
    check(kept().startsWith('refused') && (await lines(t)) === 'sent 1 to in block 4', `a send in a block is never shown as refused (${kept()}; ${await lines(t)})`);
  }
  { // two devices with one wallet, two sends in one block, and one that arrived: the same lines, order and times on both
    const t = await start();
    pay(t, 0n, 3n);
    now += 600 * MIN;   // this device's clock is not the chain's
    await send(t, '1'); await send(t, '2'); node.mine(); await t.tick();
    const list = async () => JSON.stringify((await t.call('wallet.activity')).items.map(({ old, ...x }) => x));
    const one = await list(), order = await lines(t);
    data.delete(KEY('sends'));
    check(one === await list() && order === 'sent 2 to in block 5, sent 1 to in block 5, received 3 other in block 4', `two devices show the same Activity (${order})`);
  }
  { // the node's list comes late: what it holds was in the chain before the wallet looked, and is marked old (the screens
    // show it without a toast); what lands after the list came is not
    const t = await start();
    pay(t, 0n, 3n);
    dropped = (url) => url.includes('/api/history');
    check((await lines(t)) === '', `no list yet: no line (${await lines(t)})`);
    dropped = () => false;
    const late = (await t.call('wallet.activity')).items;
    pay(t, 1n, 2n);
    const next = (await t.call('wallet.activity')).items;
    check(late.length === 1 && late[0].old === true, `a payment the late list brings is old (${late.map((i) => i.old)})`);
    check(next.length === 2 && next[0].old === false && next[1].old === true, `the next payment is news (${next.map((i) => i.old)})`);
  }
  { // another wallet used this browser before: its sends are not this wallet's lines, and their landing is not told here
    const t = await start(), theirs = signed(toHex, 0n, 1n);
    data.set(KEY('sends'), JSON.stringify([{ id: theirs.txid, from: other.address, raw: theirs.tx, nonce: '0', amount: `${COIN}`, fee: '1000000', other: to, time: now / 1000, height: null, status: 'on its way' }]));
    node.account(otherHex).balance = 100n * COIN;
    await minutes(t, 12);
    check(kept() === 'on its way' && node.posts.length === 0, `another wallet's send waits for that wallet: neither offered nor refused (${kept()})`);
    node.offer(W.unhex(theirs.tx)); node.mine();
    await t.tick();
    check(JSON.parse(data.get(KEY('sends')))[0].status === 'in block 4' && (await lines(t)) === '' && !t.events.some((e) => e.ev === 'landed'), `another wallet's send is neither shown nor announced (${await lines(t)})`);
  }

  // ---------------------------------------------------------------- locks
  { // three hours asleep (no timer ran), then a key press: the wallet locks, the key press does not renew it
    const t = await start();
    now += 180 * MIN;
    fire(t, 'keydown');
    t.idleTimer();
    check(await t.wallet() === 'locked' && t.events.some((e) => e.ev === 'locked' && e.why === 'idle'), 'a key press after the idle time locks the wallet');
    await t.call('wallet.unlock', { password: PW });
    now += 180 * MIN;
    await t.call('app.touch');
    check(await t.wallet() === 'locked', 'so does a touch from the screens');
    await t.call('wallet.unlock', { password: PW });
    now += 10 * MIN; fire(t, 'pointerdown'); now += 10 * MIN; t.idleTimer();
    check(await t.wallet() === 'open', 'a wallet in use stays open');
    now += 16 * MIN; t.idleTimer();
    check(await t.wallet() === 'locked', 'and locks after 15 minutes without use');
  }
  { // the clock is set back a day: the idle lock still comes 15 minutes after the last use
    const t = await start();
    now -= 24 * 60 * MIN;
    t.idleTimer();
    now += 14 * MIN; t.idleTimer();
    check(await t.wallet() === 'open', 'a clock set back locks nothing by itself');
    now += 2 * MIN; t.idleTimer();
    check(await t.wallet() === 'locked', 'and does not hold the idle lock off');
  }
  { // the browser's storage is full: "Lock now" still locks this page, and answers
    const t = await start(), set = localStorage.setItem;
    localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
    const r = await t.call('wallet.lock');
    localStorage.setItem = set;
    check(!r.error && await t.wallet() === 'locked', `a full storage does not stop the lock (${r.error || 'locked'})`);
  }
  { // locking one tab locks the others; leaving the page locks it
    const t = await start(), u = await tab();
    await u.call('wallet.unlock', { password: PW });
    await t.call('wallet.lock');
    check(await u.wallet() === 'locked' && u.events.some((e) => e.ev === 'locked'), 'a lock in one tab locks the other tab');
    await u.call('wallet.unlock', { password: PW });
    fire(u, 'pagehide');
    check(await u.wallet() === 'locked' && u.events.filter((e) => e.ev === 'locked').length === 2, 'leaving the page locks the wallet');
  }
  { // the page is left, or another tab locks, while a key file is made or opened: the wallet does not open, and nothing is kept
    const w = await start(), file = data.get(KEY('keyfile')), words = (await w.call('wallet.words', { password: PW })).words;
    const text = Array.isArray(words) ? words.join(' ') : words;
    for (const [name, args, has] of [['unlock', { password: PW }, true], ['recover', { words: text, password: PW }, true],
      ['create', { password: PW }, false], ['restore', { words: text, password: PW }, false], ['import', { text: file, password: PW }, false]]) {
      for (const how of ['left', 'locked elsewhere']) {
        tabs = []; data = new Map(has ? [[KEY('keyfile'), file]] : []);
        const t = await tab();
        whileArgon = () => { whileArgon = () => {}; fire(t, ...(how === 'left' ? ['pagehide'] : ['storage', { key: KEY('lock') }])); };
        const r = await t.call('wallet.' + name, args), after = data.get(KEY('keyfile')), state = await t.wallet();
        whileArgon = () => {};
        check(r.error && state === (has ? 'locked' : 'none') && after === (has ? file : undefined), `${name}, ${how} meanwhile: not opened, nothing changed (${r.error || 'done'}, ${state})`);
        const next = await t.call('wallet.' + name, args);
        check(!next.error && await t.wallet() === 'open', `${name}, ${how}: the next try works (${next.error || 'open'})`);
      }
    }
  }
  { // brought back by the Back button, the page starts anew, so nothing typed before is still there
    const t = await start();
    let reloads = 0;
    globalThis.location = { reload: () => { reloads++; } };
    fire(t, 'pageshow', { persisted: false });
    const first = reloads;
    fire(t, 'pageshow', { persisted: true });
    delete globalThis.location;
    check(first === 0 && reloads === 1, `a page that comes back is loaded again (${first}, ${reloads})`);
  }
  { // window.goose cannot be replaced, and neither can its functions
    const t = await start(), G = t.window.goose, call = G.call;
    try { G.call = () => 'changed'; } catch { /* refused */ }
    try { t.window.goose = { call: () => 'changed' }; } catch { /* refused */ }
    check(t.window.goose === G && G.call === call, 'window.goose is fixed');
  }

  // ---------------------------------------------------------------- the key file
  { // one Argon2 run makes a wallet; a key file that asks for more than 64 MiB is refused before any run; a device
    // without the memory is told so in plain words
    argon = 0;
    const t = await start();
    check(argon === 1, `making a wallet runs Argon2 once (${argon})`);
    await t.call('wallet.lock');
    const file = data.get(KEY('keyfile'));
    data.set(KEY('keyfile'), file.replace('"m_kib": 65536', '"m_kib": 131072'));
    const big = await t.call('wallet.unlock', { password: PW });
    check(argon === 1 && /64 MiB/.test(big.error || ''), `a key file over 64 MiB is refused unopened (${big.error}; runs ${argon})`);
    data.set(KEY('keyfile'), file);
    noMemory = true;
    const none = await t.call('wallet.unlock', { password: PW });
    check(/memory/.test(none.error || ''), `out of memory is said in plain words (${none.error})`);
    noMemory = false;
    check(!(await t.call('wallet.unlock', { password: PW })).error, 'and the wallet opens when the memory is there');
  }

  // ---------------------------------------------------------------- two pools
  {
    const { t, a, requests, bodies, finish } = await pools();
    const s = await send(t);
    a.mine(); await t.tick();
    check(!s.error && kept() === 'in block 4' && bodies(a).length === 1, 'the primary takes the send');
    check(requests.every((r) => r.pool === a) && requests.some((r) => r.path === '/api/account') &&
      requests.some((r) => r.path === '/api/tx' && r.body === undefined), 'the send and its lookups stay at the primary');
    finish('both pools up');
  }
  { // Lose the primary at the POST boundary, on either side of it taking the bytes.
    for (const taken of [false, true]) {
      const { t, a, b, requests, bodies, finish } = await pools();
      const answer = a.answer.bind(a), when = taken ? 'after the POST' : 'before the POST arrives';
      a.answer = (url, body) => {
        if (!body) return answer(url, body);
        if (!taken) { a.down = -1; throw new TypeError('fetch failed'); }
        const reply = answer(url, body);
        a.down = -1;
        return reply;
      };
      await send(t);
      const post = requests.findIndex((r) => r.body !== undefined);
      check(requests.slice(0, post).some((r) => r.path === '/api/account') && bodies(a).length === 1 &&
        a.waiting.size === Number(taken) && requests.every((r) => r.pool === a) && kept() === 'on its way',
        `${when}: the send uses the primary's account number and never tries the backup`);
      await t.tick();
      check(b.waiting.size === 1 && bodies(b)[0] === bodies(a)[0], `${when}: the next look offers the saved bytes to the backup`);
      b.mine(); await t.tick();
      check(kept() === 'in block 4', `${when}: the backup shows its block`);
      finish(when);
    }
  }
  {
    const { t, a, b, finish } = await pools();
    await send(t); a.down = 502; b.blind = true;
    await t.tick(); a.mine(); await minutes(t, 12);
    check(b.asked.includes('/api/tx') && b.height < a.height && kept() === 'on its way' &&
      !t.events.some((e) => e.ev === 'refused'), 'the lagging backup never gives up on the send that landed at the primary');
    finish('primary mines while the backup lags');
  }
  {
    for (const away of [9, 30]) {
      const { t, a, b, bodies, finish } = await pools();
      await send(t); a.waiting.clear(); a.down = -1;
      for (const pool of [a, b]) pool.account(t.me).balance = 0n;
      now += 20 * MIN; await t.tick();
      check(bodies(b).length > 0, 'the first backup offer starts a new ten minutes');
      await minutes(t, away);
      check(kept() === 'on its way' && !t.events.some((e) => e.ev === 'refused'), `still on its way after ${away} minutes with no primary answer`);
      const asked = a.asked.length;
      a.down = 0; await t.tick();
      if (away === 9) {
        check(kept() === 'on its way', 'both say unknown, but the backup was first offered it only nine minutes ago');
        await minutes(t, 2);
      }
      check(a.asked.slice(asked).includes('/api/tx') && kept() === 'refused (not_taken)',
        'refused once both pools answer unknown and ten minutes have passed');
      a.mine(); b.mine();
      finish(`neither pool takes it after ${away} minutes away`, 0);
    }
  }
  {
    const { t, a, b, bodies, finish } = await pools();
    b.chainId = '22'.repeat(32);
    await send(t); a.down = 503;
    await minutes(t, 31);
    check(b.asked.includes('/api/status') && bodies(b).length === 0 && kept() === 'on its way' &&
      !t.events.some((e) => e.ev === 'refused'), 'a backup on another chain gets no POST and cannot cause a refusal');
    a.mine();
    finish('backup on another chain');
  }
  {
    const { t, a, b, bodies, finish } = await pools();
    await send(t); a.down = 504; await t.tick();
    check(bodies(b).length > 0 && kept() === 'on its way', 'the backup has the send during the outage');
    a.mine(); a.down = 0; b.down = -1; await t.tick();
    check(kept() === 'in block 4', 'the primary returns with the send in a block');
    b.down = 0; pass(a, b);
    finish('primary comes back with the block');
  }
  {
    const { t, a, b, bodies, finish } = await pools();
    await send(t); a.down = -1; b.blind = true; await t.tick();
    const first = bodies(), next = () => t.call('wallet.send', { to: other.address, amount: '1' });
    check(b.waiting.size === 1 && /not shown up/.test((await next()).error || '') && bodies().length === first.length &&
      kept() === 'on its way', 'a second send waits until the backup shows the first');
    b.blind = false;
    const s = await next();
    b.mine(); await t.tick();
    const second = bodies().slice(first.length);
    check(!s.error && b.account(otherHex).balance === COIN && new Set(second).size === 1, 'shown at the backup, the second send goes once to its own payee');
    finish('first send after the move', 1, first);
  }
  {
    const { t, a, b, bodies, finish } = await pools();
    await send(t); a.mine(); await t.tick();
    check(kept() === 'in block 4', 'the primary shows the send in its block before the move');
    a.down = 502; await minutes(t, 11);
    check(b.asked.includes('/api/account') && b.height < a.height && bodies(b).length === 0 &&
      kept() === 'in block 4', 'the backup below the block leaves the line in its block');
    finish('backup below the block');
  }
  {
    const { t, a, b, requests, finish } = await pools();
    await send(t); a.down = -1; b.account(t.me).balance = 0n; await t.tick();
    const at = (pool) => {
      const offered = requests.find((r) => r.pool === pool && r.body !== undefined);
      return JSON.stringify(JSON.parse(offered?.saved || '[]')[0]?.at || []);
    };
    check(at(a).includes(PRIMARY) && at(b).includes(PRIMARY) && at(b).includes(BACKUP), 'each pool is recorded before its POST');
    const raw = a.posts[0]?.raw;
    a.waiting.clear(); a.account(t.me).balance = 0n; a.down = 0; b.down = 504;
    fire(t, 'pagehide'); tabs = [];
    const u = await tab(true); await u.call('wallet.unlock', { password: PW }); await settle();
    await minutes(u, 12);
    check(kept() === 'on its way', 'reopened at the primary, the saved line still waits for the backup it was offered to');
    a.account(t.me).balance = 100n * COIN;
    if (raw) a.offer(raw);
    a.mine(); await u.tick();
    check(kept() === 'in block 4', 'the saved send can still land after reopening');
    finish('reopened during an outage');
  }
  // The backup got the send over the network and showed it, then went silent, and the primary lost it.
  for (const seen of ['waiting', 'in a block', 'in a block above its tip']) {
    const { t, a, b, bodies, finish } = await pools();
    await send(t); b.offer(a.posts[0].raw); a.down = -1;
    if (seen !== 'waiting') b.mine();
    if (seen === 'in a block above its tip') b.height--;
    await t.tick();
    a.waiting.clear(); a.account(t.me).balance = 0n; a.height = 9; a.down = 0; b.down = -1;
    await minutes(t, 13);
    check(bodies(b).length === 0 && kept() === 'on its way', `shown ${seen} by the silent backup, never offered to it: not refused without its word (${kept()})`);
    b.down = 0; b.height = 9; b.mine();
    finish(`shown ${seen} by the backup only`);
  }
  // The primary answers for its status, but not for the account or the lookup.
  for (const path of ['/api/account', '/api/tx']) {
    const { t, a, b, bodies, finish } = await pools(), source = async () => (await t.call('chain.status')).source;
    a.broken = { [path]: 500 };
    const s = await send(t); await t.tick();
    check(await source() === PRIMARY, `${path}: an ordinary refusal does not move the page`);
    a.broken[path] = 503; await t.tick();
    check(await source() === BACKUP && bodies(b).length === 0, `${path}: no answer moves the page, after the look in hand`);
    if (s.error) await send(t);
    await t.tick(); b.mine(); await t.tick();
    check(bodies(b).length === 1 && kept() === 'in block 4', `${path}: the send lands at the backup (${kept()})`);
    finish(`${path} fails at the primary`);
  }
  { // Only the next send's check saw the first send at the backup.
    const { t, a, b, bodies, finish } = await pools();
    await send(t); b.offer(a.posts[0].raw); a.down = -1;
    const second = await t.call('wallet.send', { to: other.address, amount: '1' });
    check(!second.error && bodies(b).length === 1 && bodies(b)[0] !== bodies(a)[0], 'the next send goes after seeing the first at the backup');
    a.waiting.clear(); a.account(t.me).balance = 0n; a.down = 0; b.down = -1;
    await minutes(t, 13);
    const [first] = JSON.parse(data.get(KEY('sends')));
    check(first.status === 'on its way' && first.at?.includes(BACKUP) && first.shown === now - 13 * MIN,
      `seen only by the next send: the first still waits for the silent backup, last shown at that send (${first.shown})`);
    a.down = -1; b.down = 0; b.mine(); await t.tick();
    check(kept().split(',')[0] === 'in block 4', 'the backup comes back and shows the first send in its block');
    const [next] = bodies(b);   // offered to the primary too, once the page is back there
    finish('seen only by the next send', 1, bodies().filter((x) => x !== next));
  }
  { // The look has read ready, but must wait for the send lock while the primary restarts.
    const { t, a } = await pools();
    await send(t); a.blind = true; now += 11 * MIN; await t.tick();
    let release, queued;
    const gate = new Promise((r) => { release = r; });
    const waiting = new Promise((r) => { queued = r; });
    const held = navigator.locks.request(KEY('sends'), () => gate);
    navigator.locks = { request: (name, fn) => { queued(true); return locks.request(name, fn); } };
    const look = t.tick();
    check(await Promise.race([waiting, look]), 'the look has reached the send lock');
    a.waiting.clear(); a.blind = false; a.ready = false;
    release(); await Promise.all([held, look]); navigator.locks = locks;
    check(kept() === 'on its way' && !t.events.some((e) => e.ev === 'refused'), 'readiness from before the lock cannot give up the send');
    a.ready = true; await t.tick();
    check(kept() === 'refused (not_taken)', 'once ready again, the primary still shows nothing and the send is refused');
  }
  for (const primaryMines of [true, false]) {
    // The backup only got the bytes from the network, and nobody looked there. The first send may be refused.
    // The next send takes the same number, so exactly one can land whichever pool mines first.
    const { t, a, b, requests } = await pools(), who = primaryMines ? 'primary' : 'backup';
    const first = await send(t, '3'); b.offer(a.posts[0].raw);
    a.waiting.clear(); a.account(t.me).balance = 2n * COIN;
    await minutes(t, 11);
    check(kept() === 'refused (not_taken)' && a.posts.length > 1 && a.waiting.size === 0 && requests.every((r) => r.pool === a),
      `${who} mines first: the primary refuses the bytes and the backup was never asked`);
    const next = await send(t);
    check(!next.error && a.waiting.get(next.id)?.nonce === 0n && b.waiting.get(first.id)?.nonce === 0n,
      `${who} mines first: the replacement takes the first send's number`);
    const winner = primaryMines ? a : b, loser = primaryMines ? b : a, waiting = loser.waiting;
    winner.mine(); pass(winner, loser); loser.waiting = waiting; loser.mine();
    check(paid(a, b) === 1 && winner.mined.has((primaryMines ? next : first).id), `${who} mines first: only its payment lands`);
  }
  { // The page closes during the outage, before the first offer to the backup.
    const { t, a, b, bodies, finish } = await pools();
    await send(t); a.down = -1;
    fire(t, 'pagehide'); tabs = [];
    check(bodies(b).length === 0, 'the backup has had no offer before the page closes');
    const u = await tab(true); await u.call('wallet.unlock', { password: PW }); await settle();
    check(bodies(b).length === 1 && bodies(b)[0] === bodies(a)[0], 'the reopened page offers the saved bytes to the backup');
    b.mine(); await u.tick();
    check(kept() === 'in block 4', 'the reopened page sees the payment land');
    finish('reopened before the first backup offer');
  }
  { // The other pool has to say unknown before the wallet can give up the send.
    const { t, a, b, requests } = await pools();
    await send(t); a.waiting.clear(); a.down = -1;
    for (const pool of [a, b]) pool.account(t.me).balance = 0n;
    await t.tick(); a.down = 0; b.down = -1; await t.tick(); b.down = 0;
    now += 11 * MIN; await t.tick();   // offer at the primary, so the next look can reach the refusal check
    const answer = b.answer.bind(b), fetch = globalThis.fetch;
    b.answer = (url, body) => new URL(url).pathname === '/api/tx' && !body ? { status: 'starting' } : answer(url, body);
    for (const [what, status] of [['an unrecognized status', 0], ['HTTP 500', 500], ['a non-JSON body', 200]]) {
      const asked = requests.length;
      b.broken = { '/api/tx': status };
      if (status === 200) globalThis.fetch = async (url, o) => {
        const reply = await fetch(url, o), { origin, pathname } = new URL(url);
        return origin === BACKUP && pathname === '/api/tx' && !posts(o) ? new Response('not JSON') : reply;
      };
      try { await t.tick(); } finally { globalThis.fetch = fetch; }
      check(requests.slice(asked).some((r) => r.pool === b && r.path === '/api/tx' && r.body === undefined) &&
        kept() === 'on its way', `the backup answers with ${what}: the send stays on its way`);
    }
    b.broken = {}; b.answer = answer; b.ready = false; await t.tick();
    check(kept() === 'on its way', 'the backup answers unknown while it is catching up: the send stays on its way');
    b.ready = true; await t.tick();
    check(kept() === 'refused (not_taken)', 'the backup finally answers unknown and the send is refused');
  }
  { // Two tabs look at once when the primary goes silent.
    const { t, a, b, bodies, finish } = await pools();
    await send(t);
    const u = await tab(true); await u.call('wallet.unlock', { password: PW }); await settle();
    a.down = -1; await Promise.all([t.tick(), u.tick()]);
    const [saved] = JSON.parse(data.get(KEY('sends')));
    check(saved.at?.length === 2 && saved.at.includes(PRIMARY) && saved.at.includes(BACKUP) &&
      bodies(b).length === 1 && bodies(b)[0] === bodies(a)[0], 'simultaneous looks leave both pools recorded and offer the bytes once to the backup');
    b.mine(); await t.tick();
    check(kept() === 'in block 4', 'the two tabs keep one payment in its block');
    finish('two tabs look during the outage');
  }
  { // The primary moves to another chain between the quote and the signing.
    const { t, a, b, bodies, finish } = await pools(), answer = a.answer.bind(a);
    a.answer = (url, body) => {
      const reply = answer(url, body);
      if (new URL(url).pathname === '/api/account') a.chainId = '22'.repeat(32);
      return reply;
    };
    const s = await send(t);
    check(/another chain/.test(s.error || '') && bodies().length === 0 && kept() === '', `nothing is signed or saved for a pool that left the chain (${s.error || 'sent'})`);
    const next = await send(t); b.mine();
    check(!next.error && bodies(a).length === 0, `the next try goes to the backup (${next.error || 'sent'})`);
    finish('the primary left the chain before the signing');
  }
  { // No answer about the first send does not count as shown.
    const { t, a, bodies, finish } = await pools();
    await send(t); a.broken = { '/api/tx': 503 };
    const next = await send(t, '2');
    check(/not shown up/.test(next.error || '') && bodies().length === 1, `the second send waits while the lookup of the first has no answer (${next.error || 'sent'})`);
    a.mine(); finish('no answer about the first send');
  }
  { // Made at the backup, which lost it. The primary has it from the network, and is asked though it was never given it.
    const { t, a, b, bodies, finish } = await pools();
    a.down = -1; await send(t); a.offer(b.posts[0].raw); a.down = 0;
    b.waiting.clear(); b.account(t.me).balance = 0n;
    await minutes(t, 13);
    check(bodies(a).length === 0 && kept() === 'on its way', `the primary shows it: not refused on the backup's word (${kept()})`);
    const [line] = JSON.parse(data.get(KEY('sends')));
    check(line.at.includes(PRIMARY) && now - line.shown < 3 * MIN, `the primary joins the pools that may have it, and its ten minutes start again (${line.shown})`);
    a.mine(); finish('made at the backup, kept by the primary');
  }

  const wrongChain = '22'.repeat(32);
  const stopAtPost = (a, taken = false) => {
    const answer = a.answer.bind(a);
    a.answer = (url, body) => {
      if (!body) return answer(url, body);
      a.answer = answer;
      const reply = taken ? answer(url, body) : null;
      a.down = -1;
      if (!taken) throw new TypeError('fetch failed');
      return reply;
    };
  };
  const readsSince = (requests, start = requests.length) => (pool, path = '/api/tx') =>
    requests.slice(start).some((r) => r.pool === pool && r.path === path && r.body === undefined);
  const noRefusal = (t) => !t.events.some((e) => e.ev === 'refused');

  { // The first backup offer does not wait for readiness.
    const { t, a, b, requests, bodies, finish } = await pools();
    stopAtPost(a); b.ready = false; await send(t);
    const asked = readsSince(requests); await t.tick();
    check(asked(a, '/api/status') && asked(b) && !a.posts.length && b.waiting.size === 1 &&
      bodies(b).length === 1 && bodies(b)[0] === bodies(a)[0] && kept() === 'on its way' && noRefusal(t),
      'the unready backup is asked and takes the original bytes at the next look');
    const mined = readsSince(requests); b.ready = true; b.mine(); await t.tick();
    check(mined(b) && kept() === 'in block 4', 'the ready backup shows the send in its block');
    finish('first offer while the backup is unready');
  }
  for (const taken of [true, false]) {
    const { t, a, b, requests, bodies, finish } = await pools(), what = taken ? 'retained by the primary' : 'retried at the primary';
    stopAtPost(a, taken); b.ready = false; b.blind = true;
    if (!taken) b.account(t.me).balance = 0n;
    const s = await send(t), away = readsSince(requests); await t.tick();
    await minutes(t, 12);
    check(away(a, '/api/status') && away(b) && bodies(b).length > 0 && a.waiting.has(s.id) === taken &&
      (taken || b.waiting.size === 0) && kept() === 'on its way' && noRefusal(t), `${what}: the unready backup says unknown for 12 minutes`);
    const back = readsSince(requests);
    now += 2 * MIN; a.down = 0; b.down = -1; await t.tick(); b.down = 0;
    check(back(b, '/api/status') && back(a) && a.waiting.has(s.id) && (taken || bodies(a).length > 1) &&
      kept() === 'on its way' && noRefusal(t), `${what}: the page looks at the recovered primary with the send waiting`);
    const mined = readsSince(requests); a.mine(); await t.tick();
    check(mined(a) && kept() === 'in block 4', `${what}: the primary shows its block`);
    finish(what);
  }
  for (const lost of [false, true]) {
    const { t, a, b, requests, bodies, finish } = await pools(), what = lost ? 'primary lost the send' : 'primary kept the send';
    stopAtPost(a, true); b.chainId = wrongChain;
    const s = await send(t), away = readsSince(requests);
    await minutes(t, lost ? 10 : 12);
    check(away(a, '/api/status') && away(b, '/api/status') && a.waiting.has(s.id) && !bodies(b).length &&
      kept() === 'on its way' && noRefusal(t), `${what}: the silent primary and wrong-chain backup leave the send on its way`);
    if (lost) { a.waiting.clear(); a.account(t.me).balance = 0n; }
    const back = readsSince(requests); a.down = 0; await t.tick();
    if (lost) { await minutes(t, 1); a.mine(); } else { a.mine(); await t.tick(); }
    check(back(a) && !bodies(b).length && (lost ? a.posts.length > 1 && !a.waiting.size && kept() === 'refused (not_taken)'
      : kept() === 'in block 4'), `${what}: the recovered primary ${lost ? 'says unknown and the send is refused' : 'shows its block'}`);
    finish(what, lost ? 0 : 1);
  }
  { // The backup took the bytes before it changed chains.
    const { t, a, b, requests, bodies, finish } = await pools();
    stopAtPost(a); const s = await send(t), offered = readsSince(requests);
    await t.tick();
    check(offered(b) && b.waiting.has(s.id) && bodies(b)[0] === bodies(a)[0], 'the backup takes the original bytes before changing chains');
    b.chainId = wrongChain; a.account(t.me).balance = 0n;
    a.down = 0; b.down = -1; await t.tick(); b.down = 0;
    const away = readsSince(requests); await minutes(t, 13);
    check(away(a) && away(b, '/api/status') && a.posts.length > 0 && !a.waiting.size && kept() === 'on its way' && noRefusal(t),
      'the ready primary says unknown, but the backup on another chain may still have the send');
    const back = readsSince(requests); a.down = -1; b.chainId = CHAIN; b.mine(); await t.tick();
    check(back(b) && kept() === 'in block 4', 'back on this chain, the backup shows its block');
    finish('backup changes chains after taking the send');
  }
  { // Returning to a primary below the backup's block leaves the line in its block.
    const { t, a, b, requests, finish } = await pools();
    stopAtPost(a); await send(t); const offered = readsSince(requests);
    await t.tick(); b.mine(); await t.tick();
    check(offered(b) && kept() === 'in block 4', 'the backup takes the send and shows it in block 4');
    const lower = readsSince(requests);
    a.down = 0; b.down = -1; await t.tick(); b.down = 0;
    check(lower(b, '/api/status') && lower(a, '/api/account') && !lower(a) && a.height < b.height && kept() === 'in block 4',
      'the page asks the lower primary for the account and keeps the line in the backup block');
    const caughtUp = readsSince(requests);
    pass(b, a); await t.tick();
    check(caughtUp(a) && kept() === 'in block 4', 'the primary catches up and shows the same block');
    finish('primary returns below the backup block');
  }
  { // One wallet follows both pools through the outage and makes a second payment.
    const { t, a, b, requests, bodies, finish } = await pools();
    stopAtPost(a, true); b.blind = true; b.ready = false;
    const first = await send(t), lagging = readsSince(requests);
    await t.tick();
    check(lagging(b) && b.waiting.has(first.id) && bodies(b)[0] === bodies(a)[0] && kept() === 'on its way', 'send 1 reaches the lagging backup');
    const showing = readsSince(requests);
    b.blind = false; b.ready = true; await minutes(t, 1);
    check(showing(b) && JSON.parse(data.get(KEY('sends')))[0]?.shown === now, 'the backup now shows send 1 waiting');
    const offChain = readsSince(requests); b.chainId = wrongChain; await t.tick();
    check(offChain(b, '/api/status') && offChain(a, '/api/status'), 'the page asks the wrong-chain backup and the silent primary');
    const back = readsSince(requests);
    a.down = 0; b.down = -1; a.mine(); await t.tick(); b.down = 0;
    check(back(b, '/api/status') && back(a) && kept() === 'in block 4', 'the silent backup gives way to the primary, which shows send 1 in its block');
    const caughtUp = readsSince(requests);
    b.chainId = CHAIN; pass(a, b); a.down = -1; await t.tick(); a.down = 0;
    check(caughtUp(b) && b.mined.get(first.id) === 4 && kept() === 'in block 4', 'the backup is back on this chain and shows send 1 in its block');
    const firstBytes = bodies(), s = await t.call('wallet.send', { to: other.address, amount: '1' }), mined = readsSince(requests);
    b.mine(); await t.tick();
    const secondPaid = new Set([a, b].flatMap((pool) => [...pool.blocks.values()].flat()).filter((x) => x.to === otherHex).map((x) => x.id));
    check(!s.error && bodies().length === firstBytes.length + 1 && b.posts.at(-1)?.id === s.id && mined(b) &&
      secondPaid.size === 1 && secondPaid.has(s.id) && kept() === 'in block 4,in block 5' && noRefusal(t),
      'send 2 goes out once at the backup and pays its own recipient once; both lines land without a refused event');
    finish('send 1 through both pools', 1, firstBytes);
  }
  { // The page moves to the backup while the send waits for its lock.
    const { t, a, b, requests, finish } = await pools();
    b.account(t.me).nonce = 5n;
    let status;
    navigator.locks = { request: async (name, fn) => {
      if (name === KEY('sends') && !status) {
        a.down = -1;
        try { status = await t.call('chain.status'); } finally { a.down = 0; }
      }
      return locks.request(name, fn);
    } };
    const s = await send(t).finally(() => { navigator.locks = locks; });
    const reads = requests.filter((r) => r.path === '/api/account');
    const offers = requests.filter((r) => r.body !== undefined);
    check(status?.source === BACKUP, 'the page moves to the backup before taking the lock');
    check(!s.error, 'the send succeeds after the page moves');
    check(reads.length === 2 && reads.every((r) => r.pool === a) && offers.length === 1 && offers[0].pool === a,
      'both account reads and the POST stay at the primary');
    check(a.posts[0]?.nonce === 0n, 'the posted send uses the primary account number');
    a.mine(); b.down = -1; await t.tick();
    check(kept() === 'in block 4', 'the primary shows the send in its block');
    finish('page moves while the send waits for its lock');
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}

console.log(`web wallet safer sends: ${ok} checks passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
