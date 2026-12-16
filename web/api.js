// api.js — запити до Apps Script, заміри швидкості, пам'ять останньої відповіді (однаковий в обох репозиторіях).
// Ключі localStorage — з префіксом window.STORAGE_PREFIX (config.js): обидва сайти на одному домені,
// а вхід у застосунок і в дашборд — окремі.
// POST з Content-Type text/plain, щоб браузер не робив CORS preflight.
// Підключається в <head>: запит головного екрана стартує ще до завантаження шрифтів і app.js.
(function () {
  'use strict';

  var PREFIX = window.STORAGE_PREFIX || 'postobrobka';
  var TOKEN_KEY = PREFIX + '_token';
  var BOARD_KEY = PREFIX + '_board';
  var PERF_KEY = PREFIX + '_perf';
  var BOARD_MAX_AGE = 7 * 24 * 3600 * 1000;
  var APP_VERSION = 'v3'; // потрапляє в заміри: звіт розділяє версії сайту

  function ApiError(code, message, extra) {
    this.name = 'ApiError';
    this.code = code;
    this.message = message;
    this.extra = extra || {};
  }
  ApiError.prototype = Object.create(Error.prototype);

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { /* приватний режим */ } }

  function getToken() { return lsGet(TOKEN_KEY) || ''; }
  function setToken(t) { if (t) { lsSet(TOKEN_KEY, t); locked = false; } else lsDel(TOKEN_KEY); }

  // ---------- Заміри ----------
  // perfMark(вид, мс) → буфер (до 40). Відправка пачкою: при згортанні/закритті вкладки і раз на 4 хв,
  // окремим запитом perf.log повз call(), щоб відправка не міряла сама себе.
  var marks = [];
  (function restore() {
    // Заміри, що не встигли піти минулого разу (напр. вкладку закрили без мережі).
    try { var old = JSON.parse(lsGet(PERF_KEY) || '[]'); if (Array.isArray(old)) marks = old.slice(-40); } catch (e) { /* ок */ }
    lsDel(PERF_KEY);
  })();

  function perfMark(kind, ms) {
    if (!(ms >= 0) || !isFinite(ms)) return;
    marks.push({ k: kind, ms: Math.round(ms), t: Date.now(), note: APP_VERSION });
    if (marks.length > 40) marks.splice(0, marks.length - 40);
  }

  function flushPerf(onExit) {
    var token = getToken();
    if (!marks.length || !token || !window.API_URL) return;
    var batch = marks.splice(0, 40);
    var body = JSON.stringify({ action: 'perf.log', token: token, marks: batch });
    if (onExit) {
      // Вкладка закривається: sendBeacon доставить і після закриття. Не вдалося — збережемо до наступного відкриття.
      var sent = false;
      try { sent = navigator.sendBeacon && navigator.sendBeacon(window.API_URL, new Blob([body], { type: 'text/plain;charset=utf-8' })); } catch (e) { sent = false; }
      if (!sent) lsSet(PERF_KEY, JSON.stringify(batch));
      return;
    }
    fetch(window.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body, redirect: 'follow' })
      .catch(function () { marks = batch.concat(marks).slice(-40); });
  }

  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushPerf(true); });
  window.addEventListener('pagehide', function () { flushPerf(true); });
  setInterval(function () { flushPerf(false); }, 4 * 60 * 1000);

  // ---------- Запити ----------
  /**
   * call('getBoard', {...}) → Promise<data>. Помилки — ApiError з code:
   * коди сервера (auth, busy, bad_state, …) або 'network' (немає зв'язку / таймаут).
   * Кожен виклик записує заміри api:<дія> (браузер) і srv:<дія> (час на сервері).
   */
  function call(action, params) {
    var body = Object.assign({}, params || {}, { action: action, client: APP_VERSION });
    var token = getToken();
    if (token && action !== 'login') body.token = token;
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
    var t0 = performance.now();
    var label = action === 'getBoard' && body.refresh ? 'getBoard_refresh' : action;
    return fetch(window.API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      return res.text();
    }, function () {
      throw new ApiError('network', 'Немає зв\'язку, дію не збережено');
    }).then(function (text) {
      clearTimeout(timer);
      var json;
      try { json = JSON.parse(text); } catch (e) { throw new ApiError('network', 'Сервер відповів незрозуміло. Спробуйте ще раз.'); }
      perfMark('api:' + label, performance.now() - t0);
      if (typeof json.srv_ms === 'number') perfMark('srv:' + label, json.srv_ms);
      if (json.ok) return json.data;
      var extra = {};
      Object.keys(json).forEach(function (k) { if (['ok', 'error', 'message', 'srv_ms'].indexOf(k) < 0) extra[k] = json[k]; });
      if (json.error === 'auth' && body.token === getToken()) { setToken(''); clearBoard(); }
      throw new ApiError(json.error || 'server', json.message || 'Помилка сервера', extra);
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  // ---------- Пам'ять останнього board ----------
  // Зберігається під відбитком токена, не старше 7 днів. При виході спершу «замок», потім витирання,
  // щоб запізніла відповідь не записала пам'ять після виходу.
  var locked = false;

  function tokenTag(t) {
    var h = 2166136261;
    for (var i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + '.' + t.length;
  }

  function saveBoard(board, receivedAt) {
    var token = getToken();
    if (locked || !token || !board) return;
    lsSet(BOARD_KEY, JSON.stringify({ tag: tokenTag(token), savedAt: Date.now(), receivedAt: receivedAt, board: board }));
  }

  function loadBoard() {
    var token = getToken();
    if (!token) return null;
    try {
      var c = JSON.parse(lsGet(BOARD_KEY) || 'null');
      if (!c || c.tag !== tokenTag(token) || !c.board || !(Date.now() - c.savedAt < BOARD_MAX_AGE)) return null;
      return c;
    } catch (e) { return null; }
  }

  function clearBoard() { lsDel(BOARD_KEY); }

  /** Вихід: замок на запис → витирання. */
  function lockAndClear() {
    locked = true;
    clearBoard();
    setToken('');
    locked = true; // setToken('') не знімає замок; знімає лише новий вхід
  }

  // ---------- Старт із <head> ----------
  /** Якщо є токен — одразу шле перший запит (типово getBoard). Повертає обіцянку або null. */
  function boot(action, params) {
    if (!window.API_URL || !getToken()) return null;
    var p = call(action || 'getBoard', params || {});
    p.catch(function () { /* обробить app.js */ });
    return p;
  }

  window.Api = {
    call: call, uuid: uuid, getToken: getToken, setToken: setToken, ApiError: ApiError,
    perfMark: perfMark, flushPerf: flushPerf,
    saveBoard: saveBoard, loadBoard: loadBoard, clearBoard: clearBoard, lockAndClear: lockAndClear,
    boot: boot, version: APP_VERSION
  };
})();
