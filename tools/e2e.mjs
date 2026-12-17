// Перевірка застосунку в справжньому браузері (Edge/Chrome без вікна, через DevTools Protocol).
// Сам запускає tools/dev-server.mjs (імітація Apps Script) і проходить сценарії на ширині 390 px.
// Запуск: node tools/e2e.mjs        (BROWSER=шлях до chrome/msedge, якщо не знайдено)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8790, DBG = 9339;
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

const server = spawn(process.execPath, [path.join(here, 'dev-server.mjs')], { env: { ...process.env, PORT: String(PORT), API_DELAY_MS: '400' }, stdio: 'ignore' });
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
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });

await step('вхід: невірний пароль → «Невірний логін або пароль»', async () => {
  await goto('');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма входу');
  await ev(`document.getElementById('login-login').value='ivan'; document.getElementById('login-password').value='wrong'; true`);
  await click('#login-submit');
  await waitFor(`!document.getElementById('login-error').hidden`, 'помилка входу');
  assert((await text('#login-error')) === 'Невірний логін або пароль', await text('#login-error'));
});

await step('вхід: правильний пароль → головний екран одним викликом', async () => {
  await ev(`document.getElementById('login-password').value='dev-pass-123'; true`);
  await calls(true);
  await click('#login-submit');
  await waitFor(`document.querySelector('#sec-active .active__body .timer')`, 'картка «В роботі»');
  await sleep(300);
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.join(',') === 'login', 'виклики при вході: ' + c.join(','));
  assert((await text('#topbar-sub')).startsWith('Іван'), 'ім\'я в шапці');
  assert(await ev(`document.getElementById('btn-dashboard').hidden`), 'працівник не бачить «Дашборд»');
});

await step('головний екран: блоки, доступні за датою здачі, без прокрутки вбік', async () => {
  const nums = await ev(`[].map.call(document.querySelectorAll('.avail__title b'), function(b){return b.textContent}).join(',')`);
  assert(nums === 'Д31,Д38,Д40', 'доступні: ' + nums);
  assert((await text('.avail__due.is-overdue')).includes('прострочено'), 'Д31 прострочено');
  assert((await text('#sec-paused')).includes('Д17'), 'Д17 на паузі');
  assert(await ev(`document.documentElement.scrollWidth <= 390`), 'ширина ' + await ev('document.documentElement.scrollWidth'));
  const h = await ev(`Math.min.apply(null, [].map.call(document.querySelectorAll('#board button.btn'), function(b){return b.getBoundingClientRect().height}))`);
  assert(h >= 48, 'кнопки ≥ 48 px, найменша ' + h);
  const vis = await ev('document.visibilityState');
  const t1 = await text('.timer'); await sleep(2500); const t2 = await text('.timer');
  if (t1 === t2) throw new Error('таймер стоїть (' + vis + '): ' + t1);
  assert(t1 !== t2 && /^\d\d:\d\d:\d\d$/.test(t2), 'таймер іде: ' + t1 + ' → ' + t2);
});

await step('пошук за номером і замовником', async () => {
  await ev(`var s=document.getElementById('search'); s.value='38'; s.dispatchEvent(new Event('input')); true`);
  assert((await ev(`document.querySelectorAll('.avail__row').length`)) === 1, 'за номером 38');
  await ev(`var s=document.getElementById('search'); s.value='НЕОС'; s.dispatchEvent(new Event('input')); true`);
  assert((await text('.avail__title b')) === 'Д40', 'за замовником');
  await ev(`var s=document.getElementById('search'); s.value=''; s.dispatchEvent(new Event('input')); true`);
});

await step('Наступний етап: подвійне натискання створює один етап', async () => {
  await click('[data-act=next]');
  await waitFor(sheetOpen, 'вікно етапу');
  assert(await ev(`document.querySelector('#sheet [data-ok]').disabled`), 'без вибору кнопка неактивна');
  await clickText('#sheet [data-pick]', 'Ручна обрізка');
  assert((await text('#sheet [data-ok]')) === 'Почати етап 3 · Ручна обрізка', await text('#sheet [data-ok]'));
  await ev(`var b=document.querySelector('#sheet [data-ok]'); b.click(); b.click(); b.dispatchEvent(new MouseEvent('click',{bubbles:true})); true`);
  await waitFor(sheetClosed, 'вікно закрилось');
  assert((await text('.timer-box__stage')).includes('Етап 3 · Ручна обрізка'), await text('.timer-box__stage'));
  assert((await text('.done-stages summary')).includes('· 2'), await text('.done-stages summary'));
});

