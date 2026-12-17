/**
 * Work.gs — робота із замовленнями: getBoard, getOrder, start, nextStage, updateStage,
 * pause, resume, finish, recalcOrder.
 *
 * Правила:
 *  - час ставить сервер (nowIso_), браузер лише показує;
 *  - кожен запис — під LockService; повторний client_action_id (10 хв) не виконується вдруге;
 *  - у працівника одночасно лише одне замовлення in_progress (Orders.current_worker_login);
 *  - паузи спільні: «Продовжити» може будь-хто. Якщо продовжує інший працівник — етап першого
 *    закривається в момент постановки паузи, а для того, хто продовжив, відкривається новий етап
 *    того ж типу. Якщо той самий — етап триває далі;
 *  - Orders.worker / Stages.worker / Pauses.worker / Pauses.resumed_by — ім'я користувача з Users.
 */

var TEST_MODE_ = false; // у тестах видно лише ключі TEST/…, у роботі — навпаки
var ACTION_TTL_SECONDS = 600;

var TEST_NOW_ = null; // tests: pretend «now» for the journal reminder

function visibleKey_(key) {
  var isTest = String(key).indexOf('TEST/') === 0;
  return TEST_MODE_ ? isTest : !isTest;
}

function groupBy_(rows, field) {
  var m = {};
  rows.forEach(function (r) { (m[r[field]] = m[r[field]] || []).push(r); });
  return m;
}

function bySeq_(a, b) { return num_(a.seq) - num_(b.seq); }
function byStart_(a, b) { return String(a.started_at).localeCompare(String(b.started_at)); }

function stageName_(s) {
  return s.stage_type === OTHER ? (str_(s.custom_text) || OTHER) : str_(s.stage_type);
}

function pauseName_(p) {
  return p.reason === OTHER ? (str_(p.custom_reason) || OTHER) : str_(p.reason);
}

function numberSortKey_(n) {
  return Number(String(n).replace(/\D/g, '')) || 0;
}

/** Робочий час етапу до endIso: (кінець − початок) мінус паузи цього етапу, що потрапили в інтервал. */
function stageWorkSec_(stage, pauses, endIso) {
  var s0 = Date.parse(stage.started_at), s1 = Date.parse(endIso);
  if (isNaN(s0) || isNaN(s1) || s1 <= s0) return 0;
  var ms = s1 - s0;
  pauses.forEach(function (p) {
    if (p.stage_id !== stage.stage_id) return;
    var p0 = Date.parse(p.started_at);
    var p1 = p.ended_at ? Date.parse(p.ended_at) : s1;
    if (isNaN(p0) || isNaN(p1)) return;
    var ov = Math.min(p1, s1) - Math.max(p0, s0);
    if (ov > 0) ms -= ov;
  });
  return Math.max(0, Math.round(ms / 1000));
}

// ---------- Подання для сайту ----------

