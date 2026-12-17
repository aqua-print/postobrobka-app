/**
 * Stats.gs — getStats: data for the management dashboard (read-only).
 *
 * Period: from..to (yyyy-MM-dd, Europe/Kyiv). An order belongs to the period by finished_at,
 * a stage — by ended_at, a pause — by ended_at. Everything is computed here; the site only draws.
 * Labels and messages are in Ukrainian (they are shown to users).
 */

var STATS_MAX_DAYS = 400;
var STATS_DAY_BARS = 14; // «День»: chart shows the last 14 days ending on the chosen day

/** Kyiv calendar day of an ISO instant: '2026-12-15'. */
function kyivDay_(iso) {
  var t = Date.parse(iso);
  return isNaN(t) ? '' : Utilities.formatDate(new Date(t), TZ, 'yyyy-MM-dd');
}

/** ISO instant of Kyiv midnight that starts the day ymd (Kyiv is UTC+2 / UTC+3). */
function kyivDayStartIso_(ymd) {
  var p = ymd.split('-').map(Number);
  var utc = Date.UTC(p[0], p[1] - 1, p[2]);
  for (var h = 2; h <= 3; h++) {
    var d = new Date(utc - h * 3600000);
    if (Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm') === ymd + ' 00:00') return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return new Date(utc - 2 * 3600000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function addDays_(ymd, n) {
  var p = ymd.split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.toISOString().slice(0, 10);
}

function weekday_(ymd) { // 1 = Monday … 7 = Sunday
  var p = ymd.split('-').map(Number);
  var w = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return w === 0 ? 7 : w;
}

function daysBetween_(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

function validDay_(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays_(s, 0) === s;
}

/** Is the ISO instant inside the Kyiv days [from, to]? Bounds are precomputed ISO strings. */
function inRange_(iso, b) {
  return !!iso && iso >= b.start && iso < b.end;
}

function apiGetStats_(req, session) {
  var from = str_(req.from), to = str_(req.to);
  if (!validDay_(from) || !validDay_(to)) fail_('validation', 'Період: дати у форматі рррр-мм-дд.');
  if (to < from) fail_('validation', 'Початок періоду пізніше за кінець.');
  if (daysBetween_(from, to) > STATS_MAX_DAYS) fail_('validation', 'Завеликий період (більше ' + STATS_MAX_DAYS + ' днів).');

  var now = nowIso_();
  var today = kyivDay_(now);
  var weekStart = addDays_(today, 1 - weekday_(today));
  var bounds = function (a, b) { return { start: kyivDayStartIso_(a), end: kyivDayStartIso_(addDays_(b, 1)) }; };
  var period = bounds(from, to);
  var todayB = bounds(today, today);
  var yesterday = addDays_(today, -1);
  var yesterdayB = bounds(yesterday, yesterday);
  // Week of the period end (for «on average per day this week»): Monday … min(Sunday, today).
  var toWeekStart = addDays_(to, 1 - weekday_(to));
  var toWeekEnd = addDays_(toWeekStart, 6) < today ? addDays_(toWeekStart, 6) : today;
  var toWeekB = bounds(toWeekStart, addDays_(toWeekStart, 6));
  var weekB = bounds(weekStart, addDays_(weekStart, 6));
  var chartFrom = from === to ? addDays_(to, 1 - STATS_DAY_BARS) : from;
  var chartB = bounds(chartFrom, to);

  var db = db_();
  var orders = db.t('Orders').rows.filter(function (o) { return o.order_key && visibleKey_(o.order_key); });
  var stagesByRun = groupByRun_(db.t('Stages').rows);
  var pausesByRun = groupByRun_(db.t('Pauses').rows);

  // Finished runs (one Orders row per run; duplicates of the same run are ignored).
  var seenRun = {};
  var done = orders.filter(function (o) {
    if (o.state !== 'done' || !o.finished_at) return false;
    var rk = runKey_(o);
    if (seenRun[rk]) return false;
    seenRun[rk] = true;
    return true;
  });

  // Current state: the current row of each order.
  var inProgress = 0, paused = 0, seenKey = {};
  orders.forEach(function (o) {
    if (seenKey[o.order_key]) return;
    seenKey[o.order_key] = true;
    var cur = findOrder_(db, o.order_key);
    if (cur.state === 'in_progress') inProgress++;
    else if (cur.state === 'paused') paused++;
  });

  var donePeriod = done.filter(function (o) { return inRange_(o.finished_at, period); });
  var work = 0, wait = 0;
  donePeriod.forEach(function (o) { work += num_(o.work_sec); wait += num_(o.wait_sec); });

  // Chart: done per Kyiv day.
  var perDay = {};
  done.forEach(function (o) {
    if (!inRange_(o.finished_at, chartB)) return;
    var d = kyivDay_(o.finished_at);
    perDay[d] = (perDay[d] || 0) + 1;
  });
  var byDay = [];
  for (var d = chartFrom; d <= to; d = addDays_(d, 1)) {
    byDay.push({ date: d, done: perDay[d] || 0, weekend: weekday_(d) >= 6, future: d > today });
  }

  var byStage = stageTotals_(db.t('Stages').rows.filter(function (s) {
    return s.ended_at && visibleKey_(s.order_key) && inRange_(s.ended_at, period);
  }));

  var progByRun = progressByRun_(db, anyQty_(donePeriod));
  var list = donePeriod.slice().sort(function (a, b) { return String(b.finished_at).localeCompare(String(a.finished_at)); })
    .map(function (o) {
      var rk = runKey_(o);
      return {
        order_key: o.order_key, number: o.number, client: o.client, item: o.item, month: o.month,
        stages: num_(o.stages_count), workSec: num_(o.work_sec), waitSec: num_(o.wait_sec),
        startedAt: o.started_at, finishedAt: o.finished_at, worker: o.worker,
        qtyTotal: num_(o.qty_total) || 0, qtyDone: num_(o.qty_done) || 0,
        timeline: timeline_(stagesByRun[rk] || [], pausesByRun[rk] || [], progByRun[rk] || [])
      };
    });

  // Average per day of that week: days so far, weekends only if something was finished (as on the chart).
  var weekPerDay = {};
  done.forEach(function (o) {
    if (!inRange_(o.finished_at, toWeekB)) return;
    var dd = kyivDay_(o.finished_at);
    weekPerDay[dd] = (weekPerDay[dd] || 0) + 1;
  });
  var weekDone = 0, weekDays = 0;
  for (var wd = toWeekStart; wd <= toWeekEnd; wd = addDays_(wd, 1)) {
    var n = weekPerDay[wd] || 0;
    weekDone += n;
    if (n > 0 || weekday_(wd) <= 5) weekDays++;
  }

  return {
    period: { from: from, to: to },
    today: today,
    demo: hasDemoRows_(orders), // demo rows (Demo.gs) exist: the dashboard shows a yellow strip
    current: currentWork_(db, now, today), // «Зараз у роботі»: does not depend on the period
    kpi: {
      doneToday: done.filter(function (o) { return inRange_(o.finished_at, todayB); }).length,
      doneWeek: done.filter(function (o) { return inRange_(o.finished_at, weekB); }).length,
      doneYesterday: done.filter(function (o) { return inRange_(o.finished_at, yesterdayB); }).length,
      dayAvgWeek: weekDays ? Math.round(weekDone / weekDays * 10) / 10 : 0,
      weekOfPeriod: { from: toWeekStart, to: addDays_(toWeekStart, 6), done: weekDone, days: weekDays },
      donePeriod: donePeriod.length,
      inProgress: inProgress,
      paused: paused,
      avgWorkSec: donePeriod.length ? Math.round(work / donePeriod.length) : 0,
      waitShare: work + wait > 0 ? Math.round(wait / (work + wait) * 1000) / 1000 : 0
    },
    byDay: byDay,
    byStage: byStage,
    stageColors: getConfig_().stageColors || {},
    otherMin: otherMin_(),
    orders: list,
    serverTime: now,
    user: userInfo_(session)
  };
}

/**
 * Chronological steps of one run: stages split by their pauses into sub-intervals,
 * pauses as separate steps between the parts.
 */
function timeline_(stages, pauses, progress) {
  var out = [];
  var map = otherMap_();
  stages.slice().sort(bySeq_).forEach(function (s) {
    if (!s.started_at) return;
    var end = s.ended_at || nowIso_();
    var cuts = pauses.filter(function (p) {
      return p.stage_id === s.stage_id && p.started_at && p.started_at < end && (p.ended_at || end) > s.started_at;
    }).sort(byStart_);
    var cur = s.started_at, first = true;
    function piece(a, b, keepEmpty) {
      if (b < a || (b === a && !keepEmpty)) return;
      var type = effectiveStage_(s, map);
      out.push({ kind: 'stage', seq: num_(s.seq), name: type === OTHER ? stageName_(s) : type, type: type, from: a, to: b, sec: secBetween_(a, b),
        comment: first ? str_(s.comment) : '', worker: s.worker, part: !first, open: !s.ended_at && b === end });
      first = false;
    }
    cuts.forEach(function (p) {
      var p0 = p.started_at > cur ? p.started_at : cur;
      piece(cur, p0);
      var p1 = p.ended_at && p.ended_at < end ? p.ended_at : end;
      if (p1 > cur) cur = p1;
    });
    piece(cur, end, first); // a zero-length stage is still shown (0 хв)
  });
  pauses.forEach(function (p) {
    if (!p.started_at) return;
    var to = p.ended_at || nowIso_();
    out.push({ kind: 'pause', name: pauseName_(p), from: p.started_at, to: to, sec: secBetween_(p.started_at, to), worker: p.worker });
  });
  // Marks of pieces done: points in time between the stages (no duration).
  (progress || []).forEach(function (r) {
    if (!r.at) return;
    out.push({ kind: 'progress', from: r.at, to: r.at, sec: 0, delta: num_(r.delta), totalAfter: num_(r.total_after),
      qtyTotal: num_(r.qty_total), worker: r.worker, note: str_(r.note) });
  });
  var rank = { stage: 0, progress: 1, pause: 2 };
  return out.sort(function (a, b) {
    return String(a.from).localeCompare(String(b.from)) || rank[a.kind] - rank[b.kind];
  });
}

/** The threshold «often» for «Інше» texts (Settings.other_suggest_min, 1–50, 5 by default). */
function otherMin_() {
  var n = Number(getSetting_('other_suggest_min'));
  return n >= 1 && n <= 50 ? Math.floor(n) : 5;
}

/**
 * Time by stage type for closed stages: total, count, average, min, max; sorted by total time.
 * «Інше» whose text is a stage name counts as that stage; the rest of «Інше» is one row with its texts
 * (grouped without case and extra spaces, the most frequent spelling shown), sorted by time.
 */
function stageTotals_(rows) {
  var map = otherMap_(), colors = getConfig_().stageColors || {}, min = otherMin_();
  var types = {}, other = {};
  rows.forEach(function (s) {
    var type = effectiveStage_(s, map);
    var sec = num_(s.work_sec);
    var t = types[type] || (types[type] = { type: type, count: 0, totalSec: 0, minSec: sec, maxSec: sec });
    t.count++; t.totalSec += sec;
    t.minSec = Math.min(t.minSec, sec); t.maxSec = Math.max(t.maxSec, sec);
    if (type === OTHER) {
      var text = str_(s.custom_text).replace(/\s+/g, ' ') || OTHER;
      var key = normText_(text);
      var g = other[key] || (other[key] = { count: 0, totalSec: 0, spell: {} });
      g.count++; g.totalSec += sec;
      g.spell[text] = (g.spell[text] || 0) + 1;
    }
  });
  return Object.keys(types).map(function (k) {
    var t = types[k];
    var x = { type: t.type, count: t.count, totalSec: t.totalSec, avgSec: Math.round(t.totalSec / t.count), minSec: t.minSec, maxSec: t.maxSec,
      color: t.type === OTHER ? '' : (colors[t.type] || '') };
    if (t.type === OTHER) {
      x.other = Object.keys(other).map(function (key) {
        var g = other[key];
        var text = Object.keys(g.spell).sort(function (a, b) { return g.spell[b] - g.spell[a] || a.localeCompare(b, 'uk'); })[0];
        return { text: text, count: g.count, totalSec: g.totalSec, frequent: g.count >= min };
      }).sort(function (a, b) { return b.totalSec - a.totalSec || b.count - a.count || a.text.localeCompare(b.text, 'uk'); }).slice(0, 200);
    }
    return x;
  }).sort(function (a, b) { return b.totalSec - a.totalSec || a.type.localeCompare(b.type, 'uk'); });
}

// ---------- «Зараз у роботі» (current state, not the period) ----------

/**
 * Orders accepted for work right now: the journal's «Прийнято в роботу» not started yet (the same list as
 * «Доступні» in the worker app: journal from the cache, read only if the cache is empty) plus the orders in
 * progress and paused in Orders. Demo rows are left out. A journal error does not break getStats: it comes back
 * as error, and the block says so.
 */
function currentWork_(db, now, today) {
  var journal;
  try { journal = safeJournal_(false); } catch (e) { journal = { orders: {}, error: e && e.message ? e.message : String(e) }; }
  if (journal.error) return { error: 'Не вдалося прочитати журнал', detail: String(journal.error).slice(0, 300) };

  var warnSec = (Number(getSetting_('long_stage_warn_hours')) || 4) * 3600;
  var stagesBy = groupByRun_(db.t('Stages').rows);
  var pausesBy = groupByRun_(db.t('Pauses').rows);
  var known = {}, items = [];
  db.t('Orders').rows.forEach(function (o) { if (o.order_key) known[o.order_key] = true; });

  Object.keys(known).forEach(function (key) {
    if (!visibleKey_(key)) return;
    var o = findOrder_(db, key);
    if (o.state !== 'in_progress' && o.state !== 'paused') return;
    var rk = runKey_(o);
    var v = orderView_(o, stagesBy[rk] || [], pausesBy[rk] || [], now, warnSec);
    var j = journal.orders[key];
    var it = currentItem_(key, o.month, o.number, o.client, o.item, j ? j.deadline : o.deadline,
      (j && j.deadline_iso) || v.deadline_iso, o.state, today);
    if (v.qty_total > 0) { it.qty_total = v.qty_total; it.qty_done = v.qty_done; }
    if (o.state === 'in_progress' && v.stage) {
      it.worker = v.stage.worker || o.worker;
      it.stage = v.stage.name;
      // The moment from which the stage's work runs without breaks (start + its earlier pauses): stable between
      // requests, so an unchanged answer does not redraw the dashboard; the page counts the time itself.
      it.stage_from = isoMinusSec_(now, v.stage.work_sec);
    } else if (o.state === 'in_progress') {
      it.worker = o.worker;
    }
    if (o.state === 'paused') {
      it.worker = v.pause ? v.pause.worker : o.worker;
      it.pause = v.pause ? v.pause.name : '';
      it.pause_from = v.pause ? v.pause.started_at : '';
      it.stage = v.stage ? v.stage.name : '';
    }
    items.push(it);
  });

  Object.keys(journal.orders).forEach(function (k) {
    var j = journal.orders[k];
    if (j.status !== 'active' || known[k] || !visibleKey_(k)) return;
    items.push(currentItem_(k, j.month, j.number, j.client, j.item, j.deadline, j.deadline_iso, 'new', today));
  });

  items.sort(function (a, b) {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.deadline_iso !== b.deadline_iso) {
      if (!a.deadline_iso) return 1;
      if (!b.deadline_iso) return -1;
      return a.deadline_iso < b.deadline_iso ? -1 : 1;
    }
    return String(a.month).localeCompare(String(b.month)) || numberSortKey_(a.number) - numberSortKey_(b.number);
  });
  var count = function (st) { return items.filter(function (x) { return x.state === st; }).length; };
  return {
    error: null,
    total: items.length,
    notStarted: count('new'),
    inProgress: count('in_progress'),
    paused: count('paused'),
    overdue: items.filter(function (x) { return x.overdue; }).length,
    items: items
  };
}

function isoMinusSec_(iso, sec) {
  return new Date(Date.parse(iso) - (Number(sec) || 0) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function currentItem_(key, month, number, client, item, deadline, deadlineIso, state, today) {
  deadlineIso = str_(deadlineIso);
  return {
    order_key: key, month: str_(month), number: str_(number), client: str_(client), item: str_(item),
    deadline: str_(deadline), deadline_iso: deadlineIso, state: state,
    overdue: !!deadlineIso && deadlineIso < today
  };
}