await step('Змінити тип відкритого етапу', async () => {
  await click('[data-act=edit-stage]');
  await waitFor(sheetOpen, 'вікно');
  assert(await ev(`document.querySelector('#sheet [data-pick][aria-pressed=true]').textContent === 'Ручна обрізка'`), 'поточний тип вибрано');
  await clickText('#sheet [data-pick]', 'Інше');
  assert(await ev(`document.querySelector('#sheet [data-ok]').disabled`), '«Інше» без тексту — неактивна');
  await ev(`var i=document.querySelector('[data-other-input]'); i.value='шліфування'; i.dispatchEvent(new Event('input')); true`);
  await click('#sheet [data-ok]');
  await waitFor(sheetClosed, 'закрилось');
  assert((await text('.timer-box__stage')).includes('Етап 3 · шліфування'), await text('.timer-box__stage'));
});

await step('Пауза: екран змінюється одразу, запит у фоні, інші дії заблоковані, без другого getBoard', async () => {
  await click('[data-act=pause]');
  await waitFor(sheetOpen, 'вікно паузи');
  await clickText('#sheet [data-pick]', 'Сохне клей');
  await setDelay(2000);
  await calls(true);
  const dt = await ev(`(function(){var t=performance.now(); document.querySelector('#sheet [data-ok]').click();
    return document.getElementById('sheet-root').hidden && !document.querySelector('#sec-active .timer') ? performance.now()-t : -1;})()`);
  assert(dt >= 0 && dt < 100, 'екран змінився одразу (мс): ' + dt);
  assert((await text('#sec-paused')).includes('сохне клей'), 'картка на паузі вже є');
  assert(await ev(`document.body.classList.contains('is-pending')`), 'дія зберігається у фоні');
  await ev(`document.querySelector('#sec-paused [data-act=resume]').click(); true`);
  assert(await ev(`document.getElementById('sheet-root').hidden && !document.querySelector('#sec-active .timer')`), 'під час збереження інша дія не спрацювала');
  await waitFor(`!document.body.classList.contains('is-pending')`, 'збережено', 6000);
  await setDelay(400);
  await sleep(200);
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.join(',') === 'pause', 'виклики: ' + c.join(','));
  assert(!(await ev(`!!document.querySelector('#sec-active .timer')`)), 'нічого не в роботі');
  assert((await text('#h-paused')).includes('2'), await text('#h-paused'));
  assert((await text('#sec-paused')).includes('сохне клей'), 'причина на картці');
});

await step('Почати інше (Д31)', async () => {
  await clickText('.avail__row', 'Д31');
  await ev(`[].filter.call(document.querySelectorAll('.avail__row'), function(r){return r.textContent.indexOf('Д31')>=0})[0].querySelector('[data-act=start]').click(); true`);
  await waitFor(sheetOpen, 'вікно етапу');
  await clickText('#sheet [data-pick]', 'Нарізання');
  await click('#sheet [data-ok]');
  await waitFor(sheetClosed, 'закрилось');
  assert((await text('#sec-active .order-title')).includes('Д31'), await text('#sec-active .order-title'));
  assert(!(await text('#available-list')).includes('Д31'), 'Д31 зник із доступних');
});

await step('Продовжити чуже (Д17), коли Д31 у роботі → «Вже є активне» → пауза Д31 і продовжити Д17', async () => {
  await ev(`[].filter.call(document.querySelectorAll('.paused'), function(c){return c.textContent.indexOf('Д17')>=0})[0].querySelector('[data-act=resume]').click(); true`);
  await waitFor(sheetOpen, 'вікно «Зараз у роботі»');
  assert((await text('#sheet-title')) === 'Зараз у роботі Д31', await text('#sheet-title'));
  await clickText('#sheet [data-pick]', 'Терміново');
  assert((await text('#sheet [data-ok]')) === 'Пауза Д31 і продовжити Д17', await text('#sheet [data-ok]'));
  await click('#sheet [data-ok]');
  await waitFor(sheetClosed, 'закрилось', 12000);
  assert((await text('#sec-active .order-title')).includes('Д17'), 'у роботі Д17');
  assert((await text('.timer-box__stage')).startsWith('Етап 4'), 'новий етап на Івана: ' + await text('.timer-box__stage'));
  assert((await text('#sec-paused')).includes('Д31') && (await text('#sec-paused')).includes('Д36'), 'Д31 і Д36 на паузі');
});

