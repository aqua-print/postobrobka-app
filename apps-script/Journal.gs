/**
 * Journal.gs — читання двох журналів (поточний і попередній місяць), пошук стовпців за заголовками,
 * кеш на 60 секунд.
 *
 * Журнал ТІЛЬКИ ЧИТАЄТЬСЯ. Єдина функція запису — writeBackDone_(), і вона нічого не робить,
 * поки в Settings write_back_enabled ≠ TRUE (за замовчуванням FALSE).
 */

var JOURNAL_CACHE_SECONDS = 60;
var TEST_JOURNAL_ = null; // тести підміняють журнал, щоб не читати справжній
var TEST_JOURNAL_EXTRA_ = null; // замір швидкості: справжній журнал + тестові замовлення TEST/…

var JOURNAL_FIELDS = [
  { key: 'manager', names: ['менеджер'] },
  { key: 'client', names: ['замовник'], required: 'Замовник' },
  { key: 'accepted', names: ['прийнято в роботу'] },
  { key: 'item', names: ['назва виробу'] },
  { key: 'description', names: ['опис робіт'] },
  { key: 'status', names: ['статус'], required: 'Статус' },
  { key: 'deadline', names: ["точна дата закриття об'єкта виробництвом"], prefix: 'точна дата закриття' },
  { key: 'notes', names: ['примітки'] }
];
var NUMBER_HEADERS = ['№', 'номер', 'номер замовлення', '#'];

