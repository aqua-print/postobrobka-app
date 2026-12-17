/**
 * Tests.gs — перевірки, які запускаються з редактора Apps Script (Виконати → обрати функцію).
 *
 *  testPure()      — логіка без таблиць (заголовки, номери, дати, розрахунок часу).
 *  testJournal()   — ЛИШЕ ЧИТАЄ обидва журнали: вкладка «Поточка», заголовки, доступні замовлення.
 *  testAuth()      — вхід, помилки, блокування, ролі. Створює і видаляє тимчасових користувачів
 *                    test_w_<випадкове>, test_m_<випадкове>; видаляє лише їх.
 *  testScenario()  — повний сценарій роботи на тестових замовленнях TEST/… (журнал не читається),
 *                    після тесту рядки TEST/… видаляються.
 *  runAllTests()   — усе разом.
 *
 * testAuth і testScenario знімають знімок усіх нетестових рядків Users, Orders, Stages, Pauses
 * до і після запуску й падають, якщо щось змінилось. Видалення — лише через deleteTestRows_(),
 * який ніколи не видаляє рядок без test_ (Users) або TEST/ (інші аркуші).
 *
 * Результат — у «Журналі виконання». Помилка тесту = виняток із поясненням.
 */

var TEST_SLEEP_MS = 2000;

function assert_(cond, msg) {
  if (!cond) throw new Error('ТЕСТ НЕ ПРОЙДЕНО: ' + msg);
}

function assertEq_(actual, expected, msg) {
  if (actual !== expected) throw new Error('ТЕСТ НЕ ПРОЙДЕНО: ' + msg + ' — очікувалось ' + JSON.stringify(expected) + ', отримано ' + JSON.stringify(actual));
}

function runAllTests() {
  testPure();
  testJournal();
  testAuth();
  testScenario();
  testStats();
  testNewJournal();
  testConflicts();
  Logger.log('УСІ ТЕСТИ ПРОЙДЕНО');
}

// ---------- Захист справжніх даних ----------

var TEST_USER_PREFIX = 'test_';
var TEST_KEY_PREFIX = 'TEST/';
var GUARDED_SHEETS = ['Users', 'Orders', 'Stages', 'Pauses'];

function isTestRow_(sheetName, obj) {
  if (sheetName === 'Users') return normLogin_(obj.login).indexOf(TEST_USER_PREFIX) === 0;
  return String(obj.order_key || '').indexOf(TEST_KEY_PREFIX) === 0;
}

/** Знімок усіх НЕтестових рядків аркушів Users, Orders, Stages, Pauses (разом із номерами рядків не порівнюємо — лише вміст). */
function snapshotRealRows_() {
  var snap = {};
  GUARDED_SHEETS.forEach(function (name) {
    var t = readTable_(name);
    snap[name] = t.rows.filter(function (r) { return !isTestRow_(name, r); }).map(function (r) {
      return JSON.stringify(t.headers.map(function (h) { return h ? r[h] : ''; }));
    });
  });
  return snap;
}

function assertRealRowsUntouched_(before, testName) {
  var after = snapshotRealRows_();
  GUARDED_SHEETS.forEach(function (name) {
    var a = before[name], b = after[name];
    if (a.length !== b.length) {
      throw new Error('ТЕСТ ' + testName + ' ЗМІНИВ СПРАВЖНІ ДАНІ: аркуш ' + name + ' — було ' + a.length + ' нетестових рядків, стало ' + b.length +
        '. Відновіть аркуш через Файл → Історія версій.');
    }
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) throw new Error('ТЕСТ ' + testName + ' ЗМІНИВ СПРАВЖНІ ДАНІ: аркуш ' + name + ', рядок даних №' + (i + 1) + '.');
    }
  });
  Logger.log(testName + ': справжні рядки Users, Orders, Stages, Pauses не змінено.');
}

/** Запускає тест і перевіряє, що нетестові рядки лишились як були. */
function guarded_(testName, fn) {
  var before = snapshotRealRows_();
  var err = null;
  try { fn(); } catch (e) { err = e; }
  assertRealRowsUntouched_(before, testName);
  if (err) throw err;
}

/**
 * Видаляє рядки аркуша, для яких pred(рядок) = true. Читає аркуш заново під блокуванням,
 * видаляє знизу вгору і перед кожним видаленням перечитує саме цей рядок і перевіряє pred ще раз.
 * Рядок, який не є тестовим (isTestRow_), не видаляється ніколи — навіть якщо pred помилково каже «так».
 */
function deleteTestRows_(sheetName, pred) {
  return withLock_(function () {
    var t = readTable_(sheetName);
    var targets = t.rows.filter(function (r) { return isTestRow_(sheetName, r) && pred(r); })
      .map(function (r) { return r._row; })
      .sort(function (a, b) { return b - a; });
    var n = 0;
    targets.forEach(function (rowNum) {
      var vals = t.sheet.getRange(rowNum, 1, 1, t.headers.length).getValues()[0];
      var obj = {};
      t.headers.forEach(function (h, i) { if (h) obj[h] = normCell_(vals[i]); });
      if (!isTestRow_(sheetName, obj) || !pred(obj)) {
        throw new Error('Захист: рядок ' + rowNum + ' аркуша ' + sheetName + ' не тестовий — видалення зупинено.');
      }
      t.sheet.deleteRow(rowNum);
      n++;
    });
    return n;
  });
}