await step('Завершити Д17 з підсумком', async () => {
  await click('#sec-active [data-act=finish]');
  await waitFor(sheetOpen, 'вікно завершення');
  assert((await text('#sheet .stat__value')) === '4', 'етапів 4: ' + await text('#sheet .stat__value'));
  assert((await text('#sheet')).includes('(зараз)'), 'поточний етап позначено');
  await click('#sheet [data-ok]');
  await waitFor(sheetClosed, 'закрилось');
  assert(!(await text('#board')).includes('Д17'), 'Д17 зник з екрана');
});

await step('Немає зв\'язку → червона стрічка → «Повторити» з тим самим id', async () => {
  await fetch(BASE + '/__dev/offline?on=1');
  await ev(`[].filter.call(document.querySelectorAll('.paused'), function(c){return c.textContent.indexOf('Д36')>=0})[0].querySelector('[data-act=resume]').click(); true`);
  await waitFor(`!document.getElementById('net-banner').hidden`, 'стрічка «Немає зв\'язку»');
  assert((await text('#net-banner-text')) === 'Немає зв\'язку, дію не збережено', await text('#net-banner-text'));
  await fetch(BASE + '/__dev/offline?on=0');
  await click('#net-retry');
  await waitFor(`document.querySelector('#sec-active .order-title') && document.querySelector('#sec-active .order-title').textContent.indexOf('Д36')>=0 && !document.body.classList.contains('is-pending')`, 'Д36 у роботі після повтору');
  assert(await ev(`document.getElementById('net-banner').hidden`), 'стрічка зникла');
});

await step('Немає зв\'язку: екран повертається як був, «Повторити» з тим самим id не дублює дію', async () => {
  const before = await text('.timer-box__stage');
  const doneBefore = await text('.done-stages summary');
  await click('[data-act=next]');
  await waitFor(sheetOpen, 'вікно');
  await clickText('#sheet [data-pick]', 'Поклейка скотчу');
  await fetch(BASE + '/__dev/offline?on=1');
  // Перевірка в тому ж кроці, що й натискання: без зв'язку відкат настає за мілісекунди.
  const instant = await ev(`(function(){ document.querySelector('#sheet [data-ok]').click(); return document.querySelector('.timer-box__stage').textContent; })()`);
  assert(instant.includes('Поклейка скотчу'), 'одразу показано новий етап: ' + instant);
  await waitFor(`!document.getElementById('net-banner').hidden`, 'стрічка «Немає зв\'язку»');
  assert((await text('.timer-box__stage')) === before, 'відкат: ' + await text('.timer-box__stage'));
  await fetch(BASE + '/__dev/offline?on=0');
  await click('#net-retry');
  await waitFor(`document.querySelector('.timer-box__stage').textContent.indexOf('Поклейка скотчу')>=0 && !document.body.classList.contains('is-pending')`, 'після повтору');
  await click('#net-retry').catch(() => {});
  await sleep(800);
  const n = (s) => Number((s.match(/· (\d+)/) || [])[1] || 0);
  assert(n(await text('.done-stages summary')) === n(doneBefore) + 1, 'один новий етап: ' + doneBefore + ' → ' + await text('.done-stages summary'));
});

await step('Помилка сервера: відкат, повідомлення, екран оновлено', async () => {
  // Той самий працівник в іншій вкладці вже змінив етап → у цій вкладці current_stage_id застарів.
  await ev(`fetch('/api',{method:'POST',body:JSON.stringify({action:'nextStage',token:localStorage.getItem('postobrobka_token'),order_key:'2026-12/Д36',stage_type:'Ручна обрізка',client_action_id:'other-tab'})}).then(function(r){return r.text()})`);
  await click('[data-act=next]');
  await waitFor(sheetOpen, 'вікно');
  await clickText('#sheet [data-pick]', 'Поклейка плівки');
  await click('#sheet [data-ok]');
  await waitFor(`!document.getElementById('msg-banner').hidden`, 'повідомлення');
  assert((await text('#msg-banner-text')) === 'Стан змінився на іншому пристрої. Екран оновлено.', await text('#msg-banner-text'));
  assert(await ev(`document.getElementById('net-banner').hidden`), 'без «дію не збережено»');
  await waitFor(`document.querySelector('.timer-box__stage').textContent.indexOf('Ручна обрізка')>=0`, 'показано етап з іншої вкладки');
  await click('#msg-close');
});

