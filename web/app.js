// app.js — застосунок працівника: вхід, головний екран, вікна, таймери.
(function () {
  'use strict';

  var THEME_KEY = 'postobrobka_theme';
  var USER_KEY = 'postobrobka_user';
  var POLL_MS = 30000;          // auto refresh while the tab is visible (the server may set another: board.pollSec)
  var BG_RETRIES = 3, BG_RETRY_MS = 3000; // background refresh: quiet retries (e.g. network not up yet after unlock)
  var LOAD_STUCK_MS = 45000;    // a load that never settled must not block refreshes forever

  var S = {
    board: null,
    receivedAt: 0,       // Date.now() у момент, до якого приведені лічильники board
    serverOffset: 0,     // serverTime − час браузера, мс
    user: null,
    loading: false,
    pending: false,      // дія відправлена, відповіді ще немає: інші дії заблоковані
    epoch: 0,            // +1 на кожну дію і вихід: запізнілі відповіді getBoard відкидаються
    sig: '',             // підпис board без лічильників часу (див. boardSig)
    doneOpen: false,
    sheet: null
  };

  var $ = function (id) { return document.getElementById(id); };

  // ---------- Формати ----------
  function pad(n) { return String(n).padStart(2, '0'); }
  function clock(sec) {
    sec = Math.max(0, Math.floor(sec));
    return pad(Math.floor(sec / 3600)) + ':' + pad(Math.floor(sec % 3600 / 60)) + ':' + pad(sec % 60);
  }
  function dur(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60);
    return h ? h + ' год ' + pad(m) + ' хв' : m + ' хв';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var TZ = (function () { try { new Intl.DateTimeFormat('uk', { timeZone: 'Europe/Kyiv' }); return 'Europe/Kyiv'; } catch (e) { return 'Europe/Kiev'; } })();
  function kyivParts(date) {
    var p = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
    return p;
  }
  function todayIso() { var p = kyivParts(new Date(Date.now() + S.serverOffset)); return p.year + '-' + p.month + '-' + p.day; }
  function hhmm(iso) { var p = kyivParts(new Date(iso)); return p.hour + ':' + p.minute; }
  function ddmm(iso) { return iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) : ''; }
  var MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
  function monthGen(m) { var i = Number(String(m).slice(5, 7)) - 1; return MONTHS_GEN[i] || m; }

  function elapsed() { return S.receivedAt ? Math.floor((Date.now() - S.receivedAt) / 1000) : 0; }

  // ---------- Тема ----------
  function effectiveTheme() {
    var t = document.documentElement.getAttribute('data-theme');
    if (t) return t;
    return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function paintThemeIcon() {
    var dark = effectiveTheme() === 'dark';
    $('theme-icon').innerHTML = dark
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
    $('btn-theme').setAttribute('aria-label', dark ? 'Світла тема' : 'Темна тема');
  }
  function toggleTheme() {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* ок */ }
    paintThemeIcon();
  }

  // ---------- Вхід ----------
  function showLogin(message) {
    closeSheet(true);
    $('app-view').hidden = true;
    $('pass-view').hidden = true;
    $('login-view').hidden = false;
    var e = $('login-error');
    if (message) { e.innerHTML = message; e.hidden = false; } else e.hidden = true;
    setTimeout(function () { $('login-login').focus(); }, 0);
  }

  // ---------- Temporary password: the person sets their own before anything else ----------
  function showPass() {
    closeSheet(true);
    $('app-view').hidden = true;
    $('login-view').hidden = true;
    $('pass-view').hidden = false;
    $('pass-error').hidden = true;
    $('pass-user').value = (S.user && S.user.login) || '';
    setTimeout(function () { $('pass-new').focus(); }, 0);
  }
  function onPassSubmit(ev) {
    ev.preventDefault();
    var a = $('pass-new').value, b = $('pass-again').value, err = $('pass-error'), btn = $('pass-submit');
    function show(t) { err.textContent = t; err.hidden = false; }
    if (a.length < 8) return show('Щонайменше 8 символів.');
    if (a !== b) return show('Паролі не збігаються.');
    err.hidden = true;
    setLoading(btn, true);
    Api.call('changePassword', { password: a }).then(function () {
      $('pass-new').value = ''; $('pass-again').value = '';
      showApp();
      loadBoard(false);
    }, function (e) {
      if (e.code === 'auth') { handleError(e); return; }
      show(e.code === 'network' ? 'Немає зв\'язку. Спробуйте ще раз.' : e.message);
    }).then(function () { setLoading(btn, false); });
  }

  function showApp() {
    $('login-view').hidden = true;
    $('pass-view').hidden = true;
    $('app-view').hidden = false;
    var u = S.user || {};
    $('btn-dashboard').hidden = u.role !== 'admin';
    $('btn-dashboard').href = window.DASHBOARD_URL || '#';
    paintSub();
  }

  function saveUser(u) {
    S.user = u;
    try { localStorage.setItem(USER_KEY, JSON.stringify(u)); } catch (e) { /* ок */ }
  }

  function onLoginSubmit(ev) {
    ev.preventDefault();
    var login = $('login-login').value.trim(), password = $('login-password').value;
    var err = $('login-error'), btn = $('login-submit');
    if (!login || !password) { err.textContent = 'Введіть логін і пароль'; err.hidden = false; return; }
    err.hidden = true;
    setLoading(btn, true);
    var t0 = performance.now();
    var epoch = ++S.epoch;
    Api.call('login', { login: login, password: password }).then(function (d) {
      if (d.role === 'manager') {
        Api.setToken(d.token);
        Api.call('logout').catch(function () {});
        Api.setToken('');
        var url = window.DASHBOARD_URL;
        err.innerHTML = 'Цей застосунок — для працівників цеху. ' + (url ? '<a href="' + esc(url) + '">Відкрити дашборд</a>' : '');
        err.hidden = false;
        return;
      }
      Api.setToken(d.token);
      saveUser({ name: d.name, role: d.role, login: login });
      $('login-password').value = '';
      if (d.must_change) { showPass(); return; }
      showApp();
      // Один виклик: вхід одразу повертає головний екран. Якщо ні — довантажуємо окремо.
      if (d.board && epoch === S.epoch) { setBoard(d.board); Api.perfMark('open:login', performance.now() - t0); }
      else loadBoard(false);
    }).catch(function (e) {
      err.textContent = e.code === 'network' ? 'Немає зв\'язку. Перевірте інтернет і спробуйте ще раз.' : e.message;
      err.hidden = false;
    }).then(function () { setLoading(btn, false); });
  }

  function logout() {
    toggleMenu(false);
    Api.call('logout').catch(function () {});
    S.epoch++;                 // запізнілі відповіді вже не малюються
    Api.lockAndClear();        // спершу замок на запис пам'яті, потім витирання
    try { localStorage.removeItem(USER_KEY); } catch (e) { /* ок */ }
    S.board = null;
    S.sig = '';
    S.pending = false;
    showLogin();
  }

  // ---------- Банери ----------
  var retryFn = null;
  function showNetError(retry) {
    retryFn = retry || null;
    $('net-retry').hidden = !retry;
    $('net-banner').hidden = false;
  }
  function hideNetError() { $('net-banner').hidden = true; retryFn = null; }
  function showMsg(text, kind) {
    var b = $('msg-banner');
    b.className = 'banner' + (kind ? ' banner--' + kind : '');
    $('msg-banner-text').textContent = text;
    b.hidden = false;
  }
  function hideMsg() { $('msg-banner').hidden = true; }

  function setLoading(btn, on) {
    if (!btn) return;
    btn.disabled = on;
    btn.classList.toggle('is-loading', on);
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
  }

  // ---------- Дані ----------
  /**
   * Підпис board без того, що змінюється саме (serverTime, лічильники секунд):
   * якщо свіжий board має той самий підпис — екран не перемальовується.
   */
  function boardSig(b) {
    return JSON.stringify(b, function (k, v) {
      if (k === 'serverTime' || k === 'work_sec' || k === 'wait_sec') return undefined;
      return v;
    });
  }

  /**
   * Новий board. receivedAt — момент, до якого приведені лічильники (для збереженого — тодішній).
   * opts.keepAvailable — відповідь дії без списку доступних (available = null): лишаємо свій.
   */
  function setBoard(b, cached) {
    if (b.available == null) {
      // Відповідь дії без списку доступних (сервер не відкривав журнал): лишаємо свій, без того, що вже почато.
      var keys = {};
      if (b.active) keys[b.active.order_key] = true;
      (b.paused || []).forEach(function (o) { keys[o.order_key] = true; });
      b.available = (S.board && S.board.available || []).filter(function (o) { return !keys[o.order_key]; });
      if (S.board && !b.journalError) b.journalError = S.board.journalError;
    }
    var sig = boardSig(b);
    if (!cached) {
      S.stale = false;
      S.serverOffset = Date.parse(b.serverTime) - Date.now();
      Api.saveBoard(b, Date.now());
    }
    if (b.user) { saveUser({ name: b.user.name, role: b.user.role }); $('btn-dashboard').hidden = b.user.role !== 'admin'; }
    if (!cached && S.board && sig === S.sig) {
      // Змінився лише час: лічильники на екрані вже правильні, нічого не перемальовуємо.
      S.board.serverTime = b.serverTime;
      paintSub();
      return;
    }
    S.board = b;
    S.receivedAt = cached ? cached.receivedAt : Date.now();
    S.sig = sig;
    render();
  }

  /**
   * Refresh of the screen (not a user action). A network failure is retried quietly
   * (BG_RETRIES times, BG_RETRY_MS apart: right after unlocking a phone the network is often not up yet);
   * if it still fails — only a quiet note «дані можуть бути застарілі», never «дію не збережено».
   */
  function loadBoard(refresh, btn, promise) {
    if (S.pending) return Promise.resolve();
    // Skip only if a load for the current screen is already on its way. A load started before an action
    // (other epoch) will be dropped on arrival, so it must not block the refresh after a refused action.
    if (S.loading && S.loadingEpoch === S.epoch && Date.now() - S.loadingSince < LOAD_STUCK_MS) return Promise.resolve();
    S.loading = true;
    S.loadingSince = Date.now();
    S.loadingEpoch = S.epoch;
    var mine = S.loadSeq = (S.loadSeq || 0) + 1;
    setLoading(btn, true);
    $('btn-refresh').classList.add('is-loading');
    var epoch = S.epoch, attempt = 0;
    function once() {
      var p = promise || Api.call('getBoard', refresh ? { refresh: true } : {});
      promise = null; // a retry asks the server again
      return p.catch(function (e) {
        if (e.code !== 'network' || ++attempt >= BG_RETRIES || epoch !== S.epoch) throw e;
        return new Promise(function (r) { setTimeout(r, BG_RETRY_MS); }).then(function () {
          if (epoch !== S.epoch) throw e;
          return once();
        });
      });
    }
    return once().then(function (b) {
      if (epoch !== S.epoch) return; // за цей час була дія або вихід — ця відповідь застаріла
      S.stale = false;
      setBoard(b);
    }).catch(function (e) {
      if (epoch !== S.epoch) return;
      if (e.code === 'network') { S.stale = true; paintSub(); return; }
      handleError(e, {});
    }).then(function () {
      setLoading(btn, false);
      if (mine !== S.loadSeq) return; // a newer load is still on its way
      S.loading = false;
      $('btn-refresh').classList.remove('is-loading');
      $('board').setAttribute('aria-busy', 'false');
    });
  }

  /** Спільна обробка помилок. opts: {retry} */
  function handleError(e, opts) {
    opts = opts || {};
    if (e.code === 'must_change') { showPass(); return; }
    if (e.code === 'auth') { S.epoch++; Api.lockAndClear(); S.board = null; S.sig = ''; showLogin(e.message && e.message.indexOf('вимкнено') >= 0 ? esc(e.message) : 'Сесія закінчилась. Увійдіть знову.'); return; }
    if (e.code === 'forbidden') { logout(); showLogin('Цей вхід не має доступу до застосунку працівника.'); return; }
    if (e.code === 'network') { showNetError(opts.retry); return; }
    showMsg(e.message, 'danger');
    loadBoard(false);
  }

  /**
   * Миттєва реакція: екран змінюється одразу (передбачення predict), запити йдуть у фоні.
   * Кроки [{action, params}] виконуються по черзі; після кожного успішного — board із відповіді
   * (окремого getBoard після дії немає). Помилка → відкат до стану до натискання і повідомлення;
   * «Повторити» продовжує з того самого кроку з тими самими client_action_id і client_time.
   * Поки запит іде, інші дії заблоковані (S.pending).
   */
  function runSteps(steps, opts) {
    opts = opts || {};
    if (S.pending) return;
    var t0 = performance.now();
    var before = { board: S.board, receivedAt: S.receivedAt, sig: S.sig };
    var when = new Date(Date.now() + S.serverOffset).toISOString().replace(/\.\d{3}Z$/, 'Z');
    steps.forEach(function (s) { if (s.params.client_time == null) s.params.client_time = when; });
    hideMsg();
    hideNetError();
    S.pending = true;
    S.epoch++;
    var epoch = S.epoch;
    document.body.classList.add('is-pending');
    // Передбачення: усі кроки по черзі від поточного стану.
    try {
      var b = materialize(S.board);
      steps.forEach(function (s) { b = predict(b, s); });
      S.board = b; S.receivedAt = Date.now(); S.sig = '';
      if (opts.closeSheet !== false) closeSheet(true);
      render();
      Api.perfMark('tap:' + steps[steps.length - 1].action, performance.now() - t0);
    } catch (err) {
      // Не вдалося передбачити — просто чекаємо відповідь сервера.
      if (window.console) console.warn('predict', err);
    }
    var last = null;
    function next() {
      if (!steps.length) return Promise.resolve();
      var s = steps[0];
      return Api.call(s.action, s.params).then(function (b) {
        steps.shift();
        last = b;
        return next();
      });
    }
    function finish() {
      S.pending = false;
      document.body.classList.remove('is-pending');
    }
    next().then(function () {
      if (epoch !== S.epoch) return finish();
      finish();
      if (last) setBoard(last);
      if (opts.done) opts.done();
    }, function (e) {
      if (epoch !== S.epoch) return finish();
      finish();
      // Відкат: стан до натискання (з лічильниками, що йшли далі).
      if (last) setBoard(last);
      else if (before.board) { S.board = before.board; S.receivedAt = before.receivedAt; S.sig = before.sig; render(); }
      if (e.code === 'busy' && opts.onBusy) { loadBoard(false).then(function () { opts.onBusy(e); }); return; }
      if (e.code === 'bad_state') {
        // Changed on another device / tab: say so and show the real state right away.
        showMsg('Стан змінився на іншому пристрої. Екран оновлено.', 'warn');
        loadBoard(false);
        return;
      }
      handleError(e, {
        retry: function () { runSteps(steps, opts); }
      });
    });
  }

  // ---------- Передбачення результату дії ----------
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function isoNow() { return new Date(Date.now() + S.serverOffset).toISOString().replace(/\.\d{3}Z$/, 'Z'); }

  /** Копія board із лічильниками, приведеними до «зараз» (щоб передбачення стартувало з точних чисел). */
  function materialize(b) {
    b = clone(b);
    var e = elapsed();
    if (b.active) {
      b.active.work_sec += e;
      if (b.active.stage) b.active.stage.work_sec += e;
      b.active.stages.forEach(function (s) { if (s.open) s.work_sec += e; });
    }
    b.paused.forEach(function (o) { o.wait_sec += e; if (o.pause) o.pause.wait_sec += e; });
    b.serverTime = isoNow();
    return b;
  }

  function stageObj(seq, type, custom, comment) {
    return { stage_id: 'local-' + Api.uuid(), seq: seq, stage_type: type, custom_text: custom || '', name: custom ? custom : type,
      comment: comment || '', worker: (S.user || {}).name || '', started_at: isoNow(), ended_at: '', work_sec: 0, open: true };
  }
  function closeOpen(o) {
    o.stages.forEach(function (s) { if (s.open) { s.open = false; s.ended_at = isoNow(); } });
  }
  function takeOrder(b, key) {
    var o = null;
    if (b.active && b.active.order_key === key) { o = b.active; b.active = null; }
    b.paused = b.paused.filter(function (x) { if (x.order_key === key) { o = x; return false; } return true; });
    return o;
  }

  /** Що покаже сервер після кроку s — для миттєвої реакції. */
  function predict(b, s) {
    var p = s.params, o, st, n;
    switch (s.action) {
      case 'start':
        var j = b.available.filter(function (x) { return x.order_key === p.order_key; })[0];
        if (!j) return b;
        b.available = b.available.filter(function (x) { return x !== j; });
        st = stageObj(1, p.stage_type, p.custom_text, p.comment);
        b.active = Object.assign({}, j, {
          state: 'in_progress', journal_closed: false, started_at: isoNow(), finished_at: '', worker: (S.user || {}).name || '',
          stages_count: 1, work_sec: 0, wait_sec: 0, stage: st, pause: null, stages: [st], warnings: { journal_closed: false, long_stage: false }
        });
        return b;
      case 'nextStage':
        o = b.active;
        if (!o) return b;
        closeOpen(o);
        n = o.stages.reduce(function (m, x) { return Math.max(m, x.seq); }, 0) + 1;
        st = stageObj(n, p.stage_type, p.custom_text, p.comment);
        o.stages.push(st); o.stage = st; o.stages_count = o.stages.length;
        o.warnings = Object.assign({}, o.warnings, { long_stage: false });
        return b;
      case 'updateStage':
        o = b.active;
        if (!o || !o.stage) return b;
        [o.stage].concat(o.stages.filter(function (x) { return x.stage_id === p.stage_id; })).forEach(function (x) {
          x.stage_type = p.stage_type; x.custom_text = p.custom_text || ''; x.name = p.custom_text || p.stage_type;
          if (p.comment != null) x.comment = p.comment;
        });
        return b;
      case 'pause':
        o = takeOrder(b, p.order_key);
        if (!o) return b;
        o.state = 'paused';
        o.pause = { pause_id: 'local', reason: p.reason, custom_reason: p.custom_reason || '', name: p.custom_reason || p.reason,
          started_at: isoNow(), worker: (S.user || {}).name || '', wait_sec: 0 };
        b.paused.push(o);
        return b;
      case 'resume':
        o = takeOrder(b, p.order_key);
        if (!o) return b;
        var other = o.pause && o.pause.worker && o.pause.worker !== (S.user || {}).name;
        o.state = 'in_progress';
        o.pause = null;
        if (other && o.stage) {
          // Інший працівник: етап першого закрито на момент паузи, новий того ж типу — на того, хто продовжив.
          closeOpen(o);
          n = o.stages.reduce(function (m, x) { return Math.max(m, x.seq); }, 0) + 1;
          st = stageObj(n, o.stage.stage_type, o.stage.custom_text, '');
          o.stages.push(st); o.stage = st; o.stages_count = o.stages.length;
        }
        b.active = o;
        return b;
      case 'finish':
        takeOrder(b, p.order_key);
        return b;
      case 'progress':
        o = (b.active && b.active.order_key === p.order_key) ? b.active : b.paused.filter(function (x) { return x.order_key === p.order_key; })[0];
        if (!o) return b;
        var total = p.qty_total ? p.qty_total : o.qty_total;
        var after = (o.qty_done || 0) + (p.delta || 0);
        o.qty_total = total; o.qty_done = after;
        o.progress = (o.progress || []).concat([{ id: 'local', at: isoNow(), delta: p.delta || 0, total_after: after, qty_total: total,
          worker: (S.user || {}).name || '', note: p.note || '' }]);
        return b;
    }
    return b;
  }

  /**
   * The order as the worker sees it when opening the action: the server refuses the action (bad_state)
   * if the real state differs — e.g. the order was paused or finished on another device meanwhile.
   */
  function expectedOf(o) {
    var e = { state: o.state };
    if (o.state === 'in_progress' && o.stage && o.stage.stage_id && o.stage.stage_id !== 'local') e.stage_id = o.stage.stage_id;
    if (o.state === 'paused' && o.pause && o.pause.pause_id && o.pause.pause_id !== 'local') e.pause_id = o.pause.pause_id;
    return e;
  }

  function findOrder(key) {
    var b = S.board;
    if (!b) return null;
    if (b.active && b.active.order_key === key) return b.active;
    return b.paused.filter(function (o) { return o.order_key === key; })[0] ||
      b.available.filter(function (o) { return o.order_key === key; })[0] || null;
  }

  // ---------- Малювання ----------
  function paintSub() {
    var u = S.user || {};
    var t = S.board ? ' · оновлено ' + hhmm(S.board.serverTime) : '';
    $('topbar-sub').textContent = (u.name || '') + t;
    $('topbar-stale').hidden = !S.stale;
  }

  function badgesHtml(o) {
    var w = o.warnings || {}, out = [];
    if (w.journal_closed) out.push('<span class="badge">У журналі вже закрито</span>');
    if (w.long_stage) out.push('<span class="badge">Етап триває понад ' + esc(S.board.longStageWarnHours) + ' год</span>');
    return out.length ? '<div class="badges">' + out.join('') + '</div>' : '';
  }

  /** «16.12.2026», «16.12.26», «16.12» → «16.12»; other text as is. */
  function shortDate(t) {
    var m = String(t).trim().match(/^(\d{1,2})[.\/](\d{1,2})(?:[.\/]\d{2,4})?$/);
    return m ? ('0' + m[1]).slice(-2) + '.' + ('0' + m[2]).slice(-2) : String(t).trim();
  }
  function dueText(o) {
    if (o.deadline_iso) return 'здача ' + ddmm(o.deadline_iso);
    return o.deadline ? 'здача ' + shortDate(o.deadline) : '';
  }

  function renderActive() {
    var a = S.board.active;
    var h = '<h2 id="h-active" class="visually-hidden">Зараз у роботі</h2>';
    if (!a) {
      h += '<div class="card active"><div class="active__head">В роботі</div>' +
        '<p class="active__body" style="margin:0;color:var(--muted)">Оберіть замовлення зі списку ' +
        '<span class="only-mobile">нижче</span><span class="only-desktop">доступних</span></p></div>';
      $('sec-active').innerHTML = h;
      return;
    }
    var st = a.stage;
    var sub = [a.item, dueText(a)].filter(Boolean).join(' · ');
    var done = a.stages.filter(function (s) { return !s.open; });
    h += '<div class="card active">' +
      '<div class="active__head">В роботі · 1</div>' +
      '<div class="active__body">' +
      '<p class="order-title"><b>' + esc(a.number) + '</b>' + esc(a.client) + '</p>' +
      (sub ? '<p class="order-sub">' + esc(sub) + '</p>' : '') +
      badgesHtml(a) +
      '<div class="timer-box">' +
      '<p class="timer-box__stage">' + (st ? 'Етап ' + st.seq + ' · ' + esc(st.name) +
        ' <button type="button" class="link-btn" data-act="edit-stage" data-key="' + esc(a.order_key) + '">змінити</button>' : 'Етап не відкрито') + '</p>' +
      '<p class="timer" role="timer" aria-label="Час етапу" data-tick="clock" data-base="' + (st ? st.work_sec : 0) + '">' + clock(st ? st.work_sec : 0) + '</p>' +
      '<p class="timer-box__total">усього по замовленню <span data-tick="dur" data-base="' + a.work_sec + '">' + dur(a.work_sec) + '</span></p>' +
      '</div>' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-act="next" data-key="' + esc(a.order_key) + '">Наступний етап →</button>' +
      qtyHtml(a) +
      '<div class="btn-row btn-row--part">' +
      '<button type="button" class="btn btn-row__wide" data-act="part" data-key="' + esc(a.order_key) + '" aria-label="Готово частину замовлення ' + esc(a.number) + '">Готово частину</button>' +
      '<button type="button" class="btn" data-act="pause" data-key="' + esc(a.order_key) + '"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>Пауза</button>' +
      '<button type="button" class="btn btn--success" data-act="finish" data-key="' + esc(a.order_key) + '" aria-label="Завершити замовлення ' + esc(a.number) + '">✓ Завершити</button>' +
      '</div>';
    if (done.length) {
      h += '<details class="done-stages"' + (S.doneOpen ? ' open' : '') + '><summary>Зроблені етапи · ' + done.length + '</summary>' +
        done.map(function (s) {
          return '<div class="stage-line"><span>' + stageDot(s) + s.seq + ' · ' + esc(s.name) + '</span><span class="stage-line__time">' + dur(s.work_sec) + '</span></div>';
        }).join('') + '</details>';
    }
    h += '</div></div>';
    $('sec-active').innerHTML = h;
    var d = $('sec-active').querySelector('details.done-stages');
    if (d) d.addEventListener('toggle', function () { S.doneOpen = d.open; });
    watchHist($('sec-active'));
  }

  // ---------- Pieces (partial readiness) ----------
  function pct(o) { return o.qty_total ? Math.round(o.qty_done / o.qty_total * 100) : 0; }
  /** «X/Y шт · Z%» with a bar, and the collapsed history under it. Nothing while the total is not set. */
  // Stage colour (the same as on the dashboard): light value from the server, dark from this map; «Інше» — grey.
  var DARK_OF = { '#12708C': '#2BB3DD', '#4E9EB6': '#86D0E6', '#2F5F9E': '#5B8FD6', '#7193C6': '#9DB8E4', '#545C9C': '#9095DA',
    '#3F7F6E': '#5FB39C', '#84B2A4': '#A6D4C6', '#2B4F6B': '#4F7C9E', '#9DBBD9': '#B9CDE6', '#89C3D1': '#B3E2EC' };
  function stageDot(s) {
    var colors = (S.board && S.board.stageColors) || {};
    var map = {};
    Object.keys(colors).forEach(function (n) { map[n.replace(/\s+/g, ' ').trim().toLowerCase()] = colors[n]; });
    var c = s.stage_type === 'Інше' ? map[String(s.custom_text || '').replace(/\s+/g, ' ').trim().toLowerCase()] : colors[s.stage_type];
    return '<span class="sdot' + (c ? '' : ' sdot--other') + '"' + (c ? ' style="--c:' + c + ';--cd:' + (DARK_OF[c] || c) + '"' : '') + ' aria-hidden="true"></span>';
  }

  function qtyHtml(o) {
    if (!o.qty_total) return '';
    var hist = (o.progress || []).slice().reverse();
    var open = S.histOpen && S.histOpen[o.order_key];
    return '<div class="qty">' +
      '<p class="qty__text"><b>' + o.qty_done + '/' + o.qty_total + ' шт</b> · ' + pct(o) + '%</p>' +
      '<div class="qty__bar" role="progressbar" aria-label="Готово штук" aria-valuemin="0" aria-valuemax="' + o.qty_total + '" aria-valuenow="' + o.qty_done + '">' +
      '<span style="width:' + pct(o) + '%"></span></div>' +
      (hist.length ? '<details class="qty__hist" data-hist="' + esc(o.order_key) + '"' + (open ? ' open' : '') + '><summary>Історія · ' + hist.length + '</summary>' +
        hist.map(function (h) {
          var what = h.delta ? (h.delta > 0 ? '+' : '−') + Math.abs(h.delta) : 'усього ' + h.qty_total;
          return '<div class="qty__row"><span class="qty__when">' + hhmm(h.at) + (ddmm(h.at) !== ddmm(isoNow()) ? ' ' + ddmm(h.at) : '') + '</span>' +
            '<span class="qty__what' + (h.delta < 0 ? ' qty__what--minus' : '') + '">' + what + '</span>' +
            '<span class="qty__who">' + esc(h.worker || '') + (h.note ? ' · «' + esc(h.note) + '»' : '') + '</span>' +
            '<span class="qty__after">' + h.total_after + '/' + h.qty_total + '</span></div>';
        }).join('') + '</details>' : '') +
      '</div>';
  }
  function watchHist(root) {
    root.querySelectorAll('[data-hist]').forEach(function (d) {
      d.addEventListener('toggle', function () { S.histOpen = S.histOpen || {}; S.histOpen[d.getAttribute('data-hist')] = d.open; });
    });
  }

  /**
   * «Готово частину»: the total first if it is not set (can be changed later), then +N (quick +1 / +5 / +10 /
   * «усе, що лишилось»), or −N with a note to fix a mistake. Never leaves 0…Y. The timer and the state stay.
   */
  function openPartSheet(key) {
    var o = findOrder(key);
    if (!o) return;
    var expected = expectedOf(o);
    var actionId = Api.uuid();
    var hasTotal = o.qty_total > 0;
    var done0 = o.qty_done || 0;
    var minus = false;
    openSheet(
      '<p class="sheet__ctx">' + esc(o.number) + ' · ' + esc(o.client) + (o.item ? ' · ' + esc(o.item) : '') + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">Готово частину</h2>' +
      '<div data-total-view' + (hasTotal ? '' : ' hidden') + ' class="part__total">Усього: <b data-total-text>' + (o.qty_total || '') + '</b> шт · готово ' + done0 +
        ' <button type="button" class="link-btn" data-change-total>змінити</button></div>' +
      '<label class="field" data-total-field' + (hasTotal ? ' hidden' : '') + '><span class="field__label">Скільки всього штук? *</span>' +
        '<input class="input" data-total type="number" inputmode="numeric" min="1" step="1" value="' + (o.qty_total || '') + '"' + (hasTotal ? '' : ' autofocus') + '></label>' +
      '<label class="field"><span class="field__label" data-n-label>Скільки готово зараз?</span>' +
        '<input class="input" data-n type="number" inputmode="numeric" min="0" step="1" placeholder="0"' + (hasTotal ? ' autofocus' : '') + '></label>' +
      '<div class="chips part__quick" role="group" aria-label="Швидко додати">' +
        '<button type="button" class="chip" data-add="1">+1</button><button type="button" class="chip" data-add="5">+5</button>' +
        '<button type="button" class="chip" data-add="10">+10</button><button type="button" class="chip" data-rest>усе, що лишилось</button></div>' +
      '<p class="part__minus"><button type="button" class="link-btn" data-minus>виправити помилку (−N)</button></p>' +
      '<label class="field"><span class="field__label" data-note-label>Примітка</span>' +
        '<input class="input" data-note maxlength="300" placeholder="необов\'язково"></label>' +
      '<p class="sheet__note">Таймер не зупиняється, замовлення лишається там, де було.</p>' +
      '<p class="part__err" data-err role="alert" hidden></p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Зберегти</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var tIn = el.querySelector('[data-total]'), nIn = el.querySelector('[data-n]'), note = el.querySelector('[data-note]');
        var ok = el.querySelector('[data-ok]'), err = el.querySelector('[data-err]');
        function intOf(v) { v = String(v).trim(); return /^\d+$/.test(v) ? Number(v) : (v === '' ? 0 : NaN); }
        function state() {
          var total = intOf(tIn.value), n = intOf(nIn.value);
          var delta = minus ? -n : n;
          var after = done0 + delta;
          var msg = '';
          if (!(total > 0)) msg = 'Вкажіть, скільки всього штук (ціле число більше 0).';
          else if (isNaN(n)) msg = 'Кількість — ціле число.';
          else if (after < 0) msg = 'Готово не може бути менше 0: зараз ' + done0 + '.';
          else if (after > total) msg = total < done0 && !n ? 'Усього не може бути менше, ніж уже готово (' + done0 + ').' : 'Більше, ніж усього: лишилось ' + Math.max(0, total - done0) + '.';
          else if (!delta && total === o.qty_total) msg = '-';
          else if (minus && note.value.trim().length < 3) msg = 'Для −N напишіть у примітці, що виправляєте.';
          return { total: total, delta: delta, after: after, msg: msg };
        }
        function update() {
          var s = state();
          var rest = s.total > 0 ? Math.max(0, s.total - done0) : 0;
          el.querySelector('[data-rest]').textContent = 'усе, що лишилось' + (s.total > 0 ? ' (' + rest + ')' : '');
          el.querySelector('[data-rest]').disabled = minus || !(s.total > 0) || !rest;
          ok.disabled = !!s.msg;
          ok.textContent = s.total > 0 && !isNaN(s.after) && s.after >= 0 && s.after <= s.total ? 'Зберегти · стане ' + s.after + '/' + s.total : 'Зберегти';
          err.hidden = !s.msg || s.msg === '-' || (nIn.value === '' && tIn.value === '' );
          err.textContent = s.msg === '-' ? '' : s.msg;
        }
        el.querySelector('[data-change-total]').addEventListener('click', function () {
          el.querySelector('[data-total-view]').hidden = true;
          el.querySelector('[data-total-field]').hidden = false;
          tIn.focus(); tIn.select();
        });
        el.querySelectorAll('[data-add]').forEach(function (b) {
          b.addEventListener('click', function () {
            nIn.value = (intOf(nIn.value) || 0) + Number(b.getAttribute('data-add'));
            update();
          });
        });
        el.querySelector('[data-rest]').addEventListener('click', function () {
          var t = intOf(tIn.value);
          if (t > 0) nIn.value = Math.max(0, t - done0);
          update();
        });
        el.querySelector('[data-minus]').addEventListener('click', function () {
          minus = !minus;
          el.querySelector('[data-n-label]').textContent = minus ? 'Скільки відняти (виправлення)?' : 'Скільки готово зараз?';
          el.querySelector('[data-minus]').textContent = minus ? 'ні, додати (+N)' : 'виправити помилку (−N)';
          el.querySelector('[data-note-label]').textContent = minus ? 'Що виправляєте? *' : 'Примітка';
          note.placeholder = minus ? 'напр. «порахував двічі»' : 'необов\'язково';
          el.classList.toggle('part--minus', minus);
          el.querySelectorAll('[data-add]').forEach(function (b) { b.textContent = (minus ? '−' : '+') + b.getAttribute('data-add'); });
          nIn.focus();
          update();
        });
        [tIn, nIn, note].forEach(function (i) { i.addEventListener('input', update); });
        update();
        ok.addEventListener('click', function () {
          if (S.pending) return;
          var s = state();
          if (s.msg) return;
          var params = { order_key: key, delta: s.delta, note: note.value.trim(), expected: expected, client_action_id: actionId };
          if (s.total !== o.qty_total) params.qty_total = s.total;
          runSteps([{ action: 'progress', params: params }], {
            done: function () {
              var x = findOrder(key);
              if (x && x.qty_total && x.qty_done === x.qty_total && s.delta > 0) offerFinish(key);
            }
          });
        });
      });
  }

  /** All Y of Y done: offer to finish right away. */
  function offerFinish(key) {
    var o = findOrder(key);
    if (!o || S.sheet) return;
    openSheet(
      '<p class="sheet__ctx">' + esc(o.number) + ' · ' + esc(o.client) + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">Усі ' + o.qty_total + ' з ' + o.qty_total + ' готово. Завершити замовлення?</h2>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--success btn--big btn--block" data-ok>✓ Завершити ' + esc(o.number) + '</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Пізніше</button></div>',
      function (el) {
        el.querySelector('[data-ok]').addEventListener('click', function () {
          if (S.pending) return;
          var x = findOrder(key);
          if (!x) { closeSheet(true); return; }
          runSteps([{ action: 'finish', params: { order_key: key, expected: expectedOf(x), client_action_id: Api.uuid() } }]);
        });
      });
  }

  function renderPaused() {
    var list = S.board.paused;
    if (!list.length) { $('sec-paused').innerHTML = ''; return; }
    var me = (S.user || {}).name;
    $('sec-paused').innerHTML = '<h2 id="h-paused" class="section-title">На паузі · ' + list.length + '</h2>' +
      list.map(function (o) {
        var st = o.stage, p = o.pause;
        var sub = [o.item, st ? 'етап ' + st.seq + ' · ' + st.name : '', p && p.worker && p.worker !== me ? 'пауза: ' + p.worker : '']
          .filter(Boolean).join(' · ');
        return '<div class="card paused">' +
          '<div class="paused__top"><p class="order-title"><b>' + esc(o.number) + '</b>' + esc(o.client) + '</p>' +
          (p ? '<span class="reason">' + esc(p.name.toLowerCase()) + '</span>' : '') + '</div>' +
          (sub ? '<p class="order-sub">' + esc(sub) + '</p>' : '') +
          badgesHtml(o) +
          '<p class="paused__wait">чекає <span data-tick="dur" data-base="' + (p ? p.wait_sec : 0) + '">' + dur(p ? p.wait_sec : 0) + '</span></p>' +
          qtyHtml(o) +
          '<div class="btn-row btn-row--part">' +
          '<button type="button" class="btn btn-row__wide" data-act="part" data-key="' + esc(o.order_key) + '" aria-label="Готово частину замовлення ' + esc(o.number) + '">Готово частину</button>' +
          '<button type="button" class="btn btn--primary" data-act="resume" data-key="' + esc(o.order_key) + '">▶ Продовжити</button>' +
          '<button type="button" class="btn" data-act="finish" data-key="' + esc(o.order_key) + '" aria-label="Завершити замовлення ' + esc(o.number) + '">Завершити</button>' +
          '</div></div>';
      }).join('');
    watchHist($('sec-paused'));
  }

  function renderAvailable() {
    var b = S.board;
    var q = $('search').value.trim().toLowerCase().replace(/^[дd]\s*/, '');
    var today = todayIso();
    var list = b.available.filter(function (o) {
      if (!q) return true;
      var num = String(o.number).toLowerCase().replace(/^д/, '');
      return num.indexOf(q) === 0 || String(o.client).toLowerCase().indexOf(q) >= 0 ||
        String(o.number).toLowerCase().indexOf(q) >= 0;
    });
    $('available-count').textContent = b.journalError && !b.available.length ? '' : '· ' + b.available.length;
    if (b.journalError) {
      // Журнал не прочитався: решта екрана працює, а тут — помилка і кнопка довантажити.
      $('available-list').innerHTML = '<div class="card empty">Журнал не прочитано: ' + esc(b.journalError) +
        '<div><button type="button" class="btn btn--outline" data-act="reload-journal" style="margin-top:12px">Спробувати ще раз</button></div></div>';
      return;
    }
    if (!list.length) {
      $('available-list').innerHTML = '<div class="card empty">' + (q ? 'Нічого не знайдено' : 'Немає замовлень зі статусом «Прийнято в роботу»') + '</div>';
      return;
    }
    $('available-list').innerHTML = '<div class="card avail">' + list.map(function (o) {
      var overdue = o.deadline_iso && o.deadline_iso < today;
      var due = dueText(o);
      return '<div class="avail__row"><div class="avail__info">' +
        '<p class="avail__title"><b>' + esc(o.number) + '</b>' + esc(o.client) + '</p>' +
        (o.item ? '<p class="avail__item">' + esc(o.item) + '</p>' : '') +
        (o.description && o.description !== o.item ? '<p class="avail__desc">' + esc(o.description) + '</p>' : '') +
        (due ? '<p class="avail__due' + (overdue ? ' is-overdue' : '') + '">' + esc(due) + (overdue ? ' · прострочено' : '') + '</p>' : '') +
        (o.from_previous ? '<div class="badges"><span class="badge badge--muted">журнал ' + esc(monthGen(o.month)) + '</span></div>' : '') +
        '</div><button type="button" class="btn btn--outline" data-act="start" data-key="' + esc(o.order_key) + '" aria-label="Почати ' + esc(o.number) + '">Почати</button></div>';
    }).join('') + '</div>';
  }

  /** Жовта стрічка «Додайте журнал за …», поки журнал нового місяця не додано. */
  function renderJournalBanner() {
    var r = S.board && S.board.journalReminder;
    $('journal-banner').hidden = !r;
    if (r) $('journal-banner-text').textContent = 'Додайте журнал за ' + r.label;
  }

  function render() {
    if (!S.board) return;
    renderJournalBanner();
    renderActive();
    renderPaused();
    renderAvailable();
    paintSub();
  }

  function tick() {
    if (!S.board) return;
    var e = elapsed();
    var nodes = document.querySelectorAll('[data-tick]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i], base = Number(n.getAttribute('data-base')) || 0;
      var txt = n.getAttribute('data-tick') === 'clock' ? clock(base + e) : dur(base + e);
      if (n.textContent !== txt) n.textContent = txt;
    }
  }

  // ---------- Вікна ----------
  var lastFocus = null;
  function openSheet(html, onMount) {
    lastFocus = document.activeElement;
    var root = $('sheet-root'), el = $('sheet');
    el.innerHTML = html;
    root.hidden = false;
    document.body.style.overflow = 'hidden';
    S.sheet = { el: el };
    if (onMount) onMount(el);
    var f = el.querySelector('[autofocus]') || el.querySelector('.sheet__title');
    if (f && !f.hasAttribute('tabindex') && f.classList.contains('sheet__title')) f.setAttribute('tabindex', '-1');
    if (f) f.focus();
  }
  function closeSheet(force) {
    if (!S.sheet) return;
    if (!force && S.sheet.el.querySelector('.is-loading')) return;
    $('sheet-root').hidden = true;
    $('sheet').innerHTML = '';
    document.body.style.overflow = '';
    S.sheet = null;
    if (lastFocus && lastFocus.focus && document.body.contains(lastFocus)) lastFocus.focus();
  }

  /**
   * Вибір зі списку + «Інше» з полем тексту.
   * Повертає {html, value(), valid()}; вішає обробники в mount(el).
   */
  function picker(opts) {
    var items = opts.items.concat([S.board.other || 'Інше']);
    var other = items[items.length - 1];
    var sel = opts.selected || '';
    var html = '<div class="' + opts.cls + '" role="group" aria-label="' + esc(opts.label) + '">' +
      items.map(function (n) {
        var label = n === other ? other + '…' : n;
        return '<button type="button" class="' + opts.itemCls + '" data-pick="' + esc(n) + '" aria-pressed="' + (n === sel) + '">' + esc(label) + '</button>';
      }).join('') + '</div>' +
      '<label class="field" data-other' + (sel === other ? '' : ' hidden') + '><span class="field__label">Що саме? *</span>' +
      '<input class="input" data-other-input maxlength="200" value="' + esc(opts.otherText || '') + '" placeholder="' + esc(opts.otherPlaceholder || '') + '"></label>';
    return {
      html: html,
      mount: function (el, onChange) {
        el.querySelectorAll('[data-pick]').forEach(function (b) {
          b.addEventListener('click', function () {
            sel = b.getAttribute('data-pick');
            el.querySelectorAll('[data-pick]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
            var f = el.querySelector('[data-other]');
            f.hidden = sel !== other;
            if (sel === other) f.querySelector('input').focus();
            onChange();
          });
        });
        el.querySelector('[data-other-input]').addEventListener('input', onChange);
      },
      value: function (el) {
        return { name: sel, custom: sel === other ? el.querySelector('[data-other-input]').value.trim() : '' };
      },
      isOther: function () { return sel === other; }
    };
  }

  /** mode: 'start' | 'next' | 'edit'. */
  function openStageSheet(mode, key) {
    var o = findOrder(key);
    if (!o) return;
    var st = o.stage;
    var expected = mode === 'start' ? null : expectedOf(o);
    var seq = mode === 'start' ? 1 : mode === 'next' ? (st ? st.seq + 1 : (o.stages_count || 0) + 1) : st.seq;
    var ctx = mode === 'next' ? esc(o.number) + ' · ' + esc(o.client) + (st ? ' · етап ' + st.seq + ' завершиться' : '')
      : mode === 'edit' ? esc(o.number) + ' · ' + esc(o.client) + ' · етап ' + st.seq
      : esc(o.number) + ' · ' + esc(o.client) + (o.item ? ' · ' + esc(o.item) : '');
    var title = mode === 'edit' ? 'Етап ' + seq + ' — змінити' : 'Етап ' + seq + ' — що робите?';
    var p = picker({
      items: S.board.stageTypes, cls: 'tiles', itemCls: 'tile', label: 'Тип етапу',
      selected: mode === 'edit' ? st.stage_type : '', otherText: mode === 'edit' ? st.custom_text : '',
      otherPlaceholder: 'напр. «шліфування країв»'
    });
    var actionId = Api.uuid();
    openSheet(
      '<p class="sheet__ctx">' + ctx + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">' + title + '</h2>' + p.html +
      '<label class="field"><span class="field__label">Коментар (необов\'язково)</span>' +
      '<input class="input" data-comment maxlength="500" placeholder="напр. «з двох боків»" value="' + esc(mode === 'edit' ? st.comment || '' : '') + '"></label>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled></button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        function update() {
          var v = p.value(el);
          var name = v.name ? (p.isOther() ? (v.custom || 'Інше') : v.name) : '';
          ok.disabled = !v.name || (p.isOther() && !v.custom);
          ok.textContent = mode === 'edit' ? 'Зберегти' + (name ? ' · ' + name : '')
            : (mode === 'start' ? 'Почати ' + o.number : 'Почати етап ' + seq) + (name ? ' · ' + name : '');
        }
        p.mount(el, update);
        update();
        ok.addEventListener('click', function () {
          if (S.pending) return;
          var v = p.value(el);
          var comment = el.querySelector('[data-comment]').value.trim();
          if (mode === 'edit') {
            runSteps([{ action: 'updateStage', params: { stage_id: st.stage_id, stage_type: v.name, custom_text: v.custom, comment: comment, expected: expected } }]);
          } else if (mode === 'next') {
            runSteps([{ action: 'nextStage', params: { order_key: key, stage_type: v.name, custom_text: v.custom, comment: comment, current_stage_id: st ? st.stage_id : '', expected: expected, client_action_id: actionId } }]);
          } else {
            var startStep = { action: 'start', params: { order_key: key, stage_type: v.name, custom_text: v.custom, comment: comment, client_action_id: actionId } };
            if (S.board.active) { closeSheet(true); openBusySheet(startStep, o); return; }
            runSteps([startStep], { onBusy: function () { openBusySheet(startStep, o); } });
          }
        });
      });
  }

  function openPauseSheet(key) {
    var o = findOrder(key);
    if (!o) return;
    var st = o.stage;
    var expected = expectedOf(o);
    var p = picker({ items: S.board.pauseReasons, cls: 'tiles tiles--list', itemCls: 'tile', label: 'Причина паузи', otherPlaceholder: 'напр. «чекаємо фарбу для бортів»' });
    var actionId = Api.uuid();
    openSheet(
      '<p class="sheet__ctx">' + esc(o.number) + ' · ' + esc(o.client) + (st ? ' · етап ' + st.seq + ' · ' + esc(st.name) : '') + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">Чому пауза?</h2>' + p.html +
      '<p class="sheet__note">Таймер етапу зупиниться. Замовлення перейде в «На паузі», поки не натиснете «Продовжити».</p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Поставити на паузу</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        function update() { var v = p.value(el); ok.disabled = !v.name || (p.isOther() && !v.custom); }
        p.mount(el, update);
        ok.addEventListener('click', function () {
          if (S.pending) return;
          var v = p.value(el);
          runSteps([{ action: 'pause', params: { order_key: key, reason: v.name, custom_reason: v.custom, expected: expected, client_action_id: actionId } }]);
        });
      });
  }

  /** Інше замовлення вже в роботі: пауза для нього, потім дія step (start / resume). */
  function openBusySheet(step, target) {
    var a = S.board.active;
    if (!a) { runSteps([step]); return; }
    var verb = step.action === 'start' ? 'почати' : 'продовжити';
    var p = picker({ items: S.board.pauseReasons, cls: 'chips', itemCls: 'chip', label: 'Причина паузи для ' + a.number });
    var pauseId = Api.uuid();
    var expectedA = expectedOf(a);
    openSheet(
      '<h2 id="sheet-title" class="sheet__title">Зараз у роботі ' + esc(a.number) + '</h2>' +
      '<p class="sheet__text">Щоб ' + verb + ' ' + esc(target.number) + ' · ' + esc(target.client) + ', поставте ' + esc(a.number) +
      ' на паузу. Одночасно йде лише одне замовлення.</p>' +
      '<div class="mini-card"><div><p class="mini-card__title">' + esc(a.number) + ' · ' + esc(a.client) + '</p>' +
      (a.stage ? '<p class="mini-card__sub">етап ' + a.stage.seq + ' · ' + esc(a.stage.name) + '</p>' : '') + '</div>' +
      '<span class="mini-card__timer" data-tick="clock" data-base="' + (a.stage ? a.stage.work_sec : 0) + '">' + clock(a.stage ? a.stage.work_sec + elapsed() : 0) + '</span></div>' +
      '<p class="label-sm">Причина паузи для ' + esc(a.number) + '</p>' + p.html +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Пауза ' + esc(a.number) + ' і ' + verb + ' ' + esc(target.number) + '</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        function update() { var v = p.value(el); ok.disabled = !v.name || (p.isOther() && !v.custom); }
        p.mount(el, update);
        ok.addEventListener('click', function () {
          if (S.pending) return;
          var v = p.value(el);
          runSteps([{ action: 'pause', params: { order_key: a.order_key, reason: v.name, custom_reason: v.custom, expected: expectedA, client_action_id: pauseId } }, step]);
        });
      });
  }

  function openFinishSheet(key) {
    var o = findOrder(key);
    if (!o) return;
    var e = elapsed();
    var running = o.state === 'in_progress';
    var work = o.work_sec + (running ? e : 0);
    var wait = o.wait_sec + (o.state === 'paused' ? e : 0);
    var actionId = Api.uuid();
    var expected = expectedOf(o);
    var ctx = [o.number, o.client, o.item].filter(Boolean).map(esc).join(' · ');
    openSheet(
      '<p class="sheet__ctx">' + ctx + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">Завершити замовлення?</h2>' +
      '<div class="stats">' +
      '<div class="stat"><p class="stat__label">Етапів</p><p class="stat__value">' + o.stages_count + '</p></div>' +
      '<div class="stat stat--work"><p class="stat__label">Робота</p><p class="stat__value">' + dur(work) + '</p></div>' +
      '<div class="stat stat--wait"><p class="stat__label">Очікування</p><p class="stat__value">' + dur(wait) + '</p></div>' +
      '</div>' +
      o.stages.map(function (s) {
        var sec = s.work_sec + (s.open && running ? e : 0);
        return '<div class="stage-line"><span>' + s.seq + ' · ' + esc(s.name) + (s.open ? ' <span class="stage-line__now">(зараз)</span>' : '') +
          '</span><span class="stage-line__time">' + dur(sec) + '</span></div>';
      }).join('') +
      (o.warnings && o.warnings.journal_closed ? '<div class="badges"><span class="badge">У журналі вже закрито</span></div>' : '') +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--success btn--big btn--block" data-ok>✓ Завершити ' + esc(o.number) + '</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Ще не все</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        ok.addEventListener('click', function () {
          if (S.pending) return;
          runSteps([{ action: 'finish', params: { order_key: key, expected: expected, client_action_id: actionId } }]);
        });
      });
  }

  function resume(key) {
    var o = findOrder(key);
    if (!o) return;
    var step = { action: 'resume', params: { order_key: key, expected: expectedOf(o), client_action_id: Api.uuid() } };
    if (S.board.active) { openBusySheet(step, o); return; }
    runSteps([step], { onBusy: function () { openBusySheet(step, findOrder(key) || o); } });
  }

  // ---------- Меню і новий журнал ----------
  function toggleMenu(open) {
    var m = $('menu'), b = $('btn-menu');
    if (open == null) open = m.hidden;
    m.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    if (open) { var first = m.querySelector('.menu__item'); if (first) first.focus(); }
  }

  var MONTHS = ['січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
  function monthLabel(ym) { var m = Number(String(ym).slice(5, 7)); return m ? MONTHS[m - 1] + ' ' + String(ym).slice(0, 4) : ym; }

  /**
   * «Новий журнал»: посилання → «Перевірити» (сервер лише читає таблицю) → підсумок → «Підтвердити».
   * Не миттєва дія: тут важливо побачити результат перевірки, тож чекаємо відповідь.
   */
  function openJournalSheet() {
    toggleMenu(false);
    var cur = S.board && S.board.currentMonth;
    var info = null;
    openSheet(
      (cur ? '<p class="sheet__ctx">Поточний журнал: ' + esc(monthLabel(cur)) + '</p>' : '') +
      '<h2 id="sheet-title" class="sheet__title">Новий журнал</h2>' +
      '<p class="sheet__text">Вставте посилання на Google-таблицю журналу нового місяця. Таблиця лише читається, у ній нічого не змінюється.</p>' +
      '<label class="field"><span class="field__label">Посилання на журнал</span>' +
      '<input class="input" data-url type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://docs.google.com/spreadsheets/d/…"></label>' +
      '<div data-result hidden></div>' +
      '<p class="sheet__error" role="alert" hidden></p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Перевірити</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var url = el.querySelector('[data-url]'), ok = el.querySelector('[data-ok]'), box = el.querySelector('[data-result]');
        var errBox = el.querySelector('.sheet__error');
        function err(text) { errBox.textContent = text; errBox.hidden = !text; }
        function month() { var m = el.querySelector('[data-month]'); return m ? m.value : (info && info.month) || ''; }
        function update() {
          if (!info) { ok.textContent = 'Перевірити'; ok.disabled = !url.value.trim(); return; }
          var m = month();
          ok.textContent = m ? 'Підтвердити · журнал за ' + monthLabel(m) : 'Оберіть місяць';
          ok.disabled = !m;
        }
        function showResult(d) {
          info = d;
          var monthHtml = d.needMonth || d.editMonth
            ? '<label class="field"><span class="field__label">Місяць журналу' + (d.needMonth ? ' (з назви файлу не визначено)' : '') + '</span>' +
              '<input class="input" data-month type="month" value="' + esc(d.month || d.suggestMonth || '') + '"></label>'
            : '<li><span class="ok">✓</span><span>Місяць: <b>' + esc(d.monthLabel) + '</b> (з назви файлу)' +
              '<button type="button" class="link-btn link-btn--inline" data-edit-month>змінити</button></span></li>';
          box.innerHTML = '<ul class="check-list">' +
            '<li><span class="ok">✓</span><span>Файл: <b>' + esc(d.fileName) + '</b></span></li>' +
            (d.needMonth || d.editMonth ? '' : monthHtml) +
            '<li><span class="ok">✓</span><span>Вкладка «' + esc(d.sheetName) + '» є</span></li>' +
            '<li><span class="ok">✓</span><span>Заголовки такі самі, як у поточному журналі</span></li>' +
            '<li><span class="ok">✓</span><span>«Прийнято в роботу»: <b>' + d.activeCount + '</b></span></li>' +
            '</ul>' + (d.needMonth || d.editMonth ? monthHtml : '');
          box.hidden = false;
          var mi = box.querySelector('[data-month]');
          if (mi) mi.addEventListener('input', update);
          var em = box.querySelector('[data-edit-month]');
          if (em) em.addEventListener('click', function () { d.editMonth = true; showResult(d); var x = box.querySelector('[data-month]'); if (x) x.focus(); });
          update();
        }
        url.addEventListener('input', function () { info = null; box.hidden = true; box.innerHTML = ''; err(''); update(); });
        ok.addEventListener('click', function () {
          err('');
          setLoading(ok, true);
          if (!info) {
            Api.call('journalCheck', { url: url.value.trim() }).then(function (d) {
              setLoading(ok, false); showResult(d);
            }, function (e) {
              setLoading(ok, false); update();
              if (e.code === 'auth') return handleError(e);
              err(e.code === 'network' ? 'Немає зв\'язку. Спробуйте ще раз.' : e.message);
            });
            return;
          }
          var m = month();
          Api.call('journalConfirm', { url: info.url, month: m }).then(function (d) {
            setLoading(ok, false);
            closeSheet(true);
            S.epoch++;
            setBoard(d.board);
            showMsg('Журнал за ' + d.monthLabel + ' додано. Попередній тепер — ' + monthLabel(info.currentMonth) + '.', '');
          }, function (e) {
            setLoading(ok, false); update();
            if (e.code === 'auth') return handleError(e);
            err(e.code === 'network' ? 'Немає зв\'язку, журнал не додано. Спробуйте ще раз.' : e.message);
          });
        });
        update();
        url.focus();
      });
  }

  // ---------- Події ----------
  function onBoardClick(ev) {
    var b = ev.target.closest('[data-act]');
    if (!b || b.disabled) return;
    if (S.pending) return; // попередня дія ще зберігається
    var key = b.getAttribute('data-key');
    switch (b.getAttribute('data-act')) {
      case 'start': openStageSheet('start', key); break;
      case 'next': openStageSheet('next', key); break;
      case 'edit-stage': openStageSheet('edit', key); break;
      case 'pause': openPauseSheet(key); break;
      case 'resume': resume(key); break;
      case 'finish': openFinishSheet(key); break;
      case 'part': openPartSheet(key); break;
      case 'reload-journal': loadBoard(true, b); break;
    }
  }

  function init() {
    paintThemeIcon();
    if (window.matchMedia) {
      var mq = matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', paintThemeIcon);
    }
    $('btn-theme').addEventListener('click', toggleTheme);
    $('login-form').addEventListener('submit', onLoginSubmit);
    $('btn-logout').addEventListener('click', logout);
    $('btn-menu').addEventListener('click', function (ev) { ev.stopPropagation(); toggleMenu(); });
    $('menu').addEventListener('click', function (ev) {
      var it = ev.target.closest('[data-menu]');
      if (it && it.getAttribute('data-menu') === 'journal') openJournalSheet();
    });
    document.addEventListener('click', function (ev) { if (!$('menu').hidden && !ev.target.closest('.menu-wrap')) toggleMenu(false); });
    $('journal-add').addEventListener('click', openJournalSheet);
    $('btn-refresh').addEventListener('click', function () { hideMsg(); loadBoard(true); });
    $('net-retry').addEventListener('click', function () { var f = retryFn; hideNetError(); if (f) f(); });
    $('net-close').addEventListener('click', hideNetError);
    $('msg-close').addEventListener('click', hideMsg);
    $('board').addEventListener('click', onBoardClick);
    $('search').addEventListener('input', function () { if (S.board) renderAvailable(); });
    $('sheet-root').addEventListener('click', function (ev) { if (ev.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      if (!$('menu').hidden) { toggleMenu(false); $('btn-menu').focus(); return; }
      if (S.sheet) closeSheet();
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Api.getToken() && !$('app-view').hidden) loadBoard(false);
    });
    setInterval(tick, 1000);
    (function poll() {
      // The interval comes from the settings (board.pollSec, 10–600 s); it is re-read before every wait.
      var ms = S.board && S.board.pollSec ? Math.max(10, Math.min(600, Number(S.board.pollSec))) * 1000 : POLL_MS;
      setTimeout(function () {
        if (document.visibilityState === 'visible' && Api.getToken() && !$('app-view').hidden) loadBoard(false);
        poll();
      }, ms);
    })();
    $('pass-form').addEventListener('submit', onPassSubmit);
    $('pass-cancel').addEventListener('click', logout);

    if (!window.API_URL) { showLogin('Не налаштовано адресу сервера (config.js).'); return; }
    if (Api.getToken()) {
      try { S.user = JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { S.user = null; }
      showApp();
      // 1) Одразу — з пам'яті (лічильники йдуть від збереженого моменту), 2) свіже тихо підміняє.
      var cached = Api.loadBoard();
      if (cached) {
        setBoard(cached.board, cached);
        Api.perfMark('open:cache', performance.now());
      }
      var p = window.__BOARD__ || Api.call('getBoard', {});
      window.__BOARD__ = null;
      loadBoard(false, null, p).then(function () {
        if (S.board) Api.perfMark(cached ? 'open:fresh_after_cache' : 'open:fresh', performance.now());
      });
    } else {
      showLogin();
    }
  }

  init();
})();