function testPure() {
  assertEq_(normNumber_(' д 17 '), 'Д17', 'номер з пробілом і малою д');
  assertEq_(normNumber_('D31'), 'Д31', 'латинська D');
  assertEq_(normNumber_(''), '', 'порожній номер');
  assertEq_(normText_('  Точна  дата закриття об’єкта виробництвом '), "точна дата закриття об'єкта виробництвом", 'нормалізація заголовка');

  var cols = findColumns_(['', 'Менеджер', 'Замовник', 'Прийнято в роботу', 'Назва виробу', 'Опис робіт', 'Статус',
    "Точна дата закриття об'єкта виробництвом", 'Примітки', 'Факт. час'], 'тест');
  assertEq_(cols.number, 0, 'номер — перший стовпець');
  assertEq_(cols.client, 2, 'Замовник');
  assertEq_(cols.status, 6, 'Статус');
  assertEq_(cols.deadline, 7, 'Дата здачі');
  var shuffled = findColumns_(['', 'Статус', ' ЗАМОВНИК '], 'тест');
  assertEq_(shuffled.client, 2, 'Замовник в іншому місці і регістрі');
  var err = null;
  try { findColumns_(['', 'Менеджер', 'Статус'], 'тест'); } catch (e) { err = e; }
  assert_(err && err.appCode === 'journal' && err.message.indexOf('Замовник') >= 0, 'помилка без стовпця «Замовник»');

  assertEq_(parseDeadline_('15.12', '2026-12'), '2026-12-15', 'дата без року');
  assertEq_(parseDeadline_('16.12.2026', '2026-12'), '2026-12-16', 'дата з роком (картка «В роботі» показує 16.12)');
  assertEq_(parseDeadline_('05.01', '2026-12'), '2027-01-05', 'січень у грудневому журналі');
  assertEq_(parseDeadline_('15.12.2026', '2026-12'), '2026-12-15', 'повна дата');
  assertEq_(parseDeadline_('15/12/26', '2026-12'), '2026-12-15', 'дата з /');
  assertEq_(parseDeadline_('терміново', '2026-12'), '', 'не дата');

  var st = { stage_id: 's1', started_at: '2026-12-15T09:00:00Z' };
  var ps = [{ stage_id: 's1', started_at: '2026-12-15T09:10:00Z', ended_at: '2026-12-15T09:40:00Z' },
    { stage_id: 's2', started_at: '2026-12-15T09:10:00Z', ended_at: '2026-12-15T09:20:00Z' }];
  assertEq_(stageWorkSec_(st, ps, '2026-12-15T10:00:00Z'), 30 * 60, 'етап 60 хв мінус пауза 30 хв');
  assertEq_(stageWorkSec_(st, [{ stage_id: 's1', started_at: '2026-12-15T09:50:00Z', ended_at: '' }], '2026-12-15T10:00:00Z'), 50 * 60, 'відкрита пауза');
  assertEq_(secBetween_('2026-12-15T09:00:00Z', '2026-12-15T09:00:42Z'), 42, 'secBetween_');
  assertEq_(asText_('16.12.2026'), "'16.12.2026", 'дата як текст — з апострофом');
  assertEq_(asText_('2026-12'), "'2026-12", 'місяць як текст — з апострофом');
  assertEq_(asText_('2026-12-15T09:00:00Z'), "'2026-12-15T09:00:00Z", 'час як текст — з апострофом');
  assertEq_(asText_('17'), "'17", 'число як текст — з апострофом');
  assertEq_(asText_('Д17'), 'Д17', 'номер з літерою — без апострофа');
  assertEq_(asText_('Поклейка плівки'), 'Поклейка плівки', 'звичайний текст — без апострофа');
  assertEq_(hashHex_('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'SHA-256');
  Logger.log('testPure: OK');
}

/** Лише читання журналів. Перевіряє, що в обох є вкладка з тими самими заголовками A–I. */
function testJournal() {
  clearConfig_();
  var sources = journalSources_();
  var res = sources.map(function (src) {
    var j = readJournalSheet_(src.url, src.month, src.label);
    var missing = JOURNAL_FIELDS.filter(function (f) { return j.cols[f.key] < 0; }).map(function (f) { return f.names[0]; });
    assert_(!missing.length, 'журнал ' + src.label + ': не знайдено стовпці ' + missing.join(', '));
    var active = j.rows.filter(function (r) { return r.status === 'active'; }).map(function (r) { return r.number; });
    var done = j.rows.filter(function (r) { return r.status === 'done'; }).length;
    Logger.log('Журнал ' + src.label + ': заголовки A–I = ' + JSON.stringify(j.headers.slice(0, 9)));
    Logger.log('  «Прийнято в роботу»: ' + (active.join(', ') || 'немає') + '; «Виконано»: ' + done);
    return { src: src, headers: j.headers.slice(0, 9).map(normText_) };
  });
  if (res.length < 2) {
    Logger.log('journal_previous_url порожній — попередній журнал не перевірено.');
  } else {
    assertEq_(JSON.stringify(res[1].headers), JSON.stringify(res[0].headers), 'заголовки A–I у журналах ' + res[0].src.month + ' і ' + res[1].src.month + ' однакові');
    Logger.log('Заголовки A–I в обох журналах однакові.');
  }
  Logger.log('testJournal: OK (журнали лише прочитано)');
}

function testAuth() {
  guarded_('testAuth', testAuthBody_);
}

function testAuthBody_() {
  var pw = 'Tst-' + Utilities.getUuid();
  var suffix = Utilities.getUuid().replace(/-/g, '').slice(0, 8);
  var W = TEST_USER_PREFIX + 'w_' + suffix, M = TEST_USER_PREFIX + 'm_' + suffix;
  var users = [W, M];
  try {
    users.forEach(function (u) { assert_(!findUser_(u), 'тестовий логін ' + u + ' вже існує'); });
    addUser(W, pw, 'Тест Працівник', 'worker');
    addUser(M, pw, 'Тест Керівник', 'manager');

    var r = handle_({ action: 'getBoard' });
    assertEq_(r.error, 'auth', 'без токена');
    r = handle_({ action: 'getBoard', token: 'nonsense' });
    assertEq_(r.error, 'auth', 'вигаданий токен');
    r = handle_({ action: 'login', login: W, password: pw + 'x' });
    assertEq_(r.error, 'bad_login', 'невірний пароль');
    assertEq_(r.message, BAD_LOGIN_MSG, 'текст помилки входу');
    r = handle_({ action: 'login', login: 'nobody_' + Date.now(), password: pw });
    assertEq_(r.message, BAD_LOGIN_MSG, 'невідомий логін — той самий текст');

    r = handle_({ action: 'login', login: ' ' + W.toUpperCase() + ' ', password: pw });
    assert_(r.ok && r.data.token && r.data.role === 'worker' && r.data.name === 'Тест Працівник', 'вхід працівника');
    var wt = r.data.token;
    assert_(/^[A-Za-z0-9_-]{40,}$/.test(wt), 'токен base64url');
    assert_(handle_({ action: 'me', token: wt }).ok, 'me з токеном');

    var props = PropertiesService.getScriptProperties().getProperties();
    assert_(!Object.keys(props).some(function (k) { return k.indexOf(wt) >= 0 || props[k].indexOf(wt) >= 0; }), 'токен не зберігається у відкритому вигляді');

    r = handle_({ action: 'login', login: M, password: pw });
    var mt = r.data.token;
    assertEq_(handle_({ action: 'getBoard', token: mt }).error, 'forbidden', 'керівник не має доступу до дій застосунку');
    assertEq_(handle_({ action: 'start', token: mt, order_key: 'x' }).error, 'forbidden', 'керівник не може почати');
    assert_(handle_({ action: 'me', token: mt }).ok, 'керівник: me');

    assert_(handle_({ action: 'logout', token: wt }).ok, 'вихід');
    assertEq_(handle_({ action: 'me', token: wt }).error, 'auth', 'після виходу токен недійсний');

    for (var i = 0; i < MAX_FAILS; i++) handle_({ action: 'login', login: W, password: 'wrong' });
    r = handle_({ action: 'login', login: W, password: pw });
    assertEq_(r.error, 'locked', 'після 5 невдалих спроб — блокування навіть з правильним паролем');

    var t = readTable_('Users');
    var row = t.rows.filter(function (x) { return x.login === W; })[0];
    assert_(row.password_hash && row.password_hash !== pw && String(row.password_hash).indexOf(pw) < 0, 'у таблиці лише хеш');

    assertEq_(handle_({ action: 'whatever', token: mt }).error, 'validation', 'невідома дія');
    Logger.log('testAuth: OK');
  } finally {
    users.forEach(function (u) { revokeSessions_(u); CacheService.getScriptCache().remove(failKey_(u)); });
    removeTestUsers_(users);
  }
}

/** Видаляє лише рядки Users з точно цими логінами, і лише якщо логін починається з test_. */
function removeTestUsers_(logins) {
  var list = logins.map(normLogin_).filter(function (l) { return l.indexOf(TEST_USER_PREFIX) === 0; });
  return deleteTestRows_('Users', function (r) { return list.indexOf(normLogin_(r.login)) >= 0; });
}

/** Видаляє рядки TEST/… з Orders, Stages, Pauses. Інших рядків не чіпає. */
function cleanupTestData() {
  ['Pauses', 'Stages', 'Orders'].forEach(function (name) {
    deleteTestRows_(name, function (r) { return String(r.order_key).indexOf(TEST_KEY_PREFIX) === 0; });
  });
}

function testScenario() {
  guarded_('testScenario', testScenarioBody_);
}

/**
 * New month journal: month from the file name, reminder by date, errors that need no spreadsheet.
 * Read-only: does not open journals and does not change Settings (full rotation is checked locally).
 */
function testNewJournal() {
  assertEq_(monthFromName_('журнал СІЧЕНЬ 2027', '2026-12'), '2027-01', 'СІЧЕНЬ 2027');
  assertEq_(monthFromName_('Журнал грудня 2026 (копія)', '2026-11'), '2026-12', 'грудня 2026');
  assertEq_(monthFromName_('Поточка 01.2027', '2026-12'), '2027-01', '01.2027');
  assertEq_(monthFromName_('journal 2027-02', '2026-12'), '2027-02', '2027-02');
  assertEq_(monthFromName_('журнал ЛЮТИЙ', '2026-12'), '2027-02', 'без року — найближчий після поточного');
  assertEq_(monthFromName_('журнал ГРУДЕНЬ', '2026-11'), '2026-12', 'без року, той самий рік');
  assertEq_(monthFromName_('журнал вересень 2026', '2026-12'), '2026-09', 'вересень ≠ березень');
  assertEq_(monthFromName_('журнал березень 2027', '2026-12'), '2027-03', 'березень');
  assertEq_(monthFromName_('Нова таблиця', '2026-12'), '', 'місяць не визначено');
  assertEq_(monthLabel_('2027-01'), 'січень 2027', 'назва місяця');

  var cur = getSetting_('journal_current_month');
  function at(ym, day, hhmm) { return new Date(kyivDayStartIso_(ym + '-' + day)).getTime() + (hhmm || 0) * 60000; }
  var next = nextMonth_(cur);
  assertEq_(journalReminder_(new Date(at(cur, '15'))), null, 'у поточному місяці стрічки немає');
  assertEq_(journalReminder_(new Date(at(cur, '01') + 30 * 60000 - 3600000)), null, 'за годину до 1-го (за Києвом) ще немає');
  var r = journalReminder_(new Date(at(next, '01', 30)));
  assert_(r && r.month === next && r.label === monthLabel_(next), '1-го о 00:30 за Києвом — стрічка «' + monthLabel_(next) + '»: ' + JSON.stringify(r));

  var W = { login: 'test_w', name: 'Тест', role: 'worker' };
  var M = { login: 'test_m', name: 'Тест', role: 'manager' };
  function errIs(res, code, text, what) {
    assert_(!res.ok && res.error === code && res.message.indexOf(text) >= 0, what + ': ' + JSON.stringify(res));
  }
  errIs(dispatch_('journalCheck', { url: 'https://example.com/x' }, W), 'validation', 'не посилання на Google-таблицю', 'чуже посилання');
  var S = getSettings_();
  if (S.journal_current_url) errIs(dispatch_('journalCheck', { url: S.journal_current_url }, W), 'validation', 'той самий журнал', 'поточний журнал ще раз');
  if (S.journal_previous_url) errIs(dispatch_('journalCheck', { url: S.journal_previous_url }, W), 'validation', 'попереднього місяця', 'попередній журнал');
  errIs(dispatch_('journalConfirm', { url: 'https://example.com/x' }, M), 'forbidden', '', 'керівник журнал не додає');
  assertEq_(getSetting_('journal_current_url'), S.journal_current_url, 'налаштування не змінились');
  Logger.log('testNewJournal: OK (журнали не відкривались, Settings не змінено)');
}

/** getStats on test rows with known times (TEST/Д95x), including the Kyiv day boundary. */
function testStats() {
  guarded_('testStats', testStatsBody_);
}

function testStatsBody_() {
  var M = { login: 'test_m', name: 'Тест Керівник', role: 'manager' };
  var W = { login: 'test_w', name: 'Тест Працівник', role: 'worker' };
  TEST_MODE_ = true;
  cleanupTestData();
  try {
    var O = readTable_('Orders'), ST = readTable_('Stages'), PA = readTable_('Pauses');
    function order(n, state, started, finished, work, wait, count) {
      var o = { order_key: 'TEST/Д' + n, month: 'TEST', number: 'Д' + n, client: 'Тест-клієнт ' + n, item: 'виріб ' + n, description: '',
        manager: '', accepted_date: '', deadline: '', state: state, journal_closed: false, started_at: started, finished_at: finished,
        current_stage_id: '', work_sec: work, wait_sec: wait, stages_count: count, worker: 'Тест', current_worker_login: '', run_id: 'r' + n };
      appendRow_(O, o);
      return o;
    }
    function stage(n, seq, type, custom, from, to, work, comment) {
      appendRow_(ST, { stage_id: 's' + n + '-' + seq, order_key: 'TEST/Д' + n, run_id: 'r' + n, seq: seq, stage_type: type, custom_text: custom,
        started_at: from, ended_at: to, work_sec: work, worker: 'Тест', comment: comment || '' });
    }
    // Д950: 2 stages, pause inside stage 2 → finished 10.11 (Kyiv)
    order(950, 'done', '2026-11-10T08:00:00Z', '2026-11-10T09:50:00Z', 6000, 600, 2);
    stage(950, 1, 'Поклейка плівки', '', '2026-11-10T08:00:00Z', '2026-11-10T08:30:00Z', 1800, 'з двох боків');
    stage(950, 2, OTHER, 'шліфування', '2026-11-10T08:30:00Z', '2026-11-10T09:50:00Z', 4200);
    appendRow_(PA, { pause_id: 'p950', order_key: 'TEST/Д950', run_id: 'r950', stage_id: 's950-2', reason: 'Сохне клей', custom_reason: '',
      started_at: '2026-11-10T09:00:00Z', ended_at: '2026-11-10T09:10:00Z', duration_sec: 600, worker: 'Тест', resumed_by: 'Тест' });
    // Д951: finished 22:30 UTC on 11.11 = 00:30 on 12.11 in Kyiv
    order(951, 'done', '2026-11-11T21:30:00Z', '2026-11-11T22:30:00Z', 3600, 0, 1);
    stage(951, 1, 'Поклейка плівки', '', '2026-11-11T21:30:00Z', '2026-11-11T22:30:00Z', 3600);
    // Д952: finished 30.11 22:30 UTC = 01.12 in Kyiv → not in November
    order(952, 'done', '2026-11-30T21:00:00Z', '2026-11-30T22:30:00Z', 5400, 0, 1);
    stage(952, 1, 'Поклейка плівки', '', '2026-11-30T21:00:00Z', '2026-11-30T22:30:00Z', 5400);
    // Д953: on pause now
    order(953, 'paused', '2026-11-20T08:00:00Z', '', 0, 0, 1);

    var errIs = function (r, code, what) { assert_(!r.ok && r.error === code, what + ': ' + JSON.stringify(r)); };
    errIs(dispatch_('getStats', { from: '2026-11-01', to: '2026-11-30' }, W), 'forbidden', 'працівник не бачить статистику');
    errIs(dispatch_('getStats', { from: '2026-11-31', to: '2026-11-30' }, M), 'validation', 'неіснуюча дата');

    var r = dispatch_('getStats', { from: '2026-11-01', to: '2026-11-30' }, M);
    assert_(r.ok, 'getStats: ' + JSON.stringify(r));
    var s = r.data;
    assertEq_(s.kpi.donePeriod, 2, 'завершено за листопад (Д952 — вже 1 грудня за Києвом)');
    assertEq_(s.kpi.paused, 1, 'на паузі');
    assertEq_(s.kpi.inProgress, 0, 'в роботі');
    assertEq_(s.kpi.avgWorkSec, 4800, 'середня робота');
    assertEq_(s.kpi.waitShare, 0.059, 'частка очікування 600 / 10200');
    assertEq_(s.byDay.length, 30, 'днів у листопаді');
    assertEq_(s.byDay.filter(function (d) { return d.done; }).map(function (d) { return d.date + ':' + d.done; }).join(','),
      '2026-11-10:1,2026-11-12:1', 'по днях за київським часом');
    assertEq_(s.byStage.map(function (b) { return b.type + ':' + b.count + ':' + b.avgSec + ':' + b.minSec + ':' + b.maxSec; }).join(','),
      'Поклейка плівки:2:2700:1800:3600,' + OTHER + ':1:4200:4200:4200', 'середній час етапу, «Інше» останнім');
    assertEq_(s.orders.map(function (o) { return o.number; }).join(','), 'Д951,Д950', 'новіші зверху');
    var t = s.orders[1].timeline;
    assertEq_(t.map(function (x) { return x.kind + ':' + (x.seq || '') + ':' + x.name + ':' + x.sec; }).join(' | '),
      'stage:1:Поклейка плівки:1800 | stage:2:шліфування:1800 | pause::Сохне клей:600 | stage:2:шліфування:2400',
      'етап 2 поділено паузою');
    assertEq_(t[0].comment, 'з двох боків', 'коментар етапу');

    var day = dispatch_('getStats', { from: '2026-11-12', to: '2026-11-12' }, M).data;
    assertEq_(day.kpi.donePeriod, 1, 'за день 12.11');
    assertEq_(day.byDay.length, 14, '«День» — 14 стовпчиків');
    assertEq_(day.byDay[13].date, '2026-11-12', 'останній — обраний день');
    assertEq_(day.kpi.weekOfPeriod.from, '2026-11-09', 'тиждень обраного дня з понеділка');
    assertEq_(day.kpi.weekOfPeriod.done + '/' + day.kpi.weekOfPeriod.days, '2/5', 'за тиждень 2 завершені за 5 робочих днів');
    assertEq_(day.kpi.dayAvgWeek, 0.4, 'у середньому за день тижня');
    assertEq_(typeof day.kpi.doneYesterday, 'number', 'є «вчора»');
    Logger.log('testStats: OK');
  } finally {
    cleanupTestData();
    TEST_MODE_ = false;
  }
}

function testScenarioBody_() {
  var K1 = 'TEST/Д901', K2 = 'TEST/Д902';
  function jrow(key, client, deadlineIso) {
    var num = key.split('/')[1];
    return { key: key, month: 'TEST', number: num, client: client, item: 'тестовий виріб', description: 'тест', manager: 'тест',
      accepted: '', deadline: '', deadline_iso: deadlineIso, notes: '', status: 'active' };
  }
  var A = { login: 'test_a', name: 'Тест А', role: 'worker' };
  var B = { login: 'test_b', name: 'Тест Б', role: 'worker' };
  var n = 0;
  function aid() { return 'test-' + Utilities.getUuid() + '-' + (n++); }
  function call(action, params, who) { return dispatch_(action, params || {}, who); }
  function ok(r, what) { assert_(r.ok, what + ': ' + (r.error || '') + ' ' + (r.message || '')); return r.data; }
  function errIs(r, code, what) { assert_(!r.ok && r.error === code, what + ': очікувалась помилка ' + code + ', отримано ' + JSON.stringify(r)); }
  function sleep() { Utilities.sleep(TEST_SLEEP_MS); }

  TEST_MODE_ = true;
  TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST' };
  TEST_JOURNAL_.orders[K1] = jrow(K1, 'Тест-клієнт 1', '2026-12-20');
  TEST_JOURNAL_.orders[K2] = jrow(K2, 'Тест-клієнт 2', '2026-12-18');
  cleanupTestData();
  try {
    var b = ok(call('getBoard', {}, A), 'getBoard');
    assertEq_(b.active, null, 'спочатку нічого не в роботі');
    assertEq_(b.available.map(function (x) { return x.order_key; }).join(','), K2 + ',' + K1, 'доступні, раніша здача вище');
    var type1 = b.stageTypes[0], type2 = b.stageTypes[1], reason = b.pauseReasons[0];
    assert_(type1 && type2 && reason, 'довідники не порожні');

    errIs(call('start', { order_key: K1, stage_type: type1 }, A), 'validation', 'start без client_action_id');
    errIs(call('start', { order_key: K1, stage_type: OTHER, client_action_id: aid() }, A), 'validation', '«Інше» без тексту');
    errIs(call('start', { order_key: 'TEST/Д999', stage_type: type1, client_action_id: aid() }, A), 'not_found', 'немає в журналі');
    ['pause', 'resume', 'finish', 'nextStage'].forEach(function (act) {
      var r = call(act, { order_key: 'TEST/Д998', reason: reason, stage_type: type1, client_action_id: aid() }, A);
      errIs(r, 'not_found', act + ' неіснуючого');
      assertEq_(r.message, 'Замовлення не знайдено.', act + ': повідомлення «Замовлення не знайдено»');
    });

    // 1. A: Почати K1
    var id1 = aid();
    b = ok(call('start', { order_key: K1, stage_type: type1, comment: 'перший', client_action_id: id1 }, A), 'start K1');
    assertEq_(b.active.order_key, K1, 'K1 у роботі');
    assertEq_(b.active.stage.seq, 1, 'етап 1');
    assert_(b.available.every(function (x) { return x.order_key !== K1; }), 'K1 зник з доступних');
    b = ok(call('start', { order_key: K1, stage_type: type1, client_action_id: id1 }, A), 'повтор start з тим самим id');
    assertEq_(b.active.stages_count, 1, 'повтор не створив нічого');
    errIs(call('start', { order_key: K1, stage_type: type1, client_action_id: aid() }, A), 'bad_state', 'почати вже почате');
    sleep();

    // 2. A: Наступний етап (двічі той самий id і застарілий current_stage_id)
    var stage1 = b.active.stage.stage_id;
    var id2 = aid();
    b = ok(call('nextStage', { order_key: K1, stage_type: OTHER, custom_text: 'тест інше', current_stage_id: stage1, client_action_id: id2 }, A), 'nextStage');
    b = ok(call('nextStage', { order_key: K1, stage_type: OTHER, custom_text: 'тест інше', current_stage_id: stage1, client_action_id: id2 }, A), 'nextStage повтор');
    assertEq_(b.active.stages_count, 2, 'подвійне натискання — один новий етап');
    errIs(call('nextStage', { order_key: K1, stage_type: type2, current_stage_id: stage1, client_action_id: aid() }, A), 'bad_state', 'застарілий current_stage_id');
    assertEq_(b.active.stage.name, 'тест інше', 'назва етапу «Інше»');
    errIs(call('nextStage', { order_key: K1, stage_type: type2, client_action_id: aid() }, B), 'bad_state', 'B не може змінити етап чужого замовлення');
    b = ok(call('updateStage', { stage_id: b.active.stage.stage_id, stage_type: type2, comment: 'виправлено' }, A), 'updateStage');
    assertEq_(b.active.stage.stage_type, type2, 'тип етапу змінено');
    sleep();

    // 3. A: Пауза K1
    b = ok(call('pause', { order_key: K1, reason: reason, client_action_id: aid() }, A), 'pause K1');
    assertEq_(b.active, null, 'після паузи нічого не в роботі');
    assertEq_(b.paused.length, 1, 'K1 на паузі');
    assertEq_(b.paused[0].pause.name, reason, 'причина паузи');
    errIs(call('pause', { order_key: K1, reason: reason, client_action_id: aid() }, A), 'bad_state', 'пауза на паузі');
    errIs(call('nextStage', { order_key: K1, stage_type: type1, client_action_id: aid() }, A), 'bad_state', 'наступний етап на паузі');

    // 4. A: Почати K2, при цьому Продовжити K1 → busy
    // client_time: момент натискання береться, якщо він у межах ±2 хв, інакше — серверний час.
    var pressed = new Date(Math.floor(Date.now() / 1000) * 1000 - 30000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    b = ok(call('start', { order_key: K2, stage_type: type1, client_time: pressed, client_action_id: aid() }, A), 'start K2');
    assertEq_(b.active.order_key, K2, 'K2 у роботі');
    assertEq_(b.active.started_at, pressed, 'час старту = client_time (натискання 30 с тому)');
    assert_(b.available === null || Array.isArray(b.available), 'available у відповіді дії — список або null');
    var busy = call('resume', { order_key: K1, client_action_id: aid() }, A);
    errIs(busy, 'busy', 'продовжити K1, поки K2 у роботі');
    assertEq_(busy.active_order_key, K2, 'busy вказує на K2');
    sleep();

    // 5. A: Завершити K2
    var tooOld = new Date(Date.now() - 10 * 60000).toISOString();
    b = ok(call('finish', { order_key: K2, client_time: tooOld, client_action_id: aid() }, A), 'finish K2');
    assertEq_(b.active, null, 'K2 завершено');
    var k2row = findOrder_(db_(), K2);
    assert_(secBetween_(k2row.finished_at, nowIso_()) < 60, 'client_time 10 хв тому відкинуто — взято серверний час');
    errIs(call('nextStage', { order_key: K2, stage_type: type1, client_action_id: aid() }, A), 'bad_state', 'етап у завершеному');
    errIs(call('finish', { order_key: K2, client_action_id: aid() }, A), 'bad_state', 'завершити двічі');
    assert_(b.available.every(function (x) { return x.order_key !== K2; }), 'завершене не повертається в доступні');
    sleep();

    // 6. B (інший працівник): Продовжити K1 → етап A закривається в момент паузи, у B новий етап того ж типу
    b = ok(call('resume', { order_key: K1, client_action_id: aid() }, B), 'resume K1 працівником B');
    assertEq_(b.active.order_key, K1, 'K1 у роботі в B');
    assertEq_(b.active.stage.seq, 3, 'для B відкрито етап 3');
    assertEq_(b.active.stage.stage_type, type2, 'той самий тип етапу');
    assertEq_(b.active.stage.worker, B.name, 'етап 3 — на B');
    assertEq_(ok(call('getBoard', {}, A), 'board A').active, null, 'в A нічого не в роботі');
    sleep();

    // 7. B: Пауза і знову Продовжити тим самим B → етап триває
    b = ok(call('pause', { order_key: K1, reason: OTHER, custom_reason: 'тест причина', client_action_id: aid() }, B), 'pause B');
    sleep();
    b = ok(call('resume', { order_key: K1, client_action_id: aid() }, B), 'resume B');
    assertEq_(b.active.stage.seq, 3, 'той самий працівник — етап 3 триває');
    sleep();

    // 8. B: Завершити K1
    b = ok(call('finish', { order_key: K1, client_action_id: aid() }, B), 'finish K1');
    assertEq_(b.active, null, 'K1 завершено');
    assertEq_(b.paused.length, 0, 'на паузі порожньо');

    // Перевірка часу
    [K1, K2].forEach(function (k) {
      var g = ok(call('getOrder', { order_key: k }, A), 'getOrder ' + k);
      var o = g.order;
      assertEq_(o.state, 'done', k + ' done');
      var total = secBetween_(o.started_at, o.finished_at);
      var sumStages = o.stages.reduce(function (s, x) { return s + x.work_sec; }, 0);
      var sumPauses = g.pauses.reduce(function (s, x) { return s + x.duration_sec; }, 0);
      assertEq_(o.work_sec, sumStages, k + ': work_sec = сума етапів');
      assertEq_(o.wait_sec, sumPauses, k + ': wait_sec = сума пауз');
      assertEq_(o.work_sec + o.wait_sec, total, k + ': робота + очікування = від початку до завершення');
      assert_(o.stages.every(function (s) { return !s.open && s.ended_at; }), k + ': усі етапи закриті');
      Logger.log(k + ': етапів ' + o.stages_count + ', робота ' + o.work_sec + ' с, очікування ' + o.wait_sec + ' с, разом ' + total + ' с');
    });
    var g1 = ok(call('getOrder', { order_key: K1 }, A), 'getOrder K1');
    assertEq_(g1.order.stages_count, 3, 'K1: 3 етапи');
    assertEq_(g1.pauses.length, 2, 'K1: 2 паузи');
    assertEq_(g1.pauses[0].worker, A.name, 'першу паузу поставив A');
    assertEq_(g1.pauses[0].resumed_by, B.name, 'першу паузу зняв B');
    assertEq_(g1.pauses[1].resumed_by, B.name, 'другу паузу зняв B');
    assertEq_(g1.order.stages[1].ended_at, g1.pauses[0].started_at, 'етап 2 (A) закрито в момент паузи');
    assertEq_(g1.order.stages[2].started_at, g1.pauses[0].ended_at, 'етап 3 (B) почато в момент «Продовжити»');
    assertEq_(g1.order.stages[0].comment, 'перший', 'коментар етапу 1');
    assertEq_(g1.order.worker, A.name, 'Orders.worker — хто почав');
    assertEq_(g1.events.map(function (e) { return e.kind; }).join(','), 'stage,stage,pause,stage,pause', 'хронологія');

    var before = JSON.stringify(g1.order);
    recalcOrder(K1);
    assertEq_(JSON.stringify(ok(call('getOrder', { order_key: K1 }, A), 'getOrder').order), before, 'recalcOrder нічого не змінює на правильних даних');

    // Завершення з паузи: етап закривається в момент паузи
    TEST_JOURNAL_.orders['TEST/Д903'] = jrow('TEST/Д903', 'Тест-клієнт 3', '');
    ok(call('start', { order_key: 'TEST/Д903', stage_type: type1, client_action_id: aid() }, A), 'start Д903');
    sleep();
    ok(call('pause', { order_key: 'TEST/Д903', reason: reason, client_action_id: aid() }, A), 'pause Д903');
    sleep();
    errIs(call('finish', { order_key: 'TEST/Д903', client_action_id: aid() }, B), 'bad_state', 'завершити з паузи, не бачивши паузи');
    ok(call('finish', { order_key: 'TEST/Д903', expected: { state: 'paused' }, client_action_id: aid() }, B), 'B завершує Д903 з паузи (бачив «На паузі»)');
    var g3 = ok(call('getOrder', { order_key: 'TEST/Д903' }, A), 'getOrder Д903').order;
    assertEq_(g3.stages[0].ended_at, ok(call('getOrder', { order_key: 'TEST/Д903' }, A), '').pauses[0].started_at, 'етап закрито в момент паузи');
    assert_(g3.wait_sec >= 1, 'пауза до завершення — очікування');

    // Рядки-сироти (випадок 2026-12/Д41): рядок Orders видалено вручну, Stages лишились.
    deleteTestRows_('Orders', function (r) { return r.order_key === K2; });
    b = ok(call('getBoard', {}, A), 'board після видалення рядка Orders');
    assert_(b.available.some(function (x) { return x.order_key === K2; }), 'K2 знову в доступних');
    b = ok(call('start', { order_key: K2, stage_type: type2, client_action_id: aid() }, A), 'K2: почати вдруге');
    assertEq_(b.active.stage.seq, 1, 'K2: новий запуск починається з етапу 1, старі етапи не рахуються');
    assertEq_(b.active.stages_count, 1, 'K2: у запуску 1 етап');
    ok(call('pause', { order_key: K2, reason: reason, client_action_id: aid() }, A), 'K2: пауза');
    ok(call('finish', { order_key: K2, expected: { state: 'paused' }, client_action_id: aid() }, A), 'K2: завершити з паузи після перезапуску');
    var gk2 = ok(call('getOrder', { order_key: K2 }, A), 'getOrder K2').order;
    assertEq_(gk2.stages_count, 1, 'K2: підсумки лише по новому запуску');

    // Старий рядок done поруч із новим (видалення не збереглось): сервер дивиться на поточний рядок.
    var K4 = 'TEST/Д904';
    TEST_JOURNAL_.orders[K4] = jrow(K4, 'Тест-клієнт 4', '');
    ok(call('start', { order_key: K4, stage_type: type1, client_action_id: aid() }, A), 'K4: почати');
    withLock_(function () {
      // Старий рядок done має стояти ВИЩЕ поточного: додаємо його, потім переносимо поточний рядок у кінець.
      var cur = readTable_('Orders').rows.filter(function (r) { return r.order_key === K4; })[0];
      var copy = {};
      Object.keys(cur).forEach(function (k) { if (k !== '_row') copy[k] = cur[k]; });
      appendRow_(readTable_('Orders'), { order_key: K4, month: 'TEST', number: 'Д904', state: 'done', run_id: 'old-run',
        started_at: '2026-01-01T00:00:00Z', finished_at: '2026-01-01T01:00:00Z', work_sec: 3600, wait_sec: 0, stages_count: 1 });
      readTable_('Orders').sheet.deleteRow(cur._row);
      appendRow_(readTable_('Orders'), copy);
      var keys = readTable_('Orders').rows.filter(function (r) { return r.order_key === K4; }).map(function (r) { return r.state; }).join(',');
      assertEq_(keys, 'done,in_progress', 'K4: старий рядок done вище поточного');
      appendRow_(readTable_('Stages'), { stage_id: 'old-stage', order_key: K4, run_id: 'old-run', seq: 1, stage_type: type1,
        started_at: '2026-01-01T00:00:00Z', ended_at: '2026-01-01T01:00:00Z', work_sec: 3600 });
    });
    b = ok(call('pause', { order_key: K4, reason: reason, client_action_id: aid() }, A), 'K4: пауза при старому рядку done');
    assert_(b.paused.some(function (x) { return x.order_key === K4 && x.stage.seq === 1; }), 'K4 на паузі, етап 1');
    ok(call('finish', { order_key: K4, expected: { state: 'paused' }, client_action_id: aid() }, A), 'K4: завершити — не «вже завершене»');

    // Скидання замовлення: видаляє всі рядки (усі запуски) з Orders, Stages, Pauses.
    var cnt = countOrderRows_(K4);
    assert_(cnt.Orders === 2 && cnt.Stages === 2 && cnt.Pauses === 1, 'K4 до скидання: ' + JSON.stringify(cnt));
    var res = resetOrder_(K4);
    assertEq_(JSON.stringify(res), JSON.stringify({ Pauses: 1, Stages: 2, Orders: 2 }), 'видалено рядки K4');
    assertEq_(JSON.stringify(countOrderRows_(K4)), JSON.stringify({ Orders: 0, Stages: 0, Pauses: 0 }), 'K4 повністю прибрано');
    assert_(countOrderRows_(K1).Orders === 1, 'інші замовлення не зачеплено');

    Logger.log('testScenario: OK');
  } finally {
    cleanupTestData();
    TEST_MODE_ = false;
    TEST_JOURNAL_ = null;
  }
}


/**
 * Two devices of one worker (and another worker): an action from a stale screen must be refused with bad_state
 * and must change nothing. «Phone» acts first, «computer» still shows the old state (expected = what it saw).
 */
function testConflicts() {
  guarded_('testConflicts', testConflictsBody_);
}

function testConflictsBody_() {
  var K = 'TEST/Д911';
  var A = { login: 'test_a', name: 'Тест А', role: 'worker' };
  var B = { login: 'test_b', name: 'Тест Б', role: 'worker' };
  var n = 0;
  function aid() { return 'test-' + Utilities.getUuid() + '-' + (n++); }
  function call(action, params, who) { return dispatch_(action, params || {}, who || A); }
  function ok(r, what) { assert_(r.ok, what + ': ' + (r.error || '') + ' ' + (r.message || '')); return r.data; }
  function sleep() { Utilities.sleep(TEST_SLEEP_MS); }
  /** Everything an action could change (not the running counters). */
  function snap() {
    var db = db_();
    loadRuns_(db, null);
    var o = findOrder_(db, K);
    return JSON.stringify({
      state: o.state, cur: o.current_stage_id, who: o.current_worker_login, fin: o.finished_at,
      stages: orderStages_(db, o).map(function (x) { return [x.stage_id, x.stage_type, x.custom_text, x.ended_at, x.comment]; }),
      pauses: orderPauses_(db, o).map(function (x) { return [x.pause_id, x.ended_at]; })
    });
  }
  function refused(action, params, what, who) {
    var before = snap();
    var r = call(action, Object.assign({ order_key: K, client_action_id: aid() }, params), who);
    assert_(!r.ok && r.error === 'bad_state', what + ': очікувалась bad_state, отримано ' + JSON.stringify(r).slice(0, 300));
    assertEq_(snap(), before, what + ': нічого не змінилось');
  }
  function view() {
    var b = ok(call('getBoard', {}), 'getBoard');
    if (b.active && b.active.order_key === K) return b.active;
    return b.paused.filter(function (o) { return o.order_key === K; })[0] || null;
  }

  TEST_MODE_ = true;
  TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST' };
  TEST_JOURNAL_.orders[K] = { key: K, month: 'TEST', number: 'Д911', client: 'Тест-конфлікт', item: 'тест', description: '', manager: '',
    accepted: '', deadline: '', deadline_iso: '', notes: '', status: 'active' };
  cleanupTestData();
  try {
    var types = ok(call('getBoard', {}), 'getBoard').stageTypes, reason = ok(call('getBoard', {}), '').pauseReasons[0];
    var t1 = types[0], t2 = types[1];
    ok(call('start', { order_key: K, stage_type: t1, client_action_id: aid() }), 'start');
    var seen = view();                                   // the computer's screen: in progress, stage 1
    var S1 = seen.stage.stage_id;
    var running = { state: 'in_progress', stage_id: S1 };
    sleep();

    // 1. Pause on the phone → stale actions on the computer
    ok(call('pause', { order_key: K, reason: reason, expected: running, client_action_id: aid() }), 'phone: pause');
    var P1 = view().pause.pause_id;
    refused('nextStage', { stage_type: t2, current_stage_id: S1, expected: running }, 'на паузі: nextStage з комп\'ютера');
    refused('pause', { reason: reason, expected: running }, 'на паузі: pause з комп\'ютера');
    refused('finish', { expected: running }, 'на паузі: finish з комп\'ютера');
    refused('updateStage', { stage_id: S1, stage_type: t2, expected: running }, 'на паузі: updateStage з комп\'ютера');
    refused('nextStage', { stage_type: t2 }, 'на паузі: nextStage без expected (старий сайт)');
    refused('finish', {}, 'на паузі: finish без expected (старий сайт) — пауза не знімається мовчки');
    refused('pause', { reason: reason, expected: running }, 'на паузі: pause іншого працівника', B);
    assertEq_(view().state, 'paused', 'після всіх спроб замовлення на паузі');

    // 2. Resume on the phone, pause again → a stale «Продовжити» (old pause) is refused
    var pausedSeen = { state: 'paused', pause_id: P1 };
    ok(call('resume', { order_key: K, expected: pausedSeen, client_action_id: aid() }), 'phone: resume');
    refused('resume', { expected: pausedSeen }, 'продовжено на телефоні: resume з комп\'ютера');
    sleep();
    ok(call('pause', { order_key: K, reason: reason, expected: running, client_action_id: aid() }), 'phone: pause again');
    var P2 = view().pause.pause_id;
    assert_(P2 && P2 !== P1, 'нова пауза');
    refused('resume', { expected: pausedSeen }, 'нова пауза: resume зі старою pause_id');
    ok(call('resume', { order_key: K, expected: { state: 'paused', pause_id: P2 }, client_action_id: aid() }), 'resume з правильною pause_id');
    sleep();

    // 3. Next stage on the phone → stale stage on the computer
    ok(call('nextStage', { order_key: K, stage_type: t2, current_stage_id: S1, expected: running, client_action_id: aid() }), 'phone: nextStage');
    var S2 = view().stage.stage_id;
    refused('nextStage', { stage_type: t1, current_stage_id: S1, expected: running }, 'етап змінено: nextStage');
    refused('pause', { reason: reason, expected: running }, 'етап змінено: pause');
    refused('finish', { expected: running }, 'етап змінено: finish');
    refused('updateStage', { stage_id: S2, stage_type: t1, expected: running }, 'етап змінено: updateStage нового етапу з очікуванням старого');
    var r = call('updateStage', { stage_id: S1, stage_type: t2, expected: running });
    assert_(!r.ok && r.error === 'bad_state', 'етап змінено: updateStage закритого етапу');
    ok(call('updateStage', { stage_id: S2, stage_type: t2, comment: 'ok', expected: { state: 'in_progress', stage_id: S2 } }), 'updateStage з правильним станом');
    sleep();

    // 4. Finish on the phone → any action from the computer
    var running2 = { state: 'in_progress', stage_id: S2 };
    ok(call('finish', { order_key: K, expected: running2, client_action_id: aid() }), 'phone: finish');
    refused('nextStage', { stage_type: t1, current_stage_id: S2, expected: running2 }, 'завершено: nextStage');
    refused('pause', { reason: reason, expected: running2 }, 'завершено: pause');
    refused('resume', { expected: { state: 'paused', pause_id: P2 } }, 'завершено: resume');
    refused('finish', { expected: running2 }, 'завершено: finish');
    refused('finish', { expected: { state: 'paused', pause_id: P2 } }, 'завершено: finish з картки «На паузі»');
    refused('updateStage', { stage_id: S2, stage_type: t1, expected: running2 }, 'завершено: updateStage');
    var start2 = call('start', { order_key: K, stage_type: t1, client_action_id: aid() });
    assert_(!start2.ok && start2.error === 'bad_state', 'завершено: start ще раз');

    // 5. Expected state is checked before anything else: a wrong expectation on a correct request
    TEST_JOURNAL_.orders['TEST/Д912'] = Object.assign({}, TEST_JOURNAL_.orders[K], { key: 'TEST/Д912', number: 'Д912' });
    ok(call('start', { order_key: 'TEST/Д912', stage_type: t1, client_action_id: aid() }), 'start Д912');
    var r2 = call('pause', { order_key: 'TEST/Д912', reason: reason, expected: { state: 'paused' }, client_action_id: aid() });
    assert_(!r2.ok && r2.error === 'bad_state', 'пауза, коли клієнт думав, що вже на паузі');
    assertEq_(r2.actual_state, 'in_progress', 'сервер каже фактичний стан');
    ok(call('finish', { order_key: 'TEST/Д912', expected: { state: 'in_progress' }, client_action_id: aid() }), 'finish Д912');
    Logger.log('testConflicts: OK');
  } finally {
    TEST_MODE_ = false;
    TEST_JOURNAL_ = null;
    cleanupTestData();
  }
}