await step('Після перезавантаження: одразу з пам\'яті, свіже без перемальовування, таймер той самий', async () => {
  const before = await text('.timer-box__stage');
  await setDelay(2500);
  await calls(true);
  await cdp('Page.navigate', { url: BASE + '/' });
  await waitFor(`document.querySelector('#sec-active .timer')`, 'картка з пам\'яті', 1500);
  const shownAt = await ev('performance.now()');
  assert(shownAt < 1500, 'показано за ' + Math.round(shownAt) + ' мс, до відповіді сервера');
  assert((await text('.timer-box__stage')) === before, 'етап: ' + await text('.timer-box__stage'));
  await ev(`window.__mut = 0; new MutationObserver(function(){window.__mut++}).observe(document.getElementById('sec-active'), {childList:true}); true`);
  await waitFor(`!document.getElementById('btn-refresh').classList.contains('is-loading')`, 'свіжий board', 6000);
  await sleep(200);
  assert((await ev('window.__mut')) === 0, 'свіжий board такий самий — картку не перемальовано');
  assert(/^00:00:0\d|^00:00:1\d/.test(await text('.timer')), 'таймер від збереженого моменту: ' + await text('.timer'));
  const c = (await calls(true)).filter((a) => a !== 'perf.log');
  assert(c.join(',') === 'getBoard', 'один виклик при відкритті: ' + c.join(','));
  await setDelay(400);
});

const refreshNow = () => ev(`document.dispatchEvent(new Event('visibilitychange')); true`);
const staleShown = `!document.getElementById('topbar-stale').hidden`;

await step('Фонове оновлення без зв\'язку, мережа піднялась за 2 с: тихий повтор, жодних стрічок', async () => {
  await waitFor(boardIdle, 'спокій');
  await calls(true);
  await fetch(BASE + '/__dev/offline?on=1');
  await refreshNow();
  await sleep(2000);
  await fetch(BASE + '/__dev/offline?on=0');
  await waitFor(`${boardIdle}`, 'оновлено', 12000);
  assert(await ev(`document.getElementById('net-banner').hidden && document.getElementById('msg-banner').hidden`), 'без червоної стрічки');
  assert(!(await ev(staleShown)), 'без «застарілі»');
  const c = (await calls(true)).filter((a) => a === 'getBoard').length;
  assert(c >= 1, 'повтор дійшов до сервера: ' + c);
});

await step('Фонове оновлення без зв\'язку довго → тихе «дані можуть бути застарілі», не «дію не збережено»', async () => {
  await fetch(BASE + '/__dev/offline?on=1');
  await refreshNow();
  await waitFor(staleShown, '«дані можуть бути застарілі»', 15000);
  assert((await text('#topbar-stale')) === 'Немає зв\'язку, дані можуть бути застарілі', await text('#topbar-stale'));
  assert(await ev(`document.getElementById('net-banner').hidden`), 'червоної стрічки немає');
  await fetch(BASE + '/__dev/offline?on=0');
  await refreshNow();
  await waitFor(`!(${staleShown})`, 'напис зник після успішного оновлення', 8000);
});

await step('Автооновлення раз на 30 с, «оновлено HH:MM» змінюється при кожному оновленні', async () => {
  await waitFor(boardIdle, 'спокій');
  const before = await text('#topbar-sub');
  await fetch(BASE + '/__dev/clock?min=7');
  await calls(true);
  const t0 = Date.now();
  await waitFor(`document.getElementById('topbar-sub').textContent !== ${JSON.stringify(before)}`, 'новий час у шапці', 36000);
  const waited = Date.now() - t0;
  await fetch(BASE + '/__dev/clock?min=0');
  assert((await calls(true)).includes('getBoard'), 'було автооновлення');
  assert(waited <= 32000, 'інтервал ≤ 30 с: ' + waited);
  await calls(true);
  await refreshNow();
  await waitFor(`${boardIdle}`, 'годинник назад');
  await sleep(200);
  await waitFor(`${boardIdle}`, 'годинник назад');
  assert((await calls(true)).includes('getBoard'), 'оновлено з правильним часом');
});

