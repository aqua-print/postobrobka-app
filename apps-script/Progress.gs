/**
 * Progress.gs — partial readiness: how many pieces of an order are done (X of Y).
 *
 * Sheet Progress: one row per mark (+N, −N with a note, or a change of the total).
 * Orders.qty_total / qty_done are recalculated from it in recalc_ (the sheet is the source of truth).
 * A mark never stops the timer and never changes the order state.
 *
 * Speed: Progress is read only when some order needs it (Orders.qty_total > 0) or a mark is being made,
 * so getBoard costs nothing extra while nobody counts pieces.
 */

var QTY_MAX = 1000000;
var PROGRESS_NOTE_MAX = 300;

function hasProgressSheet_() {
  if (SHEETS_.Progress) return true;
  try { return !!ss_().getSheetByName('Progress'); } catch (e) { return false; }
}

function requireProgressSheet_() {
  if (!hasProgressSheet_()) fail_('server', 'Немає аркуша «Progress». Адміністратору: запустіть setup() (дані не зміняться).');
}

/** Progress rows grouped by run; {} when nothing needs them or the sheet is not there yet. */
function progressByRun_(db, needed) {
  if (!needed && !db.has('Progress')) return {};
  if (!db.has('Progress') && !hasProgressSheet_()) return {};
  return groupByRun_(db.t('Progress').rows);
}

/** Does any of these Orders rows count pieces? */
function anyQty_(orders) {
  return orders.some(function (o) { return num_(o.qty_total) > 0 || num_(o.qty_done) > 0; });
}

function byAt_(a, b) { return String(a.at).localeCompare(String(b.at)) || a._row - b._row; }

/** Totals of one run from its Progress rows. */
function qtyOf_(rows) {
  var total = 0, done = 0;
  rows.slice().sort(byAt_).forEach(function (r) {
    done += num_(r.delta);
    if (num_(r.qty_total) > 0) total = num_(r.qty_total);
  });
  return { total: total, done: done };
}

function orderProgress_(db, o) {
  if (!db.has('Progress') && !hasProgressSheet_()) return [];
  var rk = runKey_(o);
  return db.t('Progress').rows.filter(function (r) { return runKey_(r) === rk; }).sort(byAt_);
}

/** History for the screens: oldest first. */
function progressView_(rows) {
  return (rows || []).slice().sort(byAt_).map(function (r) {
    return { id: r.progress_id, at: r.at, delta: num_(r.delta), total_after: num_(r.total_after), qty_total: num_(r.qty_total),
      worker: r.worker, note: r.note };
  });
}

/** Whole number from a request field; '' / null → null. */
function intOrNull_(v, what) {
  if (v === '' || v == null) return null;
  var n = typeof v === 'number' ? v : Number(String(v).trim());
  if (!isFinite(n) || Math.floor(n) !== n) fail_('validation', what + ': потрібне ціле число.');
  if (Math.abs(n) > QTY_MAX) fail_('validation', what + ': завелике число.');
  return n;
}

/**
 * Checks and writes one mark. delta — change of the done count; total — new total (or the current one).
 * Returns the row written.
 */
function addProgress_(db, o, delta, total, note, worker, at) {
  var cur = qtyOf_(orderProgress_(db, o));
  if (total == null) total = cur.total;
  if (!(total > 0)) fail_('validation', 'Спершу вкажіть, скільки всього штук.');
  var after = cur.done + delta;
  if (delta === 0 && total === cur.total) fail_('validation', 'Вкажіть, скільки готово.');
  if (after < 0) fail_('validation', 'Готово не може бути менше 0: зараз готово ' + cur.done + '.');
  if (after > total) {
    fail_('validation', total < cur.done && delta === 0
      ? 'Усього не може бути менше, ніж уже готово (' + cur.done + ').'
      : 'Більше, ніж усього (' + total + '): лишилось ' + Math.max(0, total - cur.done) + '.');
  }
  var row = appendRow_(db.t('Progress'), {
    progress_id: Utilities.getUuid(), order_key: o.order_key, run_id: str_(o.run_id), delta: delta, total_after: after,
    qty_total: total, at: at, worker: worker, note: note
  });
  recalc_(db, o.order_key);
  return row;
}

/**
 * Action progress: {order_key, delta, qty_total?, note?, expected, client_action_id}.
 * An order in progress — only by its worker; a paused one — by any worker (as «Продовжити»).
 * −N needs a note (fixing a mistake). The state and the timer do not change.
 */
function apiProgress_(req, session) {
  var key = reqKey_(req);
  var delta = intOrNull_(req.delta, 'Кількість');
  if (delta == null) delta = 0;
  var total = intOrNull_(req.qty_total, 'Усього штук');
  if (total != null && total < 1) fail_('validation', 'Усього штук — більше 0.');
  var note = str_(req.note);
  if (note.length > PROGRESS_NOTE_MAX) fail_('validation', 'Задовга примітка (до ' + PROGRESS_NOTE_MAX + ' символів).');
  if (delta < 0 && note.length < 3) fail_('validation', 'Щоб зменшити кількість (−' + (-delta) + '), напишіть у примітці, що виправляєте.');
  return runAction_(req, session, true, function (db) {
    requireProgressSheet_();
    var o = mustOrder_(db, key);
    if (!checkExpected_(db, o, req)) fail_('validation', 'Не вказано очікуваний стан (expected).');
    if (o.state !== 'in_progress' && o.state !== 'paused') fail_('bad_state', stateMsg_(o));
    if (o.state === 'in_progress' && o.current_worker_login !== session.login) {
      fail_('bad_state', 'Замовлення ' + o.number + ' зараз у роботі в іншого працівника.');
    }
    addProgress_(db, o, delta, total, note, session.name, actionTime_(req, db, o));
  });
}

/**
 * Admin: set the counts of any order (also finished) — {order_key, qty_total, qty_done, reason}.
 * Written as a correction mark (history stays), plus a row in «Журнал змін».
 */
function apiAdminFixProgress_(req, session) {
  requireAdmin_(session);
  var key = str_(req.order_key);
  var reason = str_(req.reason);
  if (reason.length < 3) fail_('validation', 'Вкажіть причину виправлення.');
  if (reason.length > 300) fail_('validation', 'Задовга причина (до 300 символів).');
  var total = intOrNull_(req.qty_total, 'Усього штук');
  var done = intOrNull_(req.qty_done, 'Готово');
  if (total == null || total < 1) fail_('validation', 'Усього штук — ціле число більше 0.');
  if (done == null || done < 0) fail_('validation', 'Готово — ціле число від 0.');
  if (done > total) fail_('validation', 'Готово не може бути більше, ніж усього (' + total + ').');
  withLock_(function () {
    requireProgressSheet_();
    var db = db_();
    var o = findOrder_(db, key);
    if (!o || !visibleKey_(key)) fail_('not_found', 'Замовлення не знайдено.');
    refuseDemo_(o);
    var cur = qtyOf_(orderProgress_(db, o));
    if (cur.total === total && cur.done === done) fail_('validation', 'Нічого не змінено: уже ' + done + '/' + total + '.');
    addProgress_(db, o, done - cur.done, total, 'Виправлення: ' + reason, session.name, nowIso_());
    db.commit();
    audit_(session, 'Виправлено кількість', o.number + ' (' + key + ')',
      cur.total ? cur.done + '/' + cur.total + ' шт' : 'кількість не задано', done + '/' + total + ' шт', reason);
  });
  return adminOrderView_(db_(), key);
}
