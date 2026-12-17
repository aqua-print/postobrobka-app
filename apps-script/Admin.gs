/**
 * Admin.gs — the «Налаштування» tab of the dashboard: people, lists, journals, orders, parameters, audit log.
 *
 * Access: role admin always; manager only with Users.can_admin = TRUE; worker never.
 * Checked here on every call against the current Users row (not the session), so a change applies at once.
 * Every change is written to the AuditLog sheet: when, who, action, object, before, after, reason.
 */

var LOGIN_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
var MIN_PASSWORD = 8;

// ---------- Access ----------

function canAdminUser_(u) {
  if (!u || !bool_(u.active)) return false;
  var role = str_(u.role).toLowerCase();
  return role === 'admin' || (role === 'manager' && bool_(u.can_admin));
}

/** The caller's current Users row if they may use the admin tab; otherwise auth / forbidden. */
function requireAdmin_(session) {
  var u = findUser_(session.login);
  if (!u || !bool_(u.active)) {
    revokeSessions_(session.login);
    fail_('auth', 'Вхід вимкнено. Зверніться до адміністратора.');
  }
  if (!canAdminUser_(u)) fail_('forbidden', 'Немає доступу до налаштувань.');
  return u;
}

/** {name, role, can_admin} for the header and the tab (fresh from Users). */
function userInfo_(session) {
  var u = findUser_(session.login);
  return { login: session.login, name: u ? str_(u.name) : session.name, role: u ? str_(u.role).toLowerCase() : session.role, can_admin: canAdminUser_(u) };
}

// ---------- Audit log ----------

function kyivShort_(iso) {
  if (!iso) return '—';
  var d = new Date(iso);
  return isNaN(d.getTime()) ? String(iso) : Utilities.formatDate(d, TZ, 'dd.MM HH:mm');
}

function clip_(v, n) {
  v = v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v));
  return v.length > n ? v.slice(0, n - 1) + '…' : v;
}

/** One AuditLog row. Call inside the lock of the change it describes. */
function audit_(session, action, object, before, after, reason) {
  var sh = sheet_('AuditLog');
  var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  var row = { ts: nowIso_(), login: session.login, name: session.name, action: action, object: clip_(object, 500),
    before: clip_(before, 2000), after: clip_(after, 2000), reason: clip_(reason, 1000) };
  var vals = headers.map(function (h) { return h in row ? asText_(row[h]) : ''; });
  var r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, headers.length).setNumberFormat('@').setValues([vals]);
}

function apiAdminAudit_(req, session) {
  requireAdmin_(session);
  var from = str_(req.from), to = str_(req.to), who = normLogin_(req.login);
  var rows = readTable_('AuditLog').rows.filter(function (r) { return str_(r.ts); });
  var people = {};
  rows.forEach(function (r) { people[normLogin_(r.login)] = str_(r.name) || r.login; });
  var list = rows.filter(function (r) {
    if (!TEST_MODE_ && normLogin_(r.login).indexOf('test_') === 0) return false;
    var day = kyivDay_(r.ts);
    if (from && day < from) return false;
    if (to && day > to) return false;
    if (who && normLogin_(r.login) !== who) return false;
    return true;
  }).sort(function (a, b) { return String(b.ts).localeCompare(String(a.ts)); }).slice(0, 500).map(function (r) {
    return { ts: r.ts, login: r.login, name: r.name, action: r.action, object: r.object, before: r.before, after: r.after, reason: r.reason };
  });
  return {
    rows: list,
    people: Object.keys(people).filter(function (l) { return TEST_MODE_ || l.indexOf('test_') !== 0; })
      .map(function (l) { return { login: l, name: people[l] }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'uk'); })
  };
}

// ---------- People ----------

var ROLE_LABELS = { worker: 'працівник', manager: 'менеджер', admin: 'адмін' };

function userView_(r) {
  var role = str_(r.role).toLowerCase();
  return { login: normLogin_(r.login), name: str_(r.name), role: role, can_admin: role === 'admin' || (role === 'manager' && bool_(r.can_admin)),
    active: bool_(r.active), last_login: str_(r.last_login), must_change: bool_(r.must_change_password) };
}

function visibleUser_(r) {
  var isTest = normLogin_(r.login).indexOf(TEST_USER_PREFIX_) === 0;
  return TEST_MODE_ ? true : !isTest;
}
var TEST_USER_PREFIX_ = 'test_';

function apiAdminPeople_(req, session) {
  requireAdmin_(session);
  var rows = readTable_('Users').rows.filter(function (r) { return str_(r.login) && visibleUser_(r); });
  var order = { admin: 0, manager: 1, worker: 2 };
  return {
    me: session.login,
    people: rows.map(userView_).sort(function (a, b) {
      return (b.active - a.active) || (order[a.role] - order[b.role]) || a.name.localeCompare(b.name, 'uk');
    })
  };
}

/** Active admins among real people (in tests — among test_ people only, so tests never depend on real rows). */
function activeAdmins_(t) {
  return t.rows.filter(function (r) {
    var isTest = normLogin_(r.login).indexOf(TEST_USER_PREFIX_) === 0;
    return (TEST_MODE_ ? isTest : !isTest) && bool_(r.active) && str_(r.role).toLowerCase() === 'admin';
  }).length;
}

/** A switch value from the page: only true / false; anything else is refused (nothing is written). */
function boolParam_(v, what) {
  if (v === true || v === false) return v;
  fail_('validation', what + ': очікувалось так або ні.');
}

/** A person's name: 1–100 characters, no control characters. */
function checkPersonName_(v) {
  var name = str_(v).replace(/\s+/g, ' ');
  if (!name) fail_('validation', 'Вкажіть ім\'я.');
  if (name.length > 100) fail_('validation', 'Задовге ім\'я (до 100 символів).');
  if (/[\u0000-\u001f\u007f]/.test(name)) fail_('validation', 'В імені є недопустимі символи.');
  return name;
}

function checkPassword_(p) {
  p = p == null ? '' : String(p);
  if (p.length < MIN_PASSWORD) fail_('validation', 'Пароль має містити щонайменше ' + MIN_PASSWORD + ' символів.');
  if (p.length > 200) fail_('validation', 'Задовгий пароль.');
  return p;
}