await step('Дата здачі всюди «ДД.ММ», без року', async () => {
  assert(!/\d\d\.\d\d\.\d{2,4}/.test(await text('#board')), 'знайдено дату з роком: ' + ((await text('#board')).match(/\d\d\.\d\d\.\d{2,4}/) || [])[0]);
});

await step('Стрічка «Додайте журнал за …» і новий журнал з меню: помилки, перевірка, підтвердження', async () => {
  await fetch(BASE + '/__dev/journal-month?m=2026-11');
  await goto('');
  await waitFor(`!document.getElementById('journal-banner').hidden`, 'жовта стрічка');
  assert((await text('#journal-banner-text')) === 'Додайте журнал за грудень 2026', await text('#journal-banner-text'));
  await waitFor(boardIdle, 'board');
  // Через меню
  await click('#btn-menu');
  assert(!(await ev(`document.getElementById('menu').hidden`)), 'меню відкрите');
  await click('[data-menu=journal]');
  await waitFor(sheetOpen, 'вікно «Новий журнал»');
  assert(await ev(`document.getElementById('menu').hidden`), 'меню закрилось');
  const type = (v) => ev(`var i=document.querySelector('#sheet [data-url]'); i.value=${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); true`);
  const errShown = `!document.querySelector('#sheet .sheet__error').hidden && !document.querySelector('#sheet [data-ok]').classList.contains('is-loading')`;
  await type('просто текст');
  await click('#sheet [data-ok]');
  await waitFor(errShown, 'помилка посилання');
  assert((await text('#sheet .sheet__error')).includes('не посилання на Google-таблицю'), await text('#sheet .sheet__error'));
  await type('https://docs.google.com/spreadsheets/d/DEC/edit');
  await click('#sheet [data-ok]');
  await waitFor(errShown, 'помилка «той самий»');
  assert((await text('#sheet .sheet__error')).includes('той самий журнал'), await text('#sheet .sheet__error'));
  await type('https://docs.google.com/spreadsheets/d/JAN/edit');
  await click('#sheet [data-ok]');
  await waitFor(`!document.querySelector('#sheet [data-result]').hidden`, 'результат перевірки');
  const res = await text('#sheet [data-result]');
  assert(res.includes('журнал СІЧЕНЬ 2027') && res.includes('січень 2027') && res.includes('«Прийнято в роботу»: 2'), res);
  assert((await text('#sheet [data-ok]')) === 'Підтвердити · журнал за січень 2027', await text('#sheet [data-ok]'));
  await click('#sheet [data-ok]');
  await waitFor(`document.getElementById('sheet-root').hidden`, 'вікно закрилось');
  assert((await text('#msg-banner-text')).includes('Журнал за січень 2027 додано'), await text('#msg-banner-text'));
  assert(await ev(`document.getElementById('journal-banner').hidden`), 'стрічка зникла');
  assert((await text('#available-list')).includes('січневий клієнт'), 'замовлення нового журналу в доступних');
  await click('#msg-close');
});

await step('Тема: перемикач і запам\'ятовування', async () => {
  const t0 = await ev(`getComputedStyle(document.body).backgroundColor`);
  await click('#btn-theme');
  const t1 = await ev(`getComputedStyle(document.body).backgroundColor`);
  assert(t0 !== t1, 'колір фону змінився');
  await goto('');
  await waitFor(`document.querySelector('#sec-active .timer')`, 'після перезавантаження');
  assert((await ev(`getComputedStyle(document.body).backgroundColor`)) === t1, 'тема збереглась');
  await click('#btn-theme');
});

await step('Адмін бачить «Дашборд»', async () => {
  await goto('?as=admin');
  await waitFor(`!document.getElementById('app-view').hidden && document.getElementById('topbar-sub').textContent.indexOf('Адмін')===0`, 'вхід адміна');
  assert(!(await ev(`document.getElementById('btn-dashboard').hidden`)), 'кнопка видима');
});

