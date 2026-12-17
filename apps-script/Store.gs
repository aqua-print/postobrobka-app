/**
 * Store.gs — аркуші таблиці проєкту: схема, читання/запис за заголовками,
 * налаштування, setup() і дрібні утиліти.
 */

// Типи стовпців: t — текст (формат «@», щоб Sheets не перетворював «2026-12» на дату),
// n — ціле число, b — TRUE/FALSE.
var SCHEMA = {
  Orders: [
    ['order_key', 't'], ['month', 't'], ['number', 't'], ['client', 't'], ['item', 't'],
    ['description', 't'], ['manager', 't'], ['accepted_date', 't'], ['deadline', 't'],
    ['state', 't'], ['journal_closed', 'b'], ['started_at', 't'], ['finished_at', 't'],
    ['current_stage_id', 't'], ['work_sec', 'n'], ['wait_sec', 'n'], ['stages_count', 'n'],
    ['worker', 't'], ['current_worker_login', 't'], ['run_id', 't'], ['qty_total', 'n'], ['qty_done', 'n']
  ],
  Stages: [
    ['stage_id', 't'], ['order_key', 't'], ['seq', 'n'], ['stage_type', 't'], ['custom_text', 't'],
    ['started_at', 't'], ['ended_at', 't'], ['work_sec', 'n'], ['worker', 't'], ['comment', 't'], ['run_id', 't']
  ],
  Pauses: [
    ['pause_id', 't'], ['order_key', 't'], ['stage_id', 't'], ['reason', 't'], ['custom_reason', 't'],
    ['started_at', 't'], ['ended_at', 't'], ['duration_sec', 'n'], ['worker', 't'], ['resumed_by', 't'], ['run_id', 't']
  ],
  // Partial readiness (Progress.gs): one row per mark; Orders.qty_total / qty_done follow it.
  Progress: [
    ['progress_id', 't'], ['order_key', 't'], ['run_id', 't'], ['delta', 'n'], ['total_after', 'n'], ['qty_total', 'n'],
    ['at', 't'], ['worker', 't'], ['note', 't']
  ],
  StageTypes: [['name', 't'], ['active', 'b'], ['sort', 'n'], ['color', 't']],
  PauseReasons: [['name', 't'], ['active', 'b'], ['sort', 'n']],
  Users: [['login', 't'], ['password_hash', 't'], ['salt', 't'], ['name', 't'], ['role', 't'], ['active', 'b'],
    ['can_admin', 'b'], ['must_change_password', 'b'], ['last_login', 't']],
  Settings: [['key', 't'], ['value', 't'], ['note', 't']],
  Perf: [['ts', 't'], ['login', 't'], ['kind', 't'], ['ms', 'n'], ['note', 't']],
  AuditLog: [['ts', 't'], ['login', 't'], ['name', 't'], ['action', 't'], ['object', 't'], ['before', 't'], ['after', 't'], ['reason', 't']]
};

/**
 * Columns added later that the server can live without until setup() adds them (the app keeps working
 * right after an update; only the new feature asks for setup()).
 */
var OPTIONAL_COLUMNS = { Orders: ['qty_total', 'qty_done'], StageTypes: ['color'] };

/**
 * Stage colours: 4 calm families (teal, blue, indigo, sage). The sheet keeps the light-theme value;
 * the dashboard maps it to the dark one. The first 7 go to the default stages in order, the last 3 are spare.
 */
var STAGE_PALETTE = [
  { hex: '#12708C', dark: '#2BB3DD', name: 'бірюзовий' },
  { hex: '#4E9EB6', dark: '#86D0E6', name: 'світло-бірюзовий' },
  { hex: '#2F5F9E', dark: '#5B8FD6', name: 'синій' },
  { hex: '#7193C6', dark: '#9DB8E4', name: 'блакитний' },
  { hex: '#545C9C', dark: '#9095DA', name: 'індиго' },
  { hex: '#3F7F6E', dark: '#5FB39C', name: 'шавлієвий' },
  { hex: '#84B2A4', dark: '#A6D4C6', name: 'світло-шавлієвий' },
  { hex: '#2B4F6B', dark: '#4F7C9E', name: 'темний сланцевий' },
  { hex: '#9DBBD9', dark: '#B9CDE6', name: 'світло-синій' },
  { hex: '#89C3D1', dark: '#B3E2EC', name: 'блідо-бірюзовий' }
];

