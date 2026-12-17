/**
 * Tests.gs — перевірки, які запускаються з редактора Apps Script (Виконати → обрати функцію).
 *
 *  testPure()      — логіка без таблиць (заголовки, номери, дати, розрахунок часу).
 *  testJournal()   — ЛИШЕ ЧИТАЄ обидва журнали: вкладка «Поточка», заголовки, доступні замовлення.
 *  testAuth()      — вхід, помилки, блокування, ролі. Створює і видаляє тимчасових користувачів
 *                    test_w_<випадкове>, test_m_<випадкове>; видаляє лише їх.
 *  testScenario()  — повний сценарій роботи на тестових замовленнях TEST/… (журнал не читається),
 *                    після тесту рядки TEST/… видаляються.
 *  testStats, testNewJournal, testConflicts, testAdmin — дашборд, новий журнал, конфлікти пристроїв, адмінка.
 *
 *  runTestsCore()  — testPure, testJournal, testAuth, testScenario, testStats, testNewJournal.
 *  runTestsAdmin() — testConflicts, testAdmin.
 *  runAllTests()   — обидві частини; якщо час запуску підходить до ліміту Google (6 хв), зупиняється
 *                    між тестами і пише, що запустити далі (тест посередині не обривається).
 *  cleanupTestData() — прибрати все тестове, що лишилось після обірваного запуску (і пункт меню).
 *
 * Тести знімають знімок усіх нетестових рядків (GUARDED_SHEETS) до і після запуску й падають, якщо щось
 * змінилось. Видалення — лише через deleteTestRows_(), який ніколи не видаляє рядок без test_ (Users,
 * AuditLog), TEST/ (замовлення) або «TEST » (етапи й причини).
 * Замість очікування тести зсувають годинник сервера (TEST_CLOCK_MS_), тож пауз немає.
 *
 * Результат — у «Журналі виконання». Помилка тесту = виняток із поясненням.
 */

/** One «second» between test actions: the clock moves forward, nobody waits. */
var TEST_STEP_MS = 2000;
function testTick_() { TEST_CLOCK_MS_ += TEST_STEP_MS; }

function assert_(cond, msg) {
  if (!cond) throw new Error('ТЕСТ НЕ ПРОЙДЕНО: ' + msg);
}

function assertEq_(actual, expected, msg) {
  if (actual !== expected) throw new Error('ТЕСТ НЕ ПРОЙДЕНО: ' + msg + ' — очікувалось ' + JSON.stringify(expected) + ', отримано ' + JSON.stringify(actual));
}

var CORE_TESTS = ['testPure', 'testJournal', 'testAuth', 'testScenario', 'testStats', 'testNewJournal', 'testProgress'];
var ADMIN_TESTS = ['testConflicts', 'testAdmin'];
var DEMO_TESTS = ['testDemo']; // separate: runTestsAdmin alone takes ~4.5 min of the 6
var TEST_BUDGET_MS = 4 * 60 * 1000; // a new test does not start after this: Google stops a run at 6 min

function runTestsCore() { runTestGroup_('runTestsCore', CORE_TESTS); }
function runTestsAdmin() { runTestGroup_('runTestsAdmin', ADMIN_TESTS); }
function runTestsDemo() { runTestGroup_('runTestsDemo', DEMO_TESTS); }

/** Both parts in one run while time allows; otherwise stops between tests and says what to run next. */
function runAllTests() {
  var left = runTestGroup_('runAllTests', CORE_TESTS.concat(ADMIN_TESTS, DEMO_TESTS));
  if (!left.length) Logger.log('УСІ ТЕСТИ ПРОЙДЕНО');
}

/** Which runners cover the given tests (in order). */
function groupsFor_(names) {
  var groups = [['runTestsCore', CORE_TESTS], ['runTestsAdmin', ADMIN_TESTS], ['runTestsDemo', DEMO_TESTS]];
  return groups.filter(function (g) { return names.some(function (n) { return g[1].indexOf(n) >= 0; }); }).map(function (g) { return g[0]; });
}

/**
 * Runs tests in order with one check of the real rows around the whole group.
 * Returns the names not run because of the time limit.
 */
function runTestGroup_(groupName, names) {
  var t0 = Date.now();
  var left = [];
  guarded_(groupName, function () {
    names.forEach(function (name, i) {
      if (left.length) { left.push(name); return; }
      if (i > 0 && Date.now() - t0 > TEST_BUDGET_MS) { left.push(name); return; }
      var t = Date.now();
      globalThis[name]();
      Logger.log('   ' + name + ': ' + Math.round((Date.now() - t) / 1000) + ' с');
    });
  });
  var sec = Math.round((Date.now() - t0) / 1000);
  if (left.length) {
    Logger.log(groupName + ': за ' + sec + ' с пройдено все, що встигло; ще не запущено: ' + left.join(', ') +
      '. Запустіть ' + groupsFor_(left).join(', ') + '.');
  } else {
    Logger.log(groupName + ': усе пройдено за ' + sec + ' с.');
  }
  return left;
}

// ---------- Захист справжніх даних ----------

var TEST_USER_PREFIX = 'test_';
var TEST_KEY_PREFIX = 'TEST/';
var GUARDED_SHEETS = ['Users', 'Orders', 'Stages', 'Pauses', 'Progress', 'StageTypes', 'PauseReasons', 'AuditLog', 'Settings'];
var TEST_ITEM_PREFIX = 'TEST ';

function isTestRow_(sheetName, obj) {
  if (sheetName === 'Settings') return false; // every Settings row is real: tests restore what they change
  if (sheetName === 'Users' || sheetName === 'AuditLog') return normLogin_(obj.login).indexOf(TEST_USER_PREFIX) === 0;
  if (sheetName === 'StageTypes' || sheetName === 'PauseReasons') return String(obj.name || '').indexOf(TEST_ITEM_PREFIX) === 0;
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
  Logger.log(testName + ': справжні рядки ' + GUARDED_SHEETS.join(', ') + ' не змінено.');
}

var GUARD_DEPTH_ = 0;
/**
 * Запускає тест і перевіряє, що нетестові рядки лишились як були. Усередині групи (runTestsCore …)
 * знімок один на всю групу: так швидше, а перевірка та сама.
 */
function guarded_(testName, fn) {
  if (GUARD_DEPTH_ > 0) { runWithCleanClock_(fn); return; }
  var before = snapshotRealRows_();
  var err = null;
  GUARD_DEPTH_++;
  try { runWithCleanClock_(fn); } catch (e) { err = e; } finally { GUARD_DEPTH_--; }
  assertRealRowsUntouched_(before, testName);
  if (err) throw err;
}
function runWithCleanClock_(fn) {
  TEST_CLOCK_MS_ = 0;
  try { fn(); } finally { TEST_CLOCK_MS_ = 0; }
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
      .sort(function (a, b) { return a - b; });
    // Neighbouring rows → blocks; bottom block first, so the numbers above stay valid.
    var blocks = [];
    targets.forEach(function (rowNum) {
      var last = blocks[blocks.length - 1];
      if (last && last.start + last.count === rowNum) last.count++; else blocks.push({ start: rowNum, count: 1 });
    });
    var n = 0;
    blocks.reverse().forEach(function (b) {
      // One fresh read of the block: every row in it must still be a test row.
      var vals = t.sheet.getRange(b.start, 1, b.count, t.headers.length).getValues();
      vals.forEach(function (row, i) {
        var obj = {};
        t.headers.forEach(function (h, j) { if (h) obj[h] = normCell_(row[j]); });
        if (!isTestRow_(sheetName, obj) || !pred(obj)) {
          throw new Error('Захист: рядок ' + (b.start + i) + ' аркуша ' + sheetName + ' не тестовий — видалення зупинено.');
        }
      });
      if (b.count === 1) t.sheet.deleteRow(b.start); else t.sheet.deleteRows(b.start, b.count);
      n += b.count;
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

/** Видаляє рядки TEST/… з Orders, Stages, Pauses. Інших рядків не чіпає. Повертає {аркуш: скільки}. */
function cleanupTestOrders_() {
  var out = {};
  ['Progress', 'Pauses', 'Stages', 'Orders'].forEach(function (name) {
    if (name === 'Progress' && !hasProgressSheet_()) return;
    out[name] = deleteTestRows_(name, function (r) { return String(r.order_key).indexOf(TEST_KEY_PREFIX) === 0; });
  });
  return out;
}

/** Закриває сесії логінів, що починаються з test_ (зокрема тих, кого вже немає в Users). */
function revokeTestSessions_() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var n = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    var login = '';
    try { login = normLogin_(JSON.parse(all[k]).login); } catch (e) { return; }
    if (login.indexOf(TEST_USER_PREFIX) === 0) { props.deleteProperty(k); n++; }
  });
  return n;
}

/**
 * Прибирає все, що лишили тести (зокрема обірвані лімітом часу): користувачів test_*, замовлення TEST/*,
 * етапи й причини «TEST …», записи AuditLog від test_*, їхні сесії. Справжні рядки не чіпає — та сама
 * перевірка, що в тестах (знімок до і після). Пункт меню «Постобробка → Прибрати тестові дані».
 */
