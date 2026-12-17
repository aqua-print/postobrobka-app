/**
 * Auth.gs — вхід за логіном і паролем, токени сесій, користувачі.
 *
 * Паролі ніде не зберігаються: лише SHA-256(salt + password) і сіль в аркуші Users.
 * Сесії — у ScriptProperties під ключем sess_<sha256(token)>; сам токен на сервері не лежить.
 */

var SESSION_PREFIX = 'sess_';
var MAX_FAILS = 5;
var LOCK_SECONDS = 600;
var BAD_LOGIN_MSG = 'Невірний логін або пароль';

function normLogin_(s) {
  return str_(s).toLowerCase();
}

function failKey_(login) {
  return 'fail_' + hashHex_(login).slice(0, 40);
}

function hashPassword_(salt, password) {
  return hashHex_(String(salt) + String(password));
}

function safeEqual_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 32 байти з криптостійких UUID (java SecureRandom), base64url без «=». */
function newToken_() {
  var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now();
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function newSalt_() {
  return hashHex_(Utilities.getUuid() + Utilities.getUuid()).slice(0, 32);
}

function findUser_(login) {
  return readTable_('Users').rows.filter(function (r) { return normLogin_(r.login) === login; })[0] || null;
}

function login_(req) {
  var login = normLogin_(req.login);
  var password = req.password == null ? '' : String(req.password);
  if (!login || !password) fail_('bad_login', BAD_LOGIN_MSG);

  var cache = CacheService.getScriptCache();
  var fk = failKey_(login);
  var fails = Number(cache.get(fk) || 0);
  if (fails >= MAX_FAILS) fail_('locked', 'Забагато невдалих спроб. Спробуйте через 10 хвилин.');

  var user = findUser_(login);
  var role = user ? str_(user.role).toLowerCase() : '';
  var ok = !!user && bool_(user.active) && ROLES.indexOf(role) >= 0 &&
    safeEqual_(hashPassword_(user.salt, password), str_(user.password_hash).toLowerCase());
  if (!ok) {
    cache.put(fk, String(fails + 1), LOCK_SECONDS);
    fail_('bad_login', BAD_LOGIN_MSG);
  }
  cache.remove(fk);

  var mustChange = bool_(user.must_change_password);
  var hours = Number(getSetting_('session_hours')) || 720;
  var sess = {
    login: login,
    name: str_(user.name) || login,
    role: role,
    expires_at: new Date(Date.now() + hours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  if (mustChange) sess.must_change = true;
  var token = newToken_();
  PropertiesService.getScriptProperties().setProperty(SESSION_PREFIX + hashHex_(token), JSON.stringify(sess));
  try {
    withLock_(function () {
      var t = readTable_('Users');
      var row = t.rows.filter(function (r) { return normLogin_(r.login) === login; })[0];
      if (row) updateRow_(t, row, { last_login: nowIso_() });
    });
  } catch (e) { /* the login itself is fine without last_login */ }
  var out = { token: token, name: sess.name, role: sess.role, expires_at: sess.expires_at, can_admin: canAdminUser_(user) };
  // Temporary password: nothing else until it is changed (the site shows the «new password» screen).
  if (mustChange) { out.must_change = true; return out; }
  // Один виклик на вхід: одразу й головний екран (для ролей застосунку). Помилка тут вхід не скасовує.
  if (req.with_board !== false && (role === 'worker' || role === 'admin')) {
    try { out.board = apiGetBoard_({}, sess); } catch (e) { out.boardError = e && e.message ? e.message : 'Не вдалося завантажити дані'; }
  }
  // Dashboard: one call on login — stats for the requested period right away.
  if (req.with_stats && (role === 'manager' || role === 'admin')) {
    try { out.stats = apiGetStats_(req.with_stats, sess); } catch (e) { out.statsError = e && e.message ? e.message : 'Не вдалося завантажити дані'; }
  }
  return out;
}

/** Повертає сесію {login, name, role, expires_at} або кидає помилку auth. */
function requireSession_(token) {
  token = str_(token);
  if (!token) fail_('auth', 'Потрібно увійти.');
  var props = PropertiesService.getScriptProperties();
  var key = SESSION_PREFIX + hashHex_(token);
  var raw = props.getProperty(key);
  if (!raw) fail_('auth', 'Сесія закінчилась. Увійдіть знову.');
  var sess;
  try { sess = JSON.parse(raw); } catch (e) { sess = null; }
  if (!sess || !(Date.parse(sess.expires_at) > Date.now())) {
    props.deleteProperty(key);
    fail_('auth', 'Сесія закінчилась. Увійдіть знову.');
  }
  sess._key = key;
  return sess;
}

function apiLogout_(req, session) {
  PropertiesService.getScriptProperties().deleteProperty(session._key);
  return {};
}

function apiMe_(req, session) {
  return { login: session.login, name: session.name, role: session.role, expires_at: session.expires_at, serverTime: nowIso_(),
    can_admin: canAdminUser_(findUser_(session.login)), must_change: !!session.must_change };
}

/** Видаляє всі сесії користувача (після зміни пароля чи вимкнення). */
function revokeSessions_(login) {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var n = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    try {
      if (JSON.parse(all[k]).login === login) { props.deleteProperty(k); n++; }
    } catch (e) { props.deleteProperty(k); }
  });
  return n;
}

/** Тригер раз на добу: прибирає прострочені сесії. */
function cleanupSessions() {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  var now = Date.now(), n = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    var exp = 0;
    try { exp = Date.parse(JSON.parse(all[k]).expires_at); } catch (e) { exp = 0; }
    if (!(exp > now)) { props.deleteProperty(k); n++; }
  });
  Logger.log('Видалено прострочених сесій: ' + n);
  return n;
}