function orderView_(o, stages, pauses, now, warnSec, progress) {
  stages = stages.slice().sort(bySeq_);
  pauses = pauses.slice().sort(byStart_);
  var open = stages.filter(function (s) { return !s.ended_at && s.stage_id === o.current_stage_id; })[0] ||
    stages.filter(function (s) { return !s.ended_at; }).pop() || null;
  var openPause = pauses.filter(function (p) { return !p.ended_at; })[0] || null;
  var curWork = open ? stageWorkSec_(open, pauses, now) : 0;

  var work = curWork, wait = 0;
  stages.forEach(function (s) { if (s.ended_at) work += num_(s.work_sec); });
  pauses.forEach(function (p) { wait += p.ended_at ? num_(p.duration_sec) : secBetween_(p.started_at, now); });

  return {
    order_key: o.order_key, month: o.month, number: o.number, client: o.client, item: o.item,
    description: o.description, manager: o.manager, accepted_date: o.accepted_date, deadline: o.deadline,
    deadline_iso: parseDeadline_(o.deadline, o.month),
    state: o.state, journal_closed: bool_(o.journal_closed), started_at: o.started_at, finished_at: o.finished_at,
    worker: o.worker, stages_count: stages.length, work_sec: work, wait_sec: wait,
    qty_total: num_(o.qty_total) || 0, qty_done: num_(o.qty_done) || 0, progress: progressView_(progress),
    stage: open ? {
      stage_id: open.stage_id, seq: num_(open.seq), stage_type: open.stage_type, custom_text: open.custom_text,
      name: stageName_(open), comment: open.comment, started_at: open.started_at, worker: open.worker, work_sec: curWork
    } : null,
    pause: openPause ? {
      pause_id: openPause.pause_id, reason: openPause.reason, custom_reason: openPause.custom_reason,
      name: pauseName_(openPause), started_at: openPause.started_at, worker: openPause.worker,
      wait_sec: secBetween_(openPause.started_at, now)
    } : null,
    stages: stages.map(function (s) {
      return {
        stage_id: s.stage_id, seq: num_(s.seq), name: stageName_(s), stage_type: s.stage_type, custom_text: s.custom_text,
        comment: s.comment, worker: s.worker, started_at: s.started_at, ended_at: s.ended_at,
        work_sec: s.ended_at ? num_(s.work_sec) : (s === open ? curWork : stageWorkSec_(s, pauses, now)),
        open: !s.ended_at
      };
    }),
    warnings: {
      journal_closed: bool_(o.journal_closed),
      long_stage: !!open && curWork > warnSec
    }
  };
}

function buildBoard_(db, session, journal) {
  var now = nowIso_();
  var warnHours = Number(getSetting_('long_stage_warn_hours')) || 4;
  var stagesBy = groupByRun_(db.t('Stages').rows);
  var pausesBy = groupByRun_(db.t('Pauses').rows);
  var progBy = progressByRun_(db, anyQty_(db.t('Orders').rows.filter(function (o) { return o.state !== 'done'; })));
  var known = {};
  var active = null, paused = [];

  db.t('Orders').rows.forEach(function (o) {
    if (o.order_key) known[o.order_key] = true;
  });
  Object.keys(known).forEach(function (key) {
    if (!visibleKey_(key)) return;
    var o = findOrder_(db, key); // поточний рядок замовлення; старі/дублікати ігноруються
    if (o.state === 'done' || isDemoRow_('Orders', o)) return; // demo orders are for the dashboard only
    var rk = runKey_(o);
    if (o.state === 'in_progress' && o.current_worker_login === session.login) {
      if (!active) active = orderView_(o, stagesBy[rk] || [], pausesBy[rk] || [], now, warnHours * 3600, progBy[rk]);
    } else if (o.state === 'paused') {
      paused.push(orderView_(o, stagesBy[rk] || [], pausesBy[rk] || [], now, warnHours * 3600, progBy[rk]));
    }
  });
  paused.sort(function (a, b) { return String(a.pause ? a.pause.started_at : '').localeCompare(String(b.pause ? b.pause.started_at : '')); });

  var available = journal ? [] : null; // null — сайт лишає свій список доступних (у діях журнал не читається)
  if (journal) Object.keys(journal.orders).forEach(function (k) {
    var j = journal.orders[k];
    if (j.status !== 'active' || known[k] || !visibleKey_(k)) return;
    available.push({
      order_key: k, month: j.month, number: j.number, client: j.client, item: j.item, description: j.description,
      manager: j.manager, deadline: j.deadline, deadline_iso: j.deadline_iso, notes: j.notes,
      from_previous: j.month !== journal.currentMonth
    });
  });
  if (available) available.sort(function (a, b) {
    if (a.deadline_iso !== b.deadline_iso) {
      if (!a.deadline_iso) return 1;
      if (!b.deadline_iso) return -1;
      return a.deadline_iso < b.deadline_iso ? -1 : 1;
    }
    return a.month.localeCompare(b.month) || numberSortKey_(a.number) - numberSortKey_(b.number);
  });

  return {
    user: { login: session.login, name: session.name, role: session.role },
    active: active,
    paused: paused,
    available: available,
    stageTypes: activeList_(db, 'StageTypes'),
    stageColors: getConfig_().stageColors || {}, // dot before a done stage (light-theme value; the page maps it for dark)
    pauseReasons: activeList_(db, 'PauseReasons'),
    other: OTHER,
    longStageWarnHours: warnHours,
    currentMonth: journal ? journal.currentMonth : getSetting_('journal_current_month'),
    journalError: journal ? journal.error : null,
    journalReminder: journalReminder_(TEST_NOW_ ? new Date(TEST_NOW_) : null),
    pollSec: Number(getSetting_('app_poll_seconds')) || 30,
    serverTime: now
  };
}

