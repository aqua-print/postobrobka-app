// Імітація сервісів Apps Script (SpreadsheetApp, CacheService, PropertiesService, LockService,
// Utilities…) з тестовими журналами грудня і листопада. Завантажує код з apps-script/.
// Використовують: gas-local-test.mjs (тести) і dev-server.mjs (локальний запуск застосунку).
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

export const post = (obj) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(obj) } }).getContent());
export const postRaw = (body) => ctx.doPost({ postData: { contents: body } }).getContent();
export { ctx, g, project, dec, nov, props, cache, journalWrites };
