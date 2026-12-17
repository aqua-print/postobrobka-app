/**
 * Demo.gs — demo data to show the dashboard: finished orders 2026-12/Д901…Д925 for 1–16 December 2026.
 *
 *  seedDemoData()  — menu «Постобробка → Додати демо-дані». Removes old demo rows first, then adds ~25 finished
 *                    orders with stages (from the stage list, a few «Інше») and pauses (a few resumed by another
 *                    worker), workers — real active users with the role worker; with fewer than two of them the
 *                    names «Демо-працівник 1/2» are added (as text in the worker column only, no rows in Users).
 *  clearDemoData() — menu «Постобробка → Видалити демо-дані». Deletes only demo rows and says how many.
 *
 * Every demo row in Orders, Stages, Pauses has run_id «demo-…» (stage_id / pause_id start with «demo-» too):
 * that is the only mark clearDemoData() trusts. Both functions take a snapshot of all other rows before and
 * after and stop if anything else changed (as the tests do).
 * Only finished orders: nothing appears in the worker app (getBoard skips done orders; Д9xx are not in the journal).
 * The same data every time: the random numbers come from a fixed seed.
 */

var DEMO_PREFIX = 'demo-';
var DEMO_MONTH = '2026-12';
var DEMO_FIRST = 901;
var DEMO_COUNT = 25;          // finished orders of 1–16 December (Д901…Д925)
var DEMO_LIVE_FIRST = 926;     // orders «now»: in progress, paused, finished in the last days (Д926…Д937)
var DEMO_LIVE_COUNT = 14;
var DEMO_SHEETS = ['Progress', 'Pauses', 'Stages', 'Orders'];

function isDemoRow_(sheetName, r) {
  if (DEMO_SHEETS.indexOf(sheetName) < 0) return false;
  return String(r.run_id || '').indexOf(DEMO_PREFIX) === 0;
}

/** Demo orders are shown on the dashboard only: no worker or admin action may change them. */
function refuseDemo_(o) {
  if (o && isDemoRow_('Orders', o)) fail_('demo', 'Це демо-замовлення — змінювати його не можна. Прибрати: Постобробка → Видалити демо-дані.');
}

function demoKeys_() {
  var keys = [];
  for (var i = 0; i < DEMO_COUNT; i++) keys.push(DEMO_MONTH + '/Д' + (DEMO_FIRST + i));
  for (var k = 0; k < DEMO_LIVE_COUNT; k++) keys.push(DEMO_MONTH + '/Д' + (DEMO_LIVE_FIRST + k));
  return keys;
}

/** Are there demo rows? (the dashboard shows the yellow strip while they exist) */
function hasDemoRows_(orders) {
  return orders.some(function (o) { return isDemoRow_('Orders', o); });
}

/** Snapshot of every row that is NOT demo, in all guarded sheets (same check as the tests). */
function snapshotNonDemo_() {
  var snap = {};
  GUARDED_SHEETS.forEach(function (name) {
    var t = readTable_(name);
    snap[name] = t.rows.filter(function (r) { return !isDemoRow_(name, r); }).map(function (r) {
      return JSON.stringify(t.headers.map(function (h) { return h ? r[h] : ''; }));
    });
  });
  return snap;
}

function assertNonDemoUntouched_(before, what) {
  var after = snapshotNonDemo_();
  GUARDED_SHEETS.forEach(function (name) {
    var a = before[name], b = after[name];
    var same = a.length === b.length && a.every(function (x, i) { return x === b[i]; });
    if (!same) {
      throw new Error(what + ' ЗМІНИВ СПРАВЖНІ ДАНІ: аркуш ' + name + ' (було ' + a.length + ' рядків, стало ' + b.length +
        '). Відновіть аркуш через Файл → Історія версій.');
    }
  });
}

/**
 * Deletes demo rows of a sheet in blocks of neighbouring rows; every block is read again right before
 * deleting and must consist of demo rows only.
 */
function deleteDemoRows_(sheetName) {
  var t = readTable_(sheetName);
  var rows = t.rows.filter(function (r) { return isDemoRow_(sheetName, r); }).map(function (r) { return r._row; }).sort(function (a, b) { return a - b; });
  var blocks = [];
  rows.forEach(function (n) {
    var last = blocks[blocks.length - 1];
    if (last && last.start + last.count === n) last.count++; else blocks.push({ start: n, count: 1 });
  });
  var n = 0;
  blocks.reverse().forEach(function (b) {
    var vals = t.sheet.getRange(b.start, 1, b.count, t.headers.length).getValues();
    vals.forEach(function (row, i) {
      var obj = {};
      t.headers.forEach(function (h, j) { if (h) obj[h] = normCell_(row[j]); });
      if (!isDemoRow_(sheetName, obj)) throw new Error('Захист: рядок ' + (b.start + i) + ' аркуша ' + sheetName + ' не демо — видалення зупинено.');
    });
    if (b.count === 1) t.sheet.deleteRow(b.start); else t.sheet.deleteRows(b.start, b.count);
    n += b.count;
  });
  return n;
}

