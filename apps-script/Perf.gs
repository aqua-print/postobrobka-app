/**
 * Perf.gs — заміри швидкості з браузера.
 *
 * Сайт збирає заміри (perfMark) і раз на кілька хвилин / при закритті вкладки шле їх пачкою
 * дією perf.log. Тут вони дописуються в аркуш Perf (останні ~2000 рядків), а perfReport()
 * (меню «Постобробка → Звіт швидкості») рахує медіану, p90 і максимум по кожному виду.
 */

var PERF_KEEP_ROWS = 2000;
var PERF_MAX_MS = 60000; // довші — згорнута вкладка тощо, у звіт не йдуть

function apiPerfLog_(req, session) {
  var marks = Array.isArray(req.marks) ? req.marks.slice(0, 40) : [];
  var now = Date.now();
  var rows = [];
  marks.forEach(function (m) {
    var kind = str_(m && m.k).slice(0, 60);
    var ms = Math.round(Number(m && m.ms));
    if (!kind || isNaN(ms) || ms < 0 || ms > 600000) return;
    var t = Number(m.t);
    var ts = new Date(t > 0 && Math.abs(t - now) < 7 * 86400000 ? t : now).toISOString().replace(/\.\d{3}Z$/, 'Z');
    rows.push([asText_(ts), session.login, kind, ms, str_(m.note).slice(0, 200)]);
  });
  if (!rows.length) return { saved: 0 };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { saved: 0 }; // заміри не варті очікування
  try {
    var sh = sheet_('Perf');
    var last = sh.getLastRow();
    var need = last + rows.length;
    if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), Math.max(500, need - sh.getMaxRows()));
    sh.getRange(last + 1, 1, rows.length, 5).setValues(rows);
    var extra = need - 1 - PERF_KEEP_ROWS;
    if (extra > 200) sh.deleteRows(2, extra); // обрізаємо пачкою, не щоразу
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  return { saved: rows.length };
}

function quantile_(sorted, q) {
  if (!sorted.length) return 0;
  var i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}

/** Звіт: по кожному виду заміру (і версії сайту) — кількість, медіана, p90, максимум. Пише в аркуш PerfReport. */
function perfReport() {
  var t = readTable_('Perf');
  var groups = {};
  t.rows.forEach(function (r) {
    var ms = Number(r.ms);
    if (isNaN(ms) || ms > PERF_MAX_MS) return;
    var k = str_(r.kind) + (r.note ? '  [' + str_(r.note) + ']' : '');
    (groups[k] = groups[k] || []).push(ms);
  });
  var out = [['вид заміру [версія]', 'кількість', 'медіана, мс', 'p90, мс', 'макс, мс']];
  Object.keys(groups).sort().forEach(function (k) {
    var a = groups[k].sort(function (x, y) { return x - y; });
    out.push([k, a.length, quantile_(a, 0.5), quantile_(a, 0.9), a[a.length - 1]]);
  });
  var ss = ss_();
  var sh = ss.getSheetByName('PerfReport') || ss.insertSheet('PerfReport');
  sh.clearContents();
  sh.getRange(1, 1, out.length, 5).setValues(out);
  sh.getRange(1, 1, 1, 5).setFontWeight('bold');
  sh.setFrozenRows(1);
  var text = out.slice(1).map(function (r) { return r[0] + ': медіана ' + r[2] + ', p90 ' + r[3] + ', макс ' + r[4] + ' (n=' + r[1] + ')'; }).join('\n');
  Logger.log(text || 'Замірів ще немає');
  try { SpreadsheetApp.getUi().alert('Звіт швидкості (також в аркуші PerfReport)', text || 'Замірів ще немає', SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* запуск з редактора */ }
  return out;
}