/** Rewrites name / role in the person's open sessions (so a change applies without logging them out). */
function updateSessions_(login, patch) {
  var props = PropertiesService.getScriptProperties();
  var all = props.getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    try {
      var s = JSON.parse(all[k]);
      if (s.login !== login) return;
      Object.keys(patch).forEach(function (f) { s[f] = patch[f]; });
      props.setProperty(k, JSON.stringify(s));
    } catch (e) { /* broken entry — left to cleanupSessions */ }
  });
}

/**
 * Create (req.create = true) or change a person. Fields: login, name, role, can_admin, active, password (create).
 * Nobody can take rights from themselves; the last active admin stays admin and active.
 */
function apiAdminUserSave_(req, session) {
  requireAdmin_(session);
  var login = normLogin_(req.login);
  // Everything is checked before the lock: a bad field means nothing is written.
  if (req.can_admin != null) boolParam_(req.can_admin, 'Доступ до налаштувань');
  if (req.active != null) boolParam_(req.active, 'Активний');
  if (req.name != null || req.create) checkPersonName_(req.name);
  if (req.role != null && ROLES.indexOf(str_(req.role).toLowerCase()) < 0) fail_('validation', 'Оберіть роль: працівник, менеджер або адмін.');
  return withLock_(function () {
    var t = readTable_('Users');
    var row = t.rows.filter(function (r) { return normLogin_(r.login) === login; })[0];
    if (req.create) {
      if (!LOGIN_RE.test(login)) fail_('validation', 'Логін: латиниця, цифри, крапка, дефіс чи підкреслення, 2–32 символи, без пробілів.');
      if (row) fail_('validation', 'Логін «' + login + '» уже зайнятий.');
      var name = checkPersonName_(req.name);
      var role = str_(req.role).toLowerCase();
      if (ROLES.indexOf(role) < 0) fail_('validation', 'Оберіть роль.');
      var pass = checkPassword_(req.password);
      var salt = newSalt_();
      var data = { login: login, password_hash: hashPassword_(salt, pass), salt: salt, name: name, role: role, active: true,
        can_admin: role === 'manager' && req.can_admin === true, must_change_password: true, last_login: '' };
      appendRow_(t, data);
      audit_(session, 'Додано людину', name + ' · ' + login, '', ROLE_LABELS[role] + (data.can_admin ? ', доступ до налаштувань' : ''), '');
      return { person: userView_(data) };
    }
    if (!row) fail_('not_found', 'Людину не знайдено.');
    var before = userView_(row);
    var patch = {};
    if (req.name != null) {
      patch.name = checkPersonName_(req.name);
    }
    if (req.role != null) {
      var r2 = str_(req.role).toLowerCase();
      if (ROLES.indexOf(r2) < 0) fail_('validation', 'Оберіть роль.');
      patch.role = r2;
    }
    if (req.can_admin != null) patch.can_admin = req.can_admin === true;
    if (req.active != null) patch.active = req.active === true;
    var newRole = patch.role || before.role;
    if (newRole !== 'manager') patch.can_admin = false; // admin always has access, worker never
    var afterActive = patch.active == null ? before.active : patch.active;
    var afterAccess = newRole === 'admin' || (newRole === 'manager' && (patch.can_admin == null ? bool_(row.can_admin) : patch.can_admin));

    if (login === session.login) {
      if (newRole !== before.role || !afterActive || !afterAccess) fail_('validation', 'Не можна вимкнути себе чи забрати власні права — попросіть іншого адміністратора.');
    }
    if (before.role === 'admin' && before.active && (newRole !== 'admin' || !afterActive) && activeAdmins_(t) <= 1) {
      fail_('validation', 'Це останній адміністратор — спершу призначте іншого.');
    }

    var changes = [];
    if (patch.name != null && patch.name !== before.name) changes.push(['ім\'я', before.name, patch.name]);
    if (patch.role && patch.role !== before.role) changes.push(['роль', ROLE_LABELS[before.role], ROLE_LABELS[patch.role]]);
    var accessAfter = newRole === 'manager' ? (patch.can_admin == null ? bool_(row.can_admin) : patch.can_admin) : newRole === 'admin';
    if (accessAfter !== before.can_admin) changes.push(['доступ до налаштувань', before.can_admin ? 'так' : 'ні', accessAfter ? 'так' : 'ні']);
    if (patch.active != null && patch.active !== before.active) changes.push(['стан', before.active ? 'активний' : 'вимкнено', patch.active ? 'активний' : 'вимкнено']);
    updateRow_(t, row, patch);
    if (!changes.length) return { person: userView_(row) };

    if (patch.active === false) revokeSessions_(login);
    else {
      var sp = {};
      if (patch.name != null) sp.name = patch.name;
      if (patch.role) sp.role = patch.role;
      if (Object.keys(sp).length) updateSessions_(login, sp);
    }
    var action = patch.active === false && before.active ? 'Вимкнено людину' : patch.active === true && !before.active ? 'Увімкнено людину' : 'Змінено людину';
    audit_(session, action, before.name + ' · ' + login,
      changes.map(function (c) { return c[0] + ': ' + c[1]; }).join('; '),
      changes.map(function (c) { return c[0] + ': ' + c[2]; }).join('; '), '');
    return { person: userView_(row) };
  });
}

/** New temporary password: the person must change it at the next login; their sessions are closed. */
function apiAdminUserPassword_(req, session) {
  requireAdmin_(session);
  var login = normLogin_(req.login);
  var pass = checkPassword_(req.password);
  return withLock_(function () {
    var t = readTable_('Users');
    var row = t.rows.filter(function (r) { return normLogin_(r.login) === login; })[0];
    if (!row) fail_('not_found', 'Людину не знайдено.');
    var salt = newSalt_();
    updateRow_(t, row, { password_hash: hashPassword_(salt, pass), salt: salt, must_change_password: true });
    revokeSessions_(login);
    audit_(session, 'Новий тимчасовий пароль', str_(row.name) + ' · ' + login, '', 'змінить при вході', '');
    return { person: userView_(row) };
  });
}

