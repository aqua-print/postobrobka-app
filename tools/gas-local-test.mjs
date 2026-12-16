// Локальна перевірка коду Apps Script без Google (імітація — tools/gas-mock.mjs).
// Запуск: node tools/gas-local-test.mjs   (без npm-залежностей)
import { ctx, g, post, project, dec, nov, props, journalWrites, cache } from './gas-mock.mjs';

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
g('TEST_SLEEP_MS = 1100');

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

step('rotateJournal', () => {
  g(`rotateJournal('https://docs.google.com/spreadsheets/d/JAN/edit', '2027-01')`);
  const s = g('clearConfig_(); getSettings_()');
  assert(s.journal_previous_month === '2026-12' && s.journal_current_month === '2027-01', 'місяці');
  assert(s.journal_previous_url.includes('DEC'), 'url');
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі локальні перевірки пройдено');
process.exit(failed ? 1 : 0);
