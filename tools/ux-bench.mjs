// Заміри в браузері: скільки чекає людина (від натискання до зміни екрана), сайт + сервер-імітація
// з затримкою кожного виклику як у Apps Script (API_DELAY_MS, типово 2000).
//   node tools/ux-bench.mjs                                  — поточна версія
//   WEB_DIR=<web> APPS_SCRIPT_DIR=<apps-script> node tools/ux-bench.mjs — інша (напр. витягнута з git)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8791, DBG = 9341, BASE = `http://localhost:${PORT}`;
const DELAY = process.env.API_DELAY_MS || '2000';
const browserPath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
process.on('exit', () => procs.forEach((p) => { try { p.kill(); } catch (e) { /* ок */ } }));
procs.push(spawn(process.execPath, [path.join(here, 'dev-server.mjs')], { env: { ...process.env, PORT: String(PORT), API_DELAY_MS: DELAY }, stdio: 'ignore' }));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-ux-'));
procs.push(spawn(browserPath, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DBG}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' }));
async function waitHttp(url) { for (let i = 0; i < 150; i++) { try { const r = await fetch(url); if (r.ok) return r; } catch (e) { /* ще ні */ } await sleep(100); } throw new Error(url); }
await waitHttp(BASE + '/');
const page = (await (await waitHttp(`http://127.0.0.1:${DBG}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, (m) => res(m.result)); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
async function waitFor(expr, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(`!!(${expr})`)) return; await sleep(20); } throw new Error('timeout ' + expr); }
await cdp('Runtime.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

// Час, поки умова не стане істинною, рахує сама сторінка (requestAnimationFrame), щоб не залежати від опитування.
const until = (cond) => `new Promise(function (res) { var t0 = performance.now(); (function f() { if (${cond}) res(Math.round(performance.now() - t0)); else requestAnimationFrame(f); })(); })`;
const cardShown = `document.querySelector('#sec-active .timer')`;
const idle = `!document.getElementById('btn-refresh').classList.contains('is-loading') && !document.body.classList.contains('is-pending')`;
const res = {};
const add = (k, v) => (res[k] = res[k] || []).push(v);

for (let round = 0; round < 3; round++) {
  // Вхід
  await cdp('Page.navigate', { url: BASE + '/?logout=1' });
  await sleep(300);
  await ev(`localStorage.clear(); true`);
  await cdp('Page.navigate', { url: BASE + '/' });
  await waitFor(`!document.getElementById('login-view').hidden`);
  await ev(`document.getElementById('login-login').value='ivan'; document.getElementById('login-password').value='dev-pass-123'; true`);
  add('Вхід: «Увійти» → головний екран', await ev(`(function(){ var p = ${until(cardShown)}; document.getElementById('login-submit').click(); return p; })()`));
  await waitFor(idle);
  // Повторне відкриття (вже увійшов)
  await cdp('Page.navigate', { url: BASE + '/' });
  await waitFor(cardShown);
  add('Відкриття сторінки → картка на екрані', Math.round(await ev(`performance.now()`)));
  await waitFor(idle);
  // Пауза (вікно вже відкрите, обрано причину) → картка зникла з «В роботі»
  await ev(`document.querySelector('[data-act=pause]').click(); true`);
  await waitFor(`!document.getElementById('sheet-root').hidden`);
  await ev(`[].filter.call(document.querySelectorAll('#sheet [data-pick]'), function(x){return x.textContent.indexOf('Сохне клей')===0})[0].click(); true`);
  add('Пауза: «Поставити на паузу» → екран змінився', await ev(`(function(){ var p = ${until(`!document.querySelector('#sec-active .timer')`)}; document.querySelector('#sheet [data-ok]').click(); return p; })()`));
  await waitFor(idle);
  // Продовжити своє
  add('Продовжити → картка в «В роботі»', await ev(`(function(){ var b=[].filter.call(document.querySelectorAll('.paused'), function(c){return c.textContent.indexOf('Д36')>=0})[0].querySelector('[data-act=resume]'); var p = ${until(cardShown)}; b.click(); return p; })()`));
  await waitFor(idle);
  // Наступний етап
  await ev(`document.querySelector('[data-act=next]').click(); true`);
  await waitFor(`!document.getElementById('sheet-root').hidden`);
  await ev(`[].filter.call(document.querySelectorAll('#sheet [data-pick]'), function(x){return x.textContent.indexOf('Ручна обрізка')===0})[0].click(); true`);
  add('Наступний етап → новий етап на екрані', await ev(`(function(){ var n=document.querySelector('.timer-box__stage').textContent; var p = ${until(`document.querySelector('.timer-box__stage') && document.querySelector('.timer-box__stage').textContent !== ${JSON.stringify('')} + n`)}; document.querySelector('#sheet [data-ok]').click(); return p; })()`));
  await waitFor(idle);
}
const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
console.log(`\nЗатримка кожного виклику сервера: ${DELAY} мс. Медіана з ${res[Object.keys(res)[0]].length} спроб, мс:`);
for (const [k, v] of Object.entries(res)) console.log('  ' + k.padEnd(46) + String(med(v)).padStart(6) + '   (' + v.join(', ') + ')');
ws.close();
process.exit(0);