/** Any role: replaces a temporary password. */
function apiChangePassword_(req, session) {
  var pass = checkPassword_(req.password);
  return withLock_(function () {
    var t = readTable_('Users');
    var row = t.rows.filter(function (r) { return normLogin_(r.login) === session.login; })[0];
    if (!row || !bool_(row.active)) fail_('auth', 'Вхід вимкнено.');
    if (safeEqual_(hashPassword_(row.salt, pass), str_(row.password_hash).toLowerCase())) {
      fail_('validation', 'Новий пароль має відрізнятися від тимчасового.');
    }
    var salt = newSalt_();
    updateRow_(t, row, { password_hash: hashPassword_(salt, pass), salt: salt, must_change_password: false });
    // Other sessions of this person are closed; this one goes on without the «change password» mark.
    var props = PropertiesService.getScriptProperties();
    var all = props.getProperties();
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(SESSION_PREFIX) === 0 && k !== session._key) {
        try { if (JSON.parse(all[k]).login === session.login) props.deleteProperty(k); } catch (e) { /* skip */ }
      }
    });
    var s = {};
    Object.keys(session).forEach(function (k) { if (k !== '_key') s[k] = session[k]; });
    delete s.must_change;
    props.setProperty(session._key, JSON.stringify(s));
    return { changed: true, user: userInfo_(session) };
  });
}

// ---------- Lists: stage types and pause reasons ----------

function listSheet_(kind) {
  if (kind === 'stages') return { sheet: 'StageTypes', hist: 'Stages', field: 'stage_type', custom: 'custom_text', label: 'етап', labelMany: 'етапів' };
  if (kind === 'reasons') return { sheet: 'PauseReasons', hist: 'Pauses', field: 'reason', custom: 'custom_reason', label: 'причину паузи', labelMany: 'причин' };
  fail_('validation', 'Невідомий список.');
}

function listItems_(L) {
  var uses = {}, mapped = {};
  var isStages = L.sheet === 'StageTypes';
  var map = isStages ? otherMap_() : {};
  readTable_(L.hist).rows.forEach(function (r) {
    if (!visibleKey_(r.order_key)) return;
    var v = str_(r[L.field]);
    uses[v] = (uses[v] || 0) + 1;
    if (isStages && v === OTHER) { var m = map[normText_(r[L.custom])]; if (m) mapped[m] = (mapped[m] || 0) + 1; }
  });
  var t = readTable_(L.sheet);
  var colors = isStages ? stageColors_(t.rows) : {};
  return t.rows
    .filter(function (r) { return str_(r.name) && str_(r.name) !== OTHER; })
    .sort(function (a, b) { return num_(a.sort) - num_(b.sort) || String(a.name).localeCompare(String(b.name), 'uk'); })
    .map(function (r) {
      var it = { name: str_(r.name), active: bool_(r.active), uses: uses[str_(r.name)] || 0 };
      if (isStages) { it.color = colors[it.name]; it.colorSet = !!paletteHex_(r.color); it.fromOther = mapped[it.name] || 0; }
      return it;
    });
}

/**
 * «Часто вписують в «Інше»» (last 30 days): stage texts still counted as «Інше», grouped without case and
 * extra spaces; suggest = at least the threshold (Settings.other_suggest_min). The suggested colour is the
 * next free one of the palette, in turn.
 */
function otherSuggest_() {
  var since = new Date(nowMs_() - 30 * 86400000).toISOString();
  var map = otherMap_(), min = otherMin_();
  var groups = {};
  readTable_('Stages').rows.forEach(function (s) {
    if (!visibleKey_(s.order_key) || str_(s.stage_type) !== OTHER || String(s.started_at) < since) return;
    if (effectiveStage_(s, map) !== OTHER) return;
    var text = str_(s.custom_text).replace(/\s+/g, ' ');
    if (!text) return;
    var key = normText_(text);
    var g = groups[key] || (groups[key] = { count: 0, totalSec: 0, spell: {} });
    g.count++; g.totalSec += num_(s.work_sec);
    g.spell[text] = (g.spell[text] || 0) + 1;
  });
  var colors = JSON.parse(JSON.stringify(getConfig_().stageColors || {}));
  var list = Object.keys(groups).map(function (key) {
    var g = groups[key];
    var text = Object.keys(g.spell).sort(function (a, b) { return g.spell[b] - g.spell[a] || a.localeCompare(b, 'uk'); })[0];
    return { text: text, count: g.count, totalSec: g.totalSec, suggest: g.count >= min };
  }).filter(function (x) { return x.count >= Math.min(2, min); })
    .sort(function (a, b) { return b.count - a.count || b.totalSec - a.totalSec || a.text.localeCompare(b.text, 'uk'); });
  list.forEach(function (x) {
    if (!x.suggest) return;
    var c = firstFreeColor_(colors);
    x.color = c || '';
    if (c) colors['\u0000' + x.text] = c; // the next suggestion gets the next free colour
  });
  return { min: min, items: list.filter(function (x) { return x.suggest; }).concat(list.filter(function (x) { return !x.suggest; }).slice(0, 3)) };
}

function paletteView_() {
  return STAGE_PALETTE.map(function (p) { return { hex: p.hex, dark: p.dark, name: p.name }; });
}

function colorName_(hex) {
  var p = STAGE_PALETTE.filter(function (x) { return x.hex === hex; })[0];
  return p ? p.name + ' ' + p.hex : hex;
}

/** «Інше» texts written by hand, grouped (case and spaces ignored), most frequent first. */
function customTexts_() {
  var out = [];
  [['stages', 'Stages', 'stage_type', 'custom_text'], ['reasons', 'Pauses', 'reason', 'custom_reason']].forEach(function (k) {
    var groups = {};
    readTable_(k[1]).rows.forEach(function (r) {
      if (!visibleKey_(r.order_key) || str_(r[k[2]]) !== OTHER) return;
      if (k[0] === 'stages') return; // stage texts: «Часто вписують в «Інше»» (otherSuggest_)
      var text = str_(r[k[3]]);
      if (!text) return;
      var key = normText_(text);
      var g = groups[key] = groups[key] || { kind: k[0], text: text, count: 0, variants: {} };
      g.count++;
      g.variants[text] = (g.variants[text] || 0) + 1;
    });
    Object.keys(groups).forEach(function (key) {
      var g = groups[key];
      g.text = Object.keys(g.variants).sort(function (a, b) { return g.variants[b] - g.variants[a]; })[0];
      delete g.variants;
      out.push(g);
    });
  });
  return out.sort(function (a, b) { return b.count - a.count || a.text.localeCompare(b.text, 'uk'); }).slice(0, 50);
}