function paletteHex_(v) {
  var h = str_(v).toUpperCase();
  return STAGE_PALETTE.some(function (p) { return p.hex === h; }) ? h : '';
}

/**
 * name → colour for every stage type (switched off ones too: old data still has them). Kept constant:
 * 1) a colour set by hand (StageTypes.color, from the palette); 2) a default stage — its own colour (the
 * first 7 of the palette); 3) any other — the first free colour, in the order the rows were added.
 * Reordering the list does not change colours (the result is returned in the list order).
 */
function stageColors_(rows) {
  var list = rows.filter(function (r) { return str_(r.name) && str_(r.name) !== OTHER; });
  var byRow = list.slice().sort(function (a, b) { return (a._row || 0) - (b._row || 0); });
  var out = {}, used = {};
  list.forEach(function (r) { var c = paletteHex_(r.color); if (c) { out[str_(r.name)] = c; used[c] = true; } });
  var defaults = DEFAULT_STAGE_TYPES.map(normText_);
  list.forEach(function (r) {
    var n = str_(r.name), k = defaults.indexOf(normText_(n));
    if (out[n] || k < 0 || used[STAGE_PALETTE[k].hex]) return;
    out[n] = STAGE_PALETTE[k].hex; used[out[n]] = true;
  });
  var i = 0;
  byRow.forEach(function (r) {
    var n = str_(r.name);
    if (out[n]) return;
    var free = STAGE_PALETTE.filter(function (p) { return !used[p.hex]; })[0];
    var c = free ? free.hex : STAGE_PALETTE[i++ % STAGE_PALETTE.length].hex; // more stages than colours: repeat
    out[n] = c; used[c] = true;
  });
  var sorted = {};
  list.sort(function (a, b) { return num_(a.sort) - num_(b.sort) || String(a.name).localeCompare(String(b.name), 'uk'); })
    .forEach(function (r) { sorted[str_(r.name)] = out[str_(r.name)]; });
  return sorted;
}

/** The first palette colour no stage has (for a new stage); null — all taken. */
function firstFreeColor_(colors) {
  var used = {};
  Object.keys(colors).forEach(function (k) { used[colors[k]] = true; });
  var p = STAGE_PALETTE.filter(function (x) { return !used[x.hex]; })[0];
  return p ? p.hex : null;
}

/**
 * «Інше: <text>» whose text is the name of a stage type (case and spaces ignored) counts as that stage in the
 * statistics. Rows of Stages are not rewritten: rename or delete the stage — they are «Інше» again.
 */
function otherMap_() {
  var m = {};
  Object.keys(getConfig_().stageColors || {}).forEach(function (n) { m[normText_(n)] = n; });
  return m;
}

function effectiveStage_(s, map) {
  var t = str_(s.stage_type) || OTHER;
  if (t !== OTHER) return t;
  return map[normText_(s.custom_text)] || OTHER;
}

var DEFAULT_STAGE_TYPES = [
  'Поклейка плівки', 'Поклейка бортів плівкою', 'Приклеювання бортів', 'Нарізання конструкції',
  'Поклейка діодів', 'Ручна обрізка', 'Поклейка скотчу'
];

var DEFAULT_PAUSE_REASONS = [
  'Сохне плівка', 'Сохне клей', 'Чекаємо матеріал', 'Чекаємо замовника', 'Терміново інше замовлення'
];

var OTHER = 'Інше';
var TZ = 'Europe/Kiev';

