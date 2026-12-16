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
    ['worker', 't'], ['current_worker_login', 't'], ['run_id', 't']
  ],
  Stages: [
    ['stage_id', 't'], ['order_key', 't'], ['seq', 'n'], ['stage_type', 't'], ['custom_text', 't'],
    ['started_at', 't'], ['ended_at', 't'], ['work_sec', 'n'], ['worker', 't'], ['comment', 't'], ['run_id', 't']
  ],
  Pauses: [
    ['pause_id', 't'], ['order_key', 't'], ['stage_id', 't'], ['reason', 't'], ['custom_reason', 't'],
    ['started_at', 't'], ['ended_at', 't'], ['duration_sec', 'n'], ['worker', 't'], ['resumed_by', 't'], ['run_id', 't']
  ],
  StageTypes: [['name', 't'], ['active', 'b'], ['sort', 'n']],
  PauseReasons: [['name', 't'], ['active', 'b'], ['sort', 'n']],
  Users: [['login', 't'], ['password_hash', 't'], ['salt', 't'], ['name', 't'], ['role', 't'], ['active', 'b']],
  Settings: [['key', 't'], ['value', 't'], ['note', 't']]
};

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
    ['long_stage_warn_hours', '4', 'Після скількох годин етапу показувати попередження']
  ];
}

// ---------- Утиліти ----------

function fail_(code, message, extra) {
  var e = new Error(message);
  e.appCode = code;
  e.extra = extra || null;
  throw e;
}

function nowIso_() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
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

function ss_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (ss) return ss;
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) fail_('server', 'Таблицю проєкту не знайдено. Запустіть setup() з редактора таблиці.');
  return SpreadsheetApp.openById(id);
}

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) fail_('server', 'Немає аркуша «' + name + '». Запустіть setup().');
  return sh;
}

function normCell_(v) {
  if (v instanceof Date) return v.toISOString().replace(/\.\d{3}Z$/, 'Z');
  if (typeof v === 'string') return v.trim();
  return v;
}

/** Читає аркуш у вигляді {sheet, headers, rows:[{_row, ...}]}. */
function readTable_(name) {
  return timed_('read:' + name, function () { return readTableRaw_(name); });
}

function readTableRaw_(name) {
  var sh = sheet_(name);
  var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) fail_('server', 'Аркуш «' + name + '» порожній. Запустіть setup().');
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var missing = (SCHEMA[name] || []).map(function (c) { return c[0]; }).filter(function (c) { return headers.indexOf(c) < 0; });
  if (missing.length) fail_('server', 'На аркуші «' + name + '» немає стовпців ' + missing.join(', ') + '. Запустіть «Постобробка → Налаштувати аркуші (setup)».');
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var empty = true;
    for (var j = 0; j < r.length; j++) { if (r[j] !== '' && r[j] !== null) { empty = false; break; } }
    if (empty) continue;
    var obj = { _row: i + 1 };
    for (var k = 0; k < headers.length; k++) if (headers[k]) obj[headers[k]] = normCell_(r[k]);
    rows.push(obj);
  }
  return { name: name, sheet: sh, headers: headers, rows: rows };
}

function rowValues_(table, obj) {
  return table.headers.map(function (h) {
    var v = h ? obj[h] : '';
    return v == null ? '' : v;
  });
}

function rowFormats_(table) {
  var types = {};
  (SCHEMA[table.name] || []).forEach(function (c) { types[c[0]] = c[1]; });
  return table.headers.map(function (h) {
    var t = types[h];
    return t === 'n' ? '0' : t === 'b' ? 'General' : '@';
  });
}

function appendRow_(table, obj) {
  var t0 = Date.now();
  var row = table.sheet.getLastRow() + 1;
  var range = table.sheet.getRange(row, 1, 1, table.headers.length);
  range.setNumberFormats([rowFormats_(table)]);
  range.setValues([rowValues_(table, obj)]);
  var copy = { _row: row };
  table.headers.forEach(function (h) { if (h) copy[h] = obj[h] == null ? '' : obj[h]; });
  table.rows.push(copy);
  perfAdd_('write:' + table.name, Date.now() - t0);
  return copy;
}

function updateRow_(table, rowObj, patch) {
  var changed = false;
  Object.keys(patch).forEach(function (k) {
    if (rowObj[k] !== patch[k]) { rowObj[k] = patch[k]; changed = true; }
  });
  if (!changed) return rowObj;
  var t0 = Date.now();
  table.sheet.getRange(rowObj._row, 1, 1, table.headers.length).setValues([rowValues_(table, rowObj)]);
  perfAdd_('write:' + table.name, Date.now() - t0);
  return rowObj;
}

/** Ліниво читає аркуші в межах одного запиту. */
function db_() {
  var cache = {};
  return {
    t: function (name) { return cache[name] || (cache[name] = readTable_(name)); }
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

var SETTINGS_ = null;

function getSettings_() {
  if (SETTINGS_) return SETTINGS_;
  var s = {};
  defaultSettings_().forEach(function (d) { s[d[0]] = d[1]; });
  readTable_('Settings').rows.forEach(function (r) {
    var k = str_(r.key);
    if (k) s[k] = str_(r.value);
  });
  SETTINGS_ = s;
  return s;
}

function getSetting_(key) {
  return getSettings_()[key];
}

function setSetting_(key, value) {
  var t = readTable_('Settings');
  var row = t.rows.filter(function (r) { return str_(r.key) === key; })[0];
  if (row) updateRow_(t, row, { value: String(value) });
  else appendRow_(t, { key: key, value: String(value), note: '' });
  SETTINGS_ = null;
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
  SETTINGS_ = null;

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

function activeList_(db, name) {
  return db.t(name).rows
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
    ['Pauses', 'Stages', 'Orders'].forEach(function (name) {
      res[name] = deleteRowsWhere_(name, function (r) { return r.order_key === key; });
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
