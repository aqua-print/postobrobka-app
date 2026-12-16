// Скільки звернень до сервісів Google робить кожна дія (на імітації, без мережі).
// Кожне звернення в Apps Script — окремий запит до бекенду Google (~20–300 мс), тож це прямо
// впливає на час відповіді. Порівняння версій:
//   node tools/calls.mjs                         — поточний код
//   APPS_SCRIPT_DIR=<папка> node tools/calls.mjs — інша версія (напр. витягнута з git)
import { g, post, dec, calls, resetCalls } from './gas-mock.mjs';

g('setup()');
g(`setSetting_('journal_current_url', 'https://docs.google.com/spreadsheets/d/DEC/edit');
   setSetting_('journal_current_month', '2026-12');
   setSetting_('journal_previous_url', 'https://docs.google.com/spreadsheets/d/NOV/edit');
   setSetting_('journal_previous_month', '2026-11');`);
g(`addUser('bench', 'bench-pass-123', 'Замір', 'admin')`);
// Трохи історії, щоб аркуші не були порожні.
g(`(function () {
  var db = db_ ? db_() : null;
  for (var i = 0; i < 40; i++) {
    appendRow_(readTable_('Stages'), { stage_id: 'h' + i, order_key: '2026-11/Д' + i, seq: 1, stage_type: 'Поклейка плівки',
      started_at: '2026-11-0' + (1 + i % 9) + 'T09:00:00Z', ended_at: '2026-11-0' + (1 + i % 9) + 'T10:00:00Z', work_sec: 3600, worker: 'x', comment: '' });
  }
})()`);

const rows = [];
function measure(name, fn) {
  resetCalls();
  const r = fn();
  if (r && r.ok === false) throw new Error(name + ': ' + r.error + ' ' + r.message);
  const total = Object.values(calls).reduce((a, b) => a + b, 0);
  const sheets = Object.entries(calls).filter(([k]) => /^(Range|Sheet|Spreadsheet|SpreadsheetApp)\./.test(k)).reduce((a, [, v]) => a + v, 0);
  const other = total - sheets;
  rows.push([name, total, sheets, other, Object.entries(calls).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => k + '×' + v).join(', ')]);
  return r;
}

const login = measure('login', () => post({ action: 'login', login: 'bench', password: 'bench-pass-123' }));
const token = login.data.token;
const firstBoard = login.data.board;
let b = measure('getBoard (журнал у кеші)', () => post({ action: 'getBoard', token }));
measure('getBoard «Оновити»', () => post({ action: 'getBoard', token, refresh: true }));
b = b.data;
const K = '2026-12/Д17', st = b.stageTypes[0], rs = b.pauseReasons[0];
const id = () => crypto.randomUUID();
measure('start', () => post({ action: 'start', token, order_key: K, stage_type: st, client_action_id: id() }));
measure('nextStage', () => post({ action: 'nextStage', token, order_key: K, stage_type: st, client_action_id: id() }));
measure('pause', () => post({ action: 'pause', token, order_key: K, reason: rs, client_action_id: id() }));
measure('resume', () => post({ action: 'resume', token, order_key: K, client_action_id: id() }));
measure('finish', () => post({ action: 'finish', token, order_key: K, client_action_id: id() }));

console.log('\nЗвернення до сервісів Google за одну дію (імітація).');
console.log('Вхід повертає головний екран: ' + (firstBoard ? 'так (окремий getBoard не потрібен)' : 'ні (потрібен ще getBoard)') + '\n');
console.log('дія'.padEnd(28) + 'усього'.padStart(8) + 'таблиці'.padStart(9) + 'кеш/інше'.padStart(10) + '   найчастіші');
for (const r of rows) console.log(r[0].padEnd(28) + String(r[1]).padStart(8) + String(r[2]).padStart(9) + String(r[3]).padStart(10) + '   ' + r[4]);