function defaultSettings_() {
  var now = new Date();
  var cur = Utilities.formatDate(now, TZ, 'yyyy-MM');
  var prevDate = new Date(Number(cur.slice(0, 4)), Number(cur.slice(5, 7)) - 2, 15);
  var prev = Utilities.formatDate(prevDate, TZ, 'yyyy-MM');
  return [
    ['journal_current_url', '', 'Посилання на журнал поточного місяця'],
    ['journal_current_month', cur, 'Місяць поточного журналу, формат yyyy-MM'],
    ['journal_previous_url', '', 'Посилання на журнал попереднього місяця (може бути порожнім)'],
    ['journal_previous_month', prev, 'Місяць попереднього журналу, формат yyyy-MM'],
    ['journal_sheet_name', 'Поточка', 'Назва вкладки в журналі'],
    ['journal_status_active', 'Прийнято в роботу', 'Який статус показувати в списку доступних'],
    ['journal_status_done', 'Виконано', 'Статус «закрито» в журналі'],
    ['write_back_enabled', 'FALSE', 'TRUE — ставити «Виконано» в журнал при завершенні. Зараз вимкнено.'],
    ['session_hours', '720', 'Скільки годин живе вхід (720 = 30 днів)'],
    ['timezone', 'Europe/Kyiv', 'Часовий пояс для дашборда'],
    ['long_stage_warn_hours', '4', 'Після скількох годин етапу показувати попередження'],
    ['app_poll_seconds', '30', 'Як часто застосунок оновлює екран, секунд'],
    ['other_suggest_min', '5', 'З якої кількості однакових записів «Інше» пропонувати додати етап'],
    ['journal_changed_by', '', 'Хто додав поточний журнал (заповнюється автоматично)'],
    ['journal_changed_at', '', 'Коли додано поточний журнал (заповнюється автоматично)']
  ];
}

// ---------- Утиліти ----------

function fail_(code, message, extra) {
  var e = new Error(message);
  e.appCode = code;
  e.extra = extra || null;
  throw e;
}

/** Shift of the clock for tests (ms): tests move time forward instead of sleeping. Always 0 outside tests. */
var TEST_CLOCK_MS_ = 0;
function nowMs_() { return Date.now() + TEST_CLOCK_MS_; }

function nowIso_() {
  return new Date(nowMs_()).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function secBetween_(fromIso, toIso) {
  var a = Date.parse(fromIso), b = Date.parse(toIso);
  if (isNaN(a) || isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 1000));
}

function bool_(v) {
  if (v === true) return true;
  if (v === false || v == null) return false;
  var s = String(v).trim().toLowerCase();
  return s === 'true' || s === 'так' || s === '1' || s === 'yes' || s === 'y' || s === 'т';
}

function str_(v) {
  return v == null ? '' : String(v).trim();
}

function num_(v) {
  var n = Number(v);
  return isNaN(n) || v === '' || v == null ? 0 : n;
}

function hashHex_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

// ---------- Заміри часу (відповідь з timing: true) ----------

var PERF_ = null;

function perfReset_() {
  PERF_ = { t0: Date.now(), ms: {}, n: {} };
}

function perfAdd_(label, ms) {
  if (!PERF_) return;
  PERF_.ms[label] = (PERF_.ms[label] || 0) + ms;
  PERF_.n[label] = (PERF_.n[label] || 0) + 1;
}

function timed_(label, fn) {
  var t = Date.now();
  try { return fn(); } finally { perfAdd_(label, Date.now() - t); }
}

function perfReport_() {
  return PERF_ ? { total_ms: Date.now() - PERF_.t0, ms: PERF_.ms, n: PERF_.n } : null;
}

// ---------- Таблиця проєкту ----------
//
// У межах одного виклику: відкрита таблиця (BOOK_) і аркуші (SHEETS_) кешуються,
// кожен аркуш читається ОДНИМ getValues(), а записи в db_() накопичуються і пишуться
// блоками в db.commit() (кілька сусідніх рядків — одним setValues).

