// Локальний запуск застосунку без Google: web/ + /api на імітації Apps Script (gas-mock.mjs).
// Запуск: node tools/dev-server.mjs  →  http://localhost:8787/?as=ivan
// Дані тестові (журнали грудня/листопада з gas-mock.mjs); справжню таблицю не чіпає.
//
// Параметри сторінки (лише тут, у справжньому сайті їх немає):
//   ?as=ivan|olena|admin   — увійти без форми (пароль у всіх: dev-pass-123)
//   ?theme=dark|light      — тема
//   ?open=next|pause|finish|start|busy|edit — відкрити вікно після завантаження
// Дашборд (репозиторій postobrobka-dashboard поруч): http://localhost:8787/dashboard/?as=boss
//   (логін boss — роль manager; DASH_DIR — інша папка web/ дашборда)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { g, post, postRaw, dec, journals, Spreadsheet, Sheet, HEAD } from './gas-mock.mjs';

const PORT = Number(process.env.PORT || 8787);
const dashRoot = path.resolve(process.env.DASH_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'postobrobka-dashboard', 'web'));
const webRoot = process.env.WEB_DIR ? path.resolve(process.env.WEB_DIR) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');

// ---------- Тестові дані ----------
g('setup()');
g(`setSetting_('journal_current_url', 'https://docs.google.com/spreadsheets/d/DEC/edit');
   setSetting_('journal_current_month', '2026-12');
   setSetting_('journal_previous_url', 'https://docs.google.com/spreadsheets/d/NOV/edit');
   setSetting_('journal_previous_month', '2026-11');`);
dec.sheets[1].data.push(['Д38', 'Оля', 'фенікс', '12.12.2026', 'табличка з кишенею', 'табличка А4 з кишенею для листівок, 2 шт', 'Прийнято в роботу', '18.12', '', '', '', '', '']);
// Журнал січня для «Новий журнал» (посилання: https://docs.google.com/spreadsheets/d/JAN/edit)
journals['https://docs.google.com/spreadsheets/d/JAN/edit'] = new Spreadsheet('JAN', [new Sheet('Поточка', [HEAD,
  ['Д1', 'Оля', 'січневий клієнт', '02.01.2027', 'банер', '', 'Прийнято в роботу', '20.01', '', '', '', '', ''],
  ['Д2', 'Іра', 'ще один', '03.01.2027', 'стенд', '', 'Прийнято в роботу', '22.01', '', '', '', '', '']])], 'журнал СІЧЕНЬ 2027');
const PASS = 'dev-pass-123';
g(`addUser('ivan', '${PASS}', 'Іван', 'worker'); addUser('olena', '${PASS}', 'Олена', 'worker'); addUser('admin', '${PASS}', 'Адмін', 'admin');
   addUser('boss', '${PASS}', 'Керівник', 'manager');`);