/** Позначка «У журналі вже закрито» для початих, але не завершених замовлень. */
function journalFlagUpdates_(db, journal) {
  var list = [];
  if (!journal || journal.error) return list;
  db.t('Orders').rows.forEach(function (o) {
    if (o.state === 'done' || !o.order_key) return;
    var j = journal.orders[o.order_key];
    if (!j) return;
    var closed = j.status === 'done';
    if (bool_(o.journal_closed) !== closed) list.push([o, closed]);
  });
  return list;
}

function applyFlagUpdates_(db, journal) {
  journalFlagUpdates_(db, journal).forEach(function (u) { updateRow_(db.t('Orders'), u[0], { journal_closed: u[1] }); });
}

// ---------- Допоміжне для дій ----------

function reqKey_(req) {
  var k = str_(req.order_key);
  if (!k) fail_('validation', 'Не вказано замовлення (order_key).');
  return k;
}

/**
 * Поточний рядок замовлення в Orders. Якщо рядків із цим ключем кілька (старий запуск, ручне
 * видалення не збереглось тощо) — береться останній незавершений, а якщо таких немає — останній.
 */
function findOrder_(db, key) {
  var rows = db.t('Orders').rows.filter(function (o) { return o.order_key === key; });
  if (!rows.length) return null;
  var open = rows.filter(function (o) { return o.state !== 'done'; });
  return (open.length ? open : rows).sort(function (a, b) { return a._row - b._row; }).pop();
}

/** Ключ запуску: етапи й паузи належать до запуску замовлення (order_key + run_id). */
function runKey_(r) {
  return r.order_key + '|' + str_(r.run_id);
}

function groupByRun_(rows) {
  var m = {};
  rows.forEach(function (r) { var k = runKey_(r); (m[k] = m[k] || []).push(r); });
  return m;
}

function mustOrder_(db, key) {
  var o = findOrder_(db, key);
  if (!o || !visibleKey_(key)) fail_('not_found', 'Замовлення не знайдено.');
  refuseDemo_(o);
  return o;
}

function stateMsg_(o) {
  if (o.state === 'done') return 'Замовлення ' + o.number + ' вже завершене.';
  if (o.state === 'paused') return 'Замовлення ' + o.number + ' на паузі. Спершу натисніть «Продовжити».';
  return 'Замовлення ' + o.number + ' вже в роботі.';
}

/**
 * What the client saw before the action: req.expected = {state, stage_id, pause_id}.
 * Checked under the lock against the real row; any difference → bad_state and nothing changes
 * (an action from a stale screen — the order was changed on another device or tab).
 * Returns true if the client sent expectations (new clients always do).
 */
var CHANGED_MSG = 'Стан замовлення змінився на іншому пристрої.';
function checkExpected_(db, o, req) {
  var e = req.expected;
  if (!e || typeof e !== 'object') return false;
  if (!e.state) fail_('validation', 'Не вказано очікуваний стан (expected.state).');
  if (str_(e.state) !== o.state) fail_('bad_state', CHANGED_MSG, { actual_state: o.state });
  if (e.stage_id != null && str_(e.stage_id) !== str_(o.current_stage_id)) fail_('bad_state', CHANGED_MSG, { actual_state: o.state });
  if (e.pause_id != null) {
    var ids = openPauses_(db, o).map(function (p) { return p.pause_id; });
    if (ids.indexOf(str_(e.pause_id)) < 0) fail_('bad_state', CHANGED_MSG, { actual_state: o.state });
  }
  return true;
}