await step('Вийти → форма входу, токен прибрано', async () => {
  await click('#btn-menu');
  await click('#btn-logout');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма входу');
  assert(!(await ev(`localStorage.getItem('postobrobka_token')`)), 'токен прибрано');
  assert(!(await ev(`localStorage.getItem('postobrobka_board')`)), 'пам\'ять екрана витерто');
});

await step('Тимчасовий пароль: вхід → екран «Новий пароль» → робота; старий пароль більше не діє', async () => {
  const api = (b) => fetch(BASE + '/api', { method: 'POST', body: JSON.stringify(b) }).then((r) => r.json());
  const adm = (await api({ action: 'login', login: 'admin', password: 'dev-pass-123', with_board: false })).data.token;
  const r = await api({ action: 'adminUserPassword', token: adm, login: 'olena', password: 'Temp-pass-1' });
  assert(r.ok, 'тимчасовий пароль: ' + JSON.stringify(r));
  await ev(`document.getElementById('login-login').value='olena'; document.getElementById('login-password').value='Temp-pass-1'; true`);
  await click('#login-submit');
  await waitFor(`!document.getElementById('pass-view').hidden && document.getElementById('app-view').hidden`, 'екран нового пароля');
  await ev(`document.getElementById('pass-new').value='Olena-own-1'; document.getElementById('pass-again').value='Olena-own-2'; true`);
  await click('#pass-submit');
  await waitFor(`document.getElementById('pass-error').textContent.indexOf('не збігаються')>=0`, 'паролі не збігаються');
  await ev(`document.getElementById('pass-again').value='Olena-own-1'; true`);
  await click('#pass-submit');
  await waitFor(`!document.getElementById('app-view').hidden && document.querySelectorAll('#board .card, #board [data-key]').length`, 'головний екран');
  const old = await api({ action: 'login', login: 'olena', password: 'Temp-pass-1' });
  assert(old.error, 'тимчасовий більше не діє');
  const own = await api({ action: 'login', login: 'olena', password: 'Olena-own-1', with_board: false });
  assert(own.ok && !own.data.must_change, 'новий пароль діє');
  await click('#btn-menu');
  await click('#btn-logout');
  await waitFor(`!document.getElementById('login-view').hidden`, 'форма входу');
});

await step('Логотип: на вході — чорний у світлій темі, білий у темній; на головному екрані немає', async () => {
  const shown = () => ev(`[].filter.call(document.querySelectorAll('.login__logo'), function(i){return i.offsetWidth>0}).map(function(i){return i.getAttribute('src')+':'+i.offsetWidth+':'+(i.complete&&i.naturalWidth>0)}).join(',')`);
  await ev(`document.documentElement.setAttribute('data-theme','light'); true`);
  await waitFor(`[].some.call(document.querySelectorAll('.login__logo'), function(i){return i.offsetWidth>0 && i.complete && i.naturalWidth>0})`, 'логотип завантажився');
  assert((await shown()) === 'logo/aqua-print_black.png:200:true', 'світла: ' + await shown());
  await ev(`document.documentElement.setAttribute('data-theme','dark'); true`);
  await waitFor(`[].some.call(document.querySelectorAll('.login__logo'), function(i){return i.offsetWidth>0 && i.complete && i.naturalWidth>0})`, 'білий логотип завантажився');
  assert((await shown()) === 'logo/aqua-print_white.png:200:true', 'темна: ' + await shown());
  await ev(`document.documentElement.removeAttribute('data-theme'); localStorage.removeItem('postobrobka_theme'); true`);
  assert(!(await ev(`!!document.querySelector('#app-view img')`)), 'на головному екрані логотипа немає');
  assert((await ev(`fetch('manifest.webmanifest').then(function(r){return r.json()}).then(function(m){return m.icons.filter(function(i){return i.purpose==='maskable'}).length})`)) === 1, 'maskable у manifest');
});

await step('Без помилок JavaScript у консолі', async () => {
  const real = errors.filter((e) => !/Failed to load resource|ERR_EMPTY_RESPONSE|ERR_CONNECTION|fonts\.g/.test(e));
  assert(!real.length, real.join('\n   '));
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі перевірки в браузері пройдено');
ws.close();
cleanup();
process.exit(failed ? 1 : 0);