var BOOK_ = null;
var SHEETS_ = {};

function ss_() {
  if (BOOK_) return BOOK_;
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (!ss) {
    var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    if (!id) fail_('server', 'Таблицю проєкту не знайдено. Запустіть setup() з редактора таблиці.');
    ss = SpreadsheetApp.openById(id);
  }
  BOOK_ = ss;
  return ss;
}

function sheet_(name) {
  if (SHEETS_[name]) return SHEETS_[name];
  var sh = ss_().getSheetByName(name);
  if (!sh) fail_('server', 'Немає аркуша «' + name + '». Запустіть setup().');
  SHEETS_[name] = sh;
  return sh;
}

function normCell_(v) {
  if (v instanceof Date) return v.toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (typeof v === 'string') return v.trim();
  return v;
}

function colTypes_(name) {
  var types = {};
  (SCHEMA[name] || []).forEach(function (c) { types[c[0]] = c[1]; });
  return types;
}

/**
 * Текст, схожий на дату чи число («2026-12», «16.12.2026», «2026-12-16T09:00:00Z»), пишемо з апострофом —
 * інакше Таблиці перетворять його на дату (зі зсувом через часовий пояс) або число.
 * Апостроф — лише ознака тексту, у значенні клітинки його немає.
 */
function asText_(v) {
  if (typeof v !== 'string' || !v) return v;
  return /^[\d\s.,:\/+\-TZ]+$/i.test(v) && /\d/.test(v) ? "'" + v : v;
}

/** Читає аркуш у вигляді {sheet, headers, rows:[{_row, ...}], lastRow}. Один виклик getValues(). */
function readTable_(name) {
  return timed_('read:' + name, function () { return readTableRaw_(name); });
}

function readTableRaw_(name) {
  var sh = sheet_(name);
  var values = sh.getDataRange().getValues();
  if (!values.length || !values[0].length || values[0].join('') === '') fail_('server', 'Аркуш «' + name + '» порожній. Запустіть setup().');
  if ((name === 'Stages' || name === 'Pauses') && CONFIG_) rememberRows_(name, values.length);
  return tableFromValues_(name, sh, values[0], values.slice(1), 2, values.length);
}

/**
 * Читає лише хвіст аркуша (рядки від fromRow) — для Stages і Pauses, що ростуть.
 * headers — заголовки (з кешу), lastRow — останній рядок аркуша.
 */
function readTableTail_(name, headers, fromRow, lastRow) {
  return timed_('read:' + name, function () {
    var sh = sheet_(name);
    var n = lastRow - fromRow + 1;
    var values = n > 0 ? sh.getRange(fromRow, 1, n, headers.length).getValues() : [];
    var t = tableFromValues_(name, sh, headers, values, fromRow, lastRow);
    t.partialFrom = fromRow;
    return t;
  });
}

/** Запам'ятовує розмір Stages / Pauses (лише коли змінився помітно), щоб наступні виклики знали, чи читати хвіст. */
function rememberRows_(name, n) {
  var hint = CONFIG_.rowsHint || {};
  var old = hint[name] || 0;
  if (Math.abs(n - old) < 200 && !(n >= 2500 && old < 2500)) return;
  hint[name] = n;
  CONFIG_.rowsHint = hint;
  try { CacheService.getScriptCache().put(HINT_KEY, JSON.stringify(hint), 21600); } catch (e) { /* ок */ }
}