function apiAdminLists_(req, session) {
  requireAdmin_(session);
  return { stages: listItems_(listSheet_('stages')), reasons: listItems_(listSheet_('reasons')), custom: customTexts_(),
    otherSuggest: otherSuggest_(), palette: paletteView_(), colorColumn: !!getConfig_().stageColorColumn };
}

function findListRow_(t, name) {
  var n = normText_(name);
  return t.rows.filter(function (r) { return normText_(r.name) === n; })[0] || null;
}

function checkItemName_(name) {
  name = str_(name).replace(/\s+/g, ' ');
  if (!name) fail_('validation', 'Вкажіть назву.');
  if (name.length > 80) fail_('validation', 'Задовга назва (до 80 символів).');
  if (normText_(name) === normText_(OTHER)) fail_('validation', '«' + OTHER + '» — вбудований пункт, його не додають.');
  return name;
}

/**
 * op: add {name} | rename {name, newName} | toggle {name, active} | reorder {order: [names]}.
 * Rename also rewrites the name in history (Stages.stage_type / Pauses.reason), so statistics stay together.
 */
function apiAdminListSave_(req, session) {
  requireAdmin_(session);
  var L = listSheet_(req.kind);
  if (['add', 'rename', 'toggle', 'reorder', 'color', 'remove'].indexOf(str_(req.op)) < 0) fail_('validation', 'Невідома дія зі списком.');
  if (str_(req.op) === 'color') {
    if (req.kind !== 'stages') fail_('validation', 'Колір є лише в етапів.');
    if (!paletteHex_(req.color)) fail_('validation', 'Колір — лише з палітри.');
  }
  if (str_(req.op) === 'toggle') boolParam_(req.active, 'Увімкнено');
  if (str_(req.op) === 'rename') checkItemName_(req.newName);
  if (str_(req.op) === 'add') checkItemName_(req.name);
  var res = withLock_(function () {
    var t = readTable_(L.sheet);
    var op = str_(req.op);
    if (op === 'add') {
      var name = checkItemName_(req.name);
      var ex = findListRow_(t, name);
      if (ex) fail_('validation', bool_(ex.active) ? '«' + ex.name + '» уже є в списку.' : '«' + ex.name + '» уже є, але вимкнений — увімкніть його.');
      var max = t.rows.reduce(function (m, r) { return Math.max(m, num_(r.sort)); }, 0);
      var nrow = { name: name, active: true, sort: max + 10 };
      // A new stage keeps the first free colour for good (an auto colour could move when others change).
      if (L.sheet === 'StageTypes' && t.headers.indexOf('color') >= 0) nrow.color = firstFreeColor_(stageColors_(t.rows)) || '';
      appendRow_(t, nrow);
      audit_(session, 'Додано ' + L.label, '«' + name + '»', '', nrow.color ? 'колір ' + colorName_(nrow.color) : '', '');
    } else if (op === 'rename') {
      var row = findListRow_(t, req.name);
      if (!row || str_(row.name) === OTHER) fail_('not_found', 'Пункт не знайдено.');
      var old = str_(row.name);
      var nn = checkItemName_(req.newName);
      if (nn === old) return {};
      var clash = findListRow_(t, nn);
      if (clash && clash !== row) fail_('validation', '«' + clash.name + '» уже є в списку — оберіть іншу назву.');
      var keep = {};
      // A renamed stage keeps its colour (an automatic one would follow the name).
      if (L.sheet === 'StageTypes' && t.headers.indexOf('color') >= 0 && !paletteHex_(row.color)) keep.color = stageColors_(t.rows)[old] || '';
      keep.name = nn;
      updateRow_(t, row, keep);
      var db = db_();
      var H = db.t(L.hist);
      var n = 0;
      H.rows.forEach(function (r) { if (str_(r[L.field]) === old) { updateRow_(H, r, (function () { var p = {}; p[L.field] = nn; return p; })()); n++; } });
      db.commit();
      audit_(session, 'Перейменовано ' + L.label, '«' + old + '» → «' + nn + '»', '«' + old + '»', '«' + nn + '», в історії: ' + n, '');
    } else if (op === 'toggle') {
      var tr = findListRow_(t, req.name);
      if (!tr || str_(tr.name) === OTHER) fail_('not_found', 'Пункт не знайдено.');
      var on = boolParam_(req.active, 'Увімкнено');
      if (bool_(tr.active) === on) return {};
      if (!on && t.rows.filter(function (r) { return bool_(r.active) && str_(r.name) !== OTHER; }).length <= 1) {
        fail_('validation', 'Має лишитися хоча б один увімкнений пункт.');
      }
      updateRow_(t, tr, { active: on });
      audit_(session, (on ? 'Увімкнено ' : 'Вимкнено ') + L.label, '«' + tr.name + '»', '', '', '');
    } else if (op === 'color') {
      if (t.headers.indexOf('color') < 0) fail_('server', 'Немає стовпця color в StageTypes. Адміністратору: запустіть setup() (дані не зміняться).');
      var cr = findListRow_(t, req.name);
      if (!cr || str_(cr.name) === OTHER) fail_('not_found', 'Пункт не знайдено.');
      var was = stageColors_(t.rows)[str_(cr.name)];
      var c = paletteHex_(req.color);
      if (was === c && paletteHex_(cr.color) === c) return {};
      updateRow_(t, cr, { color: c });
      audit_(session, 'Змінено колір етапу', '«' + cr.name + '»', colorName_(was), colorName_(c), '');
    } else if (op === 'remove') {
      // Only a stage nobody has used (its «Інше» texts, if any, are «Інше» again: they were never rewritten).
      var rr = findListRow_(t, req.name);
      if (!rr || str_(rr.name) === OTHER) fail_('not_found', 'Пункт не знайдено.');
      var used = readTable_(L.hist).rows.filter(function (r) { return str_(r[L.field]) === str_(rr.name); }).length;
      if (used) fail_('validation', '«' + rr.name + '» уже є в історії (' + used + ') — його можна лише вимкнути.');
      if (bool_(rr.active) && t.rows.filter(function (r) { return bool_(r.active) && str_(r.name) !== OTHER; }).length <= 1) {
        fail_('validation', 'Має лишитися хоча б один увімкнений пункт.');
      }
      var rn = str_(rr.name);
      deleteRowsWhere_(L.sheet, function (r) { return str_(r.name) === rn; });
      audit_(session, 'Видалено ' + L.label, '«' + rn + '»', '«' + rn + '»', '', '');
    } else if (op === 'reorder') {
      var names = Array.isArray(req.order) ? req.order.map(str_) : [];
      var rows = t.rows.filter(function (r) { return str_(r.name) && str_(r.name) !== OTHER; });
      if (names.length !== rows.length || rows.some(function (r) { return names.indexOf(str_(r.name)) < 0; })) {
        fail_('bad_state', 'Список змінився — оновіть сторінку.');
      }
      var before = rows.slice().sort(function (a, b) { return num_(a.sort) - num_(b.sort); }).map(function (r) { return str_(r.name); });
      names.forEach(function (nm, i) { updateRow_(t, findListRow_(t, nm), { sort: (i + 1) * 10 }); });
      if (before.join('|') !== names.join('|')) audit_(session, 'Змінено порядок: ' + L.labelMany, '', before.join(', '), names.join(', '), '');
    } else {
      fail_('validation', 'Невідома дія зі списком.');
    }
    return {};
  });
  clearConfig_();
  return apiAdminLists_(req, session);
}

