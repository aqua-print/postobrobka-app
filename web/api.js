// api.js — запити до Apps Script (копія в обох репозиторіях).
// POST з Content-Type text/plain, щоб браузер не робив CORS preflight.
(function () {
  'use strict';

  var TOKEN_KEY = 'postobrobka_token';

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

  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } }
  function setToken(t) { try { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* приватний режим */ } }

  /**
   * call('getBoard', {...}) → Promise<data>. Помилки — ApiError з code:
   * коди сервера (auth, busy, bad_state, …) або 'network' (немає зв'язку / таймаут).
   */
  function call(action, params) {
    var body = Object.assign({}, params || {}, { action: action });
    var token = getToken();
    if (token && action !== 'login') body.token = token;
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);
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
      if (json.ok) return json.data;
      var extra = {};
      Object.keys(json).forEach(function (k) { if (['ok', 'error', 'message'].indexOf(k) < 0) extra[k] = json[k]; });
      if (json.error === 'auth') setToken('');
      throw new ApiError(json.error || 'server', json.message || 'Помилка сервера', extra);
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  window.Api = { call: call, uuid: uuid, getToken: getToken, setToken: setToken, ApiError: ApiError };
})();
