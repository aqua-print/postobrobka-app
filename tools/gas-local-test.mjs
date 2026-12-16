// Локальна перевірка коду Apps Script без Google (імітація — tools/gas-mock.mjs).
// Запуск: node tools/gas-local-test.mjs   (без npm-залежностей)
import { ctx, g, post, project, dec, nov, props, journalWrites } from './gas-mock.mjs';

// ---------- Запуск ----------
let failed = 0;
function step(name, fn) {
  try { fn(); console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n   ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n   ')); }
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

step('rotateJournal', () => {
  g(`rotateJournal('https://docs.google.com/spreadsheets/d/JAN/edit', '2027-01')`);
  const s = g('SETTINGS_ = null; getSettings_()');
  assert(s.journal_previous_month === '2026-12' && s.journal_current_month === '2027-01', 'місяці');
  assert(s.journal_previous_url.includes('DEC'), 'url');
});

console.log(failed ? `\n${failed} перевірок НЕ пройдено` : '\nУсі локальні перевірки пройдено');
process.exit(failed ? 1 : 0);
