// Імітація сервісів Apps Script (SpreadsheetApp, CacheService, PropertiesService, LockService,
// Utilities…) з тестовими журналами грудня і листопада. Завантажує код з apps-script/.
// Використовують: gas-local-test.mjs (тести) і dev-server.mjs (локальний запуск застосунку).
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = process.env.APPS_SCRIPT_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps-script');

// Лічильник звернень до сервісів Google (кожне в Apps Script — окремий запит до бекенду).
export const calls = {};
const count = (k) => { calls[k] = (calls[k] || 0) + 1; };
export const resetCalls = () => { Object.keys(calls).forEach((k) => delete calls[k]); };
function counted(obj, name, methods) {
  methods.forEach((m) => { const f = obj.prototype[m]; obj.prototype[m] = function (...a) { count(name + '.' + m); return f.apply(this, a); }; });
}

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
      // Як у Таблицях: апостроф на початку — лише ознака тексту, у значення не потрапляє.
      row.forEach((v, j) => { this.sheet.data[ri][this.c - 1 + j] = typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v; });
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
  getMaxRows() { return this.maxRows || (this.maxRows = 1000); }
  insertRowsAfter(after, n) { this.maxRows = (this.maxRows || 1000) + n; }
  deleteRows(r, n) { this.data.splice(r - 1, n); }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr, nc); }
  getDataRange() { return new Range(this, 1, 1, Sheet.prototype._lr.call(this), Sheet.prototype._lc.call(this)); }
  setFrozenRows() {}
  clearContents() { this.data = []; return this; }
  deleteRow(r) { this.data.splice(r - 1, 1); }
}
class Spreadsheet {
  constructor(id, sheets, name) { this.id = id; this.sheets = sheets; this.name = name || id; }
  getId() { return this.id; }
  getName() { return this.name; }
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
], 'журнал ГРУДЕНЬ 2026');
const nov = new Spreadsheet('nov', [
  new Sheet('Поточка', [HEAD,
    ['Д40', 'Оля', 'неоскай', '20.11.2026', 'зразок', '', 'Прийнято в роботу', '19.12', '', '', '', '', ''],
    ['Д17', 'Оля', 'старе', '02.11.2026', '', '', 'Виконано', '', '', '', '', '', '']
  ])
], 'журнал ЛИСТОПАД 2026');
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
    getAll: (keys) => { const o = {}; keys.forEach((k) => { const e = m.get(k); if (e && !(e.exp && e.exp < Date.now())) o[k] = e.v; }); return o; },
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
  Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getActiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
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
    // Like Google (Java TimeZone): an unknown zone does not throw, it silently becomes GMT.
    formatDate: (d, tz, fmt) => {
      try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch (e) { tz = 'UTC'; }
      if (/z/.test(fmt)) return fmt.replace(/z+/, tz === 'UTC' ? 'Greenwich Mean Time' : tz);
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
      return fmt.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
    }
  }
};
vm.createContext(ctx);
for (const f of fs.readdirSync(root).filter((x) => x.endsWith('.gs')).sort()) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}
const g = (code) => vm.runInContext(code, ctx);

// Як у справжньому Apps Script: кожен виклик Web App — новий запуск, модульні змінні порожні.
function freshRun() {
  for (const [k, v] of [['CONFIG_', null], ['BOOK_', null], ['SHEETS_', {}], ['PERF_', null], ['TEST_MODE_', false], ['TEST_JOURNAL_EXTRA_', null], ['TEST_NOW_', null]]) {
    if (k in ctx) ctx[k] = v;
  }
}
export const post = (obj) => { freshRun(); return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj) } }).getContent()); };
export const postRaw = (body) => { freshRun(); return ctx.doPost({ postData: { contents: body } }).getContent(); };
export { ctx, g, project, dec, nov, props, cache, journalWrites, journals, Spreadsheet, Sheet, HEAD };

Sheet.prototype._lr = Sheet.prototype.getLastRow; Sheet.prototype._lc = Sheet.prototype.getLastColumn;
counted(Range, 'Range', ['getValues', 'getDisplayValues', 'setValues', 'setValue', 'setNumberFormat', 'setNumberFormats']);
counted(Sheet, 'Sheet', ['getLastRow', 'getLastColumn', 'getMaxRows', 'getDataRange', 'deleteRow', 'deleteRows', 'insertRowsAfter']);
counted(Spreadsheet, 'Spreadsheet', ['getSheetByName', 'getSheets']);
for (const k of ['get', 'put', 'remove', 'getAll']) { const f = cache[k]; cache[k] = (...a) => { count('Cache.' + k); return f(...a); }; }
const _sp = ctx.PropertiesService.getScriptProperties;
ctx.PropertiesService.getScriptProperties = () => { const p = _sp(); return new Proxy(p, { get: (o, k) => (typeof o[k] === 'function' ? (...a) => { count('Props.' + String(k)); return o[k](...a); } : o[k]) }); };
for (const k of ['openByUrl', 'getActiveSpreadsheet', 'flush']) { const f = ctx.SpreadsheetApp[k]; ctx.SpreadsheetApp[k] = (...a) => { count('SpreadsheetApp.' + k); return f(...a); }; }