function cleanupTestData() {
  var res = {};
  guarded_('cleanupTestData', function () {
    var users = readTable_('Users').rows.filter(function (r) { return isTestRow_('Users', r); }).map(function (r) { return normLogin_(r.login); });
    users.forEach(function (l) { try { CacheService.getScriptCache().remove(failKey_(l)); } catch (e) { /* ok */ } });
    res['Сесії'] = revokeTestSessions_();
    res.Users = deleteTestRows_('Users', function () { return true; });
    var o = cleanupTestOrders_();
    res.Orders = o.Orders; res.Stages = o.Stages; res.Pauses = o.Pauses;
    res.StageTypes = deleteTestRows_('StageTypes', function () { return true; });
    res.PauseReasons = deleteTestRows_('PauseReasons', function () { return true; });
    res.AuditLog = deleteTestRows_('AuditLog', function () { return true; });
    clearConfig_();
  });
  var text = Object.keys(res).map(function (k) { return k + ': ' + res[k]; }).join(', ');
  Logger.log('cleanupTestData: видалено — ' + text + '. Справжні рядки не змінено.');
  try { SpreadsheetApp.getUi().alert('Прибрано тестові дані', 'Видалено — ' + text + '.\nСправжні рядки не змінено.', SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* run from the editor */ }
  return res;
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
  cleanupTestOrders_();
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
    stage(953, 1, 'Ручна обрізка', '', '2026-11-20T08:00:00Z', '', '');
    appendRow_(PA, { pause_id: 'p953', order_key: 'TEST/Д953', run_id: 'r953', stage_id: 's953-1', reason: 'Чекаємо матеріал', custom_reason: '',
      started_at: '2026-11-20T08:30:00Z', ended_at: '', duration_sec: '', worker: 'Тест', resumed_by: '' });
    // Д954: in progress now
    var o954 = order(954, 'in_progress', '2026-11-20T09:00:00Z', '', 0, 0, 1);
    stage(954, 1, OTHER, 'Пакування', '2026-11-20T09:00:00Z', '', '');
    o954.current_worker_login = 'test_w';
    // Journal (test): Д955 overdue and not started, Д956 without a date, Д957 closed in the journal, Д953/Д954 started.
    function jrow(n, deadlineIso, status) {
      return { key: 'TEST/Д' + n, month: 'TEST', number: 'Д' + n, client: 'Журнал ' + n, item: 'виріб ' + n, description: '', manager: '',
        accepted: '', deadline: deadlineIso ? deadlineIso.slice(8, 10) + '.' + deadlineIso.slice(5, 7) : '', deadline_iso: deadlineIso, notes: '', status: status || 'active' };
    }
    TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST', error: null };
    [jrow(953, '2020-01-02'), jrow(954, '2099-01-01'), jrow(955, '2020-01-01'), jrow(956, ''), jrow(957, '2020-01-01', 'done'), jrow(958, '2099-02-01')]
      .forEach(function (j) { TEST_JOURNAL_.orders[j.key] = j; });

    var errIs = function (r, code, what) { assert_(!r.ok && r.error === code, what + ': ' + JSON.stringify(r)); };
    errIs(dispatch_('getStats', { from: '2026-11-01', to: '2026-11-30' }, W), 'forbidden', 'працівник не бачить статистику');
    errIs(dispatch_('getStats', { from: '2026-11-31', to: '2026-11-30' }, M), 'validation', 'неіснуюча дата');

    var r = dispatch_('getStats', { from: '2026-11-01', to: '2026-11-30' }, M);
    assert_(r.ok, 'getStats: ' + JSON.stringify(r));
    var s = r.data;
    assertEq_(s.kpi.donePeriod, 2, 'завершено за листопад (Д952 — вже 1 грудня за Києвом)');
    assertEq_(s.kpi.paused, 1, 'на паузі');
    assertEq_(s.kpi.inProgress, 1, 'в роботі (Д954)');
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

    // «Зараз у роботі»: the same for any period; not started = «Доступні» of the worker app.
    var cur = s.current;
    assert_(cur && !cur.error, 'блок «Зараз у роботі»: ' + JSON.stringify(cur).slice(0, 300));
    assertEq_(JSON.stringify(day.current), JSON.stringify(cur), 'не залежить від періоду');
    var mine = cur.items.filter(function (x) { return /^TEST\//.test(x.order_key); });
    assertEq_(mine.map(function (x) { return x.number + ':' + x.state + ':' + (x.overdue ? '!' : ''); }).join(','),
      'Д955:new:!,Д953:paused:!,Д954:in_progress:,Д958:new:,Д956:new:', 'прострочені вгорі, далі за датою здачі, без дати — в кінці');
    var board = dispatch_('getBoard', {}, W).data;
    assertEq_(cur.notStarted, board.available.length, 'не почато = «Доступні» в застосунку');
    assertEq_(cur.total, cur.notStarted + cur.inProgress + cur.paused, 'разом = не почато + в роботі + на паузі');
    assertEq_(cur.overdue, cur.items.filter(function (x) { return x.overdue; }).length, 'прострочено');
    var p953 = mine[1], w954 = mine[2];
    assertEq_(p953.pause + '|' + p953.worker + '|' + p953.pause_from, 'Чекаємо матеріал|Тест|2026-11-20T08:30:00Z', 'на паузі: причина, хто, з якого моменту чекає');
    assertEq_(w954.worker + '|' + w954.stage + '|' + w954.stage_from, 'Тест|Пакування|2026-11-20T09:00:00Z', 'в роботі: хто, етап («Інше» — вписаний текст), з якого моменту йде');
    assert_(!cur.items.some(function (x) { return /Д957$/.test(x.order_key); }), 'закрите в журналі — не показано');
    // Journal cannot be read: the block says so, the rest of the dashboard works.
    var origSafe = safeJournal_;
    safeJournal_ = function () { return { orders: {}, currentMonth: 'TEST', error: 'Немає доступу до журналу' }; };
    try {
      var bad = dispatch_('getStats', { from: '2026-11-01', to: '2026-11-30' }, M);
      assert_(bad.ok && bad.data.current.error === 'Не вдалося прочитати журнал' && bad.data.kpi.donePeriod === 2, 'журнал недоступний: ' + JSON.stringify(bad).slice(0, 300));
    } finally { safeJournal_ = origSafe; }
    Logger.log('testStats: OK');
  } finally {
    TEST_JOURNAL_ = null;
    cleanupTestOrders_();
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
  function sleep() { testTick_(); }

  TEST_MODE_ = true;
  TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST' };
  TEST_JOURNAL_.orders[K1] = jrow(K1, 'Тест-клієнт 1', '2026-12-20');
  TEST_JOURNAL_.orders[K2] = jrow(K2, 'Тест-клієнт 2', '2026-12-18');
  cleanupTestOrders_();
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
    var pressed = new Date(Math.floor(nowMs_() / 1000) * 1000 - 30000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    b = ok(call('start', { order_key: K2, stage_type: type1, client_time: pressed, client_action_id: aid() }, A), 'start K2');
    assertEq_(b.active.order_key, K2, 'K2 у роботі');
    assertEq_(b.active.started_at, pressed, 'час старту = client_time (натискання 30 с тому)');
    assert_(b.available === null || Array.isArray(b.available), 'available у відповіді дії — список або null');
    var busy = call('resume', { order_key: K1, client_action_id: aid() }, A);
    errIs(busy, 'busy', 'продовжити K1, поки K2 у роботі');
    assertEq_(busy.active_order_key, K2, 'busy вказує на K2');
    sleep();

    // 5. A: Завершити K2
    var tooOld = new Date(nowMs_() - 10 * 60000).toISOString();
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
    cleanupTestOrders_();
    TEST_MODE_ = false;
    TEST_JOURNAL_ = null;
  }
}


/**
 * Two devices of one worker (and another worker): an action from a stale screen must be refused with bad_state
 * and must change nothing. «Phone» acts first, «computer» still shows the old state (expected = what it saw).
 */
/** Partial readiness: limits, −N with a note, X = Y, rights, expected-state conflicts, history, getStats, admin fix. */
function testProgress() {
  guarded_('testProgress', testProgressBody_);
}

function testProgressBody_() {
  var K = 'TEST/Д921', K2 = 'TEST/Д922';
  var A = { login: 'test_a', name: 'Тест А', role: 'worker' };
  var B = { login: 'test_b', name: 'Тест Б', role: 'worker' };
  var M = { login: 'test_m', name: 'Тест Керівник', role: 'manager' };
  var n = 0;
  function aid() { return 'test-p-' + Utilities.getUuid() + '-' + (n++); }
  function call(action, params, who) { return dispatch_(action, params || {}, who); }
  function ok(r, what) { assert_(r.ok, what + ': ' + (r.error || '') + ' ' + (r.message || '')); return r.data; }
  function errIs(r, code, what) { assert_(!r.ok && r.error === code, what + ': очікувалась помилка ' + code + ', отримано ' + JSON.stringify(r).slice(0, 300)); return r; }
  function jrow(key) {
    return { key: key, month: 'TEST', number: key.split('/')[1], client: 'Тест-клієнт', item: 'таблички', description: '', manager: '',
      accepted: '', deadline: '', deadline_iso: '2026-12-20', notes: '', status: 'active' };
  }
  function exp(o) {
    var e = { state: o.state };
    if (o.state === 'in_progress' && o.stage) e.stage_id = o.stage.stage_id;
    if (o.state === 'paused' && o.pause) e.pause_id = o.pause.pause_id;
    return e;
  }
  function prog(who, o, delta, extra) {
    return call('progress', Object.assign({ order_key: o.order_key, delta: delta, expected: exp(o), client_action_id: aid() }, extra || {}), who);
  }

  TEST_MODE_ = true;
  TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST' };
  TEST_JOURNAL_.orders[K] = jrow(K);
  TEST_JOURNAL_.orders[K2] = jrow(K2);
  cleanupTestOrders_();
  try {
    var b = ok(call('getBoard', {}, A), 'getBoard');
    var type = b.stageTypes[0], reason = b.pauseReasons[0];
    b = ok(call('start', { order_key: K, stage_type: type, client_action_id: aid() }, A), 'start');
    var a = b.active;
    assertEq_(a.qty_total + '/' + a.qty_done, '0/0', 'спочатку кількість не задано');

    // Validation
    errIs(prog(A, a, 5), 'validation', 'без «усього» — спершу кількість');
    errIs(call('progress', { order_key: K, delta: 1, qty_total: 10, client_action_id: aid() }, A), 'validation', 'без expected');
    errIs(prog(A, a, 1.5, { qty_total: 10 }), 'validation', 'не ціле');
    errIs(prog(A, a, 1, { qty_total: 0 }), 'validation', 'усього 0');
    errIs(prog(A, a, 11, { qty_total: 10 }), 'validation', 'більше ніж усього');
    errIs(prog(B, a, 1, { qty_total: 10 }), 'bad_state', 'чуже замовлення в роботі');
    errIs(prog(A, a, -1, { qty_total: 10, note: 'помилка' }), 'validation', 'нижче 0');

    // +3 of 10; the timer and the state stay
    var stageId = a.stage.stage_id;
    b = ok(prog(A, a, 3, { qty_total: 10, note: 'перша партія' }), '+3');
    a = b.active;
    assertEq_(a.state + '|' + a.stage.stage_id + '|' + a.qty_done + '/' + a.qty_total, 'in_progress|' + stageId + '|3/10', 'стан і етап не змінились, 3/10');
    assertEq_(a.progress.length, 1, 'історія: 1 запис');
    assertEq_(a.progress[0].delta + '|' + a.progress[0].total_after + '|' + a.progress[0].worker + '|' + a.progress[0].note, '3|3|Тест А|перша партія', 'запис історії');
    // Same client_action_id: not twice
    var same = aid();
    ok(call('progress', { order_key: K, delta: 2, expected: exp(a), client_action_id: same }, A), '+2');
    b = ok(call('progress', { order_key: K, delta: 2, expected: exp(a), client_action_id: same }, A), 'повтор +2');
    a = b.active;
    assertEq_(a.qty_done, 5, 'повтор з тим самим id не додав удруге');
    // −N needs a note
    errIs(prog(A, a, -2), 'validation', '−N без примітки');
    b = ok(prog(A, a, -2, { note: 'порахував двічі' }), '−2 з приміткою');
    a = b.active;
    assertEq_(a.qty_done, 3, '−2');
    // Change of the total: not below what is done
    errIs(prog(A, a, 0, { qty_total: 2 }), 'validation', 'усього менше за готове');
    b = ok(prog(A, a, 0, { qty_total: 12 }), 'змінити усього');
    a = b.active;
    assertEq_(a.qty_done + '/' + a.qty_total, '3/12', 'усього змінено');
    errIs(prog(A, a, 0), 'validation', 'нічого не змінено');

    // Paused: any worker may mark; a stale expected is refused
    var staleA = a;
    b = ok(call('pause', { order_key: K, reason: reason, expected: exp(a), client_action_id: aid() }, A), 'пауза');
    var p = b.paused.filter(function (x) { return x.order_key === K; })[0];
    errIs(prog(A, staleA, 1), 'bad_state', 'expected «в роботі», а вже на паузі');
    var bB = ok(prog(B, p, 4), 'інший працівник на паузі +4');
    p = bB.paused.filter(function (x) { return x.order_key === K; })[0];
    assertEq_(p.state + '|' + p.qty_done, 'paused|7', 'пауза лишилась, 7/12');
    assertEq_(p.progress[p.progress.length - 1].worker, 'Тест Б', 'хто відмітив');
    // X = Y
    bB = ok(prog(B, p, 5), 'усе, що лишилось');
    p = bB.paused.filter(function (x) { return x.order_key === K; })[0];
    assertEq_(p.qty_done + '/' + p.qty_total, '12/12', 'X = Y');
    errIs(prog(B, p, 1), 'validation', 'понад Y');
    // Finished: no more marks; totals kept
    b = ok(call('finish', { order_key: K, expected: exp(p), client_action_id: aid() }, B), 'завершити');
    errIs(prog(A, p, 0, { qty_total: 20 }), 'bad_state', 'завершене — не можна');
    var row = readTable_('Orders').rows.filter(function (o) { return o.order_key === K; })[0];
    assertEq_(num_(row.qty_done) + '/' + num_(row.qty_total), '12/12', 'Orders.qty_done / qty_total');

    // getStats: the timeline has the marks between the stages; current block shows pieces
    b = ok(call('start', { order_key: K2, stage_type: type, client_action_id: aid() }, A), 'start K2');
    ok(prog(A, b.active, 2, { qty_total: 8 }), 'K2 +2');
    var today = kyivDay_(nowIso_());
    var st = ok(call('getStats', { from: addDays_(today, -1), to: today }, M), 'getStats');
    var oK = st.orders.filter(function (o) { return o.order_key === K; })[0];
    assert_(oK && oK.qtyDone === 12 && oK.qtyTotal === 12, 'getStats: кількість завершеного');
    var kinds = oK.timeline.map(function (x) { return x.kind; });
    assertEq_(kinds.filter(function (k) { return k === 'progress'; }).length, 6, 'усі 6 відміток (+3, +2, −2, зміна «усього», +4, +5) у хронології');
    var tl = oK.timeline;
    for (var i = 1; i < tl.length; i++) assert_(tl[i - 1].from <= tl[i].from, 'хронологічно');
    var cK2 = st.current.items.filter(function (x) { return x.order_key === K2; })[0];
    assertEq_(cK2.qty_done + '/' + cK2.qty_total, '2/8', '«Зараз у роботі»: X/Y');

    // Admin fix: reason required, bounds, history and «Журнал змін»
    var ADM = { login: 'test_adm_p', name: 'Тест Адмін', role: 'admin' };
    var origReq = requireAdmin_;
    requireAdmin_ = function () {};
    try {
      errIs(call('adminFixProgress', { order_key: K, qty_total: 12, qty_done: 10 }, ADM), 'validation', 'без причини');
      errIs(call('adminFixProgress', { order_key: K, qty_total: 12, qty_done: 13, reason: 'тест' }, ADM), 'validation', 'готово > усього');
      errIs(call('adminFixProgress', { order_key: K, qty_total: 12, qty_done: 12, reason: 'тест' }, ADM), 'validation', 'нічого не змінено');
      var v = ok(call('adminFixProgress', { order_key: K, qty_total: 12, qty_done: 10, reason: 'два браковані' }, ADM), 'виправлення');
      assertEq_(v.qty_done + '/' + v.qty_total, '10/12', 'адмінка: 10/12');
      var last = v.progress[v.progress.length - 1];
      assertEq_(last.delta + '|' + last.note + '|' + last.worker, '-2|Виправлення: два браковані|Тест Адмін', 'запис виправлення');
      var au = readTable_('AuditLog').rows.filter(function (r) { return r.login === 'test_adm_p'; }).pop();
      assert_(au && au.action === 'Виправлено кількість' && au.before === '12/12 шт' && au.after === '10/12 шт' && au.reason === 'два браковані', 'Журнал змін: ' + JSON.stringify(au));
    } finally {
      requireAdmin_ = origReq;
      deleteTestRows_('AuditLog', function (r) { return r.login === 'test_adm_p'; });
    }
    Logger.log('testProgress: OK');
  } finally {
    TEST_JOURNAL_ = null;
    cleanupTestOrders_();
    TEST_MODE_ = false;
  }
}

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
  function sleep() { testTick_(); }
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
  cleanupTestOrders_();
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
    cleanupTestOrders_();
  }
}


/**
 * Admin tab: access by role and can_admin, people rules (self, last admin, disabled login, temporary password),
 * list rename with history, «Інше» → list item, time fixes with recalculation, overlaps and AuditLog.
 * Works only with test_ people, «TEST …» list items and TEST/ orders.
 */
/**
 * seedDemoData → checks → clearDemoData: every sheet is back exactly as it was.
 * Skipped while demo data is being shown (it would delete it).
 */
function testDemo() {
  guarded_('testDemo', testDemoBody_);
}

function testDemoBody_() {
  if (hasDemoRows_(readTable_('Orders').rows)) { Logger.log('testDemo: пропущено — зараз показано демо-дані (спершу «Видалити демо-дані»).'); return; }
  var real = demoRealWorkers_();
  var workers = demoWorkers_();
  Logger.log('testDemo: справжніх працівників — ' + real.length + (real.length < 2 ? ', додано «Демо-працівник 1/2»' : ''));
  function dump() {
    var o = {};
    DEMO_SHEETS.concat(['Users', 'Settings', 'StageTypes', 'PauseReasons']).forEach(function (n) {
      var t = readTable_(n);
      o[n] = t.rows.map(function (r) { return JSON.stringify(t.headers.map(function (h) { return h ? r[h] : ''; })); }).join('\n');
    });
    return o;
  }
  var before = dump();
  var cleared = false;
  try {
    var res = seedDemoData();
    var TOTAL = DEMO_COUNT + res.live;
    assertEq_(res.Orders, TOTAL, 'демо: замовлень');
    assertEq_(res.live, DEMO_LIVE_COUNT, 'живих демо-замовлень');
    assertEq_(res.skipped.length, 0, 'нічого не пропущено: ' + JSON.stringify(res.skipped));
    var db = db_();
    function classic(r) { return Number(String(r.order_key).split('/Д')[1]) < DEMO_LIVE_FIRST; }
    var allDemo = db.t('Orders').rows.filter(function (o) { return isDemoRow_('Orders', o); });
    assertEq_(allDemo.length, TOTAL, 'рядків Orders з позначкою demo-');
    testDemoLive_(db, allDemo.filter(function (o) { return !classic(o); }));
    var orders = allDemo.filter(classic);
    var stages = db.t('Stages').rows.filter(function (s) { return isDemoRow_('Stages', s) && classic(s); });
    var pauses = db.t('Pauses').rows.filter(function (p) { return isDemoRow_('Pauses', p) && classic(p); });
    assert_(orders.every(function (o) { return o.state === 'done' && o.finished_at && o.work_sec > 0 && /^2026-12\/Д9\d\d$/.test(o.order_key); }), 'лише завершені Д9xx з роботою');
    assert_(orders.every(function (o) { return o.finished_at >= '2026-11-30T22:00:00Z' && o.finished_at < '2026-12-16T22:00:00Z'; }), 'завершені 1–16 грудня (за Києвом)');
    assert_(stages.every(function (s) { return s.ended_at && s.work_sec > 0; }), 'усі етапи закриті й мають роботу');
    function kyivMin(iso) { var p = Utilities.formatDate(new Date(iso), TZ, 'HH:mm').split(':'); return Number(p[0]) * 60 + Number(p[1]); }
    function weekday(iso) { var d = new Date(Utilities.formatDate(new Date(iso), TZ, 'yyyy-MM-dd') + 'T12:00:00Z').getUTCDay(); return d === 0 ? 7 : d; }
    stages.concat(pauses).forEach(function (r) {
      assert_(kyivMin(r.started_at) >= 540 && kyivMin(r.ended_at) <= 1080 && weekday(r.started_at) <= 5, 'робочий час: ' + r.started_at + ' – ' + r.ended_at);
    });
    var perOrder = {};
    stages.forEach(function (s) { perOrder[s.order_key] = (perOrder[s.order_key] || 0) + 1; });
    assert_(Object.keys(perOrder).every(function (k) { return perOrder[k] >= 1 && perOrder[k] <= 7; }), '1–6 етапів (+1 при передачі)');
    var withPause = {};
    pauses.forEach(function (p) { withPause[p.order_key] = true; });
    var share = Object.keys(withPause).length / DEMO_COUNT;
    assert_(share > 0.2 && share < 0.45, 'паузи приблизно в третини: ' + share);
    assert_(pauses.some(function (p) { return p.resumed_by && p.resumed_by !== p.worker; }), 'є продовження іншим працівником');
    var oth = stageTotals_(stages).filter(function (x) { return x.type === OTHER; })[0];
    var cnt = {};
    (oth ? oth.other : []).forEach(function (o) { cnt[normText_(o.text)] = o.count; });
    assert_(cnt['монтаж кріплень'] === 7 && cnt['пакування'] === 5 && cnt['фарбування торців'] === 4 && cnt['свердління отворів'] === 2,
      '«Інше» в демо (різне написання об\'єднано): ' + JSON.stringify(cnt));
    assert_(oth.other.filter(function (o) { return normText_(o.text) === 'монтаж кріплень'; })[0].text === 'Монтаж кріплень', 'показано найчастіше написання');
    var names = workers.map(function (u) { return u.name; }).concat(DEMO_WORKER_NAMES);
    assert_(stages.every(function (s) { return names.indexOf(s.worker) >= 0; }), 'етапи — на працівників демо: ' + names.join(', '));
    var used = {};
    stages.forEach(function (s) { used[s.worker] = true; });
    assert_(Object.keys(used).length >= 2, 'робота розподілена між кількома людьми');
    real.forEach(function (u) { assert_(used[u.name], 'справжній працівник є в демо: ' + u.name); });
    assert_(real.length >= 2 || stages.some(function (s) { return s.worker === DEMO_WORKER_NAMES[0]; }), 'з одним працівником — «Демо-працівник»');
    allDemo.forEach(function (o) {
      var r = recalc_(db_(), o.order_key);
      assert_(r && r.work_sec === o.work_sec && r.wait_sec === o.wait_sec, 'підсумки як у recalc_: ' + o.order_key);
    });
    // The worker app sees nothing of it
    var w = real.length ? { login: real[0].login, name: real[0].name, role: 'worker' } : { login: 'test_demo_w', name: 'Тест', role: 'worker' };
    var b = dispatch_('getBoard', {}, w);
    assert_(b.ok, 'getBoard: ' + JSON.stringify(b).slice(0, 200));
    var seen = JSON.stringify(b.data);
    assert_(!demoKeys_().some(function (k) { return seen.indexOf(k) >= 0; }), 'getBoard не містить ключів демо');
    // The dashboard sees it and is told so
    var st = dispatch_('getStats', { from: '2026-12-01', to: '2026-12-16' }, { login: 'test_m', name: 'Тест', role: 'manager' });
    assert_(st.ok && st.data.demo === true && st.data.kpi.donePeriod >= DEMO_COUNT, 'getStats: demo і завершені');
    var now = dispatch_('getStats', { from: kyivDay_(nowIso_()), to: kyivDay_(nowIso_()) }, { login: 'test_m', name: 'Тест', role: 'manager' });
    var cur = now.data.current.items.filter(function (i) { return /^2026-12\/Д9(2[6-9]|3\d)$/.test(i.order_key); });
    assertEq_(cur.length, 9, '«Зараз у роботі»: 5 в роботі + 4 на паузі');
    assert_(cur.some(function (i) { return i.qty_total === 120 && i.qty_done === 35; }) && cur.some(function (i) { return i.qty_done === 25 && i.qty_total === 25; }) &&
      cur.some(function (i) { return !i.qty_total; }), '«Зараз у роботі»: 35/120, 25/25 і без кількості');
    assert_(now.data.current.overdue >= 1, '«Зараз у роботі»: є прострочене');
    // Again: old demo rows are replaced, not doubled
    seedDemoData();
    assertEq_(readTable_('Orders').rows.filter(function (o) { return isDemoRow_('Orders', o); }).length, TOTAL, 'повторний запуск не подвоює');
    var c = clearDemoData();
    cleared = true;
    assertEq_(c.Orders, TOTAL, 'видалено замовлень');
    DEMO_SHEETS.forEach(function (n) {
      assertEq_(readTable_(n).rows.filter(function (r) { return isDemoRow_(n, r) || demoKeys_().indexOf(r.order_key) >= 0; }).length, 0, n + ': жодного демо-рядка після видалення');
    });
    var after = dump();
    Object.keys(before).forEach(function (n) { assert_(before[n] === after[n], 'аркуш ' + n + ' після clearDemoData — як був'); });
    var st2 = dispatch_('getStats', { from: '2026-12-01', to: '2026-12-16' }, { login: 'test_m', name: 'Тест', role: 'manager' });
    assert_(st2.ok && st2.data.demo === false, 'після видалення demo = false');
    Logger.log('testDemo: OK');
  } finally {
    if (!cleared) { try { clearDemoData(); } catch (e) { Logger.log('testDemo: прибрати демо не вдалося: ' + e.message); } }
  }
}

/** The «live» demo orders: every state of partial readiness, by the app's rules; nobody can change them. */
function testDemoLive_(db, live) {
  function O(n) { return live.filter(function (o) { return o.number === 'Д' + n; })[0]; }
  function rows(name, key) { return db.t(name).rows.filter(function (r) { return r.order_key === key; }); }
  function q(o) { return qtyOf_(orderProgress_(db, o)); }
  function openPause(o) { return rows('Pauses', o.order_key).filter(function (p) { return !p.ended_at; })[0]; }
  var nowS = nowIso_();
  live.forEach(function (o) {
    rows('Stages', o.order_key).concat(rows('Pauses', o.order_key)).concat(rows('Progress', o.order_key)).forEach(function (r) {
      assert_(String(r.started_at || r.at) <= nowS && (!r.ended_at || r.ended_at <= nowS), 'не в майбутньому: ' + o.number);
    });
    var open = rows('Stages', o.order_key).filter(function (s) { return !s.ended_at; });
    assertEq_(open.length, o.state === 'done' ? 0 : 1, 'відкритих етапів у ' + o.number);
    assertEq_(rows('Pauses', o.order_key).filter(function (p) { return !p.ended_at; }).length, o.state === 'paused' ? 1 : 0, 'відкритих пауз у ' + o.number);
    var p = rows('Progress', o.order_key), sum = 0;
    p.forEach(function (m) { sum += Number(m.delta); assert_(m.total_after === sum && sum >= 0 && sum <= m.qty_total, 'відмітки в межах: ' + o.number); });
  });
  // One active order per person: the demo ones go only to the invented workers, one each, and none to a real person.
  var act = db.t('Orders').rows.filter(function (o) { return o.state === 'in_progress'; });
  var demoAct = act.filter(function (o) { return isDemoRow_('Orders', o); });
  assertEq_(demoAct.length, 5, 'демо «в роботі»');
  var who = demoAct.map(function (o) { return o.worker; }).sort();
  assertEq_(who.join(','), DEMO_LIVE_WORKER_NAMES.slice().sort().join(','), 'в роботі — Демо-працівники 1–5, по одному');
  demoAct.forEach(function (o) {
    assert_(o.current_worker_login.indexOf(DEMO_PREFIX) === 0, 'в роботі лише у вигаданого працівника: ' + o.number);
    assertEq_(act.filter(function (x) { return x.current_worker_login === o.current_worker_login; }).length, 1, 'одне активне на людину: ' + o.current_worker_login);
  });
  var a = O(926), b = O(927);
  assert_(q(a).done === 35 && q(a).total === 120 && rows('Progress', a.order_key).length >= 3 && parseDeadline_(a.deadline, a.month) < kyivDay_(nowS), '№3/№11: 35/120, кілька відміток, прострочене');
  assert_(q(b).done === 25 && q(b).total === 25 && b.state === 'in_progress', '№5: 25/25 ще в роботі');
  var c = O(928), e1 = O(938), e2 = O(939);
  assert_(c.state === 'in_progress' && q(c).done === 38 && q(c).total === 40, '№4: 38/40 в роботі');
  assert_(e1.state === 'in_progress' && !rows('Progress', e1.order_key).length, '№1: в роботі без кількості');
  assert_(e2.state === 'in_progress' && q(e2).total === 60 && q(e2).done === 0, '№2: в роботі 0/60');
  var p6 = O(929), p7 = O(930), p8 = O(931), p12 = O(932);
  assert_(p6.state === 'paused' && q(p6).done === 20 && q(p6).total === 50 && openPause(p6).reason === 'Сохне клей', '№6: на паузі 20/50, «Сохне клей»');
  assert_(p7.state === 'paused' && !q(p7).total && openPause(p7).reason === 'Чекаємо матеріал', '№7: на паузі без кількості');
  var during = rows('Progress', p8.order_key).filter(function (m) { return m.at > openPause(p8).started_at; });
  assert_(p8.state === 'paused' && during.length === 1 && during[0].worker === DEMO_WORKER_NAMES[1] && p8.worker !== during[0].worker, '№8: відмітка під час паузи іншим');
  var reasons = rows('Pauses', p12.order_key).map(function (x) { return x.reason; });
  assert_(reasons.length >= 3 && reasons.filter(function (r, i) { return reasons.indexOf(r) === i; }).length === reasons.length, '№12: кілька пауз з різними причинами');
  assert_(q(p12).total === 30 && q(p12).done === 0, '«0/Y»: на паузі 0/30');
  var d9 = O(933), d10 = O(934), d10b = O(935), d13 = O(936), d14 = O(937);
  var hand = rows('Pauses', d9.order_key)[0];
  assert_(d9.state === 'done' && hand.resumed_by && hand.resumed_by !== hand.worker, '№9: продовжено іншим');
  var pm = rows('Progress', d9.order_key);
  assert_(pm.some(function (m) { return m.at < hand.started_at; }) && pm.some(function (m) { return m.at > hand.ended_at && m.worker === hand.resumed_by; }), '№9: відмітки до й після');
  assert_(rows('Progress', d10.order_key).some(function (m) { return m.delta < 0 && m.note; }), '№10: −N з приміткою');
  var tot = rows('Progress', d10b.order_key).map(function (m) { return m.qty_total; });
  assert_(tot[0] !== tot[tot.length - 1] && q(d10b).done === q(d10b).total, '№10: змінювали «усього»');
  assert_(d13.state === 'done' && rows('Progress', d13.order_key).length >= 3 && q(d13).done === q(d13).total, '№13: завершене з історією');
  assert_(d14.state === 'done' && !rows('Progress', d14.order_key).length, '№14: завершене без кількості');
  var days = {};
  live.filter(function (o) { return o.state === 'done'; }).forEach(function (o) { days[kyivDay_(o.finished_at)] = true; });
  assert_(Object.keys(days).length >= 2, 'завершені рознесені по днях: ' + Object.keys(days).join(', '));
  // Hidden from the worker app; nobody can change a demo order
  var w = { login: a.current_worker_login, name: a.worker, role: 'worker' };
  var bd = dispatch_('getBoard', {}, w);
  assert_(bd.ok && !bd.data.active && !bd.data.paused.some(function (x) { return x.order_key.indexOf('/Д9') > 0 && isDemoRow_('Orders', findOrder_(db, x.order_key)); }), 'getBoard: демо не видно');
  var r1 = dispatch_('progress', { order_key: a.order_key, delta: 1, expected: { state: 'in_progress', stage_id: a.current_stage_id }, client_action_id: 'test-demo-' + Utilities.getUuid() }, w);
  var r2 = dispatch_('resume', { order_key: p6.order_key, client_action_id: 'test-demo-' + Utilities.getUuid() }, { login: 'test_demo_x', name: 'Тест', role: 'worker' });
  assert_(!r1.ok && r1.error === 'demo' && !r2.ok && r2.error === 'demo', 'дії з демо відхилено: ' + JSON.stringify([r1, r2]).slice(0, 300));
  assertEq_(q(O(926)).done, 35, 'демо не змінилось');
}

/**
 * Stage colours and «Інше» → stage: stable colours, texts grouped without case/spaces, the threshold,
 * «Додати як етап» without rewriting Stages, and the way back (rename / delete → «Інше» again).
 */
function testOtherToStage_(K1, ADM, WRK, call, ok, errIs, auditLast, aid) {
  // Colours: the 7 default stages get the palette in order; a colour set by hand is kept, the others do not move.
  var rows = DEFAULT_STAGE_TYPES.map(function (n, i) { return { name: n, active: true, sort: (i + 1) * 10, color: '' }; });
  var c1 = stageColors_(rows), c2 = stageColors_(rows.slice().reverse());
  assertEq_(JSON.stringify(c1), JSON.stringify(c2), 'кольори не залежать від порядку рядків аркуша');
  DEFAULT_STAGE_TYPES.forEach(function (n, i) { assertEq_(c1[n], STAGE_PALETTE[i].hex, 'колір за замовчуванням: ' + n); });
  var moved = rows.map(function (r, i) { return { name: r.name, active: true, sort: (7 - i) * 10, color: '' }; });
  DEFAULT_STAGE_TYPES.forEach(function (n) { assertEq_(stageColors_(moved)[n], c1[n], 'порядок у списку не змінює колір: ' + n); });
  rows.push({ name: 'Новий', active: true, sort: 80, color: '' });
  assertEq_(stageColors_(rows)['Новий'], STAGE_PALETTE[7].hex, 'новий етап — перший вільний колір');
  rows[6].color = STAGE_PALETTE[8].hex;
  var c3 = stageColors_(rows);
  assert_(c3[rows[6].name] === STAGE_PALETTE[8].hex && c3['Новий'] === STAGE_PALETTE[6].hex && c3[rows[0].name] === STAGE_PALETTE[0].hex, 'вибраний вручну колір: ' + JSON.stringify(c3));
  assertEq_(paletteHex_('#123456'), '', 'колір не з палітри не приймається');

  // Texts written in «Інше» in different case and spaces are one group; the most frequent spelling is shown.
  var T = TEST_ITEM_PREFIX + 'шліфування';
  // «Час по етапах» for this order only: the same code as getStats, without reading every order (time limit).
  function byStage() {
    clearConfig_();
    return { byStage: stageTotals_(readTable_('Stages').rows.filter(function (r) { return r.order_key === K1 && r.ended_at; })) };
  }
  ok(call('nextStage', { order_key: K1, stage_type: OTHER, custom_text: '  ' + T.toUpperCase() + ' ', client_action_id: aid() }, WRK), '«Інше» інакшим написанням');
  ok(call('nextStage', { order_key: K1, stage_type: OTHER, custom_text: T, client_action_id: aid() }, WRK), '«Інше» ще раз');
  var origMin = otherMin_;
  try {
    var sg = ok(call('adminLists', {}, ADM), 'lists').otherSuggest;
    var g = sg.items.filter(function (x) { return normText_(x.text) === normText_(T); })[0];
    assert_(g && g.count === 3 && g.text === T && !g.suggest, 'поріг 5: 3 записи ще не пропонуються: ' + JSON.stringify(sg));
    otherMin_ = function () { return 3; };
    sg = ok(call('adminLists', {}, ADM), 'lists').otherSuggest;
    g = sg.items.filter(function (x) { return x.text === T; })[0];
    assert_(g && g.suggest && g.color === firstFreeColor_(getConfig_().stageColors), 'поріг 3: пропонується з першим вільним кольором: ' + JSON.stringify(g));
    var st = ok(call('getStats', { from: kyivDay_(nowIso_()), to: kyivDay_(nowIso_()) }, ADM), 'stats');
    var oth = st.byStage.filter(function (x) { return x.type === OTHER; })[0];
    assert_(oth && oth.other.some(function (x) { return normText_(x.text) === normText_(T) && x.count === 2 && x.frequent === false; }), '«Інше» в «Час по етапах»: закриті записи разом (2), «часто» — від порогу');
  } finally { otherMin_ = origMin; }
  assertEq_(auditLast('Змінено колір етапу'), null, 'ще без змін кольору');

  // «Додати як етап»: a stage type appears (worker list too); Stages rows stay «Інше», statistics count them in it.
  var before = JSON.stringify(readTable_('Stages').rows.filter(function (r) { return r.order_key === K1; }).map(function (r) { return [r.stage_type, r.custom_text]; }));
  errIs(call('adminPromote', { kind: 'stages', text: T, color: '#000000' }, ADM), 'validation', 'колір не з палітри', 'палітри');
  var lists = ok(call('adminPromote', { kind: 'stages', text: T }, ADM), 'Додати як етап');
  var it = lists.stages.filter(function (x) { return x.name === T; })[0];
  assert_(it && it.uses === 0 && it.fromOther === 3 && it.color, 'новий етап: зараховано 3 записи «Інше», є колір: ' + JSON.stringify(it));
  assertEq_(JSON.stringify(readTable_('Stages').rows.filter(function (r) { return r.order_key === K1; }).map(function (r) { return [r.stage_type, r.custom_text]; })), before, 'Stages не переписано');
  assert_(ok(call('getBoard', {}, WRK), 'board').stageTypes.indexOf(T) >= 0, 'новий етап — у списку працівника');
  var a = auditLast('Додано етап з «Інше»');
  assert_(a && a.after.indexOf('зараховано: 3') >= 0, 'AuditLog: додано етап з «Інше»: ' + JSON.stringify(a));
  assert_(!lists.otherSuggest.items.some(function (x) { return normText_(x.text) === normText_(T); }), 'текст більше не пропонується');
  var st2 = byStage();
  var row = st2.byStage.filter(function (x) { return x.type === T; })[0];
  assert_(row && row.count === 2 && row.color === it.color, '«Час по етапах»: записи «Інше» в новому етапі: ' + JSON.stringify(st2.byStage));
  assert_(!st2.byStage.some(function (x) { return x.type === OTHER && x.other.some(function (o) { return normText_(o.text) === normText_(T); }); }), 'в «Інше» їх більше немає');

  // Colour: only from the palette; the change is logged.
  if (getConfig_().stageColorColumn) {
    errIs(call('adminListSave', { kind: 'stages', op: 'color', name: T, color: '#FF0000' }, ADM), 'validation', 'довільний HEX', 'палітри');
    lists = ok(call('adminListSave', { kind: 'stages', op: 'color', name: T, color: STAGE_PALETTE[9].hex }, ADM), 'змінити колір');
    assertEq_(lists.stages.filter(function (x) { return x.name === T; })[0].color, STAGE_PALETTE[9].hex, 'колір збережено');
    assert_(auditLast('Змінено колір етапу'), 'AuditLog: колір');
  }

  // Way back: rename → the texts are «Інше» again; rename back → counted again; delete → «Інше».
  ok(call('adminListSave', { kind: 'stages', op: 'rename', name: T, newName: T + ' 2' }, ADM), 'перейменувати');
  var st3 = byStage();
  assert_(st3.byStage.some(function (x) { return x.type === OTHER && x.other.some(function (o) { return normText_(o.text) === normText_(T); }); }), 'після перейменування — знову «Інше»');
  ok(call('adminListSave', { kind: 'stages', op: 'rename', name: T + ' 2', newName: T }, ADM), 'назву назад');
  errIs(call('adminListSave', { kind: 'stages', op: 'remove', name: DEFAULT_STAGE_TYPES[0] }, ADM), 'validation', 'етап з історією не видаляється', 'вимкнути');
  ok(call('adminListSave', { kind: 'stages', op: 'remove', name: T }, ADM), 'видалити етап');
  assert_(auditLast('Видалено етап'), 'AuditLog: видалено');
  var st4 = byStage();
  assert_(st4.byStage.some(function (x) { return x.type === OTHER && x.other.some(function (o) { return normText_(o.text) === normText_(T) && o.count === 2; }); }), 'після видалення — знову «Інше»');
  assertEq_(JSON.stringify(readTable_('Stages').rows.filter(function (r) { return r.order_key === K1; }).map(function (r) { return [r.stage_type, r.custom_text]; })), before, 'Stages так і не змінювались');
  // The old «+ До етапів» list now has pause reasons only.
  assert_(!ok(call('adminLists', {}, ADM), 'lists').custom.some(function (c) { return c.kind === 'stages'; }), '«Вписані вручну» — лише причини пауз');
}

function testAdmin() {
  guarded_('testAdmin', testAdminBody_);
}

function testAdminBody_() {
  // Random logins: a run cut off by the time limit does not collide with the next one.
  var sfx = Utilities.getUuid().replace(/-/g, '').slice(0, 6);
  function L(name) { return TEST_USER_PREFIX + name + '_' + sfx; }
  var ADM = { login: L('adm'), name: 'Тест Адмін', role: 'admin' };
  var MGR = { login: L('mgr'), name: 'Тест Менеджер', role: 'manager' };
  var MGA = { login: L('mga'), name: 'Тест Менеджер з доступом', role: 'manager' };
  var WRK = { login: L('wrk'), name: 'Тест Працівник', role: 'worker' };
  var ADM2 = { login: L('adm2'), name: 'Тест Адмін 2', role: 'admin' };
  var MGB = { login: L('mgb'), name: 'Тест Менеджер Б', role: 'manager' };
  var NEW = L('new');
  var mine = [ADM, MGR, MGA, WRK, ADM2, MGB].map(function (u) { return u.login; }).concat([NEW]);
  var n = 0;
  function aid() { return 'test-' + Utilities.getUuid() + '-' + (n++); }
  function call(action, params, who) { return dispatch_(action, params || {}, who); }
  function ok(r, what) { assert_(r.ok, what + ': ' + (r.error || '') + ' ' + (r.message || '')); return r.data; }
  function errIs(r, code, what, text) {
    assert_(!r.ok && r.error === code && (!text || r.message.indexOf(text) >= 0), what + ': очікувалась ' + code + (text ? ' «' + text + '»' : '') + ', отримано ' + JSON.stringify(r).slice(0, 300));
  }
  function sleep() { testTick_(); }
  function iso(ms) { return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  function auditLast(action) {
    return readTable_('AuditLog').rows.filter(function (r) { return r.login === ADM.login && r.action === action; }).pop() || null;
  }
  /** all — also what earlier (cut off) runs left: an active test admin would break the «last admin» checks. */
  function cleanup(all) {
    var own = function (r) { return all || mine.indexOf(normLogin_(r.login)) >= 0; };
    mine.forEach(function (l) { revokeSessions_(l); });
    if (all) revokeTestSessions_();
    var n = deleteTestRows_('Users', own);
    cleanupTestOrders_();
    deleteTestRows_('StageTypes', function () { return true; });
    deleteTestRows_('PauseReasons', function () { return true; });
    deleteTestRows_('AuditLog', own);
    clearConfig_();
    if (all && n) Logger.log('testAdmin: прибрано ' + n + ' тестових користувачів, що лишились від попереднього запуску.');
  }

  TEST_MODE_ = true;
  TEST_JOURNAL_ = { orders: {}, currentMonth: 'TEST' };
  function jrow(num) {
    var key = 'TEST/' + num;
    TEST_JOURNAL_.orders[key] = { key: key, month: 'TEST', number: num, client: 'Тест-адмінка', item: 'тест', description: '', manager: '',
      accepted: '', deadline: '', deadline_iso: '', notes: '', status: 'active' };
    return key;
  }
  cleanup(true);
  // Parameters the test changes on purpose; restored in finally, whatever happens.
  var settingsBefore = {};
  PARAMS.forEach(function (p) { settingsBefore[p.key] = getSettings_()[p.key]; });
  function restoreSettings() {
    clearConfig_();
    var now = getSettings_(), back = [];
    Object.keys(settingsBefore).forEach(function (k) {
      if (String(now[k]) !== String(settingsBefore[k])) { setSetting_(k, settingsBefore[k]); back.push(k); }
    });
    if (back.length) Logger.log('testAdmin: параметри повернуто як було: ' + back.join(', '));
    clearConfig_();
  }
  try {
    addUser(ADM.login, 'Test-pass-123', ADM.name, 'admin');
    addUser(MGR.login, 'Test-pass-123', MGR.name, 'manager');
    addUser(MGA.login, 'Test-pass-123', MGA.name, 'manager');
    addUser(WRK.login, 'Test-pass-123', WRK.name, 'worker');

    // 1. Access
    errIs(call('adminPeople', {}, WRK), 'forbidden', 'worker');
    errIs(call('adminPeople', {}, MGR), 'forbidden', 'manager без can_admin');
    ok(call('adminPeople', {}, ADM), 'admin');
    ok(call('adminUserSave', { login: MGA.login, can_admin: true }, ADM), 'admin дає доступ менеджеру');
    var people = ok(call('adminPeople', {}, MGA), 'manager з can_admin').people;
    assert_(people.some(function (p) { return p.login === MGA.login && p.can_admin; }), 'can_admin у списку');
    ['adminLists', 'adminJournals', 'adminSettings', 'adminAudit'].forEach(function (a) {
      errIs(call(a, {}, MGR), 'forbidden', a + ': manager без can_admin');
      errIs(call(a, {}, WRK), 'forbidden', a + ': worker');
      ok(call(a, {}, MGA), a + ': manager з can_admin');
    });
    var info = login_({ login: MGA.login, password: 'Test-pass-123', with_board: false });
    assert_(info.can_admin === true, 'login повертає can_admin');
    ok(call('adminUserSave', { login: MGA.login, can_admin: false }, ADM), 'забрати доступ');
    errIs(call('adminPeople', {}, MGA), 'forbidden', 'доступ забрано — одразу, без нового входу');

    // 2. Self and the last admin
    errIs(call('adminUserSave', { login: ADM.login, active: false }, ADM), 'validation', 'вимкнути себе', 'себе');
    errIs(call('adminUserSave', { login: ADM.login, role: 'manager' }, ADM), 'validation', 'змінити собі роль', 'себе');
    addUser(ADM2.login, 'Test-pass-123', ADM2.name, 'admin');
    ok(call('adminUserSave', { login: ADM.login, active: false }, ADM2), 'другий адмін вимикає першого');
    errIs(call('adminUserSave', { login: ADM2.login, role: 'worker' }, ADM2), 'validation', 'останній адмін сам себе', 'себе');
    ok(call('adminUserSave', { login: ADM.login, active: true }, ADM2), 'увімкнути назад');
    ok(call('adminUserSave', { login: ADM2.login, active: false }, ADM), 'вимкнути другого');
    addUser(MGB.login, 'Test-pass-123', MGB.name, 'manager');
    ok(call('adminUserSave', { login: MGB.login, can_admin: true }, ADM), 'доступ MGB');
    errIs(call('adminUserSave', { login: ADM.login, active: false }, MGB), 'validation', 'останнього адміна не вимкнути', 'останній адміністратор');
    errIs(call('adminUserSave', { login: ADM.login, role: 'manager' }, MGB), 'validation', 'останнього адміна не понизити', 'останній адміністратор');

    // 3. Disabled person: cannot log in, sessions closed
    var tok = login_({ login: WRK.login, password: 'Test-pass-123', with_board: false }).token;
    requireSession_(tok);
    assert_(readTable_('Users').rows.filter(function (r) { return r.login === WRK.login; })[0].last_login, 'last_login записано');
    ok(call('adminUserSave', { login: WRK.login, active: false }, ADM), 'вимкнути працівника');
    var lost = false;
    try { requireSession_(tok); } catch (e) { lost = e.appCode === 'auth'; }
    assert_(lost, 'сесію вимкненого скасовано');
    var refused = false;
    try { login_({ login: WRK.login, password: 'Test-pass-123' }); } catch (e) { refused = e.appCode === 'bad_login'; }
    assert_(refused, 'вимкнений не входить');
    assertEq_(auditLast('Вимкнено людину').object, WRK.name + ' · ' + WRK.login, 'AuditLog: вимкнено');
    ok(call('adminUserSave', { login: WRK.login, active: true }, ADM), 'увімкнути');

    // 4. New person with a temporary password → must change it first
    errIs(call('adminUserSave', { create: true, login: NEW, name: 'Тест Новий', role: 'worker', password: 'short' }, ADM), 'validation', 'короткий пароль');
    errIs(call('adminUserSave', { create: true, login: 'Test New', name: 'x', role: 'worker', password: 'Tmp-pass-1234' }, ADM), 'validation', 'логін з пробілом');
    ok(call('adminUserSave', { create: true, login: NEW, name: 'Тест Новий', role: 'worker', password: 'Tmp-pass-1234' }, ADM), 'додати людину');
    errIs(call('adminUserSave', { create: true, login: NEW, name: 'Ще', role: 'worker', password: 'Tmp-pass-1234' }, ADM), 'validation', 'логін зайнятий');
    var li = login_({ login: NEW, password: 'Tmp-pass-1234' });
    assert_(li.must_change === true && !li.board, 'тимчасовий пароль: must_change, без даних');
    var blocked = handleInner_({ action: 'getBoard', token: li.token });
    assert_(!blocked.ok && blocked.error === 'must_change', 'до зміни пароля інші дії закриті: ' + JSON.stringify(blocked));
    var sNew = requireSession_(li.token);
    errIs(call('changePassword', { password: 'Tmp-pass-1234' }, sNew), 'validation', 'той самий пароль');
    ok(call('changePassword', { password: 'New-pass-5678' }, sNew), 'змінити пароль');
    var after = handleInner_({ action: 'me', token: li.token });
    assert_(after.ok && after.data.must_change === false, 'після зміни сесія звичайна');
    assert_(!login_({ login: NEW, password: 'New-pass-5678', with_board: false }).must_change, 'новий пароль — без must_change');
    ok(call('adminUserPassword', { login: NEW, password: 'Reset-pass-999' }, ADM), 'новий тимчасовий пароль');
    assert_(login_({ login: NEW, password: 'Reset-pass-999', with_board: false }).must_change === true, 'знову must_change');

    // 5. Lists: add, rename with history, disable, «Інше» → item
    var t1 = TEST_ITEM_PREFIX + 'тип А', t1b = TEST_ITEM_PREFIX + 'тип Б';
    ok(call('adminListSave', { kind: 'stages', op: 'add', name: t1 }, ADM), 'додати етап');
    errIs(call('adminListSave', { kind: 'stages', op: 'add', name: t1.toUpperCase() }, ADM), 'validation', 'дубль');
    var K1 = jrow('Д961');
    ok(call('start', { order_key: K1, stage_type: t1, client_action_id: aid() }, WRK), 'етап нового типу');
    sleep();
    ok(call('nextStage', { order_key: K1, stage_type: OTHER, custom_text: TEST_ITEM_PREFIX + 'шліфування', client_action_id: aid() }, WRK), 'етап «Інше»');
    var colT1 = stageColors_(readTable_('StageTypes').rows)[t1];
    var lists = ok(call('adminListSave', { kind: 'stages', op: 'rename', name: t1, newName: t1b }, ADM), 'перейменувати');
    var item = lists.stages.filter(function (x) { return x.name === t1b; })[0];
    assertEq_(item.color, colT1, 'перейменований етап зберіг колір');
    assert_(item && item.uses === 1, 'лічильник використань після перейменування: ' + JSON.stringify(item));
    var hist = readTable_('Stages').rows.filter(function (r) { return r.order_key === K1; });
    assertEq_(hist[0].stage_type, t1b, 'історія: Stages.stage_type оновлено');
    assert_(!hist.some(function (r) { return r.stage_type === t1; }), 'старої назви в історії немає');
    assertEq_(auditLast('Перейменовано етап').after, '«' + t1b + '», в історії: 1', 'AuditLog: перейменування');
    ok(call('adminListSave', { kind: 'stages', op: 'toggle', name: t1b, active: false }, ADM), 'вимкнути');
    assert_(ok(call('getBoard', {}, WRK), 'board').stageTypes.indexOf(t1b) < 0, 'вимкнене зникло з вибору');
    assertEq_(readTable_('Stages').rows.filter(function (r) { return r.order_key === K1; })[0].stage_type, t1b, 'історія лишилась');
    testOtherToStage_(K1, ADM, WRK, call, ok, errIs, auditLast, aid);

    // 6. Fix time: overlaps refused, valid fix recalculates and is logged
    ok(call('finish', { order_key: K1, expected: { state: 'in_progress' }, client_action_id: aid() }, WRK), 'завершити K1');
    var v = ok(call('adminOrder', { order_key: K1 }, ADM), 'adminOrder');
    var s1 = v.stages[0], s2 = v.stages[1];
    function fix(p, who) { return call('adminFixTime', Object.assign({ order_key: K1, reason: 'тест виправлення' }, p), who || ADM); }
    errIs(fix({ kind: 'stage', id: s1.id, started_at: s1.started_at, ended_at: iso(Date.parse(s2.started_at) + 1000) }), 'validation', 'накладання на наступний етап', 'Накладається на етап 2');
    errIs(fix({ kind: 'stage', id: s2.id, started_at: iso(Date.parse(s1.started_at) - 1000), ended_at: s2.ended_at }), 'validation', 'накладання на попередній етап', 'Накладається на етап 1');
    errIs(fix({ kind: 'stage', id: s1.id, started_at: s1.ended_at, ended_at: s1.started_at }), 'validation', 'кінець раніше за початок', 'Кінець має бути пізніше');
    errIs(fix({ kind: 'stage', id: s1.id, started_at: s1.started_at, ended_at: iso(nowMs_() + 3600000) }), 'validation', 'майбутнє', 'майбутньому');
    errIs(fix({ kind: 'stage', id: s1.id, started_at: s1.started_at, ended_at: s1.ended_at, reason: '' }), 'validation', 'без причини', 'причину');
    errIs(fix({ kind: 'stage', id: s1.id, started_at: iso(Date.parse(s1.started_at) - 3600000), ended_at: s1.ended_at }, WRK), 'forbidden', 'worker не виправляє');
    var earlier = iso(Date.parse(s1.started_at) - 3600000);
    var fixed = ok(fix({ kind: 'stage', id: s1.id, started_at: earlier, ended_at: s1.ended_at }), 'виправити початок етапу 1 на годину раніше');
    assertEq_(fixed.stages[0].started_at, earlier, 'новий початок');
    assertEq_(fixed.order.started_at, earlier, 'Orders.started_at услід за першим етапом');
    assertEq_(fixed.order.work_sec, v.order.work_sec + 3600, 'робота +1 год (recalc)');
    var a = auditLast('Виправлено час');
    assert_(a && a.reason === 'тест виправлення' && a.object.indexOf('етап 1') >= 0 && a.before !== a.after, 'AuditLog: виправлення з причиною: ' + JSON.stringify(a));

    // Pauses: overlap refused
    var K2 = jrow('Д962');
    var reason = ok(call('getBoard', {}, WRK), '').pauseReasons[0];
    ok(call('start', { order_key: K2, stage_type: lists.stages.filter(function (x) { return x.active; })[0].name, client_action_id: aid() }, WRK), 'start K2');
    sleep();
    ok(call('pause', { order_key: K2, reason: reason, client_action_id: aid() }, WRK), 'pause 1'); sleep();
    ok(call('resume', { order_key: K2, client_action_id: aid() }, WRK), 'resume'); sleep();
    ok(call('pause', { order_key: K2, reason: reason, client_action_id: aid() }, WRK), 'pause 2'); sleep();
    ok(call('resume', { order_key: K2, client_action_id: aid() }, WRK), 'resume 2'); sleep();
    var v2 = ok(call('adminOrder', { order_key: K2 }, ADM), 'adminOrder K2');
    var p1 = v2.pauses[0], p2 = v2.pauses[1];
    errIs(call('adminFixTime', { order_key: K2, kind: 'pause', id: p2.id, started_at: iso(Date.parse(p1.ended_at) - 500), ended_at: p2.ended_at, reason: 'тест' }, ADM), 'validation', 'пауза на паузу', 'Накладається на паузу');
    errIs(call('adminFixTime', { order_key: K2, kind: 'pause', id: p1.id, started_at: iso(Date.parse(v2.stages[0].started_at) - 60000), ended_at: p1.ended_at, reason: 'тест' }, ADM), 'validation', 'пауза до початку етапу', 'під час етапу');

    // Open stage given an end: choose what next
    var openEnd = iso(nowMs_() - 1000);
    var st0 = v2.stages[0];
    errIs(call('adminFixTime', { order_key: K2, kind: 'stage', id: st0.id, started_at: st0.started_at, ended_at: openEnd, reason: 'тест' }, ADM), 'validation', 'відкритий етап без вибору', 'оберіть, що далі');
    var done = ok(call('adminFixTime', { order_key: K2, kind: 'stage', id: st0.id, started_at: st0.started_at, ended_at: openEnd, then: 'finish', reason: 'забув завершити' }, ADM), 'завершити через виправлення');
    assertEq_(done.order.state, 'done', 'замовлення завершено');
    assertEq_(done.order.finished_at, openEnd, 'finished_at = новий кінець');
    var o2 = ok(call('getOrder', { order_key: K2 }, WRK), 'getOrder').order;
    assertEq_(o2.work_sec + o2.wait_sec, secBetween_(o2.started_at, o2.finished_at), 'робота + очікування = від початку до кінця');

    // Reset with confirmation
    errIs(call('adminResetOrder', { order_key: K2, confirm: 'Д1' }, ADM), 'validation', 'скинути без правильного номера');
    ok(call('adminResetOrder', { order_key: K2, confirm: 'Д962' }, ADM), 'скинути');
    assertEq_(findOrder_(db_(), K2), null, 'скинуто');
    assert_(auditLast('Скинуто замовлення'), 'AuditLog: скинуто');

    // 7. Parameters: validation, nothing written without changes
    var cur = ok(call('adminSettings', {}, ADM), 'settings').values;
    function rawSettings() { clearConfig_(); var x = getSettings_(); return JSON.stringify(PARAMS.map(function (p) { return x[p.key]; })); }
    var rawBefore = rawSettings();
    [
      [{ timezone: 'Mars/Base' }, 'не часовий пояс'], [{ timezone: 'Europe/Atlantis' }, 'не часовий пояс'], [{ timezone: 'europe/kyiv' }, 'не часовий пояс'],
      [{ timezone: '' }, 'не часовий пояс'], [{ timezone: 'GMT+3' }, 'не часовий пояс'],
      [{ long_stage_warn_hours: 0 }, 'від 1 до 24'], [{ long_stage_warn_hours: 25 }, 'від 1 до 24'], [{ long_stage_warn_hours: '4,5' }, 'ціле число'],
      [{ long_stage_warn_hours: 4.5 }, 'ціле число'], [{ long_stage_warn_hours: 'abc' }, 'ціле число'], [{ long_stage_warn_hours: '' }, 'ціле число'],
      [{ session_hours: 0 }, 'від 1 до 90'], [{ session_hours: 91 }, 'від 1 до 90'],
      [{ other_suggest_min: 0 }, 'від 1 до 50'], [{ other_suggest_min: 51 }, 'від 1 до 50'], [{ other_suggest_min: '2,5' }, 'ціле число'],
      [{ other_suggest_min: 'abc' }, 'ціле число'],
      [{ app_poll_seconds: 9 }, 'від 10 до 300'], [{ app_poll_seconds: 301 }, 'від 10 до 300'], [{ app_poll_seconds: -30 }, 'ціле число'],
      [{ write_back_enabled: 'TRUE' }, 'так або ні'], [{ unknown_key: 1 }, 'Невідомий параметр'],
      // one bad value among good ones: nothing is saved
      [{ long_stage_warn_hours: 5, app_poll_seconds: 45, timezone: 'Mars/Base' }, 'не часовий пояс']
    ].forEach(function (c) {
      errIs(call('adminSettingsSave', { values: c[0] }, ADM), 'validation', 'параметри ' + JSON.stringify(c[0]), c[1]);
      assertEq_(rawSettings(), rawBefore, 'після відмови ' + JSON.stringify(c[0]) + ' Settings не змінено');
    });
    errIs(call('adminSettingsSave', {}, ADM), 'validation', 'без значень');
    ok(call('adminSettingsSave', { values: cur }, ADM), 'зберегти без змін');
    assertEq_(auditLast('Змінено параметр'), null, 'без змін — без записів');
    ok(call('adminSettingsSave', { values: { timezone: 'Europe/Kyiv', long_stage_warn_hours: '6', app_poll_seconds: 45 } }, ADM), 'правильні значення');
    clearConfig_();
    assertEq_(getSetting_('long_stage_warn_hours'), '6', 'збережено 6 год');
    assertEq_(getSetting_('app_poll_seconds'), '45', 'збережено 45 с');
    assert_(auditLast('Змінено параметр'), 'AuditLog: параметр');
    restoreSettings();
    assertEq_(rawSettings(), rawBefore, 'параметри повернуто');

    // Every writing admin action refuses bad input (and writes nothing)
    errIs(call('adminUserSave', { login: WRK.login, active: 'false' }, ADM), 'validation', 'active рядком', 'так або ні');
    errIs(call('adminUserSave', { login: WRK.login, can_admin: 1 }, ADM), 'validation', 'can_admin числом', 'так або ні');
    errIs(call('adminUserSave', { login: WRK.login, role: 'boss' }, ADM), 'validation', 'невідома роль', 'роль');
    errIs(call('adminUserSave', { login: WRK.login, name: '   ' }, ADM), 'validation', 'порожнє ім\'я', 'ім');
    errIs(call('adminUserSave', { login: WRK.login, name: new Array(102).join('я') }, ADM), 'validation', 'задовге ім\'я', 'Задовге');
    errIs(call('adminUserSave', { create: true, login: L('x'), name: '', role: 'worker', password: 'Tmp-pass-1234' }, ADM), 'validation', 'нова людина без імені');
    errIs(call('adminUserPassword', { login: WRK.login, password: '' }, ADM), 'validation', 'порожній тимчасовий пароль');
    errIs(call('adminListSave', { kind: 'stages', op: 'toggle', name: t1b, active: 'yes' }, ADM), 'validation', 'перемикач рядком', 'так або ні');
    errIs(call('adminListSave', { kind: 'stages', op: 'drop', name: t1b }, ADM), 'validation', 'невідома дія зі списком');
    errIs(call('adminListSave', { kind: 'nope', op: 'add', name: 'x' }, ADM), 'validation', 'невідомий список');
    errIs(call('adminListSave', { kind: 'stages', op: 'add', name: '' }, ADM), 'validation', 'порожня назва');
    errIs(call('adminListSave', { kind: 'stages', op: 'add', name: new Array(90).join('я') }, ADM), 'validation', 'задовга назва');
    errIs(call('adminListSave', { kind: 'stages', op: 'reorder', order: 'x' }, ADM), 'bad_state', 'порядок не списком');
    errIs(call('adminPromote', { kind: 'stages', text: '' }, ADM), 'validation', 'перенести порожнє');
    errIs(call('adminFixTime', { order_key: K1, kind: 'order', id: 'x', started_at: s1.started_at, reason: 'тест' }, ADM), 'validation', 'невідомий kind', 'етап чи паузу');
    errIs(call('adminFixTime', { order_key: K1, kind: 'stage', id: s1.id, started_at: 'вчора', reason: 'тест' }, ADM), 'validation', 'час не розпізнано', 'неправильний час');
    errIs(call('adminFixTime', { order_key: K1, kind: 'stage', id: s1.id, started_at: s1.started_at, ended_at: s1.ended_at, then: 'delete', reason: 'тест' }, ADM), 'validation', 'невідоме «що далі»', 'Що далі');
    errIs(call('adminFixTime', { order_key: K1, kind: 'stage', id: s1.id, started_at: s1.started_at, ended_at: s1.ended_at, reason: new Array(310).join('я') }, ADM), 'validation', 'задовга причина', 'Задовга');
    errIs(call('adminJournalConfirm', { url: 'https://example.com/x', month: '2027-01' }, ADM), 'validation', 'журнал: не посилання');
    errIs(call('adminJournalConfirm', { url: 'https://docs.google.com/spreadsheets/d/abc/edit', month: '2027-13' }, ADM), 'validation', 'журнал: місяць 13');

    // 8. Audit list: newest first, filter by person
    var log = ok(call('adminAudit', { login: ADM.login }, ADM), 'adminAudit').rows;
    assert_(log.length >= 5 && log.every(function (r) { return r.login === ADM.login; }), 'фільтр за людиною');
    assert_(log.every(function (r, i) { return i === 0 || log[i - 1].ts >= r.ts; }), 'новіші зверху');
    Logger.log('testAdmin: OK');
  } finally {
    TEST_MODE_ = false;
    TEST_JOURNAL_ = null;
    try { restoreSettings(); } finally { cleanup(false); }
  }
}