function tableFromValues_(name, sh, headerRow, dataRows, firstRowNum, lastRow) {
  var headers = headerRow.map(function (h) { return String(h).trim(); });
  var optional = OPTIONAL_COLUMNS[name] || [];
  var missing = (SCHEMA[name] || []).map(function (c) { return c[0]; })
    .filter(function (c) { return headers.indexOf(c) < 0 && optional.indexOf(c) < 0; });
  if (missing.length) fail_('server', 'На аркуші «' + name + '» немає стовпців ' + missing.join(', ') + '. Запустіть «Постобробка → Налаштувати аркуші (setup)».');
  var rows = [];
  for (var i = 0; i < dataRows.length; i++) {
    var r = dataRows[i];
    var empty = true;
    for (var j = 0; j < r.length; j++) { if (r[j] !== '' && r[j] !== null) { empty = false; break; } }
    if (empty) continue;
    var obj = { _row: firstRowNum + i };
    for (var k = 0; k < headers.length; k++) if (headers[k]) obj[headers[k]] = normCell_(r[k]);
    rows.push(obj);
  }
  return { name: name, sheet: sh, headers: headers, rows: rows, lastRow: Math.max(lastRow, 1), deferred: false, dirty: {} };
}

function rowValues_(table, obj) {
  var types = colTypes_(table.name);
  return table.headers.map(function (h) {
    var v = h ? obj[h] : '';
    if (v == null) return '';
    return types[h] === 't' ? asText_(String(v)) : v;
  });
}

function rowFormats_(table) {
  var types = colTypes_(table.name);
  return table.headers.map(function (h) {
    var t = types[h];
    return t === 'n' ? '0' : t === 'b' ? 'General' : '@';
  });
}

function appendRow_(table, obj) {
  var copy = { _row: table.lastRow + 1 };
  table.headers.forEach(function (h) { if (h) copy[h] = obj[h] == null ? '' : obj[h]; });
  table.rows.push(copy);
  table.lastRow = copy._row;
  if (table.deferred) { table.dirty[copy._row] = copy; table.appended = true; return copy; }
  var t0 = Date.now();
  ensureCapacity_(table, copy._row);
  var range = table.sheet.getRange(copy._row, 1, 1, table.headers.length);
  range.setNumberFormats([rowFormats_(table)]);
  range.setValues([rowValues_(table, copy)]);
  perfAdd_('write:' + table.name, Date.now() - t0);
  return copy;
}

function updateRow_(table, rowObj, patch) {
  var changed = false;
  Object.keys(patch).forEach(function (k) {
    if (rowObj[k] !== patch[k]) { rowObj[k] = patch[k]; changed = true; }
  });
  if (!changed) return rowObj;
  if (table.deferred) { table.dirty[rowObj._row] = rowObj; return rowObj; }
  var t0 = Date.now();
  table.sheet.getRange(rowObj._row, 1, 1, table.headers.length).setValues([rowValues_(table, rowObj)]);
  perfAdd_('write:' + table.name, Date.now() - t0);
  return rowObj;
}

/** Якщо рядків на аркуші не вистачає — додає 500 (з форматами стовпців). */
function ensureCapacity_(table, upToRow) {
  var max = table.sheet.getMaxRows();
  if (upToRow <= max) return;
  var add = Math.max(500, upToRow - max);
  table.sheet.insertRowsAfter(max, add);
  table.sheet.getRange(max + 1, 1, add, table.headers.length).setNumberFormats(
    Array.apply(null, Array(add)).map(function () { return rowFormats_(table); }));
}

/** Пише накопичені зміни таблиці: сусідні рядки (проміжок ≤ 3) — одним setValues. */
function commitTable_(table) {
  var nums = Object.keys(table.dirty).map(Number).sort(function (a, b) { return a - b; });
  if (!nums.length) return;
  var t0 = Date.now();
  if (table.appended) ensureCapacity_(table, nums[nums.length - 1]);
  var byRow = {};
  table.rows.forEach(function (r) { byRow[r._row] = r; });
  var blocks = [], cur = [nums[0], nums[0]];
  for (var i = 1; i < nums.length; i++) {
    if (nums[i] - cur[1] <= 3) cur[1] = nums[i];
    else { blocks.push(cur); cur = [nums[i], nums[i]]; }
  }
  blocks.push(cur);
  blocks.forEach(function (b) {
    var vals = [];
    for (var r = b[0]; r <= b[1]; r++) vals.push(byRow[r] ? rowValues_(table, byRow[r]) : table.headers.map(function () { return ''; }));
    table.sheet.getRange(b[0], 1, vals.length, table.headers.length).setValues(vals);
  });
  table.dirty = {};
  table.appended = false;
  perfAdd_('write:' + table.name, Date.now() - t0);
}