function normText_(s) {
  return String(s == null ? '' : s)
    .replace(/[’ʼ`´‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** «д 17», «D17», «Д17 » → «Д17». */
function normNumber_(s) {
  var v = String(s == null ? '' : s).replace(/\s+/g, '');
  if (!v) return '';
  return v.replace(/^[DdДд]/, 'Д');
}

/** Шукає індекси стовпців за заголовками. Кидає journal-помилку, якщо немає обов'язкового. */
function findColumns_(headerRow, label) {
  var h = headerRow.map(normText_);
  var cols = { number: -1 };
  for (var i = 0; i < h.length; i++) if (NUMBER_HEADERS.indexOf(h[i]) >= 0) { cols.number = i; break; }
  if (cols.number < 0) {
    if (h[0] === '') cols.number = 0;
    else fail_('journal', 'Журнал ' + label + ': не знайдено стовпець з номером замовлення (перший стовпець без заголовка або «№»).');
  }
  JOURNAL_FIELDS.forEach(function (f) {
    var idx = -1;
    for (var i = 0; i < h.length && idx < 0; i++) if (i !== cols.number && f.names.indexOf(h[i]) >= 0) idx = i;
    if (idx < 0 && f.prefix) for (var j = 0; j < h.length && idx < 0; j++) if (j !== cols.number && h[j].indexOf(f.prefix) === 0) idx = j;
    if (idx < 0 && f.required) fail_('journal', 'Журнал ' + label + ': не знайдено стовпець «' + f.required + '».');
    cols[f.key] = idx;
  });
  return cols;
}

/** «15.12», «15.12.2026», «15/12/26», «2026-12-15» → «2026-12-15»; інакше ''. */
function parseDeadline_(text, month) {
  var s = str_(text);
  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad2_(m[2]) + '-' + pad2_(m[3]);
  m = s.match(/^(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?/);
  if (!m) return '';
  var d = Number(m[1]), mo = Number(m[2]);
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return '';
  var y;
  if (m[3]) y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  else {
    y = Number(String(month).slice(0, 4)) || new Date().getFullYear();
    var jm = Number(String(month).slice(5, 7));
    if (jm && mo < jm - 6) y += 1; // журнал грудня, дата «05.01» — це вже наступний рік
  }
  return y + '-' + pad2_(mo) + '-' + pad2_(d);
}

function pad2_(n) {
  return String(n).padStart(2, '0');
}

function findSheetByName_(ss, name) {
  var want = normText_(name);
  return ss.getSheets().filter(function (sh) { return normText_(sh.getName()) === want; })[0] || null;
}

function openJournal_(url, label) {
  try {
    return SpreadsheetApp.openByUrl(url);
  } catch (e) {
    fail_('journal', 'Не вдалося відкрити журнал ' + label + '. Перевірте посилання в Settings і доступ акаунта до журналу.');
  }
}

/**
 * Читає вкладку журналу. Повертає {month, headers, cols, rows:[...]},
 * де rows — лише рядки зі статусом active/done.
 */
function readJournalSheet_(url, month, label) {
  var S = getSettings_();
  var sheetName = S.journal_sheet_name || 'Поточка';
  var ss = openJournal_(url, label);
  var sh = findSheetByName_(ss, sheetName);
  if (!sh) fail_('journal', 'У журналі ' + label + ' немає вкладки «' + sheetName + '».');
  var lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) fail_('journal', 'Вкладка «' + sheetName + '» у журналі ' + label + ' порожня.');
  var values = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  var cols = findColumns_(values[0], label);
  var stActive = normText_(S.journal_status_active), stDone = normText_(S.journal_status_done);

  function cell(r, key) { return cols[key] >= 0 ? str_(r[cols[key]]) : ''; }

  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var number = normNumber_(r[cols.number]);
    if (!number) continue;
    var st = normText_(cell(r, 'status'));
    var status = st === stActive ? 'active' : st === stDone ? 'done' : '';
    if (!status) continue;
    var deadline = cell(r, 'deadline');
    rows.push({
      key: month + '/' + number, month: month, number: number, row: i + 1,
      client: cell(r, 'client'), item: cell(r, 'item'), description: cell(r, 'description'),
      manager: cell(r, 'manager'), accepted: cell(r, 'accepted'),
      deadline: deadline, deadline_iso: parseDeadline_(deadline, month),
      notes: cell(r, 'notes'), status: status
    });
  }
  return { month: month, headers: values[0], cols: cols, rows: rows };
}

function journalSources_() {
  var S = getSettings_();
  var list = [];
  var cur = str_(S.journal_current_url), curM = str_(S.journal_current_month);
  var prev = str_(S.journal_previous_url), prevM = str_(S.journal_previous_month);
  if (!cur) fail_('journal', 'У Settings не вказано journal_current_url.');
  if (!/^\d{4}-\d{2}$/.test(curM)) fail_('journal', 'У Settings journal_current_month має бути у форматі yyyy-MM.');
  list.push({ url: cur, month: curM, label: 'поточного місяця (' + curM + ')' });
  if (prev) {
    if (!/^\d{4}-\d{2}$/.test(prevM)) fail_('journal', 'У Settings journal_previous_month має бути у форматі yyyy-MM.');
    if (prevM === curM) fail_('journal', 'У Settings місяці поточного і попереднього журналів однакові.');
    list.push({ url: prev, month: prevM, label: 'попереднього місяця (' + prevM + ')' });
  }
  return list;
}

function journalCacheKey_() {
  var S = getSettings_();
  return 'journal_' + hashHex_([S.journal_current_url, S.journal_current_month, S.journal_previous_url,
    S.journal_previous_month, S.journal_sheet_name, S.journal_status_active, S.journal_status_done].join('|')).slice(0, 40);
}

/**
 * Замовлення з обох журналів: {orders: {order_key: row}, currentMonth}.
 * force = true — оминути кеш (кнопка «Оновити»).
 */
function getJournal_(force) {
  if (TEST_JOURNAL_) return TEST_JOURNAL_;
  return withBenchOrders_(getJournalBase_(force));
}

function withBenchOrders_(r) {
  if (!TEST_JOURNAL_EXTRA_) return r;
  var orders = {};
  Object.keys(r.orders).forEach(function (k) { orders[k] = r.orders[k]; });
  Object.keys(TEST_JOURNAL_EXTRA_).forEach(function (k) { orders[k] = TEST_JOURNAL_EXTRA_[k]; });
  return { orders: orders, currentMonth: r.currentMonth };
}

/** Журнал лише з кешу (без відкриття таблиць журналу). null — якщо в кеші немає. */
function peekJournal_() {
  if (TEST_JOURNAL_) return { orders: TEST_JOURNAL_.orders, currentMonth: TEST_JOURNAL_.currentMonth, error: null };
  var hit = timed_('journal_cache', function () { return CacheService.getScriptCache().get(journalCacheKey_()); });
  if (!hit) return null;
  var r;
  try { r = JSON.parse(hit); } catch (e) { return null; }
  r = withBenchOrders_(r);
  return { orders: r.orders, currentMonth: r.currentMonth, error: null };
}

function getJournalBase_(force) {
  var cache = CacheService.getScriptCache();
  var key = journalCacheKey_();
  if (!force) {
    var hit = timed_('journal_cache', function () { return cache.get(key); });
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* читаємо заново */ } }
  }
  var orders = {};
  journalSources_().forEach(function (src) {
    timed_('journal_read', function () { return readJournalSheet_(src.url, src.month, src.label); }).rows.forEach(function (r) {
      var prev = orders[r.key];
      if (!prev || (prev.status !== 'active' && r.status === 'active')) orders[r.key] = r;
    });
  });
  var result = { orders: orders, currentMonth: getSetting_('journal_current_month') };
  try { cache.put(key, JSON.stringify(result), JOURNAL_CACHE_SECONDS); } catch (e) { /* завеликий — без кешу */ }
  return result;
}

/** Як getJournal_, але помилку журналу повертає полем error, щоб робота з уже початими замовленнями не зупинялась. */
function safeJournal_(force) {
  try {
    var j = getJournal_(force);
    return { orders: j.orders, currentMonth: j.currentMonth, error: null };
  } catch (e) {
    if (e && e.appCode === 'journal') return { orders: {}, currentMonth: getSetting_('journal_current_month'), error: e.message };
    throw e;
  }
}

/**
 * Ставить «Виконано» в журнал. ВИМКНЕНО: працює лише якщо write_back_enabled = TRUE.
 * Помилка тут не скасовує завершення замовлення.
 */
function writeBackDone_(order) {
  if (!bool_(getSetting_('write_back_enabled'))) return false;
  if (TEST_JOURNAL_) return false;
  try {
    var src = journalSources_().filter(function (s) { return s.month === order.month; })[0];
    if (!src) return false;
    var S = getSettings_();
    var sh = findSheetByName_(openJournal_(src.url, src.label), S.journal_sheet_name);
    if (!sh) return false;
    var values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getDisplayValues();
    var cols = findColumns_(values[0], src.label);
    for (var i = 1; i < values.length; i++) {
      if (normNumber_(values[i][cols.number]) === order.number) {
        sh.getRange(i + 1, cols.status + 1).setValue(S.journal_status_done);
        CacheService.getScriptCache().remove(journalCacheKey_());
        return true;
      }
    }
  } catch (e) {
    console.error('writeBackDone_: ' + (e && e.message));
  }
  return false;
}

/** Щомісячна зміна журналу: поточний → попередній, новий → поточний. */
function rotateJournal(newUrl, newMonth) {
  newUrl = str_(newUrl); newMonth = str_(newMonth);
  if (!/^https:\/\/docs\.google\.com\/spreadsheets\//.test(newUrl)) throw new Error('Потрібне посилання на Google-таблицю.');
  if (!/^\d{4}-\d{2}$/.test(newMonth)) throw new Error('Місяць у форматі yyyy-MM, напр. 2027-01.');
  return withLock_(function () {
    var S = getSettings_();
    if (S.journal_current_month === newMonth) throw new Error('Цей місяць уже поточний.');
    setSetting_('journal_previous_url', S.journal_current_url);
    setSetting_('journal_previous_month', S.journal_current_month);
    setSetting_('journal_current_url', newUrl);
    setSetting_('journal_current_month', newMonth);
    var msg = 'Поточний журнал: ' + newMonth + '. Попередній: ' + S.journal_current_month + '.';
    Logger.log(msg);
    return msg;
  });
}

function rotateJournalDialog() {
  var ui = SpreadsheetApp.getUi();
  try {
    var r1 = ui.prompt('Новий місяць', 'Посилання на журнал нового місяця:', ui.ButtonSet.OK_CANCEL);
    if (r1.getSelectedButton() !== ui.Button.OK) return;
    var r2 = ui.prompt('Новий місяць', 'Місяць у форматі yyyy-MM (напр. 2027-01):', ui.ButtonSet.OK_CANCEL);
    if (r2.getSelectedButton() !== ui.Button.OK) return;
    ui.alert(rotateJournal(r1.getResponseText(), r2.getResponseText()));
  } catch (e) {
    ui.alert(e.message);
  }
}