/**
 * Додає користувача або змінює пароль/ім'я/роль наявного.
 * Запускати з меню «Постобробка → Додати / змінити користувача…»
 * або з іншої функції: addUser('ivan', '<пароль>', 'Іван', 'worker').
 * Пароль у таблицю не пишеться — лише хеш і сіль. Старі сесії цього логіна скасовуються.
 */
function addUser(login, password, name, role) {
  login = normLogin_(login);
  role = str_(role).toLowerCase();
  if (!login || /\s/.test(login)) throw new Error('Логін не може бути порожнім або містити пробіли.');
  if (String(password || '').length < 8) throw new Error('Пароль має містити щонайменше 8 символів.');
  if (ROLES.indexOf(role) < 0) throw new Error('Роль має бути одна з: ' + ROLES.join(', '));
  name = str_(name) || login;

  return withLock_(function () {
    var t = readTable_('Users');
    var salt = newSalt_();
    var data = { login: login, password_hash: hashPassword_(salt, password), salt: salt, name: name, role: role, active: true };
    var existing = t.rows.filter(function (r) { return normLogin_(r.login) === login; })[0];
    if (existing) {
      updateRow_(t, existing, data);
      revokeSessions_(login);
    } else {
      appendRow_(t, data);
    }
    var msg = (existing ? 'Оновлено' : 'Додано') + ' користувача ' + login + ' (' + name + ', ' + role + ')';
    Logger.log(msg);
    return msg;
  });
}

function addUserDialog() {
  var ui = SpreadsheetApp.getUi();
  function ask(title, text) {
    var r = ui.prompt(title, text, ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK) throw new Error('Скасовано');
    return r.getResponseText();
  }
  try {
    var login = ask('Користувач', 'Логін (латиницею, без пробілів):');
    var name = ask('Користувач', 'Ім\'я (як показувати і записувати в worker):');
    var role = ask('Користувач', 'Роль: worker (застосунок), manager (дашборд) або admin (усе):');
    var password = ask('Користувач', 'Пароль (не менше 8 символів). Видно під час введення — переконайтесь, що поруч нікого немає:');
    ui.alert(addUser(login, password, name, role));
  } catch (e) {
    ui.alert(e.message);
  }
}