/**
 * Аркуші в межах одного виклику: читаються один раз, зміни пишуться в commit().
 * opts.tail = {Stages: fromRow, Pauses: fromRow} — читати лише хвіст цих аркушів.
 */
function db_() {
  var cache = {};
  return {
    t: function (name) {
      if (!cache[name]) { cache[name] = readTable_(name); cache[name].deferred = true; }
      return cache[name];
    },
    set: function (name, table) { table.deferred = true; cache[name] = table; },
    has: function (name) { return !!cache[name]; },
    commit: function () { Object.keys(cache).forEach(function (n) { commitTable_(cache[n]); }); },
    forget: function (name) { delete cache[name]; }
  };
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  var got = timed_('lock_wait', function () { return lock.tryLock(25000); });
  if (!got) fail_('server', 'Сервер зайнятий, спробуйте ще раз.');
  var t0 = Date.now();
  try {
    return fn();
  } finally {
    timed_('flush', function () { SpreadsheetApp.flush(); });
    lock.releaseLock();
    perfAdd_('lock_held', Date.now() - t0);
  }
}

// ---------- Налаштування ----------

// Налаштування, довідники етапів і причин, заголовки Stages/Pauses — у CacheService на 60 с
// (ручні зміни в аркушах Settings / StageTypes / PauseReasons підхоплюються не пізніше ніж за хвилину).
var CONFIG_ = null;
var CONFIG_KEY = 'cfg_v3';
var HINT_KEY = 'rows_hint_v1'; // скільки рядків у Stages / Pauses (щоб знати, чи читати лише хвіст)
var CONFIG_SECONDS = 60;

function getConfig_() {
  if (CONFIG_) return CONFIG_;
  var cache = CacheService.getScriptCache();
  var all = timed_('cfg_cache', function () { return cache.getAll([CONFIG_KEY, HINT_KEY]); });
  var hint = {};
  try { hint = all[HINT_KEY] ? JSON.parse(all[HINT_KEY]) : {}; } catch (e) { hint = {}; }
  if (all[CONFIG_KEY]) {
    try { CONFIG_ = JSON.parse(all[CONFIG_KEY]); CONFIG_.rowsHint = hint; return CONFIG_; } catch (e) { /* читаємо заново */ }
  }
  var s = {};
  defaultSettings_().forEach(function (d) { s[d[0]] = d[1]; });
  readTable_('Settings').rows.forEach(function (r) {
    var k = str_(r.key);
    if (k) s[k] = str_(r.value);
  });
  var headers = {};
  ['Stages', 'Pauses'].forEach(function (n) {
    var sh = sheet_(n);
    headers[n] = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  });
  var st = readTable_('StageTypes');
  CONFIG_ = { settings: s, stageTypes: listFromTable_(st), stageColors: stageColors_(st.rows), stageColorColumn: st.headers.indexOf('color') >= 0,
    pauseReasons: listFromTable_(readTable_('PauseReasons')), headers: headers };
  try { cache.put(CONFIG_KEY, JSON.stringify(CONFIG_), CONFIG_SECONDS); } catch (e) { /* без кешу */ }
  CONFIG_.rowsHint = hint;
  return CONFIG_;
}

function clearConfig_() {
  CONFIG_ = null;
  try { CacheService.getScriptCache().remove(CONFIG_KEY); } catch (e) { /* ок */ }
}

function getSettings_() {
  return getConfig_().settings;
}

function getSetting_(key) {
  return getSettings_()[key];
}

function setSetting_(key, value) {
  var t = readTable_('Settings');
  var row = t.rows.filter(function (r) { return str_(r.key) === key; })[0];
  if (row) updateRow_(t, row, { value: String(value) });
  else appendRow_(t, { key: key, value: String(value), note: '' });
  clearConfig_();
}