function requireOwnInProgress_(o, session) {
  if (o.state !== 'in_progress') fail_('bad_state', stateMsg_(o));
  if (o.current_worker_login !== session.login) fail_('bad_state', 'Замовлення ' + o.number + ' зараз у роботі в іншого працівника.');
}

function ensureNoActive_(db, session, exceptKey) {
  var a = db.t('Orders').rows.filter(function (o) {
    return o.state === 'in_progress' && o.current_worker_login === session.login && o.order_key !== exceptKey && visibleKey_(o.order_key) &&
      !isDemoRow_('Orders', o);
  })[0];
  if (a) fail_('busy', 'Зараз у роботі ' + a.number + '. Спершу поставте його на паузу.', { active_order_key: a.order_key, active_number: a.number });
}

function pickFromList_(db, sheet, value, custom, emptyMsg, otherMsg, unknownMsg) {
  var v = str_(value), c = str_(custom);
  if (!v) fail_('validation', emptyMsg);
  if (normText_(v) === normText_(OTHER)) {
    if (!c) fail_('validation', otherMsg);
    return [OTHER, c.slice(0, 200)];
  }
  var name = activeList_(db, sheet).filter(function (n) { return normText_(n) === normText_(v); })[0];
  if (!name) fail_('validation', unknownMsg + v);
  return [name, ''];
}

function stageInput_(db, req) {
  var r = pickFromList_(db, 'StageTypes', req.stage_type, req.custom_text,
    'Оберіть етап.', 'Опишіть етап у полі «Інше».', 'Невідомий тип етапу: ');
  return { stage_type: r[0], custom_text: r[1] };
}

function reasonInput_(db, req) {
  var r = pickFromList_(db, 'PauseReasons', req.reason, req.custom_reason,
    'Оберіть причину паузи.', 'Опишіть причину в полі «Інше».', 'Невідома причина паузи: ');
  return { reason: r[0], custom_reason: r[1] };
}

function comment_(req) {
  return req.comment == null ? null : str_(req.comment).slice(0, 500);
}

/** Етапи поточного запуску замовлення o (рядки-сироти інших запусків не враховуються). */
function orderStages_(db, o) {
  var rk = runKey_(o);
  return db.t('Stages').rows.filter(function (s) { return runKey_(s) === rk; }).sort(bySeq_);
}

function orderPauses_(db, o) {
  var rk = runKey_(o);
  return db.t('Pauses').rows.filter(function (p) { return runKey_(p) === rk; }).sort(byStart_);
}

function openStage_(db, o) {
  var open = orderStages_(db, o).filter(function (s) { return !s.ended_at; });
  return open.filter(function (s) { return s.stage_id === o.current_stage_id; })[0] || open.pop() || null;
}

function openPauses_(db, o) {
  return orderPauses_(db, o).filter(function (p) { return !p.ended_at; });
}

function nextSeq_(db, o) {
  return orderStages_(db, o).reduce(function (m, s) { return Math.max(m, num_(s.seq)); }, 0) + 1;
}

function newStage_(db, o, st, session, startedAt, comment) {
  var id = Utilities.getUuid();
  appendRow_(db.t('Stages'), {
    stage_id: id, order_key: o.order_key, run_id: str_(o.run_id), seq: nextSeq_(db, o), stage_type: st.stage_type,
    custom_text: st.custom_text, started_at: startedAt, ended_at: '', work_sec: '', worker: session.name, comment: comment || ''
  });
  return id;
}

/**
 * Виконує дію під блокуванням і повертає оновлений board.
 * Якщо client_action_id уже бачили за останні 10 хв — дію не виконує, лише повертає стан.
 */