/**
 * «+ До етапів» / «+ До причин»: the hand-written text becomes a list item (new or existing),
 * and history rows «Інше: <text>» move to it.
 */
function apiAdminPromote_(req, session) {
  requireAdmin_(session);
  var L = listSheet_(req.kind);
  var text = str_(req.text);
  if (!text) fail_('validation', 'Немає тексту.');
  var name = checkItemName_(req.name || text);
  if (req.kind === 'stages') return promoteStage_(req, session, text, name);
  withLock_(function () {
    var t = readTable_(L.sheet);
    var row = findListRow_(t, name);
    var created = false;
    if (!row) {
      var max = t.rows.reduce(function (m, r) { return Math.max(m, num_(r.sort)); }, 0);
      row = appendRow_(t, { name: name, active: true, sort: max + 10 });
      created = true;
    } else if (!bool_(row.active)) {
      updateRow_(t, row, { active: true });
    }
    var db = db_();
    var H = db.t(L.hist);
    var key = normText_(text), n = 0;
    H.rows.forEach(function (r) {
      if (!visibleKey_(r.order_key) || str_(r[L.field]) !== OTHER || normText_(r[L.custom]) !== key) return;
      var p = {}; p[L.field] = str_(row.name); p[L.custom] = '';
      updateRow_(H, r, p);
      n++;
    });
    db.commit();
    audit_(session, 'Перенесено з «Інше» в ' + (req.kind === 'stages' ? 'етапи' : 'причини'), '«' + text + '» → «' + row.name + '»',
      'Інше: «' + text + '»', (created ? 'новий пункт ' : '') + '«' + row.name + '», записів: ' + n, '');
  });
  clearConfig_();
  return apiAdminLists_(req, session);
}

/**
 * «Додати як етап»: a new stage type (with the first free colour, or the one chosen). Rows of Stages stay
 * «Інше: <text>» — the statistics count them in the new stage by the name (otherMap_); renaming or deleting
 * the stage gives them back to «Інше».
 */
function promoteStage_(req, session, text, name) {
  if (req.color != null && req.color !== '' && !paletteHex_(req.color)) fail_('validation', 'Колір — лише з палітри.');
  withLock_(function () {
    var t = readTable_('StageTypes');
    var row = findListRow_(t, name);
    var created = false, color = '';
    if (!row) {
      var max = t.rows.reduce(function (m, r) { return Math.max(m, num_(r.sort)); }, 0);
      var nrow = { name: name, active: true, sort: max + 10 };
      if (t.headers.indexOf('color') >= 0) nrow.color = color = paletteHex_(req.color) || firstFreeColor_(stageColors_(t.rows)) || '';
      row = appendRow_(t, nrow);
      created = true;
    } else if (!bool_(row.active)) {
      updateRow_(t, row, { active: true });
    }
    var key = normText_(text), n = 0;
    readTable_('Stages').rows.forEach(function (r) {
      if (visibleKey_(r.order_key) && str_(r.stage_type) === OTHER && normText_(r.custom_text) === normText_(row.name)) n++;
    });
    audit_(session, 'Додано етап з «Інше»', '«' + text + '» → «' + row.name + '»', 'Інше: «' + text + '»',
      (created ? 'новий етап ' : 'етап ') + '«' + row.name + '»' + (color ? ', колір ' + colorName_(color) : '') + ', записів «Інше» зараховано: ' + n +
      (key !== normText_(row.name) ? ' (назва інша, ніж текст: записи з текстом «' + text + '» лишаються в «Інше»)' : ''), '');
  });
  clearConfig_();
  return apiAdminLists_(req, session);
}

// ---------- Journals ----------

function apiAdminJournals_(req, session) {
  requireAdmin_(session);
  var s = getSettings_();
  // «Прийнято в роботу» — рядки журналу з цим статусом (те саме, з чого застосунок будує список);
  // з них «почато» — є в обліку (Orders); решта — у застосунку серед доступних.
  var journal = null, journalError = '';
  try { journal = getJournal_(false); } catch (e) { journalError = e.message || String(e); }
  var started = {};
  readTable_('Orders').rows.forEach(function (o) { if (visibleKey_(o.order_key)) started[o.order_key] = o.state; });
  function j(url, month, by, at) {
    var accepted = null, inWork = null;
    if (journal) {
      accepted = 0; inWork = 0;
      Object.keys(journal.orders).forEach(function (k) {
        var r = journal.orders[k];
        if (r.month !== month || r.status !== 'active' || !visibleKey_(k)) return;
        accepted++;
        if (started[k]) inWork++;
      });
    }
    return { url: url, month: month, label: month ? monthLabel_(month) : '', accepted: accepted, started: inWork,
      notStarted: accepted == null ? null : accepted - inWork, changedBy: by || '', changedAt: at || '' };
  }
  return {
    current: j(s.journal_current_url, s.journal_current_month, s.journal_changed_by, s.journal_changed_at),
    previous: j(s.journal_previous_url, s.journal_previous_month),
    journalError: journalError
  };
}

