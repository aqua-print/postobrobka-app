// app.js — застосунок працівника: вхід, головний екран, вікна, таймери.
(function () {
  'use strict';

  var THEME_KEY = 'postobrobka_theme';
  var USER_KEY = 'postobrobka_user';
  var POLL_MS = 60000;

  var S = {
    board: null,
    receivedAt: 0,       // Date.now() у момент отримання board
    serverOffset: 0,     // serverTime − час браузера, мс
    user: null,
    loading: false,
    doneOpen: false,
    sheet: null          // {onClose, busy}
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
    $('login-view').hidden = false;
    var e = $('login-error');
    if (message) { e.innerHTML = message; e.hidden = false; } else e.hidden = true;
    setTimeout(function () { $('login-login').focus(); }, 0);
  }

  function showApp() {
    $('login-view').hidden = true;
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
      saveUser({ name: d.name, role: d.role });
      $('login-password').value = '';
      showApp();
      loadBoard(false);
    }).catch(function (e) {
      err.textContent = e.code === 'network' ? 'Немає зв\'язку. Перевірте інтернет і спробуйте ще раз.' : e.message;
      err.hidden = false;
    }).then(function () { setLoading(btn, false); });
  }

  function logout() {
    Api.call('logout').catch(function () {});
    Api.setToken('');
    try { localStorage.removeItem(USER_KEY); } catch (e) { /* ок */ }
    S.board = null;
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
  function setBoard(b) {
    S.board = b;
    S.receivedAt = Date.now();
    S.serverOffset = Date.parse(b.serverTime) - S.receivedAt;
    if (b.user) { saveUser({ name: b.user.name, role: b.user.role }); $('btn-dashboard').hidden = b.user.role !== 'admin'; }
    render();
  }

  function loadBoard(refresh, btn) {
    if (S.loading) return Promise.resolve();
    S.loading = true;
    setLoading(btn, true);
    $('btn-refresh').classList.add('is-loading');
    return Api.call('getBoard', refresh ? { refresh: true } : {}).then(function (b) {
      setBoard(b);
      hideNetError();
    }).catch(function (e) {
      handleError(e, { retry: function () { return loadBoard(refresh); } });
    }).then(function () {
      S.loading = false;
      setLoading(btn, false);
      $('btn-refresh').classList.remove('is-loading');
      $('board').setAttribute('aria-busy', 'false');
    });
  }

  /** Спільна обробка помилок. opts: {retry, sheetError(el text)} */
  function handleError(e, opts) {
    opts = opts || {};
    if (e.code === 'auth') { showLogin('Сесія закінчилась. Увійдіть знову.'); return; }
    if (e.code === 'forbidden') { logout(); showLogin('Цей вхід не має доступу до застосунку працівника.'); return; }
    if (e.code === 'network') {
      if (opts.sheetError) opts.sheetError('Немає зв\'язку, дію не збережено. Натисніть кнопку ще раз, щоб повторити.');
      else showNetError(opts.retry);
      return;
    }
    if (opts.sheetError) opts.sheetError(e.message);
    else showMsg(e.message, 'danger');
    loadBoard(false);
  }

  /**
   * Послідовно виконує кроки [{action, params}] (params уже з client_action_id).
   * Після кожного успішного кроку оновлює board і прибирає крок із черги,
   * тож «Повторити» продовжує з того самого місця з тими самими id.
   */
  function runSteps(steps, btn, opts) {
    opts = opts || {};
    setLoading(btn, true);
    hideMsg();
    function next() {
      if (!steps.length) return Promise.resolve();
      var s = steps[0];
      return Api.call(s.action, s.params).then(function (b) {
        steps.shift();
        setBoard(b);
        return next();
      });
    }
    return next().then(function () {
      hideNetError();
      setLoading(btn, false);
      if (opts.done) opts.done();
    }, function (e) {
      setLoading(btn, false);
      if (e.code === 'busy' && opts.onBusy) { loadBoard(false).then(function () { opts.onBusy(e); }); return; }
      handleError(e, {
        sheetError: opts.sheetError,
        retry: function () { runSteps(steps, null, opts); }
      });
    });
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
  }

  function badgesHtml(o) {
    var w = o.warnings || {}, out = [];
    if (w.journal_closed) out.push('<span class="badge">У журналі вже закрито</span>');
    if (w.long_stage) out.push('<span class="badge">Етап триває понад ' + esc(S.board.longStageWarnHours) + ' год</span>');
    return out.length ? '<div class="badges">' + out.join('') + '</div>' : '';
  }

  function dueText(o) {
    if (o.deadline_iso) return 'здача ' + ddmm(o.deadline_iso);
    return o.deadline ? 'здача ' + o.deadline : '';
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
      '<div class="btn-row">' +
      '<button type="button" class="btn" data-act="pause" data-key="' + esc(a.order_key) + '"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>Пауза</button>' +
      '<button type="button" class="btn btn--success" data-act="finish" data-key="' + esc(a.order_key) + '" aria-label="Завершити замовлення ' + esc(a.number) + '">✓ Завершити</button>' +
      '</div>';
    if (done.length) {
      h += '<details class="done-stages"' + (S.doneOpen ? ' open' : '') + '><summary>Зроблені етапи · ' + done.length + '</summary>' +
        done.map(function (s) {
          return '<div class="stage-line"><span>' + s.seq + ' · ' + esc(s.name) + '</span><span class="stage-line__time">' + dur(s.work_sec) + '</span></div>';
        }).join('') + '</details>';
    }
    h += '</div></div>';
    $('sec-active').innerHTML = h;
    var d = $('sec-active').querySelector('details');
    if (d) d.addEventListener('toggle', function () { S.doneOpen = d.open; });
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
          '<div class="btn-row">' +
          '<button type="button" class="btn btn--primary" data-act="resume" data-key="' + esc(o.order_key) + '">▶ Продовжити</button>' +
          '<button type="button" class="btn" data-act="finish" data-key="' + esc(o.order_key) + '" aria-label="Завершити замовлення ' + esc(o.number) + '">Завершити</button>' +
          '</div></div>';
      }).join('');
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
    $('available-count').textContent = '· ' + b.available.length;
    if (b.journalError) showMsg('Журнал не прочитано: ' + b.journalError, 'warn');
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

  function render() {
    if (!S.board) return;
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
  function sheetErrorFn(el) {
    return function (text) {
      var box = el.querySelector('.sheet__error');
      box.textContent = text;
      box.hidden = false;
    };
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
      '<p class="sheet__error" role="alert" hidden></p>' +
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
          var v = p.value(el);
          var comment = el.querySelector('[data-comment]').value.trim();
          var err = sheetErrorFn(el);
          el.querySelector('.sheet__error').hidden = true;
          if (mode === 'edit') {
            runSteps([{ action: 'updateStage', params: { stage_id: st.stage_id, stage_type: v.name, custom_text: v.custom, comment: comment } }],
              ok, { sheetError: err, done: closeSheet });
          } else if (mode === 'next') {
            runSteps([{ action: 'nextStage', params: { order_key: key, stage_type: v.name, custom_text: v.custom, comment: comment, current_stage_id: st ? st.stage_id : '', client_action_id: actionId } }],
              ok, { sheetError: err, done: closeSheet });
          } else {
            var startStep = { action: 'start', params: { order_key: key, stage_type: v.name, custom_text: v.custom, comment: comment, client_action_id: actionId } };
            if (S.board.active) { closeSheet(); openBusySheet(startStep, o); return; }
            runSteps([startStep], ok, { sheetError: err, done: closeSheet, onBusy: function () { closeSheet(true); openBusySheet(startStep, o); } });
          }
        });
      });
  }

  function openPauseSheet(key) {
    var o = findOrder(key);
    if (!o) return;
    var st = o.stage;
    var p = picker({ items: S.board.pauseReasons, cls: 'tiles tiles--list', itemCls: 'tile', label: 'Причина паузи', otherPlaceholder: 'напр. «чекаємо фарбу для бортів»' });
    var actionId = Api.uuid();
    openSheet(
      '<p class="sheet__ctx">' + esc(o.number) + ' · ' + esc(o.client) + (st ? ' · етап ' + st.seq + ' · ' + esc(st.name) : '') + '</p>' +
      '<h2 id="sheet-title" class="sheet__title">Чому пауза?</h2>' + p.html +
      '<p class="sheet__note">Таймер етапу зупиниться. Замовлення перейде в «На паузі», поки не натиснете «Продовжити».</p>' +
      '<p class="sheet__error" role="alert" hidden></p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Поставити на паузу</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        function update() { var v = p.value(el); ok.disabled = !v.name || (p.isOther() && !v.custom); }
        p.mount(el, update);
        ok.addEventListener('click', function () {
          var v = p.value(el);
          el.querySelector('.sheet__error').hidden = true;
          runSteps([{ action: 'pause', params: { order_key: key, reason: v.name, custom_reason: v.custom, client_action_id: actionId } }],
            ok, { sheetError: sheetErrorFn(el), done: closeSheet });
        });
      });
  }

  /** Інше замовлення вже в роботі: пауза для нього, потім дія step (start / resume). */
  function openBusySheet(step, target) {
    var a = S.board.active;
    if (!a) { runSteps([step], null, {}); return; }
    var verb = step.action === 'start' ? 'почати' : 'продовжити';
    var p = picker({ items: S.board.pauseReasons, cls: 'chips', itemCls: 'chip', label: 'Причина паузи для ' + a.number });
    var pauseId = Api.uuid();
    var steps = null;
    openSheet(
      '<h2 id="sheet-title" class="sheet__title">Зараз у роботі ' + esc(a.number) + '</h2>' +
      '<p class="sheet__text">Щоб ' + verb + ' ' + esc(target.number) + ' · ' + esc(target.client) + ', поставте ' + esc(a.number) +
      ' на паузу. Одночасно йде лише одне замовлення.</p>' +
      '<div class="mini-card"><div><p class="mini-card__title">' + esc(a.number) + ' · ' + esc(a.client) + '</p>' +
      (a.stage ? '<p class="mini-card__sub">етап ' + a.stage.seq + ' · ' + esc(a.stage.name) + '</p>' : '') + '</div>' +
      '<span class="mini-card__timer" data-tick="clock" data-base="' + (a.stage ? a.stage.work_sec : 0) + '">' + clock(a.stage ? a.stage.work_sec + elapsed() : 0) + '</span></div>' +
      '<p class="label-sm">Причина паузи для ' + esc(a.number) + '</p>' + p.html +
      '<p class="sheet__error" role="alert" hidden></p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--primary btn--big btn--block" data-ok disabled>Пауза ' + esc(a.number) + ' і ' + verb + ' ' + esc(target.number) + '</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Скасувати</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        function update() { var v = p.value(el); ok.disabled = !v.name || (p.isOther() && !v.custom); }
        p.mount(el, update);
        ok.addEventListener('click', function () {
          var v = p.value(el);
          el.querySelector('.sheet__error').hidden = true;
          if (!steps) {
            steps = [{ action: 'pause', params: { order_key: a.order_key, reason: v.name, custom_reason: v.custom, client_action_id: pauseId } }, step];
          } else if (steps.length === 2) {
            steps[0].params.reason = v.name; steps[0].params.custom_reason = v.custom;
          }
          runSteps(steps, ok, { sheetError: sheetErrorFn(el), done: closeSheet });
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
      '<p class="sheet__error" role="alert" hidden></p>' +
      '<div class="sheet__actions">' +
      '<button type="button" class="btn btn--success btn--big btn--block" data-ok>✓ Завершити ' + esc(o.number) + '</button>' +
      '<button type="button" class="btn btn--ghost btn--block" data-close>Ще не все</button></div>',
      function (el) {
        var ok = el.querySelector('[data-ok]');
        ok.addEventListener('click', function () {
          el.querySelector('.sheet__error').hidden = true;
          runSteps([{ action: 'finish', params: { order_key: key, client_action_id: actionId } }], ok,
            { sheetError: sheetErrorFn(el), done: closeSheet });
        });
      });
  }

  function resume(key, btn) {
    var o = findOrder(key);
    var step = { action: 'resume', params: { order_key: key, client_action_id: Api.uuid() } };
    if (S.board.active) { openBusySheet(step, o); return; }
    runSteps([step], btn, { onBusy: function () { openBusySheet(step, o); } });
  }

  // ---------- Події ----------
  function onBoardClick(ev) {
    var b = ev.target.closest('[data-act]');
    if (!b || b.disabled) return;
    var key = b.getAttribute('data-key');
    switch (b.getAttribute('data-act')) {
      case 'start': openStageSheet('start', key); break;
      case 'next': openStageSheet('next', key); break;
      case 'edit-stage': openStageSheet('edit', key); break;
      case 'pause': openPauseSheet(key); break;
      case 'resume': resume(key, b); break;
      case 'finish': openFinishSheet(key); break;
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
    $('btn-refresh').addEventListener('click', function () { hideMsg(); loadBoard(true); });
    $('net-retry').addEventListener('click', function () { var f = retryFn; hideNetError(); if (f) f(); });
    $('net-close').addEventListener('click', hideNetError);
    $('msg-close').addEventListener('click', hideMsg);
    $('board').addEventListener('click', onBoardClick);
    $('search').addEventListener('input', function () { if (S.board) renderAvailable(); });
    $('sheet-root').addEventListener('click', function (ev) { if (ev.target.closest('[data-close]')) closeSheet(); });
    document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && S.sheet) closeSheet(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Api.getToken() && !$('app-view').hidden) loadBoard(false);
    });
    setInterval(tick, 1000);
    setInterval(function () {
      if (document.visibilityState === 'visible' && Api.getToken() && !$('app-view').hidden) loadBoard(false);
    }, POLL_MS);

    if (!window.API_URL) { showLogin('Не налаштовано адресу сервера (config.js).'); return; }
    if (Api.getToken()) {
      try { S.user = JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { S.user = null; }
      showApp();
      loadBoard(false);
    } else {
      showLogin();
    }
  }

  init();
})();