// ---------- setup() ----------

/**
 * Створює аркуші з заголовками, довідники, налаштування і щоденний тригер cleanupSessions.
 * Можна запускати повторно: наявні дані не змінюються, лише додаються відсутні аркуші/стовпці/ключі.
 */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Запустіть setup() з редактора Apps Script, відкритого з таблиці проєкту.');
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  var log = [];

  Object.keys(SCHEMA).forEach(function (name) {
    var cols = SCHEMA[name];
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); log.push('Створено аркуш ' + name); }
    var lastCol = sh.getLastColumn();
    var existing = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); }) : [];
    var headers = existing.slice();
    cols.forEach(function (c) {
      if (headers.indexOf(c[0]) < 0) { headers.push(c[0]); if (existing.length) log.push(name + ': додано стовпець ' + c[0]); }
    });
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
    var maxRows = sh.getMaxRows();
    headers.forEach(function (h, i) {
      var c = cols.filter(function (x) { return x[0] === h; })[0];
      if (!c || maxRows < 2) return;
      var fmt = c[1] === 'n' ? '0' : c[1] === 'b' ? 'General' : '@';
      sh.getRange(2, i + 1, maxRows - 1, 1).setNumberFormat(fmt);
    });
  });

  seedList_('StageTypes', DEFAULT_STAGE_TYPES, log);
  seedList_('PauseReasons', DEFAULT_PAUSE_REASONS, log);

  var st = readTable_('Settings');
  var have = {};
  st.rows.forEach(function (r) { have[str_(r.key)] = true; });
  defaultSettings_().forEach(function (d) {
    if (!have[d[0]]) { appendRow_(st, { key: d[0], value: d[1], note: d[2] }); log.push('Settings: додано ' + d[0]); }
  });
  clearConfig_();

  // Прибрати порожній стартовий аркуш («Аркуш1» / «Sheet1»), якщо він є.
  ss.getSheets().forEach(function (sh) {
    var nm = sh.getName();
    if (!SCHEMA[nm] && sh.getLastRow() === 0 && ss.getSheets().length > 1 && /^(sheet|аркуш|лист)\s*1$/i.test(nm)) {
      ss.deleteSheet(sh);
      log.push('Видалено порожній аркуш ' + nm);
    }
  });

  var hasTrigger = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'cleanupSessions'; });
  if (!hasTrigger) {
    ScriptApp.newTrigger('cleanupSessions').timeBased().everyDays(1).atHour(3).create();
    log.push('Додано щоденний тригер cleanupSessions');
  }

  var hints = [];
  if (!readTable_('Users').rows.length) hints.push('Користувачів ще немає: меню «Постобробка → Додати / змінити користувача…»');
  if (!getSetting_('journal_current_url')) hints.push('Вставте посилання на журнали в аркуш Settings (journal_current_url, journal_previous_url).');

  var msg = (log.length ? log.join('\n') : 'Усе вже налаштовано, змін немає.') + (hints.length ? '\n' + hints.join('\n') : '');
  Logger.log(msg);
  return msg;
}

function seedList_(name, values, log) {
  var t = readTable_(name);
  if (t.rows.length) return;
  values.forEach(function (v, i) { appendRow_(t, { name: v, active: true, sort: (i + 1) * 10 }); });
  log.push(name + ': додано стартові значення');
}

/** Активні значення довідника (StageTypes / PauseReasons) — з кешу налаштувань. */
function activeList_(db, name) {
  return name === 'StageTypes' ? getConfig_().stageTypes : getConfig_().pauseReasons;
}

function listFromTable_(t) {
  return t.rows
    .filter(function (r) { return str_(r.name) && bool_(r.active) && str_(r.name) !== OTHER; })
    .sort(function (a, b) { return num_(a.sort) - num_(b.sort) || String(a.name).localeCompare(String(b.name), 'uk'); })
    .map(function (r) { return str_(r.name); });
}

