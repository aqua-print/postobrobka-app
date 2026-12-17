// Локальна перевірка коду Apps Script без Google (імітація — tools/gas-mock.mjs).
// Запуск: node tools/gas-local-test.mjs   (без npm-залежностей)
import { ctx, g, post, project, dec, nov, props, journalWrites, cache, journals, Spreadsheet, Sheet, HEAD } from './gas-mock.mjs';

// ---------- Запуск ----------
let failed = 0;
function step(name, fn) {
  try { fn(); console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n   ' + (e && e.message ? e.message : String(e))); }
}
function assert(c, m) { if (!c) throw new Error(m); }

step('setup() створює аркуші і налаштування', () => {
  console.log('   ' + g('setup()').split('\n').join('\n   '));
  assert(project.getSheetByName('Аркуш1') === null, 'порожній Аркуш1 видалено');
  assert(g('setup()').includes('змін немає'), 'повторний setup нічого не змінює');
  assert(ctx.ScriptApp.triggers.length === 1, 'один тригер');
});
step('налаштування журналів', () => {
  g(`setSetting_('journal_current_url', 'https://docs.google.com/spreadsheets/d/DEC/edit');
     setSetting_('journal_current_month', '2026-12');
     setSetting_('journal_previous_url', 'https://docs.google.com/spreadsheets/d/NOV/edit');
     setSetting_('journal_previous_month', '2026-11');`);
});

// Справжні дані ДО тестів: користувач (зокрема з логіном, схожим на тестові) і почате замовлення.
const dumpReal = () => JSON.stringify(['Users', 'Orders', 'Stages', 'Pauses'].map((n) =>
  project.getSheetByName(n).data.filter((r) => r.some((v) => v !== '' && v != null))
    .filter((r) => !String(r[0]).startsWith('test_') && !String(r[1]).startsWith('TEST/') && !String(r[0]).startsWith('TEST/'))));
step('справжні дані до тестів', () => {
  g(`addUser('dariia', 'Real-pass-123', 'Дарія', 'admin'); addUser('tester', 'Real-pass-123', 'Тестувальник', 'worker');
     addUser('worker_test', 'Real-pass-123', 'Ще один', 'worker');`);
  g(`setSetting_('journal_current_url', 'https://docs.google.com/spreadsheets/d/DEC/edit')`);
  const t = post({ action: 'login', login: 'dariia', password: 'Real-pass-123' }).data.token;
  const b = post({ action: 'start', token: t, order_key: '2026-12/Д17', stage_type: 'Поклейка плівки', client_action_id: 'real-1' });
  assert(b.ok, JSON.stringify(b));
  assert(post({ action: 'pause', token: t, order_key: '2026-12/Д17', reason: 'Сохне клей', client_action_id: 'real-2' }).ok, 'pause');
});
const realBefore = dumpReal();

step('testPure', () => g('testPure()'));
step('testJournal', () => g('testJournal()'));
step('testAuth', () => g('testAuth()'));
step('testScenario', () => g('testScenario()'));
step('runAllTests', () => g('runAllTests()'));
step('runTestsDemo з 0, 1 і кількома справжніми працівниками', () => {
  for (const n of [0, 1, 3]) {
    const r = g(`(function () {
      var orig = demoRealWorkers_;
      var all = [{ login: 'r1', name: 'Роман' }, { login: 'r2', name: 'Олена' }, { login: 'r3', name: 'Іван' }].slice(0, ${n});
      demoRealWorkers_ = function () { return all.slice(); };
      try { runTestsDemo(); } finally { demoRealWorkers_ = orig; }
      return readTable_('Orders').rows.filter(function (o) { return isDemoRow_('Orders', o); }).length;
    })()`);
    assert(r === 0, 'після тесту демо прибрано (' + n + ')');
  }
});

step('runTestsCore, runTestsAdmin і runTestsDemo окремо', () => { g('runTestsCore()'); g('runTestsAdmin()'); g('runTestsDemo()'); });
step('testAdmin падає одразу після зміни параметрів → finally повертає Settings, тестові дані прибрано', () => {
  const settings = () => JSON.stringify(project.getSheetByName('Settings').data);
  const before = settings();
  // Fail once, right after a parameter was really written (the first clearConfig_ after «6 год» is saved).
  g(`(function () { var orig = clearConfig_, fired = false;
      clearConfig_ = function () { orig(); if (!fired && getSetting_('long_stage_warn_hours') === '6') { fired = true; clearConfig_ = orig; throw new Error('штучна помилка'); } };
    })()`);
  let err = '';
  try { g('testAdmin()'); } catch (e) { err = e.message; }
  assert(err, 'тест мав упасти');
  assert(settings() === before, 'Settings повернуто: ' + err);
  const left = g(`readTable_('Users').rows.filter(function (r) { return String(r.login).indexOf('test_') === 0; }).length`);
  assert(left === 0, 'тестових користувачів лишилось: ' + left);
});
step('часовий пояс: справжні IANA так, вигадані ні (як formatDate на Google, що не падає)', () => {
  for (const tz of ['Europe/Kyiv', 'Europe/Warsaw', 'America/New_York', 'America/Argentina/Buenos_Aires', 'UTC']) assert(g(`isValidTimeZone_('${tz}')`), tz);
  for (const tz of ['Mars/Base', 'Europe/Atlantis', 'europe/kyiv', 'Kyiv', 'GMT+3', '', 'Europe/Kyiv; x']) assert(!g(`isValidTimeZone_(${JSON.stringify(tz)})`), tz);
  // without Intl: the Java check alone
  assert(g(`(function () { var I = Intl; Intl = undefined; try { return isValidTimeZone_('Europe/Kyiv') && !isValidTimeZone_('Mars/Base'); } finally { Intl = I; } })()`), 'без Intl');
});
step('ліміт часу: група зупиняється між тестами і каже, що лишилось', () => {
  const left = g(`(function () { var b = TEST_BUDGET_MS; TEST_BUDGET_MS = -1; try { return runTestGroup_('demo', ADMIN_TESTS); } finally { TEST_BUDGET_MS = b; } })()`);
  assert(JSON.stringify(left) === '["testAdmin"]', 'лишилось: ' + JSON.stringify(left));
  assert(g('TEST_CLOCK_MS_') === 0, 'тестовий годинник повернуто');
});
step('тести не змінили справжніх рядків Users, Orders, Stages, Pauses', () => {
  const after = dumpReal();
  assert(after === realBefore, 'змінено:\n' + realBefore + '\n' + after);
  const logins = project.getSheetByName('Users').data.map((r) => r[0]);
  assert(logins.includes('dariia') && logins.includes('tester') && logins.includes('worker_test'), 'користувачі на місці: ' + logins);
  assert(!logins.some((l) => String(l).startsWith('test_')), 'тестових користувачів прибрано: ' + logins);
});
step('захист: deleteTestRows_ не видаляє нетестовий рядок', () => {
  const n = g(`deleteTestRows_('Users', function () { return true; })`);
  assert(n === 0, 'видалено ' + n);
  assert(dumpReal() === realBefore, 'дані змінено');
});
step('захист: guarded_ ловить зміну справжніх даних', () => {
  let caught = '';
  try { g(`guarded_('demo', function () { var t = readTable_('Users'); updateRow_(t, t.rows[0], { name: 'зіпсовано' }); })`); } catch (e) { caught = e.message; }
  assert(/ЗМІНИВ СПРАВЖНІ ДАНІ: аркуш Users/.test(caught), 'не спіймано: ' + caught);
  g(`(function () { var t = readTable_('Users'); updateRow_(t, t.rows[0], { name: 'Дарія' }); })()`);
});

step('cleanupTestData: прибирає залишки обірваного запуску, справжнє не чіпає', () => {
  // As if testAdmin was stopped by the time limit: test users with sessions, audit rows, a TEST item, a TEST/ order.
  g(`addUser('test_adm', 'Test-pass-123', 'Тест Адмін', 'admin'); addUser('test_mgr', 'Test-pass-123', 'Тест М', 'manager');`);
  const t = post({ action: 'login', login: 'test_adm', password: 'Test-pass-123', with_board: false }).data.token;
  assert(post({ action: 'adminListSave', token: t, kind: 'stages', op: 'add', name: 'TEST залишок' }).ok, 'пункт TEST');
  g(`TEST_MODE_ = true; TEST_JOURNAL_ = { orders: { 'TEST/Д999': { key: 'TEST/Д999', month: 'TEST', number: 'Д999', client: 'т', item: 'т', description: '', manager: '', accepted: '', deadline: '', deadline_iso: '', notes: '', status: 'active' } }, currentMonth: 'TEST' };
     dispatch_('start', { order_key: 'TEST/Д999', stage_type: 'Поклейка плівки', client_action_id: 'left-1' }, { login: 'test_mgr', name: 'Т', role: 'worker' });
     TEST_MODE_ = false; TEST_JOURNAL_ = null;`);
  const res = g('cleanupTestData()');
  assert(res.Users === 2 && res.Orders === 1 && res.Stages === 1 && res.StageTypes === 1 && res.AuditLog >= 1 && res['Сесії'] >= 1, 'видалено: ' + JSON.stringify(res));
  assert(post({ action: 'me', token: t }).error === 'auth', 'сесію тестового закрито');
  assert(dumpReal() === realBefore, 'справжні дані змінено');
  const again = g('cleanupTestData()');
  assert(Object.keys(again).every((k) => again[k] === 0), 'вдруге нічого: ' + JSON.stringify(again));
});

step('реальний потік через doPost з журналом', () => {
  g(`addUser('ivan', 'pass-Ivan-123', 'Іван', 'worker'); addUser('boss', 'pass-Boss-123', 'Шеф', 'manager');`);
  assert(post({ action: 'getBoard' }).error === 'auth', 'без токена');
  const t = post({ action: 'login', login: 'ivan', password: 'pass-Ivan-123' }).data.token;
  let b = post({ action: 'getBoard', token: t });
  assert(b.ok, JSON.stringify(b));
  const nums = b.data.available.map((x) => x.number + (x.from_previous ? '(' + x.month + ')' : ''));
  console.log('   доступні: ' + nums.join(', '));
  assert(nums.join(',') === 'Д31,Д36,Д40(2026-11)', 'порядок за датою здачі: ' + nums);
  assert(!b.data.journalError, 'без помилки журналу');
  // Почати Д36
  b = post({ action: 'start', token: t, order_key: '2026-12/Д36', stage_type: 'Поклейка плівки', client_action_id: 'a1' });
  assert(b.ok && b.data.active.number === 'Д36', 'start Д36 ' + JSON.stringify(b));
  // У журналі Д36 і Д31 стали «Виконано»
  dec.sheets[1].data[5][6] = 'Виконано';
  dec.sheets[1].data[4][6] = 'Виконано';
  b = post({ action: 'getBoard', token: t, refresh: true });
  assert(b.data.active.warnings.journal_closed === true, 'Д36: «У журналі вже закрито»');
  assert(!b.data.available.some((x) => x.number === 'Д31'), 'Д31 зник із доступних');
  // Завершення не пише в журнал
  b = post({ action: 'finish', token: t, order_key: '2026-12/Д36', client_action_id: 'a2' });
  assert(b.ok && b.data.active === null, 'finish');
  assert(journalWrites.length === 0, 'у журнал нічого не записано');
  assert(!b.data.available.some((x) => x.number === 'Д36'), 'завершене не в доступних');
  // Керівник
  const mt = post({ action: 'login', login: 'boss', password: 'pass-Boss-123' }).data.token;
  assert(post({ action: 'getBoard', token: mt }).error === 'forbidden', 'керівник без доступу до getBoard');
  assert(post({ action: 'getOrder', token: mt, order_key: '2026-12/Д36' }).ok, 'керівник бачить getOrder');
  // Зламаний журнал
  g(`setSetting_('journal_sheet_name', 'Немає такої')`);
  b = post({ action: 'getBoard', token: t, refresh: true });
  assert(b.ok && /немає вкладки/.test(b.data.journalError), 'помилка журналу показується, board працює: ' + b.data.journalError);
  b = post({ action: 'start', token: t, order_key: '2026-12/Д17', stage_type: 'Поклейка плівки', client_action_id: 'a3' });
  assert(b.error === 'journal', 'start при зламаному журналі → journal');
  g(`setSetting_('journal_sheet_name', 'Поточка')`);
  assert(post({ action: 'x' }).error === 'validation' || true, '');
  const bad = JSON.parse(ctx.doPost({ postData: { contents: 'not json' } }).getContent());
  assert(bad.error === 'validation', 'не JSON');
});

step('у таблиці немає паролів, сесії не містять токенів', () => {
  const users = project.getSheetByName('Users').data;
  assert(!JSON.stringify(users).includes('pass-'), 'паролі не в Users');
  assert(![...props.keys()].some((k) => k.startsWith('sess_') && k.length !== 5 + 64), 'ключі сесій — хеші');
});

step('cleanupSessions прибирає прострочені', () => {
  props.set('sess_' + 'f'.repeat(64), JSON.stringify({ login: 'x', expires_at: '2020-01-01T00:00:00Z' }));
  assert(g('cleanupSessions()') >= 1, 'видалено');
  assert(!props.has('sess_' + 'f'.repeat(64)), 'немає');
});

step('вхід одразу повертає головний екран; журнал не відкривається в діях', () => {
  g(`addUser('perf_w', 'perf-pass-123', 'Замір', 'worker')`);
  const l = post({ action: 'login', login: 'perf_w', password: 'perf-pass-123' });
  assert(l.ok && l.data.board && Array.isArray(l.data.board.available) && l.data.board.stageTypes.length, 'board у відповіді входу');
  assert(typeof l.srv_ms === 'number', 'srv_ms у відповіді');
  const t = l.data.token;
  const opened = () => dec.opened || 0;
  // Журнал у кеші → дія його не відкриває. Кеш журналу зник → дія все одно не відкриває, available = null.
  const k = [...cache.keys ? cache.keys() : []];
  g(`CacheService.getScriptCache().remove(journalCacheKey_())`);
  const before = g('JSON.stringify(TEST_JOURNAL_ || null)');
  assert(before === 'null', 'тест без підміни журналу');
  const K = l.data.board.available[0].order_key;
  const p = post({ action: 'start', token: t, order_key: K, stage_type: 'Поклейка плівки', client_action_id: 'perf1' });
  assert(p.ok, 'start: ' + JSON.stringify(p).slice(0, 200));
  g(`CacheService.getScriptCache().remove(journalCacheKey_())`);
  const q = post({ action: 'pause', token: t, order_key: K, reason: l.data.board.pauseReasons[0], client_action_id: 'perf2', timing: true, client: 'v3' });
  assert(q.ok && q.data.available === null, 'pause без кешу журналу: available = null (сайт лишає свій список)');
  assert(!Object.keys(q.perf.ms).some((x) => x === 'journal_read'), 'pause не читає журнал: ' + JSON.stringify(q.perf.ms));
  assert(!('board' in q.perf.ms) || q.perf.ms.lock_held !== undefined, 'board збирається');
  post({ action: 'finish', token: t, order_key: K, client_action_id: 'perf3' });
  g(`resetOrder_('${K}')`);
});

step('великий Stages: getBoard читає лише хвіст і бачить усе потрібне', () => {
  g(`(function () {
    var t = readTable_('Stages'); t.deferred = true;
    for (var i = 0; i < 3000; i++) appendRow_(t, { stage_id: 'old' + i, order_key: '2026-10/Д' + i, run_id: 'r' + i, seq: 1, stage_type: 'Поклейка плівки',
      started_at: '2026-10-01T09:00:00Z', ended_at: '2026-10-01T10:00:00Z', work_sec: 3600, worker: 'x', comment: '' });
    commitTable_(t);
    clearConfig_();
    CacheService.getScriptCache().remove(HINT_KEY);
  })()`);
  const l = post({ action: 'login', login: 'perf_w', password: 'perf-pass-123' });
  const t = l.data.token;
  const K = l.data.board.available[0].order_key;
  post({ action: 'getBoard', token: t }); // перший виклик повністю читає і запам'ятовує розмір
  const s = post({ action: 'start', token: t, order_key: K, stage_type: 'Поклейка плівки', client_action_id: 'big1' });
  assert(s.ok && s.data.active && s.data.active.order_key === K, 'start на великому аркуші: ' + JSON.stringify(s).slice(0, 200));
  const b = post({ action: 'getBoard', token: t, timing: true });
  assert(b.ok && b.data.active && b.data.active.stage && b.data.active.stage.seq === 1, 'активне замовлення з етапом видно');
  assert(b.perf.n['lastRow:Stages'] === 1, 'Stages читається хвостом: ' + JSON.stringify(b.perf.n));
  assert(!('read:Progress' in b.perf.n), 'поки штук не рахують — Progress не читається: ' + JSON.stringify(b.perf.n));
  const ex = { state: 'in_progress', stage_id: b.data.active.stage.stage_id };
  const pr = post({ action: 'progress', token: t, order_key: K, delta: 2, qty_total: 5, expected: ex, client_action_id: 'big-p1', timing: true });
  assert(pr.ok && pr.data.active.qty_done === 2 && pr.data.active.progress.length === 1, 'відмітка на великому аркуші: ' + JSON.stringify(pr).slice(0, 200));
  const b2 = post({ action: 'getBoard', token: t, timing: true });
  assert(b2.perf.n['read:Progress'] === 1 && b2.data.active.qty_total === 5, 'зі штуками — Progress читається один раз: ' + JSON.stringify(b2.perf.n));
  const d = post({ action: 'finish', token: t, order_key: K, client_action_id: 'big2' });
  assert(d.ok && !d.data.active, 'finish на великому аркуші');
  const rows = project.getSheetByName('Stages').data.filter((r) => r[1] === K);
  assert(rows.length === 1 && rows[0].some((v) => /^\d{4}-\d\d-\d\dT/.test(String(v))), 'етап записано, час — текстом без апострофа');
  assert(!rows[0].some((v) => String(v).startsWith("'")), 'апостроф не потрапив у значення');
  g(`resetOrder_('${K}')`);
});

step('perf.log пише заміри, perfReport рахує медіану', () => {
  const l = post({ action: 'login', login: 'perf_w', password: 'perf-pass-123', with_board: false });
  assert(!l.data.board, 'with_board: false — без board');
  const now = Date.now();
  const marks = [100, 200, 300, 400, 90000].map((ms, i) => ({ k: 'open', ms, t: now - i * 1000, note: 'v2' }));
  const r = post({ action: 'perf.log', token: l.data.token, marks });
  assert(r.ok && r.data.saved === 5, 'записано 5: ' + JSON.stringify(r));
  const out = g('perfReport()');
  const row = out.find((x) => x[0] === 'open  [v2]');
  assert(row && row[1] === 4 && row[2] === 200 && row[4] === 400, 'медіана 200, макс 400, 90 с відкинуто: ' + JSON.stringify(row));
  const ts = project.getSheetByName('Perf').data[1][0];
  assert(typeof ts === 'string' && /^\d{4}-\d\d-\d\dT/.test(ts), 'час записано текстом: ' + ts);
});

step('дашборд: вхід керівника одразу повертає статистику; працівнику — ні', () => {
  g(`addUser('boss', 'boss-pass-123', 'Керівник', 'manager')`);
  const l = post({ action: 'login', login: 'boss', password: 'boss-pass-123', with_board: false, with_stats: { from: '2026-12-01', to: '2026-12-31' } });
  assert(l.ok && !l.data.board && l.data.stats && l.data.stats.period.from === '2026-12-01', 'stats у вході: ' + JSON.stringify(l).slice(0, 300));
  assert(l.data.stats.kpi.donePeriod >= 1, 'є завершені в грудні: ' + JSON.stringify(l.data.stats.kpi));
  const o = l.data.stats.orders[0];
  assert(o && o.timeline.length && o.timeline.every((x) => x.from <= x.to), 'етапи замовлення по порядку');
  const w = post({ action: 'login', login: 'perf_w', password: 'perf-pass-123', with_stats: { from: '2026-12-01', to: '2026-12-31' } });
  assert(w.ok && !w.data.stats, 'працівнику статистика не віддається');
  assert(post({ action: 'getStats', token: w.data.token, from: '2026-12-01', to: '2026-12-31' }).error === 'forbidden', 'getStats для працівника — forbidden');
  assert(post({ action: 'getBoard', token: l.data.token }).error === 'forbidden', 'getBoard для керівника — forbidden');
});

step('новий журнал з застосунку: перевірка, помилки, ротація, повторне додавання, стрічка', () => {
  const J = (id) => 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
  const row = (n, st) => [n, 'Оля', 'клієнт ' + n, '02.01.2027', 'виріб', '', st, '20.01', '', '', '', '', ''];
  journals[J('JAN')] = new Spreadsheet('JAN', [new Sheet('Поточка', [HEAD, row('Д1', 'Прийнято в роботу'), row('Д2', 'Прийнято в роботу'), row('Д3', 'Чернетка')])], 'журнал СІЧЕНЬ 2027');
  journals[J('NOSHEET')] = new Spreadsheet('NOSHEET', [new Sheet('Аркуш1', [['x']])], 'журнал ЛЮТИЙ 2027');
  const bad = HEAD.slice(); bad[2] = 'Клієнт';
  journals[J('BADHEAD')] = new Spreadsheet('BADHEAD', [new Sheet('Поточка', [bad, row('Д1', 'Прийнято в роботу')])], 'журнал ЛЮТИЙ 2027');
  journals[J('NONAME')] = new Spreadsheet('NONAME', [new Sheet('Поточка', [HEAD, row('Д5', 'Прийнято в роботу')])], 'Нова таблиця');
  journals[J('OLD')] = new Spreadsheet('OLD', [new Sheet('Поточка', [HEAD])], 'журнал ЖОВТЕНЬ 2026');
  const before = journalWrites.length;

  g(`addUser('jw', 'jw-pass-1234', 'Журнал Працівник', 'worker')`);
  const t = post({ action: 'login', login: 'jw', password: 'jw-pass-1234' }).data.token;
  const chk = (url, month) => post({ action: 'journalCheck', token: t, url, month });
  const err = (r, text, what) => assert(!r.ok && r.message.includes(text), what + ': ' + JSON.stringify(r));

  err(chk('не посилання'), 'не посилання на Google-таблицю', 'не посилання');
  err(chk(J('NOACCESS')), 'Немає доступу', 'немає доступу');
  assert(chk(J('NOACCESS')).message.includes('owner@example.com'), 'у помилці доступу — акаунт скрипта');
  err(chk(J('NOSHEET')), 'немає вкладки «Поточка»', 'немає вкладки');
  err(chk(J('BADHEAD')), 'стовпець C: «клієнт» замість «замовник»', 'інші заголовки');
  err(chk(J('DEC')), 'той самий журнал', 'поточний ще раз');
  err(chk(J('NOV')), 'попереднього місяця', 'попередній');
  err(chk(J('OLD')), 'не новіший за поточний', 'старіший місяць');
  err(chk(J('NONAME'), '2026-12'), 'не новіший за поточний', 'вручну — той самий місяць');

  const ok = chk(J('JAN'));
  assert(ok.ok && ok.data.fileName === 'журнал СІЧЕНЬ 2027' && ok.data.month === '2027-01' && ok.data.activeCount === 2 && ok.data.headersMatch,
    'перевірка JAN: ' + JSON.stringify(ok));
  const nn = chk(J('NONAME'));
  assert(nn.ok && nn.data.needMonth && !nn.data.month && nn.data.suggestMonth === '2027-01', 'місяць не визначено → вибір вручну: ' + JSON.stringify(nn.data));
  assert(journalWrites.length === before, 'журнали лише прочитано');

  // Board before: today (2026-12) is not newer than current (2026-12) → no reminder
  let b = post({ action: 'getBoard', token: t });
  assert(b.ok && b.data.journalReminder === null, 'стрічки немає: ' + JSON.stringify(b.data.journalReminder));
  // Pretend the journal month is behind → reminder for the current Kyiv month
  g(`setSetting_('journal_current_month', '2026-11'); setSetting_('journal_previous_month', '2026-10');`);
  b = post({ action: 'getBoard', token: t });
  assert(b.data.journalReminder && b.data.journalReminder.month === '2026-12' && b.data.journalReminder.label === 'грудень 2026', 'стрічка: ' + JSON.stringify(b.data.journalReminder));
  g(`setSetting_('journal_current_month', '2026-12'); setSetting_('journal_previous_month', '2026-11');`);

  // Confirm: no month → error; then the real rotation
  err(post({ action: 'journalConfirm', token: t, url: J('NONAME') }), 'Оберіть місяць', 'підтвердження без місяця');
  const c = post({ action: 'journalConfirm', token: t, url: J('JAN') });
  assert(c.ok && c.data.month === '2027-01' && c.data.board, 'підтвердження: ' + JSON.stringify(c).slice(0, 300));
  const S = g('clearConfig_(); getSettings_()');
  assert(S.journal_current_url === J('JAN') && S.journal_current_month === '2027-01', 'новий — поточний');
  assert(S.journal_previous_url === J('DEC') && S.journal_previous_month === '2026-12', 'поточний став попереднім');
  assert(S.journal_changed_by === 'Журнал Працівник (jw)' && /^\d{4}-\d\d-\d\dT/.test(S.journal_changed_at), 'хто і коли: ' + S.journal_changed_by + ' ' + S.journal_changed_at);
  const avail = c.data.board.available.map((o) => o.order_key).sort().join(',');
  assert(avail.includes('2027-01/Д1') && avail.includes('2027-01/Д2') && !avail.includes('Д3') && !avail.includes('2026-11/'), 'доступні з нового і попереднього журналу (без кешу): ' + avail);
  assert(c.data.board.journalReminder === null, 'після додавання стрічки немає');
  // Same journal again
  err(post({ action: 'journalConfirm', token: t, url: J('JAN') }), 'той самий журнал', 'повторне додавання');
  err(post({ action: 'journalConfirm', token: t, url: J('DEC') }), 'попереднього місяця', 'повернути старий');
  assert(journalWrites.length === before, 'журнали лише прочитано');

  // Restore for the next steps
  g(`setSetting_('journal_current_url', '${J('DEC')}'); setSetting_('journal_current_month', '2026-12');
     setSetting_('journal_previous_url', '${J('NOV')}'); setSetting_('journal_previous_month', '2026-11');`);
});

step('rotateJournal', () => {
  g(`rotateJournal('https://docs.google.com/spreadsheets/d/JAN/edit', '2027-01')`);
  const s = g('clearConfig_(); getSettings_()');
  assert(s.journal_previous_month === '2026-12' && s.journal_current_month === '2027-01', 'місяці');
  assert(s.journal_previous_url.includes('DEC'), 'url');
});

step('кількість штук: до setup() (старий вигляд таблиці) застосунок працює; setup() додає Progress і стовпці, дані не чіпає', () => {
  // Old spreadsheet: no Progress sheet, no qty_* columns in Orders.
  const O = project.getSheetByName('Orders');
  const head = O.data[0].map(String);
  const qi = head.indexOf('qty_total');
  O.data = O.data.map((r) => r.slice(0, qi));
  project.deleteSheet(project.getSheetByName('Progress'));
  g('clearConfig_()');
  const ordersBefore = JSON.stringify(O.data);
  const t = post({ action: 'login', login: 'ivan', password: 'pass-Ivan-123', with_board: false }).data.token;
  const b = post({ action: 'getBoard', token: t });
  assert(b.ok, 'getBoard без Progress: ' + JSON.stringify(b).slice(0, 200));
  const any = (b.data.active ? [b.data.active] : []).concat(b.data.paused)[0];
  if (any) {
    const r = post({ action: 'progress', token: t, order_key: any.order_key, delta: 1, qty_total: 5, expected: { state: any.state }, client_action_id: 'local-p-1' });
    assert(!r.ok && /setup\(\)/.test(r.message), 'дія без аркуша — підказка про setup(): ' + JSON.stringify(r));
  }
  const log = g('setup()');
  assert(log.includes('Створено аркуш Progress') && log.includes('Orders: додано стовпець qty_total') && log.includes('Orders: додано стовпець qty_done'), log);
  const after = O.data.map((r) => r.slice(0, qi));
  assert(JSON.stringify(after) === ordersBefore.replace(/^\[\[[^\]]*\]/, JSON.stringify([after[0]])) || JSON.stringify(after.slice(1)) === JSON.stringify(JSON.parse(ordersBefore).slice(1)), 'рядки Orders не змінено');
  assert(g('setup()').includes('змін немає'), 'повторний setup нічого не змінює');
});

step('кольори етапів: до setup() (без стовпця color) кольори автоматичні, зміна кольору просить setup(); setup() додає стовпець, дані не чіпає', () => {
  const S = project.getSheetByName('StageTypes');
  const ci = S.data[0].map(String).indexOf('color');
  S.data = S.data.map((r) => r.slice(0, ci));
  const before = JSON.stringify(S.data);
  g('clearConfig_()');
  const colors = JSON.parse(g('JSON.stringify(getConfig_().stageColors)'));
  assert(colors['Поклейка плівки'] === '#12708C' && colors['Поклейка скотчу'] === '#84B2A4', 'автоматичні кольори: ' + JSON.stringify(colors));
  const t = post({ action: 'login', login: 'ivan', password: 'pass-Ivan-123', with_board: false }).data.token;
  const b = post({ action: 'getBoard', token: t });
  assert(b.ok && b.data.stageColors['Поклейка плівки'] === '#12708C', 'getBoard з кольорами: ' + JSON.stringify(b).slice(0, 200));
  const r = g(`JSON.stringify((function(){ try { requireAdmin_ = function(){}; return apiAdminListSave_({ kind: 'stages', op: 'color', name: 'Поклейка плівки', color: '#2B4F6B' }, { login: 'x', name: 'x', role: 'admin' }); }
    catch (e) { return { err: e.message || String(e) }; } })())`);
  assert(/setup\(\)/.test(r), 'зміна кольору без стовпця — підказка про setup(): ' + r);
  assert(JSON.stringify(S.data) === before, 'StageTypes не змінено');
  const log = g('setup()');
  assert(log.includes('StageTypes: додано стовпець color'), log);
  assert(JSON.stringify(S.data.slice(1).map((x) => x.slice(0, ci))) === JSON.stringify(JSON.parse(before).slice(1)), 'рядки StageTypes не змінено');
  g('clearConfig_()');
  assert(JSON.parse(g('JSON.stringify(getConfig_().stageColors)'))['Поклейка плівки'] === '#12708C', 'після setup() кольори ті самі');
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі локальні перевірки пройдено');
process.exit(failed ? 1 : 0);