function apiAdminJournalCheck_(req, session) {
  requireAdmin_(session);
  return inspectJournal_(req.url, req.month);
}

function apiAdminJournalConfirm_(req, session) {
  requireAdmin_(session);
  var before = getSettings_();
  var info = inspectJournal_(req.url, req.month);
  if (!info.month) fail_('validation', 'Оберіть місяць журналу.');
  try {
    rotateJournal(info.url, info.month, session.name + ' (' + session.login + ')');
  } catch (e) {
    if (e.appCode) throw e;
    fail_('validation', e.message);
  }
  clearConfig_();
  withLock_(function () {
    audit_(session, 'Додано журнал', info.monthLabel, before.journal_current_month ? monthLabel_(before.journal_current_month) : '', info.monthLabel + ' · ' + info.url, '');
  });
  return apiAdminJournals_(req, session);
}

// ---------- Orders: find, view, fix time, reset ----------

/** «Д44», «44», «d44», «2026-12/Д44» → orders that exist in Orders (latest run of each key), newest month first. */
function apiAdminFindOrders_(req, session) {
  requireAdmin_(session);
  var q = str_(req.q).replace(/\s+/g, '');
  if (!q) fail_('validation', 'Вкажіть номер замовлення.');
  var byKey = q.indexOf('/') > 0;
  var num = byKey ? '' : (/^\d+$/.test(q) ? 'Д' + q : q.replace(/^[dD]/, 'Д'));
  var latest = {};
  readTable_('Orders').rows.forEach(function (o) {
    if (!o.order_key || !visibleKey_(o.order_key)) return;
    var hit = byKey ? normText_(o.order_key) === normText_(q) : normText_(o.number) === normText_(num);
    if (!hit) return;
    var cur = latest[o.order_key];
    if (!cur || (cur.state === 'done' && o.state !== 'done') || (cur.state === o.state && o._row > cur._row)) latest[o.order_key] = o;
  });
  return {
    orders: Object.keys(latest).map(function (k) {
      var o = latest[k];
      return { order_key: o.order_key, month: o.month, number: o.number, client: o.client, item: o.item, state: o.state,
        started_at: o.started_at, finished_at: o.finished_at };
    }).sort(function (a, b) { return String(b.month).localeCompare(String(a.month)); })
  };
}

function adminOrderView_(db, key) {
  var o = findOrder_(db, key);
  if (!o || !visibleKey_(key)) fail_('not_found', 'Замовлення не знайдено.');
  var now = nowIso_();
  var warn = (Number(getSetting_('long_stage_warn_hours')) || 4) * 3600;
  var pauses = orderPauses_(db, o);
  var stages = orderStages_(db, o).map(function (s) {
    var span = secBetween_(s.started_at, s.ended_at || now);
    var work = s.ended_at ? num_(s.work_sec) : stageWorkSec_(s, pauses, now);
    // «Forgot to finish»: the work itself (pauses excluded) is longer than the limit.
    return { id: s.stage_id, seq: num_(s.seq), name: stageName_(s), stage_type: s.stage_type, started_at: s.started_at, ended_at: s.ended_at,
      open: !s.ended_at, work_sec: work, span_sec: span, worker: s.worker,
      comment: s.comment, long: work > warn };
  });
  return {
    order: { order_key: o.order_key, month: o.month, number: o.number, client: o.client, item: o.item, state: o.state,
      started_at: o.started_at, finished_at: o.finished_at, worker: o.worker, work_sec: num_(o.work_sec), wait_sec: num_(o.wait_sec),
      current_stage_id: o.current_stage_id },
    stages: stages,
    pauses: pauses.map(function (p) {
      return { id: p.pause_id, stage_id: p.stage_id, name: pauseName_(p), started_at: p.started_at, ended_at: p.ended_at, open: !p.ended_at,
        sec: secBetween_(p.started_at, p.ended_at || now), worker: p.worker, resumed_by: p.resumed_by };
    }),
    qty_total: num_(o.qty_total) || 0,
    qty_done: num_(o.qty_done) || 0,
    progress: progressView_(orderProgress_(db, o)),
    longHours: warn / 3600,
    serverTime: now
  };
}

function apiAdminOrder_(req, session) {
  requireAdmin_(session);
  var db = db_();
  return adminOrderView_(db, str_(req.order_key));
}