// ---------- Скидання замовлення ----------

/**
 * Видаляє з аркуша рядки, для яких pred(рядок) = true. Під блокуванням, знизу вгору;
 * перед кожним видаленням перечитує саме цей рядок і перевіряє pred ще раз.
 */
function deleteRowsWhere_(sheetName, pred) {
  var t = readTable_(sheetName);
  var targets = t.rows.filter(pred).map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  targets.forEach(function (rowNum) {
    var vals = t.sheet.getRange(rowNum, 1, 1, t.headers.length).getValues()[0];
    var obj = {};
    t.headers.forEach(function (h, i) { if (h) obj[h] = normCell_(vals[i]); });
    if (!pred(obj)) throw new Error('Рядок ' + rowNum + ' аркуша ' + sheetName + ' змінився під час видалення — зупинено, нічого більше не видалено.');
    t.sheet.deleteRow(rowNum);
  });
  return targets.length;
}

/** Скільки рядків замовлення є в Orders, Stages, Pauses (усі запуски, зокрема рядки-сироти). */
function countOrderRows_(key) {
  var res = {};
  ['Orders', 'Stages', 'Pauses'].forEach(function (name) {
    res[name] = readTable_(name).rows.filter(function (r) { return r.order_key === key; }).length;
  });
  return res;
}

/**
 * Видаляє ВСІ рядки замовлення (усі запуски) з Pauses, Stages і Orders. Журнал не змінюється.
 * Замовлення зі статусом «Прийнято в роботу» знову з'явиться в доступних.
 */
function resetOrder_(key) {
  key = str_(key);
  if (!/^[^/]+\/\S+$/.test(key)) throw new Error('Ключ замовлення має вигляд 2026-12/Д41.');
  return withLock_(function () {
    var res = {};
    ['Progress', 'Pauses', 'Stages', 'Orders'].forEach(function (name) {
      if (name === 'Progress' && !hasProgressSheet_()) return;
      var n = deleteRowsWhere_(name, function (r) { return r.order_key === key; });
      if (name !== 'Progress' || n) res[name] = n; // Progress only when the order counted pieces
    });
    Logger.log('Скинуто ' + key + ': ' + JSON.stringify(res));
    return res;
  });
}

/** Меню «Постобробка → Скинути замовлення…». Лише для власника таблиці. */
function resetOrderDialog() {
  var ui = SpreadsheetApp.getUi();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var me = '', owner = '';
  try { me = Session.getActiveUser().getEmail(); } catch (e) { me = ''; }
  try { owner = ss.getOwner() ? ss.getOwner().getEmail() : ''; } catch (e) { owner = ''; }
  if (!me || !owner || me.toLowerCase() !== owner.toLowerCase()) {
    ui.alert('Скидати замовлення може лише адміністратор — власник таблиці.');
    return;
  }
  var r = ui.prompt('Скинути замовлення', 'Ключ замовлення, напр. 2026-12/Д41.\nБуде видалено ВСІ його рядки з Orders, Stages і Pauses. Журнал не змінюється.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var key = str_(r.getResponseText());
  try {
    var c = countOrderRows_(key);
    var total = c.Orders + c.Stages + c.Pauses;
    if (!total) { ui.alert('Рядків замовлення ' + key + ' не знайдено.'); return; }
    var ok = ui.alert('Підтвердження',
      'Видалити замовлення ' + key + '?\n\nOrders: ' + c.Orders + ' рядк.\nStages: ' + c.Stages + ' рядк.\nPauses: ' + c.Pauses +
      ' рядк.\n\nЦе не можна скасувати (лише через Файл → Історія версій).', ui.ButtonSet.YES_NO);
    if (ok !== ui.Button.YES) return;
    var res = resetOrder_(key);
    ui.alert('Видалено: Orders ' + res.Orders + ', Stages ' + res.Stages + ', Pauses ' + res.Pauses + '.');
  } catch (e) {
    ui.alert(e.message);
  }
}
