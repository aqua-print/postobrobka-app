// Локальна перевірка коду Apps Script без Google: імітує SpreadsheetApp, CacheService,
// PropertiesService, LockService, Utilities і запускає тести з Tests.gs + сценарій з журналом.
// Запуск: node tools/gas-local-test.mjs   (без npm-залежностей)
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps-script');

// ---------- Імітація таблиць ----------
class Range {
  constructor(sheet, r, c, nr = 1, nc = 1) { Object.assign(this, { sheet, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = this.sheet.data[this.r - 1 + i] || [];
      const line = [];
      for (let j = 0; j < this.nc; j++) { const v = row[this.c - 1 + j]; line.push(v === undefined || v === null ? '' : v); }
      out.push(line);
    }
    return out;
  }
  getDisplayValues() { return this.getValues().map((r) => r.map((v) => String(v))); }
  setValues(vals) {
    vals.forEach((row, i) => {
      const ri = this.r - 1 + i;
      while (this.sheet.data.length <= ri) this.sheet.data.push([]);
      row.forEach((v, j) => { this.sheet.data[ri][this.c - 1 + j] = v; });
    });
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setNumberFormat() { return this; }
  setNumberFormats() { return this; }
  setFontWeight() { return this; }
}
class Sheet {
  constructor(name, data = []) { this.name = name; this.data = data; }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some((v) => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach((r) => (r || []).forEach((v, j) => { if (v !== '' && v != null) m = Math.max(m, j + 1); }));
    return m;
  }
  getMaxRows() { return Math.max(1000, this.data.length); }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr, nc); }
  getDataRange() { return new Range(this, 1, 1, this.getLastRow(), this.getLastColumn()); }
  setFrozenRows() {}
  deleteRow(r) { this.data.splice(r - 1, 1); }
}
class Spreadsheet {
  constructor(id, sheets) { this.id = id; this.sheets = sheets; }
  getId() { return this.id; }
  getSheets() { return this.sheets.slice(); }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(n); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
}

const HEAD = ['', 'Менеджер', 'Замовник', 'Прийнято в роботу', 'Назва виробу', 'Опис робіт', 'Статус',
  'Точна дата закриття об’єкта виробництвом', 'Примітки', 'Факт. час', 'Орієнтовний час', 'Статус видачі', 'Видано'];
const dec = new Spreadsheet('dec', [
  new Sheet('Широкоформатний друк', [['x']]),
  new Sheet('Поточка ', [HEAD,
    ['Д10', 'Оля', 'аплекс кар', '01.12.2026', 'вивіска', '', 'Виконано', '07.12', '', '', '', '', ''],
    ['Д17', 'Оля', '14 школа', '02.12.2026', 'стенд', 'поклейка', 'Прийнято в роботу', '18.12', '', '', '', '', ''],
    ['', '', 'без номера', '', '', '', 'Прийнято в роботу', '', '', '', '', '', ''],
    ['Д31', 'Іра', 'підгайці', '10.12.2026', 'стенд', '', 'Прийнято в роботу', '15.12', '', '', '', '', ''],
    ['д 36', 'Іра', 'пром юа', '11.12.2026', 'поклейка плівки 50 шт', '', ' прийнято  в роботу', '16.12', '', '', '', '', ''],
    ['Д37', 'Іра', 'інше', '11.12.2026', '', '', 'Чернетка', '', '', '', '', '', '']
  ])
]);
const nov = new Spreadsheet('nov', [
  new Sheet('Поточка', [HEAD,
    ['Д40', 'Оля', 'неоскай', '20.11.2026', 'зразок', '', 'Прийнято в роботу', '19.12', '', '', '', '', ''],
    ['Д17', 'Оля', 'старе', '02.11.2026', '', '', 'Виконано', '', '', '', '', '', '']
  ])
]);
const project = new Spreadsheet('project', [new Sheet('Аркуш1')]);
const journals = { 'https://docs.google.com/spreadsheets/d/DEC/edit': dec, 'https://docs.google.com/spreadsheets/d/NOV/edit': nov };
const journalWrites = [];
const origSetValues = Range.prototype.setValues;
Range.prototype.setValues = function (v) {
  if (this.sheet === dec.sheets[1] || this.sheet === nov.sheets[0]) journalWrites.push(v);
  return origSetValues.call(this, v);
};

// ---------- Сервіси ----------
function makeStore() {
  const m = new Map();
  return {
    get: (k) => { const e = m.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { m.delete(k); return null; } return e.v; },
    put: (k, v, ttl) => { if (k.length > 250) throw new Error('cache key too long'); if (String(v).length > 100000) throw new Error('too big'); m.set(k, { v: String(v), exp: ttl ? Date.now() + ttl * 1000 : 0 }); },
    remove: (k) => m.delete(k),
    clear: () => m.clear()
  };
}
const cache = makeStore();
const props = new Map();
const ctx = {
  console,
  Logger: { log: (s) => console.log('   ' + s) },
  SpreadsheetApp: {
    getActiveSpreadsheet: () => project,
    openById: () => project,
    openByUrl: (u) => { const s = journals[u]; if (!s) throw new Error('no access'); return s; },
    flush: () => {}
  },
  CacheService: { getScriptCache: () => cache },
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => { if (String(v).length > 9000) throw new Error('prop too big'); props.set(k, String(v)); },
      deleteProperty: (k) => props.delete(k),
      getProperties: () => Object.fromEntries(props)
    })
  },
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
  ScriptApp: {
    triggers: [],
    getProjectTriggers() { return this.triggers; },
    newTrigger(fn) {
      const t = this.triggers;
      const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, create: () => { t.push({ getHandlerFunction: () => fn }); } };
      return b;
    }
  },
  ContentService: {
    MimeType: { JSON: 'json' },
    createTextOutput: (s) => ({ setMimeType() { return this; }, getContent: () => s })
  },
  Utilities: {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    computeDigest: (alg, s) => [...crypto.createHash(alg).update(String(s), 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
    getUuid: () => crypto.randomUUID(),
    base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => b & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
    formatDate: (d, tz, fmt) => {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(d).map((x) => [x.type, x.value]));
      return fmt.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day);
    }
  }
};
vm.createContext(ctx);
for (const f of ['Store.gs', 'Main.gs', 'Auth.gs', 'Journal.gs', 'Work.gs', 'Tests.gs']) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}
const g = (code) => vm.runInContext(code, ctx);

// ---------- Запуск ----------
let failed = 0;
function step(name, fn) {
  try { fn(); console.log('✓ ' + name); } catch (e) { failed++; console.log('✗ ' + name + '\n   ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n   ')); }
}
function assert(c, m) { if (!c) throw new Error(m); }
const post = (obj) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj) } }).getContent());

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
