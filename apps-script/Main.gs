/**
 * Main.gs — вхід Web App: doPost, маршрутизація за action, перевірка ролей, обгортка помилок.
 *
 * Запит:  POST, Content-Type: text/plain;charset=utf-8, тіло — JSON {action, token, ...}.
 * Відповідь: {ok:true, data} або {ok:false, error:"<код>", message:"<текст>"}.
 */

var API_VERSION = '1';

var ROLES = ['worker', 'manager', 'admin'];

function actions_() {
  var ALL = ['worker', 'manager', 'admin'];
  var WORK = ['worker', 'admin'];
  var ADM = ['manager', 'admin'];
  return {
    login: { fn: null, roles: [] },
    logout: { fn: apiLogout_, roles: ALL },
    me: { fn: apiMe_, roles: ALL },
    getBoard: { fn: apiGetBoard_, roles: WORK },
    getOrder: { fn: apiGetOrder_, roles: ALL },
    start: { fn: apiStart_, roles: WORK },
    nextStage: { fn: apiNextStage_, roles: WORK },
    updateStage: { fn: apiUpdateStage_, roles: WORK },
    pause: { fn: apiPause_, roles: WORK },
    resume: { fn: apiResume_, roles: WORK },
    finish: { fn: apiFinish_, roles: WORK },
    progress: { fn: apiProgress_, roles: WORK },
    benchCleanup: { fn: apiBenchCleanup_, roles: ['admin'] },
    'perf.log': { fn: apiPerfLog_, roles: ALL },
    getStats: { fn: apiGetStats_, roles: ['manager', 'admin'] },
    journalCheck: { fn: apiJournalCheck_, roles: WORK },
    journalConfirm: { fn: apiJournalConfirm_, roles: WORK },
    changePassword: { fn: apiChangePassword_, roles: ALL },
    // Admin tab: manager and admin reach the function, requireAdmin_ checks can_admin there.
    adminPeople: { fn: apiAdminPeople_, roles: ADM },
    adminUserSave: { fn: apiAdminUserSave_, roles: ADM },
    adminUserPassword: { fn: apiAdminUserPassword_, roles: ADM },
    adminLists: { fn: apiAdminLists_, roles: ADM },
    adminListSave: { fn: apiAdminListSave_, roles: ADM },
    adminPromote: { fn: apiAdminPromote_, roles: ADM },
    adminJournals: { fn: apiAdminJournals_, roles: ADM },
    adminJournalCheck: { fn: apiAdminJournalCheck_, roles: ADM },
    adminJournalConfirm: { fn: apiAdminJournalConfirm_, roles: ADM },
    adminFindOrders: { fn: apiAdminFindOrders_, roles: ADM },
    adminOrder: { fn: apiAdminOrder_, roles: ADM },
    adminFixTime: { fn: apiAdminFixTime_, roles: ADM },
    adminFixProgress: { fn: apiAdminFixProgress_, roles: ADM },
    adminResetOrder: { fn: apiAdminResetOrder_, roles: ADM },
    adminSettings: { fn: apiAdminSettings_, roles: ADM },
    adminSettingsSave: { fn: apiAdminSettingsSave_, roles: ADM },
    adminAudit: { fn: apiAdminAudit_, roles: ADM }
  };
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '');
  } catch (err) {
    return json_({ ok: false, error: 'validation', message: 'Некоректний запит: очікується JSON.' });
  }
  return json_(handle_(req));
}

/** GET — лише перевірка, що сервіс живий. Даних не повертає. */
function doGet() {
  return json_({ ok: true, data: { service: 'postobrobka', api: API_VERSION, serverTime: nowIso_() } });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  perfReset_();
  var res = handleInner_(req);
  var p = perfReport_();
  res.srv_ms = p.total_ms; // сайт записує в заміри «сервер: N мс»
  if (req && req.timing) res.perf = p;
  return res;
}

function handleInner_(req) {
  try {
    if (!req || typeof req !== 'object') fail_('validation', 'Некоректний запит.');
    var action = String(req.action || '');
    if (action === 'login') return { ok: true, data: login_(req) };
    var def = actions_()[action];
    if (!def) fail_('validation', 'Невідома дія: ' + action);
    var session = timed_('session', function () { return requireSession_(req.token); });
    // Temporary password: only changing it (and leaving) is possible until then.
    if (session.must_change && ['changePassword', 'logout', 'me', 'perf.log'].indexOf(action) < 0) {
      fail_('must_change', 'Змініть тимчасовий пароль.');
    }
    if (req.test_mode) enterBenchMode_(session);
    else if (action === 'benchCleanup') fail_('validation', 'benchCleanup лише з test_mode.');
    return dispatch_(action, req, session);
  } catch (err) {
    return errorResponse_(err);
  }
}

/** Виконує дію для вже перевіреної сесії. Окремо — щоб тести могли викликати без токена. */
function dispatch_(action, req, session) {
  try {
    var def = actions_()[action];
    if (!def || !def.fn) fail_('validation', 'Невідома дія: ' + action);
    if (def.roles.indexOf(session.role) < 0) fail_('forbidden', 'Немає доступу до цієї дії.');
    return { ok: true, data: def.fn(req, session) };
  } catch (err) {
    return errorResponse_(err);
  }
}

function errorResponse_(err) {
  if (err && err.appCode) {
    var r = { ok: false, error: err.appCode, message: err.message };
    if (err.extra) Object.keys(err.extra).forEach(function (k) { r[k] = err.extra[k]; });
    return r;
  }
  console.error(err && err.stack ? err.stack : err);
  return { ok: false, error: 'server', message: 'Внутрішня помилка сервера. Спробуйте ще раз.' };
}

// ---------- Замір швидкості (tools/bench.mjs) ----------

var BENCH_KEY = 'TEST/Д990';

/**
 * test_mode: true (лише admin) — запит працює тільки з тестовими замовленнями TEST/…:
 * справжній журнал читається як завжди (щоб заміри були чесні), але в ньому з'являється
 * тестове замовлення TEST/Д990, а справжні замовлення в відповіді не показуються і не змінюються.
 */
function enterBenchMode_(session) {
  if (session.role !== 'admin') fail_('forbidden', 'test_mode лише для admin.');
  TEST_MODE_ = true;
  TEST_JOURNAL_EXTRA_ = {};
  TEST_JOURNAL_EXTRA_[BENCH_KEY] = {
    key: BENCH_KEY, month: 'TEST', number: 'Д990', client: 'Замір швидкості', item: 'тест', description: '', manager: '',
    accepted: '', deadline: '', deadline_iso: '', notes: '', status: 'active'
  };
}

/** Прибирає тестові рядки TEST/… після заміру. */
function apiBenchCleanup_() {
  cleanupTestOrders_();
  return { cleaned: true };
}

// ---------- Меню в таблиці ----------

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Постобробка')
    .addItem('Новий місяць…', 'rotateJournalDialog')
    .addItem('Додати / змінити користувача…', 'addUserDialog')
    .addItem('Перерахувати замовлення…', 'recalcOrderDialog')
    .addItem('Скинути замовлення…', 'resetOrderDialog')
    .addItem('Звіт швидкості', 'perfReport')
    .addSeparator()
    .addItem('Перевірити журнали', 'testJournal')
    .addItem('Налаштувати аркуші (setup)', 'setup')
    .addItem('Прибрати тестові дані', 'cleanupTestData')
    .addSeparator()
    .addItem('Додати демо-дані', 'seedDemoData')
    .addItem('Видалити демо-дані', 'clearDemoData')
    .addToUi();
}
