// Conflicts between devices: an action from a stale screen must be refused (bad_state) and must change nothing.
// «Computer» — the browser tab; «phone» — the same worker logged in separately, calling the API directly.
// Run: node tools/e2e-conflicts.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8794, DBG = 9345;
const BASE = `http://localhost:${PORT}`;
const browserPath = process.env.BROWSER || [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find((p) => fs.existsSync(p));
if (!browserPath) { console.error('Не знайдено Chrome/Edge. Вкажіть BROWSER=…'); process.exit(2); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
function cleanup() { procs.forEach((p) => { try { p.kill(); } catch (e) { /* вже закрито */ } }); }
process.on('exit', cleanup);

const server = spawn(process.execPath, [path.join(here, 'dev-server.mjs')], { env: { ...process.env, PORT: String(PORT), API_DELAY_MS: '300' }, stdio: 'ignore' });
procs.push(server);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-e2e-'));
const browser = spawn(browserPath, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
procs.push(browser);

async function waitHttp(url, tries = 100) {
  for (let i = 0; i < tries; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch (e) { /* ще не готовий */ } await sleep(100); }
  throw new Error('Не відповідає: ' + url);
}
await waitHttp(BASE + '/');
const targets = await (await waitHttp(`http://127.0.0.1:${DBG}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let msgId = 0;
const pending = new Map(), errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
});
const cdp = (method, params = {}) => new Promise((res, rej) => {
  const id = ++msgId;
  pending.set(id, (m) => (m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('JS: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + '\n  у ' + expr.slice(0, 120));
  return r.result.value;
}
async function waitFor(expr, what, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(`!!(${expr})`)) return; await sleep(100); }
  throw new Error('Не дочекались: ' + what);
}
async function goto(q) {
  await cdp('Page.navigate', { url: BASE + '/' + q });
  await sleep(300);
  await waitFor(`document.readyState === 'complete'`, 'завантаження');
}
const click = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)}); if(!e) throw new Error('немає ' + ${JSON.stringify(sel)}); e.click(); return true;})()`);
const clickText = (sel, text) => ev(`(function(){var e=[].slice.call(document.querySelectorAll(${JSON.stringify(sel)})).filter(function(x){return x.textContent.indexOf(${JSON.stringify(text)})>=0;})[0]; if(!e) throw new Error('немає ' + ${JSON.stringify(sel + ' / ' + text)}); e.click(); return true;})()`);
const text = (sel) => ev(`(document.querySelector(${JSON.stringify(sel)})||{}).textContent||''`);
const sheetOpen = `!document.getElementById('sheet-root').hidden`;
// Вікно закрите і дія збережена (поки дія зберігається, інші кнопки заблоковані).
const sheetClosed = `document.getElementById('sheet-root').hidden && !document.body.classList.contains('is-pending')`;
const boardIdle = `!document.getElementById('btn-refresh').classList.contains('is-loading')`;

const calls = async (reset) => (await fetch(BASE + '/__dev/calls' + (reset ? '?reset=1' : ''))).json();
const setDelay = (ms) => fetch(BASE + '/__dev/delay?ms=' + ms);

let failed = 0;
async function step(name, fn) {
  try { await fn(); console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n   ' + e.message); }
}
function assert(c, m) { if (!c) throw new Error(m); }


await cdp('Runtime.enable');
await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });

const api = async (action, params = {}, token) => (await fetch(BASE + '/api', { method: 'POST', body: JSON.stringify({ action, token, client: 'v3', ...params }) })).json();
const phoneLogin = await api('login', { login: 'ivan', password: 'dev-pass-123', with_board: false });
const PHONE = phoneLogin.data.token;
let n = 0;
const aid = () => 'phone-' + Date.now() + '-' + (++n);
const phoneBoard = async () => (await api('getBoard', {}, PHONE)).data;
const orderState = async (key) => {
  const b = await phoneBoard();
  if (b.active && b.active.order_key === key) return { state: 'in_progress', stage: b.active.stage && b.active.stage.stage_id, stages: b.active.stages_count };
  const p = b.paused.find((o) => o.order_key === key);
  if (p) return { state: 'paused', stage: p.stage && p.stage.stage_id, stages: p.stages_count, pause: p.pause && p.pause.pause_id };
  return { state: 'gone' };
};
const msg = () => text('#msg-banner-text');
const msgShown = `!document.getElementById('msg-banner').hidden`;
const idle = `!document.body.classList.contains('is-pending') && document.getElementById('sheet-root').hidden`;
const used = []; // orders finished by the checks — reset when the test journal runs out
const activeKey = () => ev(`(document.querySelector('#sec-active [data-act=pause]')||{}).getAttribute ? document.querySelector('#sec-active [data-act=pause]').getAttribute('data-key') : ''`);

/** Fresh desktop screen with an order in progress (starts one if needed). */
async function desktopWithActive() {
  await goto('?as=ivan');
  await waitFor(`document.querySelector('#sec-active .card')`, 'екран');
  await waitFor(`!document.getElementById('btn-refresh').classList.contains('is-loading')`, 'дані');
  let key = await activeKey();
  if (!key) {
    let b = await phoneBoard();
    if (!b.paused.length && !b.available.length && used.length) {
      await fetch(BASE + '/__dev/reset?key=' + encodeURIComponent(used.shift()));
      b = await phoneBoard();
    }
    const p = b.paused.find((o) => o.current_worker_login === 'ivan') || b.paused[0];
    if (p) await api('resume', { order_key: p.order_key, client_action_id: aid() }, PHONE);
    else await api('start', { order_key: b.available[0].order_key, stage_type: b.stageTypes[0].name || b.stageTypes[0], client_action_id: aid() }, PHONE);
    await goto('?as=ivan');
    await waitFor(`document.querySelector('#sec-active [data-act=pause]')`, 'активне');
    await waitFor(`!document.getElementById('btn-refresh').classList.contains('is-loading')`, 'дані');
    key = await activeKey();
  }
  // Stop auto refresh from fixing the stale screen during the check.
  await ev(`window.__realSI = window.__realSI || window.setInterval; true`);
  return key;
}
async function pickAndOk(pickText) {
  await waitFor(sheetOpen, 'вікно');
  await ev(`(function(){var x=[].slice.call(document.querySelectorAll('#sheet [data-pick]')).filter(function(e){return e.textContent.indexOf(${JSON.stringify(pickText || '')})===0})[0] || document.querySelector('#sheet [data-pick]'); x.click(); return true})()`);
  await click('#sheet [data-ok]');
}

const CHANGED = 'Стан змінився на іншому пристрої. Екран оновлено.';

/** Desktop actions from the active card; each returns after the sheet's OK (or the click). */
const desktop = {
  nextStage: async () => { await click('#sec-active [data-act=next]'); await pickAndOk('Ручна'); },
  pause: async () => { await click('#sec-active [data-act=pause]'); await pickAndOk(); },
  finish: async () => { await click('#sec-active [data-act=finish]'); await waitFor(sheetOpen, 'вікно'); await click('#sheet [data-ok]'); },
  updateStage: async () => { await click('[data-act=edit-stage]'); await pickAndOk('Поклейка скотчу'); },
};

/** The order on the stale computer screen is refused: message, nothing changed on the server, screen refreshed. */
async function expectRefused(key, act, realState) {
  const before = await orderState(key);
  await calls(true);
  await ev(`document.getElementById('msg-banner').hidden = true; true`);
  await desktop[act]();
  await waitFor(msgShown, 'повідомлення', 8000);
  assert((await msg()) === CHANGED, act + ': повідомлення «' + await msg() + '»');
  assert(await ev(`document.getElementById('net-banner').hidden`), act + ': без «дію не збережено»');
  // Screen shows the real state right away (no waiting for the 30 s refresh).
  const shows = realState === 'paused'
    ? `!document.querySelector('#sec-active [data-act=pause]') && [].some.call(document.querySelectorAll('.paused'), function(c){return c.querySelector('[data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']')})`
    : `!document.querySelector('#sec-active [data-act=pause]') && !document.querySelector('[data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']')`;
  await waitFor(`${shows} && !document.body.classList.contains('is-pending')`, act + ': екран оновлено до «' + realState + '»', 6000);
  assert(JSON.stringify(await orderState(key)) === JSON.stringify(before), act + ': сервер змінився: ' + JSON.stringify(before) + ' → ' + JSON.stringify(await orderState(key)));
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.includes('getBoard'), act + ': після відмови екран оновлено запитом: ' + c.join(','));
}

const reasonOf = async () => (await phoneBoard()).pauseReasons[0];

for (const act of ['nextStage', 'pause', 'finish', 'updateStage']) {
  await step('пауза на телефоні → «' + act + '» на комп\'ютері: відмова, нічого не змінено', async () => {
    const key = await desktopWithActive();
    const st = await orderState(key);
    const r = await api('pause', { order_key: key, reason: await reasonOf(), expected: { state: 'in_progress', stage_id: st.stage }, client_action_id: aid() }, PHONE);
    assert(r.ok, 'телефон: пауза ' + JSON.stringify(r).slice(0, 200));
    await expectRefused(key, act, 'paused');
    assert((await orderState(key)).state === 'paused', 'лишилось на паузі');
  });
}

for (const act of ['nextStage', 'pause', 'finish', 'updateStage']) {
  await step('завершено на телефоні → «' + act + '» на комп\'ютері: відмова', async () => {
    const key = await desktopWithActive();
    const r = await api('finish', { order_key: key, expected: { state: 'in_progress' }, client_action_id: aid() }, PHONE);
    used.push(key);
    assert(r.ok, 'телефон: завершити ' + JSON.stringify(r).slice(0, 200));
    await expectRefused(key, act, 'done');
  });
}

await step('завершено на телефоні → «Продовжити» / «Завершити» з картки «На паузі» на комп\'ютері: відмова', async () => {
  for (const act of ['resume', 'finish']) {
    const key = await desktopWithActive();
    const st = await orderState(key);
    await api('pause', { order_key: key, reason: await reasonOf(), expected: { state: 'in_progress', stage_id: st.stage }, client_action_id: aid() }, PHONE);
    await goto('?as=ivan');
    await waitFor(`!document.getElementById('btn-refresh').classList.contains('is-loading') && document.querySelector('.paused [data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']')`, 'на паузі на комп\'ютері');
    const before = await orderState(key);
    assert((await api('finish', { order_key: key, expected: { state: 'paused', pause_id: before.pause }, client_action_id: aid() }, PHONE)).ok, 'телефон: завершити з паузи');
    used.push(key);
    const done = await orderState(key);
    await ev(`document.getElementById('msg-banner').hidden = true; true`);
    await ev(`[].filter.call(document.querySelectorAll('.paused [data-act=${act}]'), function(b){return b.getAttribute('data-key')===${JSON.stringify(key)}})[0].click(); true`);
    if (act === 'finish') { await waitFor(sheetOpen, 'вікно'); await click('#sheet [data-ok]'); }
    await waitFor(msgShown, act + ': повідомлення', 8000);
    assert((await msg()) === CHANGED, act + ': «' + await msg() + '»');
    await waitFor(`!document.querySelector('[data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']') && !document.body.classList.contains('is-pending')`, act + ': зникло з екрана', 6000);
    assert(JSON.stringify(await orderState(key)) === JSON.stringify(done), act + ': сервер не змінився');
  }
});

await step('продовжено і знову на паузі на телефоні → «Продовжити» зі старою паузою на комп\'ютері: відмова', async () => {
  const key = await desktopWithActive();
  let st = await orderState(key);
  await api('pause', { order_key: key, reason: await reasonOf(), expected: { state: 'in_progress', stage_id: st.stage }, client_action_id: aid() }, PHONE);
  await goto('?as=ivan');
  await waitFor(`!document.getElementById('btn-refresh').classList.contains('is-loading') && document.querySelector('.paused [data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']')`, 'на паузі');
  const p1 = (await orderState(key)).pause;
  assert((await api('resume', { order_key: key, expected: { state: 'paused', pause_id: p1 }, client_action_id: aid() }, PHONE)).ok, 'телефон: продовжити');
  st = await orderState(key);
  assert((await api('pause', { order_key: key, reason: await reasonOf(), expected: { state: 'in_progress', stage_id: st.stage }, client_action_id: aid() }, PHONE)).ok, 'телефон: знову пауза');
  const before = await orderState(key);
  await ev(`[].filter.call(document.querySelectorAll('.paused [data-act=resume]'), function(b){return b.getAttribute('data-key')===${JSON.stringify(key)}})[0].click(); true`);
  await waitFor(msgShown, 'повідомлення', 8000);
  assert((await msg()) === CHANGED, await msg());
  assert(JSON.stringify(await orderState(key)) === JSON.stringify(before), 'сервер не змінився (пауза не знята)');
  await waitFor(`!document.body.classList.contains('is-pending') && document.querySelector('.paused [data-key=' + JSON.stringify(${JSON.stringify(key)}) + ']')`, 'екран: на паузі');
});

await step('фонове оновлення в дорозі під час відмови: екран однаково оновлюється одразу', async () => {
  const key = await desktopWithActive();
  const st = await orderState(key);
  await api('pause', { order_key: key, reason: await reasonOf(), expected: { state: 'in_progress', stage_id: st.stage }, client_action_id: aid() }, PHONE);
  await setDelay(1500);
  await ev(`document.dispatchEvent(new Event('visibilitychange')); true`); // a refresh starts (slow)
  await sleep(100);
  await setDelay(300);
  await expectRefused(key, 'nextStage', 'paused');
});

await step('без помилок JavaScript у консолі', async () => {
  const real = errors.filter((e) => !/Failed to load resource|ERR_|fonts\.g/.test(e));
  assert(!real.length, real.join('\n   '));
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі перевірки конфліктів пройдено');
ws.close();
cleanup();
process.exit(failed ? 1 : 0);