g(`(function () {
  var db = db_(), now = Date.now();
  function t(minAgo) { return new Date(now - minAgo * 60000).toISOString().replace(/\\.\\d{3}Z$/, 'Z'); }
  function order(key, j, worker, login, state, startedMin) {
    return appendRow_(db.t('Orders'), { order_key: key, month: '2026-12', number: j.number, client: j.client, item: j.item,
      description: j.description, manager: j.manager, accepted_date: j.accepted, deadline: j.deadline, state: state,
      journal_closed: false, started_at: t(startedMin), finished_at: '', current_stage_id: '', work_sec: 0, wait_sec: 0,
      stages_count: 0, worker: worker, current_worker_login: login });
  }
  function stage(id, key, seq, type, from, to, worker) {
    appendRow_(db.t('Stages'), { stage_id: id, order_key: key, seq: seq, stage_type: type, custom_text: '',
      started_at: t(from), ended_at: to == null ? '' : t(to), work_sec: '', worker: worker, comment: '' });
  }
  var J = getJournal_(true).orders;
  // Д36 — у роботі в Івана: етап 1 36 хв, етап 2 іде 42 хв 15 с
  var o = order('2026-12/Д36', J['2026-12/Д36'], 'Іван', 'ivan', 'in_progress', 78.25);
  stage('s36-1', o.order_key, 1, 'Нарізання конструкції', 78.25, 42.25, 'Іван');
  stage('s36-2', o.order_key, 2, 'Поклейка плівки', 42.25, null, 'Іван');
  updateRow_(db.t('Orders'), o, { current_stage_id: 's36-2' });
  recalc_(db, o.order_key);
  // Д17 — на паузі 3 год 10 хв (поставила Олена), етап 3
  o = order('2026-12/Д17', J['2026-12/Д17'], 'Олена', 'olena', 'paused', 400);
  stage('s17-1', o.order_key, 1, 'Нарізання конструкції', 400, 330, 'Олена');
  stage('s17-2', o.order_key, 2, 'Приклеювання бортів', 330, 260, 'Олена');
  stage('s17-3', o.order_key, 3, 'Поклейка плівки', 260, null, 'Олена');
  appendRow_(db.t('Pauses'), { pause_id: 'p17', order_key: o.order_key, stage_id: 's17-3', reason: 'Сохне плівка', custom_reason: '',
    started_at: t(190), ended_at: '', duration_sec: '', worker: 'Олена', resumed_by: '' });
  updateRow_(db.t('Orders'), o, { current_stage_id: 's17-3' });
  recalc_(db, o.order_key);

  // Завершені замовлення для дашборда: [№, замовник, виріб, днів тому, кінець (хв від півночі UTC), етапи].
  // Етап: [тип, хвилин роботи, пауза?] — пауза посеред етапу {reason, at (хв від початку), min}.
  var done = [
    ['Д10', 'аплекс кар', 'несвітлова вивіска', 9, 810, [['Нарізання конструкції', 40], ['Поклейка плівки', 60], ['Ручна обрізка', 25, { reason: 'Сохне клей', at: 10, min: 40 }], ['Поклейка скотчу', 15]]],
    ['Д21', 'молодіжна платформа', 'ролап 2 шт', 8, 495, [['Поклейка плівки', 20], ['Ручна обрізка', 15]]],
    ['Д23', 'ратнівська', 'світлове лого', 1, 780, [['Нарізання конструкції', 35], ['Поклейка бортів плівкою', 40], ['Приклеювання бортів', 50, { reason: 'Сохне клей', at: 50, min: 105 }], ['Поклейка діодів', 70], ['Поклейка плівки', 55, null, 'з двох боків']]],
    ['Д25', 'зак сервіс', 'таблички 317 шт', 6, 960, [['Поклейка плівки', 180], ['Ручна обрізка', 90], ['Поклейка скотчу', 50]]],
    ['Д26', 'фенікс', 'стенд', 5, 600, [['Нарізання конструкції', 30], ['Поклейка плівки', 45, { reason: 'Чекаю матеріал', at: 20, min: 60 }]]],
    ['Д27', 'пром юа', 'наклейки 50 шт', 4, 720, [['Поклейка плівки', 25], ['Ручна обрізка', 20]]],
    ['Д28', 'неоскай', 'зразок', 4, 900, [['Поклейка плівки', 15]]],
    ['Д29', 'зак сервіс', 'таблички 120 шт', 2, 1000, [['Поклейка плівки', 120], ['Ручна обрізка', 80], ['Поклейка скотчу', 30, { reason: 'Інше', custom: 'обід', at: 10, min: 45 }]]],
    ['Д32', 'червоний хрест', 'стенд з кишенями', 0, 520, [['Нарізання конструкції', 45], ['Поклейка плівки', 60], ['Приклеювання бортів', 50, { reason: 'Сохне клей', at: 30, min: 110 }], ['Поклейка скотчу', 30]]],
    ['Д33', 'аплекс кар', 'табличка', 0, 560, [['Ручна обрізка', 20]]]
  ];
  var nowMs = Date.now();
  function iso(ms) { return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  done.forEach(function (d) {
    var day = new Date(nowMs - d[3] * 86400000);
    var end = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()) + d[4] * 60000;
    if (end > nowMs) end = nowMs - 60000 * (d[4] % 50 + 5);
    var total = d[5].reduce(function (s, st) { return s + st[1] + (st[2] ? st[2].min : 0); }, 0);
    var t = end - total * 60000;
    var key = '2026-12/' + d[0], run = 'run-' + d[0];
    appendRow_(db.t('Orders'), { order_key: key, month: '2026-12', number: d[0], client: d[1], item: d[2], description: '',
      manager: 'Оля', accepted_date: '', deadline: '', state: 'done', journal_closed: false, started_at: iso(t), finished_at: iso(end),
      current_stage_id: '', work_sec: 0, wait_sec: 0, stages_count: 0, worker: 'Іван', current_worker_login: '', run_id: run });
    d[5].forEach(function (st, i) {
      var id = 's-' + d[0] + '-' + (i + 1), p = st[2], len = st[1] + (p ? p.min : 0);
      appendRow_(db.t('Stages'), { stage_id: id, order_key: key, run_id: run, seq: i + 1, stage_type: st[0], custom_text: '',
        started_at: iso(t), ended_at: iso(t + len * 60000), work_sec: '', worker: i % 3 === 2 ? 'Олена' : 'Іван', comment: st[3] || '' });
      if (p) appendRow_(db.t('Pauses'), { pause_id: 'p-' + id, order_key: key, run_id: run, stage_id: id, reason: p.reason, custom_reason: p.custom || '',
        started_at: iso(t + p.at * 60000), ended_at: iso(t + (p.at + p.min) * 60000), duration_sec: '', worker: 'Іван', resumed_by: 'Іван' });
      t += len * 60000;
    });
    recalc_(db, key);
  });
  if (db.commit) db.commit();
})()`);
const tokens = {};
for (const u of ['ivan', 'olena', 'admin', 'boss']) tokens[u] = post({ action: 'login', login: u, password: PASS }).data.token;