function runAction_(req, session, needId, fn) {
  var id = str_(req.client_action_id);
  if (needId && !id) fail_('validation', 'Немає client_action_id.');
  if (id.length > 100) fail_('validation', 'Задовгий client_action_id.');
  var cache = CacheService.getScriptCache();
  var key = id ? 'act_' + hashHex_(session.login + '|' + id).slice(0, 40) : '';
  // Журнал — лише з кешу: дії його не відкривають (новий сайт тоді лишає свій список «Доступні»).
  // Старий сайт (без req.client) чекає повний список — для нього, як раніше, читаємо журнал.
  var journal = peekJournal_() || (req.client ? null : safeJournal_(false));
  var db;
  // Під блокуванням — лише читання, перевірки і запис; board збирається після звільнення.
  withLock_(function () {
    db = db_();
    loadRuns_(db, null);
    var repeated = key && timed_('dedupe', function () { return cache.get(key); });
    if (!repeated) fn(db);
    applyFlagUpdates_(db, journal);
    timed_('commit', function () { db.commit(); });
    if (key && !repeated) cache.put(key, '1', ACTION_TTL_SECONDS);
  });
  return timed_('board', function () { return buildBoard_(db, session, journal); });
}

/** Мінімальний started_at незавершених замовлень (Orders) — з якого місця потрібні Stages і Pauses. */
function openRunsSince_(db) {
  var min = '';
  db.t('Orders').rows.forEach(function (o) {
    if (o.state !== 'done' && o.started_at && (!min || o.started_at < min)) min = o.started_at;
  });
  return min;
}

var TAIL_ROWS = 1500;      // скільки останніх рядків читати
var TAIL_FROM_ROWS = 2500; // з якого розміру аркуша вмикати читання хвоста

/**
 * Stages і Pauses ростуть постійно, а для екрана потрібні лише незавершені запуски.
 * Поки аркуш невеликий — читається повністю (один виклик). Коли великий — лише останні TAIL_ROWS
 * рядків; якщо незавершений запуск почався раніше за хвіст — усе ж повністю.
 */
function loadRuns_(db, sinceIso) {
  var since = sinceIso || openRunsSince_(db);
  ['Stages', 'Pauses'].forEach(function (name) {
    if (db.has(name)) return;
    var hint = (getConfig_().rowsHint || {})[name] || 0;
    if (hint < TAIL_FROM_ROWS) { db.t(name); return; }
    var last = timed_('lastRow:' + name, function () { return sheet_(name).getLastRow(); });
    var from = Math.max(2, last - TAIL_ROWS + 1);
    var tail = readTableTail_(name, getConfig_().headers[name], from, last);
    var earliest = tail.rows.reduce(function (m, r) { return r.started_at && r.started_at < m ? r.started_at : m; }, '9999');
    if (from > 2 && since && earliest > since) { db.t(name); return; }
    db.set(name, tail);
  });
}

/**
 * Час дії. Сайт передає client_time — момент натискання (за серверним годинником), щоб 2 с затримки
 * запиту не зсували час. Береться, якщо він у межах ±2 хв від серверного, і не раніше за останню
 * подію цього запуску; інакше — серверний час.
 */