/** Deletes demo rows only. Returns {Orders, Stages, Pauses}. */
function clearDemoData() {
  var res = withLock_(function () {
    var before = snapshotNonDemo_();
    var r = {};
    DEMO_SHEETS.forEach(function (name) { r[name] = deleteDemoRows_(name); });
    SpreadsheetApp.flush();
    assertNonDemoUntouched_(before, 'clearDemoData');
    return r;
  });
  var text = 'Orders: ' + res.Orders + ', Stages: ' + res.Stages + ', Pauses: ' + res.Pauses + ', Progress: ' + res.Progress;
  Logger.log('clearDemoData: видалено — ' + text + '. Справжні рядки не змінено.');
  demoAlert_('Демо-дані видалено', 'Видалено — ' + text + '.\nСправжні рядки не змінено.');
  return res;
}

function demoAlert_(title, text) {
  try { SpreadsheetApp.getUi().alert(title, text, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* run from the editor */ }
}

// ---------- Generation ----------

/** Small fixed-seed generator: the demo is the same on every run. */
function demoRandom_(seed) {
  var s = seed >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) >>> 0;
    var t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Minutes for each stage type: [min, max]. «Інше» texts have their own. */
var DEMO_STAGE_MIN = {
  'Поклейка плівки': [30, 90], 'Поклейка бортів плівкою': [25, 70], 'Приклеювання бортів': [30, 80],
  'Нарізання конструкції': [20, 60], 'Поклейка діодів': [40, 120], 'Ручна обрізка': [15, 60], 'Поклейка скотчу': [10, 30]
};
var DEMO_OTHER = [['Пакування', 10, 25], ['Шліфування країв', 20, 45], ['Пакування', 10, 20]];
var DEMO_OTHER_TEXTS = ['Монтаж кріплень', 'монтаж кріплень', 'Пакування', 'Фарбування торців', 'Монтаж кріплень ', 'свердління отворів',
  'Монтаж кріплень', 'Фарбування торців', 'Пакування', 'МОНТАЖ КРІПЛЕНЬ', 'Свердління отворів', 'Фарбування торців', 'Монтаж  кріплень',
  'Пакування', 'фарбування торців', 'Монтаж кріплень'];
var DEMO_PAUSES = ['Сохне плівка', 'Сохне клей', 'Чекаємо матеріал', 'Чекаємо замовника'];

/** Clients, items and the stage plan (stage types; «*» — an «Інше» stage). */
var DEMO_ORDERS = [
  ['Аптека «Подорожник»', 'світловий логотип', ['Нарізання конструкції', 'Приклеювання бортів', 'Поклейка діодів', 'Поклейка плівки', 'Ручна обрізка']],
  ['Кав\'ярня «Зерно»', 'табличка з режимом роботи', ['Поклейка плівки', 'Ручна обрізка']],
  ['Нова пошта, відділення 12', 'ролап 85×200', ['Поклейка плівки', 'Ручна обрізка', '*']],
  ['ТОВ «Будмайстер»', 'стенд «Охорона праці»', ['Нарізання конструкції', 'Поклейка плівки', 'Ручна обрізка', 'Поклейка скотчу']],
  ['Монобанк', 'наклейки на скло, 40 шт', ['Поклейка плівки', 'Ручна обрізка']],
  ['Школа № 7', 'інформаційний стенд з кишенями', ['Нарізання конструкції', 'Поклейка плівки', 'Поклейка бортів плівкою', 'Поклейка скотчу']],
  ['Салон «Віола»', 'світловий логотип', ['Нарізання конструкції', 'Приклеювання бортів', 'Поклейка діодів', 'Поклейка плівки', 'Поклейка бортів плівкою', 'Ручна обрізка']],
  ['АТБ', 'таблички цін, 120 шт', ['Поклейка плівки', 'Ручна обрізка', 'Поклейка скотчу']],
  ['Фітнес-клуб «Пульс»', 'ролап', ['Поклейка плівки', 'Ручна обрізка']],
  ['ФОП Коваль', 'вивіска на фасад', ['Нарізання конструкції', 'Поклейка плівки', 'Ручна обрізка', '*']],
  ['Ветклініка «Лапа»', 'табличка на двері', ['Поклейка плівки']],
  ['Пекарня «Хлібна хата»', 'світловий логотип', ['Нарізання конструкції', 'Приклеювання бортів', 'Поклейка діодів', 'Поклейка плівки']],
  ['Червоний Хрест', 'стенд з кишенями', ['Нарізання конструкції', 'Поклейка плівки', 'Поклейка скотчу']],
  ['Стоматологія «Усмішка»', 'наклейки на вітрину', ['Поклейка плівки', 'Ручна обрізка']],
  ['ЖЕК № 3', 'таблички з номерами будинків, 15 шт', ['Поклейка плівки', 'Ручна обрізка', 'Поклейка скотчу']],
  ['Автосалон «Драйв»', 'ролапи, 2 шт', ['Поклейка плівки', 'Ручна обрізка', '*']],
  ['Книгарня «Є»', 'світлова літера', ['Нарізання конструкції', 'Поклейка бортів плівкою', 'Поклейка діодів', 'Ручна обрізка']],
  ['Квіти «Флора»', 'табличка', ['Поклейка плівки', 'Ручна обрізка']],
  ['Ліцей № 2', 'стенд «Наші досягнення»', ['Нарізання конструкції', 'Поклейка плівки', 'Ручна обрізка', 'Поклейка скотчу']],
  ['Ресторан «Тераса»', 'світловий логотип', ['Нарізання конструкції', 'Приклеювання бортів', 'Поклейка діодів', 'Поклейка плівки', 'Ручна обрізка']],
  ['Нотаріус Петренко', 'табличка на фасад', ['Поклейка плівки', 'Ручна обрізка']],
  ['Магазин «Сільпо»', 'наклейки на підлогу, 30 шт', ['Поклейка плівки', 'Ручна обрізка', 'Поклейка скотчу']],
  ['Спортшкола', 'ролап', ['Поклейка плівки']],
  ['Готель «Карпати»', 'стенд з планом евакуації', ['Нарізання конструкції', 'Поклейка плівки', 'Поклейка скотчу']],
  ['Кафе «Смачно»', 'меню-борд', ['Нарізання конструкції', 'Поклейка плівки', 'Ручна обрізка', 'Поклейка бортів плівкою']]
];

/** Working days of 1–16 December 2026 (Mon–Fri). */
function demoWorkDays_() {
  var days = [];
  for (var d = 1; d <= 16; d++) {
    var wd = new Date(Date.UTC(2026, 11, d)).getUTCDay();
    if (wd >= 1 && wd <= 5) days.push(d);
  }
  return days;
}

/** Kyiv time in December (UTC+2) → ISO. */
function demoIso_(day, minutesFromMidnight) {
  return new Date(Date.UTC(2026, 11, day, 0, 0) + (minutesFromMidnight - 120) * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Builds the rows (no writing). workers: [{name}]; stageTypes / reasons: names that exist in the lists.
 * Returns { orders: [...], stages: [...], pauses: [...] } with plain field objects.
 */
function buildDemoRows_(workers, stageTypes, reasons) {
  var rnd = demoRandom_(20261216);
  function between(a, b) { return a + Math.floor(rnd() * (b - a + 1)); }
  function pick(arr) { return arr[Math.floor(rnd() * arr.length)]; }
  var days = demoWorkDays_();
  // Finishing day for each order: 1–3 per working day, 25 in all, in order.
  var perDay = days.map(function () { return 1; });
  var left = DEMO_COUNT - days.length;
  while (left > 0) { var i = Math.floor(rnd() * days.length); if (perDay[i] < 3) { perDay[i]++; left--; } }
  var finishDay = [];
  days.forEach(function (d, i) { for (var k = 0; k < perDay[i]; k++) finishDay.push(d); });

  function dd(n) { return (n < 10 ? '0' : '') + n; }
  var out = { orders: [], stages: [], pauses: [], progress: [] };
  var corrected = false;
  var otherUsed = 0, handovers = 0;
  var WORK_START = 9 * 60, WORK_END = 18 * 60;

  DEMO_ORDERS.slice(0, DEMO_COUNT).forEach(function (spec, idx) {
    var num = 'Д' + (DEMO_FIRST + idx);
    var key = DEMO_MONTH + '/' + num;
    var run = DEMO_PREFIX + num;
    var worker = workers[idx % workers.length];
    // Plan: stage list with durations; a pause in about every third order.
    var plan = spec[2].map(function (t) {
      if (t === '*') { var o = DEMO_OTHER[otherUsed++ % DEMO_OTHER.length]; return { type: OTHER, custom: o[0], min: between(o[1], o[2]) }; }
      var type = stageTypes.indexOf(t) >= 0 ? t : stageTypes[0];
      var r = DEMO_STAGE_MIN[t] || [20, 60];
      return { type: type, custom: '', min: between(r[0], r[1]) };
    });
    var withPause = idx % 3 === 1;
    var pauseAt = withPause ? between(0, plan.length - 1) : -1;
    var pauseMin = withPause ? between(20, 180) : 0;
    var handover = withPause && handovers < 2 && (idx === 4 || idx === 13);
    if (handover) handovers++;

    // Blocks of the day: a stage (with its pause, if any) never crosses 18:00 — it moves to the next working day.
    // Work back from the planned finishing day: start there; if the order does not fit, start a day earlier.
    var fIdx = days.indexOf(finishDay[idx]);
    var sched = null;
    for (var back = 0; back <= fIdx && !sched; back++) {
      sched = scheduleDemo_(plan, pauseAt, pauseMin, days, fIdx - back, back ? WORK_START + between(0, 240) : null, between, WORK_START, WORK_END);
    }
    if (!sched) sched = scheduleDemo_(plan, -1, 0, days, 0, WORK_START, between, WORK_START, WORK_END); // never expected
    var startDay = sched.startDay;

    var seq = 0, stageWorker = worker;
    sched.blocks.forEach(function (bk, i) {
      var p = plan[i];
      var sid = DEMO_PREFIX + Utilities.getUuid();
      var stage = { stage_id: sid, order_key: key, run_id: run, seq: ++seq, stage_type: p.type, custom_text: p.custom,
        started_at: demoIso_(bk.day, bk.start), ended_at: demoIso_(bk.day, bk.end), work_sec: '', worker: stageWorker.name, comment: '' };
      out.stages.push(stage);
      if (bk.pause) {
        var resumer = handover ? workers[(idx + 1) % workers.length] : stageWorker;
        out.pauses.push({ pause_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, stage_id: sid,
          reason: pick(reasons), custom_reason: '', started_at: demoIso_(bk.day, bk.pause[0]), ended_at: demoIso_(bk.day, bk.pause[1]),
          duration_sec: '', worker: stageWorker.name, resumed_by: resumer.name });
        if (resumer !== stageWorker) {
          // Another worker resumed: the first stage ends at the pause, the same stage type goes on for the new one.
          stage.ended_at = demoIso_(bk.day, bk.pause[0]);
          stageWorker = resumer;
          out.stages.push({ stage_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, seq: ++seq, stage_type: p.type,
            custom_text: p.custom, started_at: demoIso_(bk.day, bk.pause[1]), ended_at: demoIso_(bk.day, bk.end), work_sec: '',
            worker: stageWorker.name, comment: '' });
        }
      }
    });
    var firstStart = out.stages.filter(function (x) { return x.run_id === run; })[0].started_at;
    var lastEnd = out.stages.filter(function (x) { return x.run_id === run; }).pop().ended_at;
    var fDay = sched.endDay;

    out.orders.push({ order_key: key, month: DEMO_MONTH, number: num, client: spec[0], item: spec[1], description: 'демо',
      manager: 'демо', accepted_date: dd(Math.max(1, startDay - 1)) + '.12.2026', deadline: dd(Math.min(31, fDay + 2)) + '.12.2026',
      state: 'done', journal_closed: false, started_at: firstStart, finished_at: lastEnd, current_stage_id: '',
      work_sec: 0, wait_sec: 0, stages_count: 0, worker: worker.name, current_worker_login: '', run_id: run });

    // Pieces: orders whose item names a count («таблички цін, 120 шт») get marks after their stages; all done at the end.
    var m = String(spec[1]).match(/(\d+)\s*шт/);
    var qty = m ? Number(m[1]) : 0;
    if (qty >= 2) {
      var runStages = out.stages.filter(function (x) { return x.run_id === run; });
      var marks = Math.min(runStages.length, qty, 3);
      var left = qty, made = 0;
      runStages.slice(runStages.length - marks).forEach(function (s, i) {
        var last = i === marks - 1;
        var d = last ? left : Math.max(1, Math.round(qty / marks) + between(-1, 1));
        if (d > left) d = left;
        var note = '';
        if (!corrected && !last && qty >= 15) {
          // Once: a wrong mark and its correction (−N with a note), as happens in real work.
          out.progress.push({ progress_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, delta: d + 5,
            total_after: made + d + 5, qty_total: qty, at: s.ended_at, worker: s.worker, note: '' });
          out.progress.push({ progress_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, delta: -5,
            total_after: made + d, qty_total: qty, at: s.ended_at, worker: s.worker, note: 'помилково порахував 5 зайвих' });
          corrected = true;
        } else {
          out.progress.push({ progress_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, delta: d,
            total_after: made + d, qty_total: qty, at: s.ended_at, worker: s.worker, note: note });
        }
        made += d; left -= d;
      });
    }
  });
  // «Інше» written by hand, with different spelling (case, spaces): the dashboard groups them and the
  // settings suggest the frequent ones as stages. With the 2 «Пакування» above: Монтаж ×7, Пакування ×5,
  // Фарбування торців ×4, свердління отворів ×2.
  var picks = out.stages.filter(function (s, i) { return s.stage_type !== OTHER && i % 5 === 3; });
  DEMO_OTHER_TEXTS.forEach(function (text, i) {
    var st = picks[i];
    if (!st) return;
    st.stage_type = OTHER;
    st.custom_text = text;
  });
  return out;
}

/**
 * Places the stages of one order from a start (day index, minute; null — computed so that the order ends near
 * the end of that day). A stage block (work + its pause) moves to the next working day if it would cross 18:00.
 * Returns { blocks: [{day, start, end, pause: [from, to] | null}], startDay, endDay } or null if it runs past the last day.
 */
function scheduleDemo_(plan, pauseAt, pauseMin, days, dayIdx, startMin, between, WORK_START, WORK_END) {
  var gaps = plan.map(function () { return between(2, 10); });
  if (startMin == null) {
    var total = plan.reduce(function (s, p, i) { return s + p.min + gaps[i]; }, 0) + pauseMin;
    startMin = Math.max(WORK_START, WORK_END - between(15, 120) - total);
  }
  var d = dayIdx, cur = startMin, blocks = [];
  for (var i = 0; i < plan.length; i++) {
    var len = plan[i].min + (i === pauseAt ? pauseMin : 0);
    if (cur + len > WORK_END) { d++; cur = WORK_START + between(0, 20); }
    if (d >= days.length || cur + len > WORK_END) return null;
    var b = { day: days[d], start: cur, end: cur + len, pause: null };
    if (i === pauseAt) {
      var before = Math.max(5, Math.floor(plan[i].min / 2));
      b.pause = [cur + before, cur + before + pauseMin];
    }
    blocks.push(b);
    cur = b.end + gaps[i];
  }
  return { blocks: blocks, startDay: days[dayIdx], endDay: blocks[blocks.length - 1].day };
}

/** Real active workers from Users (test users left out). */
function demoRealWorkers_() {
  return readTable_('Users').rows.filter(function (u) {
    return str_(u.role) === 'worker' && bool_(u.active) && normLogin_(u.login).indexOf(TEST_USER_PREFIX) !== 0;
  }).map(function (u) { return { login: normLogin_(u.login), name: str_(u.name) || normLogin_(u.login) }; });
}

var DEMO_WORKER_NAMES = ['Демо-працівник 1', 'Демо-працівник 2'];
/** Invented workers of the live demo: «in progress» goes only to them, one order each (text only, no sign-in). */
var DEMO_LIVE_WORKER_NAMES = DEMO_WORKER_NAMES.concat(['Демо-працівник 3', 'Демо-працівник 4', 'Демо-працівник 5']);

/**
 * Workers for the demo: the real ones; with fewer than two — plus «Демо-працівник 1/2», so that the demo
 * still shows work shared between people and a pause resumed by another worker.
 */
function demoWorkers_() {
  var w = demoRealWorkers_();
  // Their «login» exists only in demo rows: nobody can sign in with it.
  if (w.length < 2) DEMO_WORKER_NAMES.forEach(function (n, i) { w.push({ login: DEMO_PREFIX + (i + 1), name: n, demo: true }); });
  return w;
}

/**
 * «Live» demo orders around now: every state of partial readiness, built as the app would leave them.
 * In progress — one per person and only for the invented «Демо-працівник 1/2» (always, even with many real
 * workers); what does not fit is returned in skipped. Times: relative to now and the last working days.
 */
function buildDemoLiveRows_(workers, reasons, stageTypes, now) {
  function st(name) { return stageTypes.indexOf(name) >= 0 ? name : stageTypes[0]; }
  var out = { orders: [], stages: [], pauses: [], progress: [], skipped: [] };
  var nowMs = Date.parse(now);
  var today = kyivDay_(now);
  function workDayBack(n) { var d = today; while (n > 0) { d = addDays_(d, -1); if (weekday_(d) <= 5) n--; } return d; }
  function at(day, hh, mm) { return new Date(Date.parse(kyivDayStartIso_(day)) + (hh * 60 + mm) * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  // «Recent» moments count back from an anchor inside working hours: now, if it is a working day after 13:00;
  // otherwise 17:00 of the last working day (seeded in the morning or at the weekend — no work at night).
  var hour = Number(Utilities.formatDate(new Date(nowMs), TZ, 'HH'));
  var anchorMs = weekday_(today) <= 5 && hour >= 13 ? nowMs
    : Date.parse(at(weekday_(today) <= 5 && hour >= 17 ? today : workDayBack(1), 17, 0));
  if (anchorMs > nowMs) anchorMs = nowMs;
  function ago(min) { return new Date(anchorMs - min * 60000).toISOString().replace(/\.\d{3}Z$/, 'Z'); }
  function ddmmyyyy(day) { return day.slice(8, 10) + '.' + day.slice(5, 7) + '.' + day.slice(0, 4); }
  function reason(name) { return reasons.indexOf(name) >= 0 ? name : (reasons[0] || name); }
  var demoW = DEMO_LIVE_WORKER_NAMES.map(function (nm, i) { return { login: DEMO_PREFIX + (i + 1), name: nm, demo: true }; });
  var realW = workers.filter(function (w) { return !w.demo; });
  var W1 = demoW[0], W2 = demoW[1], R = realW[0] || W1;
  var n = DEMO_LIVE_FIRST;

  function order(spec) {
    var num = 'Д' + (n++), key = DEMO_MONTH + '/' + num, run = DEMO_PREFIX + num;
    var o = { order_key: key, month: DEMO_MONTH, number: num, client: spec.client, item: spec.item, description: 'демо', manager: 'демо',
      accepted_date: ddmmyyyy(workDayBack(3)), deadline: spec.deadline || ddmmyyyy(addDays_(today, 3)), state: spec.state, journal_closed: false,
      started_at: '', finished_at: '', current_stage_id: '', work_sec: 0, wait_sec: 0, stages_count: 0, worker: spec.by.name,
      current_worker_login: spec.state === 'done' ? '' : spec.who.login, run_id: run };
    var seq = 0, openId = '';
    (spec.stages || []).forEach(function (s) {
      var id = DEMO_PREFIX + Utilities.getUuid();
      out.stages.push({ stage_id: id, order_key: key, run_id: run, seq: ++seq, stage_type: st(s[0]), custom_text: '', started_at: s[1], ended_at: s[2] || '',
        work_sec: '', worker: (s[3] || spec.by).name, comment: '' });
      if (!s[2]) openId = id;
      s.id = id;
    });
    (spec.pauses || []).forEach(function (p) {
      var st = spec.stages[p[3] || 0];
      out.pauses.push({ pause_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, stage_id: st.id, reason: reason(p[0]), custom_reason: '',
        started_at: p[1], ended_at: p[2] || '', duration_sec: '', worker: (p[4] || spec.by).name, resumed_by: p[2] ? (p[5] || p[4] || spec.by).name : '' });
    });
    var done = 0;
    (spec.marks || []).forEach(function (m) {
      done += m[0];
      out.progress.push({ progress_id: DEMO_PREFIX + Utilities.getUuid(), order_key: key, run_id: run, delta: m[0], total_after: done, qty_total: m[1],
        at: m[2], worker: (m[3] || spec.by).name, note: m[4] || '' });
    });
    o.started_at = spec.stages[0][1];
    if (spec.state === 'done') o.finished_at = spec.stages[spec.stages.length - 1][2];
    o.current_stage_id = openId;
    out.orders.push(o);
    return o;
  }

  // --- In progress: one per free person ---
  // In progress only for the invented workers: a demo order «in progress» for a real person would block
  // their real «Почати» (one active order per person) or break that rule in the data.
  var free = demoW.slice();
  var active = [
    { num: 926, what: '№3/№11 частково 35/120, прострочене', make: function (w) {
      order({ client: 'АТБ (демо)', item: 'цінники, 120 шт', state: 'in_progress', by: w, who: w, deadline: ddmmyyyy(workDayBack(2)),
        stages: [['Поклейка плівки', ago(185), ago(70)], ['Ручна обрізка', ago(70), '']],
        marks: [[10, 120, ago(160)], [15, 120, ago(95)], [10, 120, ago(20)]] });
    } },
    { num: 927, what: '№5 усе готово 25/25, ще не завершене', make: function (w) {
      order({ client: 'Нова пошта (демо)', item: 'таблички, 25 шт', state: 'in_progress', by: w, who: w,
        stages: [['Поклейка плівки', ago(150), ago(60)], ['Ручна обрізка', ago(60), '']],
        marks: [[10, 25, ago(80)], [15, 25, ago(8)]] });
    } },
    { num: 928, what: '№4 майже готово 38/40', make: function (w) {
      order({ client: 'Сільпо (демо)', item: 'наклейки, 40 шт', state: 'in_progress', by: w, who: w,
        stages: [['Поклейка плівки', ago(130), '']],
        marks: [[20, 40, ago(90)], [18, 40, ago(25)]] });
    } },
    { num: 938, what: '№1 в роботі без кількості', make: function (w) {
      order({ client: 'Кав\'ярня «Зерно» (демо)', item: 'вивіска', state: 'in_progress', by: w, who: w,
        stages: [['Нарізання конструкції', ago(75), '']] });
    } },
    { num: 939, what: '№2 в роботі 0/Y', make: function (w) {
      order({ client: 'ТОВ «Будмайстер» (демо)', item: 'таблички, 60 шт', state: 'in_progress', by: w, who: w,
        stages: [['Поклейка плівки', ago(40), '']],
        marks: [[0, 60, ago(35), null, 'кількість задано, ще нічого не готово']] });
    } }
  ];
  active.forEach(function (a, i) {
    n = a.num;
    if (free[i]) a.make(free[i]);
    else out.skipped.push(a.what + ' — «в роботі» в однієї людини лише одне замовлення, а вигаданих працівників ' + free.length);
  });
  n = DEMO_LIVE_FIRST + 3; // the paused and finished ones: Д929…Д937

  // --- Paused (a person may have any number of paused orders) ---
  order({ client: 'Аптека «Здоров\'я» (демо)', item: 'стенди, 50 шт', state: 'paused', by: W1, who: W1,              // №6
    stages: [['Поклейка плівки', ago(240), '']],
    pauses: [['Сохне клей', ago(95), '']],
    marks: [[12, 50, ago(200)], [8, 50, ago(110)]] });
  order({ client: 'Школа № 12 (демо)', item: 'інформаційний стенд', state: 'paused', by: W2, who: W2,             // №7
    stages: [['Нарізання конструкції', ago(210), '']],
    pauses: [['Чекаємо матеріал', ago(140), '']] });
  var p8 = { client: 'Кафе «Ранок» (демо)', item: 'меню-борди, 30 шт', state: 'paused', by: W1, who: W1,         // №8
    stages: [['Поклейка плівки', ago(230), '']],
    pauses: [['Сохне плівка', ago(120), '']],
    marks: [[4, 30, ago(150)], [6, 30, ago(45), W2, 'доробив, поки сохне']] };
  order(p8);
  order({ client: 'Готель «Дністер» (демо)', item: 'таблички на двері, 30 шт', state: 'paused', by: R, who: R,     // №12 (+ 0/Y)
    stages: [['Нарізання конструкції', at(workDayBack(1), 10, 0), at(workDayBack(1), 15, 30)], ['Поклейка плівки', at(workDayBack(1), 15, 30), '']],
    pauses: [['Сохне плівка', at(workDayBack(1), 11, 10), at(workDayBack(1), 12, 0), 0],
      ['Чекаємо замовника', at(workDayBack(1), 13, 0), at(workDayBack(1), 14, 20), 0],
      ['Чекаємо матеріал', at(workDayBack(1), 16, 40), '', 1]],
    marks: [[0, 30, at(workDayBack(1), 10, 5)]] });

  // --- Finished in the last days (the day and week charts get data) ---
  var d1 = workDayBack(1), d2 = workDayBack(2);
  order({ client: 'Укрпошта (демо)', item: 'стенди, 40 шт', state: 'done', by: W1, who: W1,                       // №9 resumed by another
    stages: [['Поклейка плівки', at(d1, 9, 10), at(d1, 10, 30)], ['Поклейка плівки', at(d1, 11, 15), at(d1, 13, 0), W2], ['Ручна обрізка', at(d1, 13, 0), at(d1, 14, 10), W2]],
    pauses: [['Сохне плівка', at(d1, 10, 30), at(d1, 11, 15), 0, W1, W2]],
    marks: [[10, 40, at(d1, 10, 25)], [20, 40, at(d1, 12, 50), W2], [10, 40, at(d1, 14, 5), W2]] });
  order({ client: 'Епіцентр (демо)', item: 'наклейки, 40 шт', state: 'done', by: R, who: R,                     // №10 −N with a note
    stages: [['Поклейка плівки', at(d2, 9, 30), at(d2, 12, 0)], ['Ручна обрізка', at(d2, 12, 0), at(d2, 13, 30)]],
    marks: [[20, 40, at(d2, 11, 0)], [15, 40, at(d2, 11, 55)], [-5, 40, at(d2, 12, 10), null, 'перерахували: 5 з браком'], [10, 40, at(d2, 13, 25)]] });
  order({ client: 'Фармак (демо)', item: 'ролапи, 50 шт', state: 'done', by: W2, who: W2,                         // №10 total changed
    stages: [['Поклейка плівки', at(d1, 14, 0), at(d1, 16, 30)], ['Ручна обрізка', at(d1, 16, 30), at(d1, 17, 40)]],
    marks: [[20, 50, at(d1, 15, 0)], [0, 60, at(d1, 15, 30), null, 'замовник додав 10 шт'], [40, 60, at(d1, 17, 35)]] });
  order({ client: 'Ощадбанк (демо)', item: 'таблички, 40 шт', state: 'done', by: R, who: R,                      // №13 full history, today
    stages: [['Нарізання конструкції', ago(300), ago(250)], ['Поклейка плівки', ago(250), ago(170)], ['Ручна обрізка', ago(170), ago(120)]],
    marks: [[5, 40, ago(255)], [10, 40, ago(210)], [10, 40, ago(175)], [15, 40, ago(125)]] });
  order({ client: 'Лікарня № 3 (демо)', item: 'табличка на фасад', state: 'done', by: W2, who: W2,                // №14 no pieces, today
    stages: [['Поклейка плівки', ago(220), ago(150)], ['Ручна обрізка', ago(150), ago(105)]] });
  return out;
}

/** Menu «Постобробка → Додати демо-дані». */
function seedDemoData() {
  var res = withLock_(function () {
    var workers = demoWorkers_();

    var keys = demoKeys_();
    // Д901…Д925 must be free: no real rows with these keys, not in the journal.
    var clash = readTable_('Orders').rows.filter(function (o) { return keys.indexOf(o.order_key) >= 0 && !isDemoRow_('Orders', o); });
    if (clash.length) throw new Error('У Orders уже є справжні замовлення ' + clash.map(function (o) { return o.number; }).join(', ') + ' — демо не додано.');
    try {
      var j = getJournal_(false);
      var inJournal = keys.filter(function (k) { return j.orders[k]; });
      if (inJournal.length) throw { demoClash: inJournal };
    } catch (e) {
      if (e && e.demoClash) throw new Error('У журналі вже є ' + e.demoClash.join(', ') + ' — демо не додано.');
      Logger.log('seedDemoData: журнал не прочитано (' + (e.message || e) + '), перевірено лише Orders.');
    }

    var before = snapshotNonDemo_();
    var removed = {};
    DEMO_SHEETS.forEach(function (name) { removed[name] = deleteDemoRows_(name); });

    var stageTypes = readTable_('StageTypes').rows.filter(function (r) { return bool_(r.active) && str_(r.name) !== OTHER; }).map(function (r) { return str_(r.name); });
    var reasons = readTable_('PauseReasons').rows.map(function (r) { return str_(r.name); });
    var demoReasons = DEMO_PAUSES.filter(function (r) { return reasons.indexOf(r) >= 0; });
    if (!demoReasons.length) demoReasons = reasons.filter(function (r) { return r !== OTHER; }).slice(0, 4);
    var rows = buildDemoRows_(workers, stageTypes.length ? stageTypes : DEFAULT_STAGE_TYPES, demoReasons.length ? demoReasons : DEFAULT_PAUSE_REASONS);
    var live = buildDemoLiveRows_(workers, reasons, stageTypes.length ? stageTypes : DEFAULT_STAGE_TYPES, nowIso_());
    ['orders', 'stages', 'pauses', 'progress'].forEach(function (k) { rows[k] = rows[k].concat(live[k]); });

    var db = db_();
    rows.orders.forEach(function (o) { appendRow_(db.t('Orders'), o); });
    rows.stages.forEach(function (s) { appendRow_(db.t('Stages'), s); });
    rows.pauses.forEach(function (p) { appendRow_(db.t('Pauses'), p); });
    rows.progress.forEach(function (p) { appendRow_(db.t('Progress'), p); });
    rows.orders.forEach(function (o) { recalc_(db, o.order_key); }); // the same totals code as for real orders
    db.commit();
    SpreadsheetApp.flush();
    assertNonDemoUntouched_(before, 'seedDemoData');
    return { removed: removed, Orders: rows.orders.length, Stages: rows.stages.length, Pauses: rows.pauses.length, Progress: rows.progress.length,
      workers: workers.map(function (w) { return w.name; }), skipped: live.skipped, live: live.orders.length,
      liveStates: ['in_progress', 'paused', 'done'].map(function (st) { return live.orders.filter(function (o) { return o.state === st; }).length; }) };
  });
  var text = 'Orders: ' + res.Orders + ', Stages: ' + res.Stages + ', Pauses: ' + res.Pauses + ', Progress: ' + res.Progress +
    (res.removed.Orders ? ' (старі демо прибрано: ' + res.removed.Orders + ' замовлень)' : '') +
    '. Працівники: ' + res.workers.join(', ') + '.';
  Logger.log('seedDemoData: додано — ' + text);
  demoAlert_('Демо-дані додано', 'Додано ' + DEMO_COUNT + ' завершених замовлень 2026-12/Д' + DEMO_FIRST + '…Д' + (DEMO_FIRST + DEMO_COUNT - 1) +
    ' за 1–16 грудня і ' + res.live + ' «живих» Д' + DEMO_LIVE_FIRST + '…Д' + (DEMO_LIVE_FIRST + DEMO_LIVE_COUNT - 1) +
    ': в роботі — ' + res.liveStates[0] + ' (по одному в Демо-працівників 1–5: без кількості, 0/Y, 35/120 прострочене, 38/40, 25/25), ' +
    'на паузі — ' + res.liveStates[1] + ', завершені за останні дні — ' + res.liveStates[2] + '.\n' + text +
    (res.skipped.length ? '\n\nНе додано (правило «одне активне замовлення на людину»): ' + res.skipped.join('; ') + '.' : '') +
    '\n\nУ застосунку працівника демо не видно. На дашборді буде жовта стрічка «Показано демо-дані». Видалити: Постобробка → Видалити демо-дані.');
  return res;
}