function isoOrEmpty_(v, what) {
  v = str_(v);
  if (!v) return '';
  var t = Date.parse(v);
  if (isNaN(t)) fail_('validation', what + ': неправильний час.');
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Fix start / end of a stage or a pause (kind: 'stage' | 'pause', id, started_at, ended_at, reason).
 * Checks: end after start, not in the future, no overlap with the neighbouring stages / pauses,
 * a stage keeps the starts of its pauses inside it. An open stage given an end needs `then`:
 * 'finish' (order finished at that time) or 'pause' (order paused from that time).
 * Then recalc_ and an AuditLog row with before → after and the reason.
 */
function apiAdminFixTime_(req, session) {
  requireAdmin_(session);
  var key = str_(req.order_key);
  var reason = str_(req.reason);
  if (reason.length < 3) fail_('validation', 'Вкажіть причину виправлення.');
  if (reason.length > 300) fail_('validation', 'Задовга причина (до 300 символів).');
  if (req.kind !== 'stage' && req.kind !== 'pause') fail_('validation', 'Що виправляємо: етап чи паузу?');
  if (!str_(req.id)) fail_('validation', 'Не вказано, який запис виправляти.');
  if (['', 'finish', 'pause'].indexOf(str_(req.then)) < 0) fail_('validation', 'Що далі: «завершити замовлення» або «поставити на паузу».');
  var newStart = isoOrEmpty_(req.started_at, 'Початок');
  var newEnd = isoOrEmpty_(req.ended_at, 'Кінець');
  if (!newStart) fail_('validation', 'Вкажіть початок.');
  var then = str_(req.then);
  var db;
  withLock_(function () {
    db = db_();
    var o = findOrder_(db, key);
    if (!o || !visibleKey_(key)) fail_('not_found', 'Замовлення не знайдено.');
    refuseDemo_(o);
    var now = nowIso_();
    var future = new Date(nowMs_() + 60000).toISOString();
    if (newStart > future || (newEnd && newEnd > future)) fail_('validation', 'Час не може бути в майбутньому.');
    if (newEnd && newEnd <= newStart) fail_('validation', 'Кінець має бути пізніше за початок.');
    var stages = orderStages_(db, o), pauses = orderPauses_(db, o);
    var ST = db.t('Stages'), PA = db.t('Pauses'), O = db.t('Orders');
    var obj, before, after;

    if (req.kind === 'stage') {
      var i = -1;
      stages.forEach(function (s, k) { if (s.stage_id === str_(req.id)) i = k; });
      if (i < 0) fail_('not_found', 'Етап не знайдено.');
      var s = stages[i], prev = stages[i - 1], next = stages[i + 1];
      var openNow = !s.ended_at;
      if (!openNow && !newEnd) fail_('validation', 'Вкажіть кінець етапу.');
      if (prev && newStart < (prev.ended_at || prev.started_at)) fail_('validation', 'Накладається на етап ' + prev.seq + ' «' + stageName_(prev) + '» (кінець ' + kyivShort_(prev.ended_at) + ').');
      if (next && newEnd && newEnd > next.started_at) fail_('validation', 'Накладається на етап ' + next.seq + ' «' + stageName_(next) + '» (початок ' + kyivShort_(next.started_at) + ').');
      pauses.filter(function (p) { return p.stage_id === s.stage_id; }).forEach(function (p) {
        if (p.started_at < newStart || (newEnd && p.started_at > newEnd)) {
          fail_('validation', 'Пауза «' + pauseName_(p) + '» (' + kyivShort_(p.started_at) + ') опиниться поза етапом — спершу виправте паузу.');
        }
      });
      obj = o.number + ' · етап ' + s.seq + ' «' + stageName_(s) + '»';
      before = 'початок ' + kyivShort_(s.started_at) + ', кінець ' + (s.ended_at ? kyivShort_(s.ended_at) : 'не завершено');
      if (openNow && newEnd) {
        if (o.state !== 'in_progress' || openPauses_(db, o).length) {
          fail_('validation', 'Замовлення на паузі: етап уже зупинився о ' + kyivShort_((openPauses_(db, o)[0] || {}).started_at) + '. Виправте час паузи.');
        }
        if (then === 'finish') {
          updateRow_(ST, s, { started_at: newStart, ended_at: newEnd });
          updateRow_(O, o, { state: 'done', finished_at: newEnd, current_stage_id: '', current_worker_login: '' });
          after = 'початок ' + kyivShort_(newStart) + ', кінець ' + kyivShort_(newEnd) + '; замовлення завершено';
        } else if (then === 'pause') {
          updateRow_(ST, s, { started_at: newStart });
          appendRow_(PA, { pause_id: Utilities.getUuid(), order_key: o.order_key, run_id: str_(o.run_id), stage_id: s.stage_id, reason: OTHER,
            custom_reason: 'виправлено в налаштуваннях', started_at: newEnd, ended_at: '', duration_sec: '', worker: s.worker, resumed_by: '' });
          updateRow_(O, o, { state: 'paused' });
          after = 'початок ' + kyivShort_(newStart) + ', кінець ' + kyivShort_(newEnd) + '; замовлення на паузі';
        } else {
          fail_('validation', 'Етап ще йде: оберіть, що далі — завершити замовлення чи поставити на паузу.');
        }
      } else {
        updateRow_(ST, s, { started_at: newStart, ended_at: newEnd });
        after = 'початок ' + kyivShort_(newStart) + ', кінець ' + (newEnd ? kyivShort_(newEnd) : 'не завершено');
      }
    } else if (req.kind === 'pause') {
      var p = pauses.filter(function (x) { return x.pause_id === str_(req.id); })[0];
      if (!p) fail_('not_found', 'Паузу не знайдено.');
      if (!p.ended_at && newEnd) fail_('validation', 'Пауза ще триває — її закриває «Продовжити» в застосунку.');
      if (p.ended_at && !newEnd) fail_('validation', 'Вкажіть кінець паузи.');
      var st = stages.filter(function (x) { return x.stage_id === p.stage_id; })[0];
      if (st && (newStart < st.started_at || (st.ended_at && newStart > st.ended_at))) {
        fail_('validation', 'Пауза має починатися під час етапу ' + st.seq + ' «' + stageName_(st) + '» (' + kyivShort_(st.started_at) + ' – ' + (st.ended_at ? kyivShort_(st.ended_at) : 'зараз') + ').');
      }
      var nextStage = st ? stages.filter(function (x) { return num_(x.seq) > num_(st.seq); })[0] : null;
      if (nextStage && newEnd && newEnd > nextStage.started_at) fail_('validation', 'Накладається на етап ' + nextStage.seq + ' «' + stageName_(nextStage) + '» (початок ' + kyivShort_(nextStage.started_at) + ').');
      pauses.forEach(function (q) {
        if (q === p) return;
        var q0 = q.started_at, q1 = q.ended_at || now, p1 = newEnd || now;
        if (newStart < q1 && q0 < p1) fail_('validation', 'Накладається на паузу «' + pauseName_(q) + '» (' + kyivShort_(q0) + ' – ' + (q.ended_at ? kyivShort_(q1) : 'зараз') + ').');
      });
      obj = o.number + ' · пауза «' + pauseName_(p) + '»';
      before = 'початок ' + kyivShort_(p.started_at) + ', кінець ' + (p.ended_at ? kyivShort_(p.ended_at) : 'триває');
      updateRow_(PA, p, { started_at: newStart, ended_at: newEnd });
      after = 'початок ' + kyivShort_(newStart) + ', кінець ' + (newEnd ? kyivShort_(newEnd) : 'триває');
    } else {
      fail_('validation', 'Що виправляємо: етап чи паузу?');
    }

    // Order bounds follow its steps.
    var st2 = orderStages_(db, o), pa2 = orderPauses_(db, o);
    var patch = {};
    if (st2.length && st2[0].started_at !== o.started_at) patch.started_at = st2[0].started_at;
    if (o.state === 'done') {
      var last = '';
      st2.forEach(function (x) { if (x.ended_at > last) last = x.ended_at; });
      pa2.forEach(function (x) { if (x.ended_at > last) last = x.ended_at; });
      if (last && last !== o.finished_at) patch.finished_at = last;
    }
    if (Object.keys(patch).length) updateRow_(O, o, patch);
    recalc_(db, key);
    db.commit();
    audit_(session, 'Виправлено час', obj, before, after, reason);
  });
  return adminOrderView_(db_(), key);
}

function apiAdminResetOrder_(req, session) {
  requireAdmin_(session);
  var key = str_(req.order_key);
  var o = findOrder_(db_(), key);
  if (!o || !visibleKey_(key)) fail_('not_found', 'Замовлення не знайдено.');
  refuseDemo_(o);
  if (normText_(req.confirm) !== normText_(o.number)) fail_('validation', 'Для підтвердження введіть номер ' + o.number + '.');
  var res = resetOrder_(key);
  withLock_(function () {
    audit_(session, 'Скинуто замовлення', key, '', 'Orders ' + res.Orders + ', Stages ' + res.Stages + ', Pauses ' + res.Pauses, str_(req.reason));
  });
  return { reset: res };
}

// ---------- Parameters ----------

var PARAMS = [
  { key: 'long_stage_warn_hours', label: 'Попереджати про довгий етап, год', type: 'int', min: 1, max: 24 },
  { key: 'session_hours', label: 'Вхід діє, днів', type: 'days', min: 1, max: 90 },
  { key: 'app_poll_seconds', label: 'Автооновлення застосунку, с', type: 'int', min: 10, max: 300 },
  { key: 'other_suggest_min', label: 'Пропонувати «Інше» як етап, від разів', type: 'int', min: 1, max: 50 },
  { key: 'timezone', label: 'Часовий пояс', type: 'tz' },
  { key: 'write_back_enabled', label: 'Ставити «Виконано» в журнал при завершенні', type: 'bool' }
];

/**
 * A real IANA zone (Europe/Kyiv, America/New_York, UTC). Google's formatDate does not refuse an unknown zone
 * (it silently uses GMT), so: the shape of the name, then Intl (refuses unknown zones), and if Intl does not
 * know the name (old data, e.g. Europe/Kyiv) — Java must give it a real offset, not the GMT fallback.
 */
function isValidTimeZone_(tz) {
  tz = String(tz == null ? '' : tz);
  if (tz === 'UTC') return true;
  if (!/^[A-Z][A-Za-z_-]+(\/[A-Z][A-Za-z0-9_+-]+){1,2}$/.test(tz)) return false;
  try {
    if (typeof Intl !== 'undefined' && Intl.DateTimeFormat) {
      new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
      return true;
    }
  } catch (e) { /* not known to Intl — ask Java */ }
  try {
    var gmt = /^(GMT|UTC|Greenwich Mean Time|Coordinated Universal Time)$/;
    var jan = Utilities.formatDate(new Date(Date.UTC(2026, 0, 15)), tz, 'zzzz');
    var jul = Utilities.formatDate(new Date(Date.UTC(2026, 6, 15)), tz, 'zzzz');
    return !(gmt.test(jan) && gmt.test(jul));
  } catch (e) { return false; }
}

function paramValue_(p, s) {
  var v = s[p.key];
  if (p.type === 'days') return Math.round((Number(v) || 720) / 24 * 100) / 100;
  if (p.type === 'number' || p.type === 'int') return Number(v);
  if (p.type === 'bool') return bool_(v);
  return str_(v);
}

function apiAdminSettings_(req, session) {
  requireAdmin_(session);
  var s = getSettings_();
  var out = {};
  PARAMS.forEach(function (p) { out[p.key] = paramValue_(p, s); });
  return { values: out };
}

function apiAdminSettingsSave_(req, session) {
  requireAdmin_(session);
  var v = req.values;
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail_('validation', 'Немає значень параметрів.');
  var known = PARAMS.map(function (p) { return p.key; });
  Object.keys(v).forEach(function (k) { if (known.indexOf(k) < 0) fail_('validation', 'Невідомий параметр «' + k + '».'); });
  var s = getSettings_();
  var writes = [];
  // All values are checked first; one bad value — nothing is saved.
  PARAMS.forEach(function (p) {
    if (!(p.key in v)) return;
    var x = v[p.key], stored;
    if (p.type === 'bool') stored = boolParam_(x, p.label) ? 'TRUE' : 'FALSE';
    else if (p.type === 'tz') {
      x = str_(x);
      if (!isValidTimeZone_(x)) fail_('validation', p.label + ': «' + x + '» — не часовий пояс. Вкажіть назву з бази IANA, напр. Europe/Kyiv.');
      stored = x;
    } else {
      // Whole numbers only: «4», 4. Not «4,5», «», «abc».
      var raw = typeof x === 'number' ? String(x) : str_(x);
      if (!/^\d+$/.test(raw) || Number(raw) < p.min || Number(raw) > p.max) {
        fail_('validation', p.label + ': ціле число від ' + p.min + ' до ' + p.max + ' (зараз «' + raw + '»).');
      }
      var n = Number(raw);
      stored = p.type === 'days' ? String(n * 24) : String(n);
    }
    if (String(s[p.key]) !== stored) writes.push([p, stored]);
  });
  if (writes.length) {
    withLock_(function () {
      writes.forEach(function (w) {
        var p = w[0];
        var shown = function (raw) { var o = {}; o[p.key] = raw; var val = paramValue_(p, o); return p.type === 'bool' ? (val ? 'так' : 'ні') : String(val); };
        audit_(session, 'Змінено параметр', p.label, shown(s[p.key]), shown(w[1]), '');
        setSetting_(p.key, w[1]);
      });
    });
    clearConfig_();
  }
  return apiAdminSettings_(req, session);
}