function actionTime_(req, db, o) {
  var now = nowMs_();
  var t = Date.parse(req.client_time);
  var ms = !isNaN(t) && Math.abs(t - now) <= 120000 ? Math.min(t, now) : now;
  if (o) {
    var last = Date.parse(o.started_at) || 0;
    orderStages_(db, o).concat(orderPauses_(db, o)).forEach(function (r) {
      last = Math.max(last, Date.parse(r.started_at) || 0, Date.parse(r.ended_at) || 0);
    });
    ms = Math.max(ms, last);
  }
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

// ---------- API ----------

function apiGetBoard_(req, session) {
  var journal = safeJournal_(!!req.refresh);
  var db = db_();
  loadRuns_(db, null);
  if (journalFlagUpdates_(db, journal).length) {
    withLock_(function () {
      db = db_();
      loadRuns_(db, null);
      applyFlagUpdates_(db, journal);
      db.commit();
    });
  }
  return timed_('board', function () { return buildBoard_(db, session, journal); });
}

function apiGetOrder_(req, session) {
  var key = reqKey_(req);
  var db = db_();
  var o = mustOrder_(db, key);
  loadRuns_(db, o.started_at);
  var now = nowIso_();
  var stages = orderStages_(db, o);
  var pauses = orderPauses_(db, o);
  var view = orderView_(o, stages, pauses, now, (Number(getSetting_('long_stage_warn_hours')) || 4) * 3600,
    anyQty_([o]) ? orderProgress_(db, o) : []);
  var pauseViews = pauses.map(function (p) {
    return {
      pause_id: p.pause_id, stage_id: p.stage_id, reason: p.reason, custom_reason: p.custom_reason, name: pauseName_(p),
      started_at: p.started_at, ended_at: p.ended_at, worker: p.worker, resumed_by: p.resumed_by,
      duration_sec: p.ended_at ? num_(p.duration_sec) : secBetween_(p.started_at, now), open: !p.ended_at
    };
  });
  var events = view.stages.map(function (s) { var e = Object.assign({ kind: 'stage' }, s); return e; })
    .concat(pauseViews.map(function (p) { return Object.assign({ kind: 'pause' }, p); }))
    .sort(function (a, b) { return byStart_(a, b) || (a.kind === 'stage' ? -1 : 1); });
  return { order: view, pauses: pauseViews, events: events, serverTime: now };
}

function apiStart_(req, session) {
  var key = reqKey_(req);
  var journal = peekJournal_() || getJournal_(false); // перевірка в журналі: з кешу, читання — лише якщо кешу немає
  return runAction_(req, session, true, function (db) {
    if (findOrder_(db, key)) fail_('bad_state', 'Замовлення вже почате.');
    var j = journal.orders[key];
    if (!j || !visibleKey_(key)) fail_('not_found', 'Замовлення немає в журналі.');
    if (j.status !== 'active') fail_('bad_state', 'У журналі замовлення ' + j.number + ' вже закрите.');
    ensureNoActive_(db, session, key);
    var st = stageInput_(db, req);
    var now = actionTime_(req, db, null);
    var o = appendRow_(db.t('Orders'), {
      order_key: key, month: j.month, number: j.number, client: j.client, item: j.item, description: j.description,
      manager: j.manager, accepted_date: j.accepted, deadline: j.deadline, state: 'in_progress', journal_closed: false,
      started_at: now, finished_at: '', current_stage_id: '', work_sec: 0, wait_sec: 0, stages_count: 0,
      worker: session.name, current_worker_login: session.login, run_id: Utilities.getUuid()
    });
    var id = newStage_(db, o, st, session, now, comment_(req));
    updateRow_(db.t('Orders'), o, { current_stage_id: id });
    recalc_(db, key);
  });
}

function apiNextStage_(req, session) {
  var key = reqKey_(req);
  return runAction_(req, session, true, function (db) {
    var o = mustOrder_(db, key);
    checkExpected_(db, o, req);
    requireOwnInProgress_(o, session);
    var expected = str_(req.current_stage_id);
    if (expected && expected !== o.current_stage_id) fail_('bad_state', 'Етап уже змінено. Екран оновлено.');
    var st = stageInput_(db, req);
    var now = actionTime_(req, db, o);
    var cur = openStage_(db, o);
    if (cur) updateRow_(db.t('Stages'), cur, { ended_at: now });
    var id = newStage_(db, o, st, session, now, comment_(req));
    updateRow_(db.t('Orders'), o, { current_stage_id: id });
    recalc_(db, key);
  });
}

function apiUpdateStage_(req, session) {
  return runAction_(req, session, false, function (db) {
    var id = str_(req.stage_id);
    if (!id) fail_('validation', 'Не вказано етап (stage_id).');
    var s = db.t('Stages').rows.filter(function (x) { return x.stage_id === id; })[0];
    if (!s || !visibleKey_(s.order_key)) fail_('not_found', 'Етап не знайдено.');
    if (s.ended_at) fail_('bad_state', 'Етап уже закритий. Виправити його може адміністратор у таблиці.');
    var o = findOrder_(db, s.order_key);
    if (!o || runKey_(o) !== runKey_(s)) fail_('bad_state', 'Етап належить до попереднього запуску замовлення.');
    if (checkExpected_(db, o, req) && s.stage_id !== str_(o.current_stage_id)) fail_('bad_state', CHANGED_MSG, { actual_state: o.state });
    if (o.state === 'done') fail_('bad_state', stateMsg_(o));
    var st = stageInput_(db, req);
    var patch = { stage_type: st.stage_type, custom_text: st.custom_text };
    var c = comment_(req);
    if (c !== null) patch.comment = c;
    updateRow_(db.t('Stages'), s, patch);
  });
}

function apiPause_(req, session) {
  var key = reqKey_(req);
  return runAction_(req, session, true, function (db) {
    var o = mustOrder_(db, key);
    checkExpected_(db, o, req);
    if (o.state === 'paused') fail_('bad_state', 'Замовлення ' + o.number + ' вже на паузі.');
    requireOwnInProgress_(o, session);
    var r = reasonInput_(db, req);
    if (openPauses_(db, o).length) fail_('bad_state', 'Замовлення ' + o.number + ' вже на паузі.');
    var cur = openStage_(db, o);
    var now = actionTime_(req, db, o);
    appendRow_(db.t('Pauses'), {
      pause_id: Utilities.getUuid(), order_key: key, run_id: str_(o.run_id), stage_id: cur ? cur.stage_id : '', reason: r.reason,
      custom_reason: r.custom_reason, started_at: now, ended_at: '', duration_sec: '', worker: session.name, resumed_by: ''
    });
    // current_worker_login лишається: за ним resume визначає, той самий працівник чи інший.
    updateRow_(db.t('Orders'), o, { state: 'paused' });
    recalc_(db, key);
  });
}

function apiResume_(req, session) {
  var key = reqKey_(req);
  return runAction_(req, session, true, function (db) {
    var o = mustOrder_(db, key);
    checkExpected_(db, o, req);
    if (o.state !== 'paused') fail_('bad_state', stateMsg_(o));
    ensureNoActive_(db, session, key);
    var now = actionTime_(req, db, o);
    var ps = openPauses_(db, o);
    var stage = openStage_(db, o);
    var sameWorker = o.current_worker_login === session.login;
    ps.forEach(function (p) { updateRow_(db.t('Pauses'), p, { ended_at: now, resumed_by: session.name }); });
    var patch = { state: 'in_progress', current_worker_login: session.login };
    if (stage && !sameWorker) {
      // Етап першого працівника закінчився в момент паузи; новий — того ж типу — на того, хто продовжив.
      updateRow_(db.t('Stages'), stage, { ended_at: ps.length ? ps[0].started_at : now });
      patch.current_stage_id = newStage_(db, o, { stage_type: stage.stage_type, custom_text: stage.custom_text }, session, now, '');
    }
    updateRow_(db.t('Orders'), o, patch);
    recalc_(db, key);
  });
}

function apiFinish_(req, session) {
  var key = reqKey_(req);
  return runAction_(req, session, true, function (db) {
    var o = mustOrder_(db, key);
    var saw = checkExpected_(db, o, req);
    if (o.state === 'done') fail_('bad_state', stateMsg_(o));
    // Finishing a paused order only when the worker saw it paused (the «На паузі» card) — never a silent end of a pause.
    if (o.state === 'paused' && !saw) fail_('bad_state', stateMsg_(o));
    if (o.state === 'in_progress' && o.current_worker_login !== session.login) {
      fail_('bad_state', 'Замовлення ' + o.number + ' зараз у роботі в іншого працівника.');
    }
    var now = actionTime_(req, db, o);
    var ps = openPauses_(db, o);
    // Якщо завершують із паузи — робота закінчилась у момент паузи, а пауза до «зараз» — очікування.
    var stageEnd = ps.length ? ps[0].started_at : now;
    ps.forEach(function (p) { updateRow_(db.t('Pauses'), p, { ended_at: now }); });
    orderStages_(db, o).forEach(function (s) { if (!s.ended_at) updateRow_(db.t('Stages'), s, { ended_at: stageEnd }); });
    updateRow_(db.t('Orders'), o, { state: 'done', finished_at: now, current_stage_id: '', current_worker_login: '' });
    recalc_(db, key);
    writeBackDone_(o); // вимкнено, поки write_back_enabled ≠ TRUE
  });
}

// ---------- Перерахунок ----------

/** Перераховує work_sec етапів, duration_sec пауз і підсумки замовлення. */
function recalc_(db, key) {
  var O = db.t('Orders'), ST = db.t('Stages'), PA = db.t('Pauses');
  var o = findOrder_(db, key);
  if (!o) return null;
  var stages = orderStages_(db, o);
  var pauses = orderPauses_(db, o);
  var work = 0, wait = 0, open = null;

  pauses.forEach(function (p) {
    if (!p.ended_at) { if (p.duration_sec !== '') updateRow_(PA, p, { duration_sec: '' }); return; }
    var d = secBetween_(p.started_at, p.ended_at);
    if (p.duration_sec !== d) updateRow_(PA, p, { duration_sec: d });
    wait += d;
  });
  stages.forEach(function (s) {
    if (!s.ended_at) { open = s; if (s.work_sec !== '') updateRow_(ST, s, { work_sec: '' }); return; }
    var w = stageWorkSec_(s, pauses, s.ended_at);
    if (s.work_sec !== w) updateRow_(ST, s, { work_sec: w });
    work += w;
  });

  var patch = { work_sec: work, wait_sec: wait, stages_count: stages.length };
  // Pieces (Progress.gs): read only when this order counts them or a mark is being written.
  if (anyQty_([o]) || db.has('Progress')) {
    var q = qtyOf_(orderProgress_(db, o));
    patch.qty_total = q.total;
    patch.qty_done = q.done;
  }
  if (o.state === 'done') patch.current_stage_id = '';
  else if (open && !stages.some(function (s) { return s.stage_id === o.current_stage_id && !s.ended_at; })) patch.current_stage_id = open.stage_id;
  updateRow_(O, o, patch);
  return { order_key: key, state: o.state, work_sec: work, wait_sec: wait, stages_count: stages.length,
    qty_total: num_(o.qty_total) || 0, qty_done: num_(o.qty_done) || 0 };
}

/** Запуск вручну після виправлень у таблиці: recalcOrder('2026-12/Д17'). */
function recalcOrder(order_key) {
  var key = str_(order_key);
  if (!key) throw new Error('Вкажіть замовлення, напр. recalcOrder("2026-12/Д17"), або скористайтесь меню «Постобробка → Перерахувати замовлення…».');
  return withLock_(function () {
    var db = db_();
    var r = recalc_(db, key);
    if (!r) throw new Error('Замовлення не знайдено: ' + key);
    db.commit();
    Logger.log(JSON.stringify(r));
    return r;
  });
}

function recalcAllOrders() {
  return withLock_(function () {
    var db = db_();
    var keys = db.t('Orders').rows.map(function (o) { return o.order_key; }).filter(function (k, i, a) { return k && a.indexOf(k) === i; });
    keys.forEach(function (k) { recalc_(db, k); });
    db.commit();
    Logger.log('Перераховано замовлень: ' + keys.length);
    return keys.length;
  });
}

function recalcOrderDialog() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Перерахувати', 'Ключ замовлення (напр. 2026-12/Д17) або * — усі:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  try {
    var v = str_(r.getResponseText());
    if (v === '*') ui.alert('Перераховано замовлень: ' + recalcAllOrders());
    else {
      var x = recalcOrder(v);
      ui.alert(x.order_key + ': робота ' + x.work_sec + ' с, очікування ' + x.wait_sec + ' с, етапів ' + x.stages_count);
    }
  } catch (e) {
    ui.alert(e.message);
  }
}