// ---------- Сервер ----------
const devConfig = `
window.API_URL = '/api';
window.DASHBOARD_URL = '#dashboard';
(function () {
  var q = new URLSearchParams(location.search), T = ${JSON.stringify(tokens)};
  if (q.get('as') && T[q.get('as')]) { localStorage.setItem('postobrobka_token', T[q.get('as')]); localStorage.removeItem('postobrobka_user'); }
  if (q.get('theme')) document.documentElement.setAttribute('data-theme', q.get('theme'));
  var open = q.get('open');
  if (open) {
    var tries = 0, iv = setInterval(function () {
      var sel = { next: '[data-act=next]', pause: '[data-act=pause]', finish: '[data-act=finish]', edit: '[data-act=edit-stage]',
        start: '[data-act=start]', busy: '[data-act=start]' }[open];
      var b = sel && document.querySelector(sel);
      if (b || ++tries > 50) {
        clearInterval(iv);
        if (!b) return;
        b.click();
        var pick = function (txt) { var x = [].slice.call(document.querySelectorAll('#sheet [data-pick]')).filter(function (e) { return e.textContent.indexOf(txt) === 0; })[0]; if (x) x.click(); };
        if (open === 'next') pick('Ручна');
        if (open === 'pause') { pick('Інше'); var i = document.querySelector('[data-other-input]'); i.value = 'чекаємо фарбу для бортів'; i.dispatchEvent(new Event('input')); }
        if (open === 'busy') { pick('Поклейка плівки'); setTimeout(function () { document.querySelector('#sheet [data-ok]').click(); setTimeout(function () { pick('Терміново'); }, 50); }, 50); }
      }
    }, 100);
  }
})();
`;
let offline = false;
let delayMs = Number(process.env.API_DELAY_MS || 600); // як Apps Script: відповідь не миттєва
const apiLog = []; // дії, що прийшли на /api (для перевірки «один виклик»)
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // Імітація обриву зв'язку для перевірок: POST /__dev/offline?on=1|0
  if (url.pathname === '/__dev/offline') {
    offline = url.searchParams.get('on') === '1';
    res.writeHead(200); res.end(String(offline));
    return;
  }
  // Місяць поточного журналу (щоб побачити стрічку «Додайте журнал»): /__dev/journal-month?m=2026-11
  if (url.pathname === '/__dev/journal-month') {
    const m = String(url.searchParams.get('m') || '');
    if (/^\d{4}-\d{2}$/.test(m)) g(`setSetting_('journal_current_month', '${m}')`);
    res.writeHead(200); res.end(m);
    return;
  }
  // Extra «Прийнято в роботу» rows in the December journal for checks: /__dev/journal-extra?n=12 (0 — remove them). Numbers Д7xx.
  if (url.pathname === '/__dev/journal-extra') {
    const n = Math.min(50, Number(url.searchParams.get('n')) || 0);
    const sheet = dec.getSheets().find((x) => x.getName().trim() === 'Поточка');
    sheet.data = sheet.data.filter((r) => !/^Д7\d\d$/.test(String(r[0])));
    for (let i = 0; i < n; i++) {
      const day = 1 + (i * 3) % 28;
      sheet.data.push(['Д' + (700 + i), 'Оля', 'Перевірка ' + i, '01.12.2026', 'виріб ' + i, '', 'Прийнято в роботу',
        i % 5 === 4 ? '' : String(day).padStart(2, '0') + '.12', '', '', '', '', '']);
    }
    g(`CacheService.getScriptCache().remove(journalCacheKey_())`);
    res.writeHead(200); res.end(String(n));
    return;
  }
  // Demo data for checks: /__dev/demo?on=1 — seedDemoData(), ?on=0 — clearDemoData().
  if (url.pathname === '/__dev/demo') {
    const r = g(url.searchParams.get('on') === '1' ? 'JSON.stringify(seedDemoData())' : 'JSON.stringify(clearDemoData())');
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(r);
    return;
  }
  // Reset an order (all its rows) for checks: /__dev/reset?key=2026-12/Д31
  if (url.pathname === '/__dev/reset') {
    const key = String(url.searchParams.get('key') || '');
    if (/^[\d-]+\/[^'\\]+$/.test(key)) g(`resetOrder_('${key}')`);
    res.writeHead(200); res.end(key);
    return;
  }
  // Shift of the server clock for checks («оновлено HH:MM» changes): /__dev/clock?min=7 (0 — back).
  if (url.pathname === '/__dev/clock') {
    const min = Number(url.searchParams.get('min')) || 0;
    g(`nowIso_ = function () { return new Date(Date.now() + ${min * 60000}).toISOString().replace(/\\.\\d{3}Z$/, 'Z'); }`);
    res.writeHead(200); res.end(String(min));
    return;
  }
  // Затримка відповіді сервера: /__dev/delay?ms=3000. Журнал викликів: /__dev/calls (і ?reset=1).
  if (url.pathname === '/__dev/delay') { delayMs = Number(url.searchParams.get('ms')) || 0; res.writeHead(200); res.end(String(delayMs)); return; }
  if (url.pathname === '/__dev/calls') {
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(apiLog));
    if (url.searchParams.get('reset')) apiLog.length = 0;
    return;
  }
  if (url.pathname === '/api' && req.method === 'POST' && offline) {
    req.socket.destroy();
    return;
  }
  if (url.pathname === '/api' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { apiLog.push(JSON.parse(body).action); } catch (e) { apiLog.push('?'); }
      const delay = delayMs;
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(postRaw(body));
      }, delay);
    });
    return;
  }
  if (url.pathname === '/dashboard') { res.writeHead(302, { Location: '/dashboard/' + url.search }); res.end(); return; }
  if (url.pathname === '/dashboard/config.js') {
    res.writeHead(200, { 'Content-Type': types['.js'], 'Cache-Control': 'no-store' });
    res.end(`window.API_URL = '/api'; window.APP_URL = '/'; window.STORAGE_PREFIX = 'postobrobka_dash';
(function () { var q = new URLSearchParams(location.search), T = ${JSON.stringify(tokens)};
  if (q.get('as') && T[q.get('as')]) localStorage.setItem('postobrobka_dash_token', T[q.get('as')]);
  if (q.get('theme')) document.documentElement.setAttribute('data-theme', q.get('theme')); })();`);
    return;
  }
  if (url.pathname.startsWith('/dashboard/')) {
    const f = path.join(dashRoot, path.normalize(url.pathname.slice('/dashboard/'.length) || 'index.html').replace(/^([/\\])+/, ''));
    const file2 = url.pathname === '/dashboard/' ? path.join(dashRoot, 'index.html') : f;
    if (!file2.startsWith(dashRoot) || !fs.existsSync(file2) || fs.statSync(file2).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file2)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file2).pipe(res);
    return;
  }
  if (url.pathname === '/config.js') {
    res.writeHead(200, { 'Content-Type': types['.js'], 'Cache-Control': 'no-store' });
    res.end(devConfig);
    return;
  }
  const file = path.join(webRoot, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^([/\\])+/, ''));
  if (!file.startsWith(webRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => console.log(`Застосунок: http://localhost:${PORT}/?as=ivan  (логіни ivan, olena, admin; пароль ${PASS})`));
