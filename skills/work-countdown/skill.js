(function () {
  'use strict';

  var STORAGE_KEY = 'cfg';
  var PUNCH_KEY = 'punch';
  var DEFAULT_CFG = {
    start: '08:00',
    end: '17:30',
    remind: true,
    autoOpen: false,
    autoPunch: true,
    lunch: true,
    lunchStart: '12:00',
    lunchEnd: '13:00',
    skin: 'dark',
    preRemind: true,
    preLead: 10,
    overtime: true,
    payday: 15,
    sedRemind: true,
    sedEvery: 45,
    waterRemind: true,
    waterEvery: 60
  };
  var SKIN_NAMES = { dark: '暗夜亮绿', cream: '浅米色', aqua: '水漾蓝' };
  var LEAD_OPTIONS = [5, 10, 15, 20, 30];
  var SED_OPTIONS = [30, 45, 60, 90];
  var WATER_OPTIONS = [30, 45, 60, 90, 120];
  var PRE_REMIND_ID = 'pre-off';
  var SED_REMIND_ID = 'sedentary';
  var WATER_REMIND_ID = 'water';
  var WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

  function normalizeSkin(raw) {
    return raw === 'cream' || raw === 'aqua' ? raw : 'dark';
  }

  function normalizeLead(raw) {
    var n = parseInt(raw, 10);
    return LEAD_OPTIONS.indexOf(n) >= 0 ? n : 10;
  }

  function normalizePayday(raw) {
    var n = parseInt(raw, 10);
    return n >= 1 && n <= 31 ? n : 15;
  }

  function normalizeSed(raw) {
    var n = parseInt(raw, 10);
    return SED_OPTIONS.indexOf(n) >= 0 ? n : 45;
  }

  function normalizeWater(raw) {
    var n = parseInt(raw, 10);
    return WATER_OPTIONS.indexOf(n) >= 0 ? n : 60;
  }
  var TICK_MS = 1000;
  var PICKER_ROW = 34;

  var state = {
    cfg: copy(DEFAULT_CFG),
    today: null,
    locale: 'zh-CN',
    petName: 'KuroCat',
    timer: null,
    lastDockKey: '',
    lastDockPhase: '',
    lastProgressBucket: -1,
    notifiedOffDate: '',
    autoSkipDate: '',
    punch: { date: '', inAt: 0, outAt: 0 }
  };
  var picker = { inputId: null, h: 0, m: 0 };
  var pickerDrag = { active: false, el: null, pointerId: null, startY: 0, startTop: 0, moved: false, blockClick: false, cleanup: null };

  function copy(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function $(id) {
    return document.getElementById(id);
  }

  function api() {
    return (typeof window !== 'undefined' && window.KuroSkill) || null;
  }

  function toMin(text) {
    if (typeof text !== 'string') return null;
    var parts = text.split(':');
    if (parts.length !== 2) return null;
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (isNaN(h) || isNaN(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function toHHMM(minutes) {
    var v = ((minutes % 1440) + 1440) % 1440;
    var h = Math.floor(v / 60);
    var m = v % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function fmtLeft(minutes) {
    if (minutes < 0) minutes = 0;
    var h = Math.floor(minutes / 60);
    var m = minutes % 60;
    if (h <= 0) return m + ' 分钟';
    return h + ' 小时 ' + (m < 10 ? '0' + m : m) + ' 分';
  }

  function fmtClock(minutes) {
    var h = Math.floor(minutes / 60);
    var m = minutes % 60;
    return h + '小时' + (m < 10 ? '0' + m : m) + '分';
  }

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  function todayIso() {
    var d = new Date();
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function isZh() {
    return String(state.locale || 'zh-CN').toLowerCase().indexOf('zh') === 0;
  }

  function todayTsAt(minutes) {
    var d = new Date();
    d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    return d.getTime();
  }

  function fmtHMS(ms) {
    var total = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return h > 0 ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }

  function minutesAt(ts) {
    var d = new Date(ts);
    return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  }

  /* 午休设置有效时返回 { start, end, dur }，否则 null（关闭、格式错、不在上下班之间都视为无午休） */
  function getLunch(startMin, endMin) {
    if (!state.cfg.lunch) return null;
    var ls = toMin(state.cfg.lunchStart);
    var le = toMin(state.cfg.lunchEnd);
    if (ls === null || le === null) return null;
    if (ls <= startMin || le >= endMin || le <= ls) return null;
    return { start: ls, end: le, dur: le - ls };
  }

  /* 给定时刻的已工作时长（不含午休）与进度；now 支持小数分钟 */
  function workMetrics(now, startMin, endMin) {
    var li = getLunch(startMin, endMin);
    var span = Math.max(1, endMin - startMin);
    var total = Math.max(1, span - (li ? li.dur : 0));
    var clamped = Math.max(startMin, Math.min(endMin, now));
    var worked = clamped - startMin;
    if (li) {
      var overlap = Math.max(0, Math.min(clamped, li.end) - Math.max(startMin, li.start));
      worked -= overlap;
    }
    worked = Math.max(0, Math.min(total, worked));
    return { lunch: li, span: span, total: total, worked: worked, pct: worked / total };
  }

  function suggestLunch(startMin, endMin) {
    var ls = toMin(DEFAULT_CFG.lunchStart);
    var le = toMin(DEFAULT_CFG.lunchEnd);
    if (ls > startMin && le < endMin) return { start: ls, end: le };
    var span = endMin - startMin;
    var half = Math.floor(span / 2 / 30) * 30;
    var s = startMin + Math.max(30, half - 30);
    var e = Math.min(endMin - 30, s + 60);
    if (e - s < 30) return null;
    return { start: s, end: e };
  }

  function readRange() {
    var startMin = toMin(state.cfg.start);
    var endMin = toMin(state.cfg.end);
    if (startMin === null) startMin = toMin(DEFAULT_CFG.start);
    if (endMin === null) endMin = toMin(DEFAULT_CFG.end);
    if (endMin <= startMin) endMin = startMin + 60;
    return { startMin: startMin, endMin: endMin };
  }

  function buildOffBubble(startText, endText) {
    if (!state.cfg.remind) return undefined;
    var zh = isZh();
    return {
      icon: '🎉',
      title: zh ? '到点下班啦！' : 'Clock-out time!',
      sub: zh ? '今天 ' + startText + ' - ' + endText + ' 顺利收工' : startText + ' - ' + endText + ' shift complete',
      actionLabel: zh ? '看今日活跃' : 'View stats',
      accent: 'lime',
      ttlMs: 25000
    };
  }

  /* ---------- 猫旁 Skill Dock：待上班 → 上午 → 午休 → 下午 → 已下班 的链式倒数 ---------- */
  function dockCtx() {
    var k = api();
    var r = readRange();
    var li = getLunch(r.startMin, r.endMin);
    return {
      startMin: r.startMin,
      endMin: r.endMin,
      startText: toHHMM(r.startMin),
      endText: toHHMM(r.endMin),
      startTs: todayTsAt(r.startMin),
      endTs: todayTsAt(r.endMin),
      li: li,
      effTotal: Math.max(1, (r.endMin - r.startMin) - (li ? li.dur : 0)),
      lunchStartTs: li ? todayTsAt(li.start) : 0,
      lunchEndTs: li ? todayTsAt(li.end) : 0,
      zh: isZh(),
      supportsCountdown: !!(k && k.dock && k.dock.supportsCountdown),
      supportsProgress: !!(k && k.dock && k.dock.supportsProgress)
    };
  }

  function progAt(ctx, ts) {
    return workMetrics(minutesAt(ts), ctx.startMin, ctx.endMin).pct;
  }

  function makeOffPayload(ctx) {
    var p = {
      value: ctx.zh ? '已下班' : 'Off work',
      badge: ctx.zh ? '收工啦' : 'Done',
      accent: 'lime',
      tooltip: ctx.zh ? '今天 ' + ctx.startText + ' - ' + ctx.endText + ' 已走完 · 点击查看今日活跃' : 'Shift ' + ctx.startText + ' - ' + ctx.endText + ' complete'
    };
    if (ctx.supportsProgress) p.progress = 1;
    return p;
  }

  function makeOvertimePayload(ctx, nowMs) {
    var otMin = Math.max(0, Math.floor((nowMs - ctx.endTs) / 60000));
    var p = {
      value: ctx.zh ? '加班中' : 'Overtime',
      badge: ctx.zh ? '辛苦啦' : 'OT',
      accent: 'amber',
      tooltip: ctx.zh
        ? '已加班 ' + fmtLeft(otMin) + ' · 今天累计工作 ' + fmtClock(ctx.effTotal + otMin) + ' · 点击查看今日活跃'
        : 'Overtime ' + fmtLeft(otMin) + ' · total ' + fmtClock(ctx.effTotal + otMin)
    };
    if (ctx.supportsProgress) p.progress = 1;
    return p;
  }

  function makeLunchPayload(ctx, nowMs) {
    var prog = progAt(ctx, ctx.lunchStartTs);
    var p = {
      value: fmtHMS(ctx.lunchEndTs - nowMs),
      unit: ctx.zh ? '后上班' : 'left',
      badge: ctx.zh ? '午休中' : 'Break',
      accent: 'violet',
      tooltip: ctx.zh
        ? '午休 ' + toHHMM(ctx.li.start) + ' - ' + toHHMM(ctx.li.end) + ' · 已工作 ' + fmtClock(ctx.li.start - ctx.startMin) + ' · 距离下班还有 ' + fmtLeft(ctx.endMin - ctx.li.end)
        : 'Break ' + toHHMM(ctx.li.start) + ' - ' + toHHMM(ctx.li.end) + ' · off at ' + ctx.endText
    };
    if (ctx.supportsProgress) p.progress = prog;
    if (ctx.supportsCountdown) {
      p.countdownTo = ctx.lunchEndTs;
      p.onFinishNext = makeWorkPayload(ctx, ctx.lunchEndTs, false);
    }
    return p;
  }

  function makeWorkPayload(ctx, nowMs, morningWithLunch) {
    var prog = progAt(ctx, nowMs);
    var pctText = Math.round(prog * 100) + '%';
    var p;
    if (morningWithLunch) {
      p = {
        value: fmtHMS(ctx.lunchStartTs - nowMs),
        unit: ctx.zh ? '午休' : 'break',
        badge: ctx.zh ? '工作中' : 'Work',
        accent: 'amber',
        tooltip: ctx.zh
          ? '预计 ' + ctx.endText + ' 收工 · ' + toHHMM(ctx.li.start) + ' - ' + toHHMM(ctx.li.end) + ' 午休 · 已完成 ' + pctText
          : 'Clock-out ' + ctx.endText + ' · Break ' + toHHMM(ctx.li.start) + '-' + toHHMM(ctx.li.end) + ' · ' + pctText
      };
    } else {
      p = {
        value: fmtHMS(ctx.endTs - nowMs),
        unit: ctx.zh ? '下班' : 'left',
        badge: ctx.zh ? '工作中' : 'Work',
        accent: 'amber',
        tooltip: ctx.zh
          ? '预计 ' + ctx.endText + ' 收工' + (ctx.li ? ' · 午休已休' : '') + ' · 已完成 ' + pctText
          : 'Clock-out ' + ctx.endText + ' · ' + pctText
      };
    }
    if (ctx.supportsProgress) p.progress = prog;
    if (ctx.supportsCountdown) {
      p.countdownTo = morningWithLunch ? ctx.lunchStartTs : ctx.endTs;
      if (morningWithLunch) {
        p.onFinishNext = makeLunchPayload(ctx, ctx.lunchStartTs);
      } else {
        var offBubble = buildOffBubble(ctx.startText, ctx.endText);
        if (offBubble) p.onFinishBubble = offBubble;
        p.onFinishNext = state.cfg.overtime !== false ? makeOvertimePayload(ctx, ctx.endTs) : makeOffPayload(ctx);
      }
    }
    return p;
  }

  function makeBeforePayload(ctx, nowMs) {
    var p = {
      value: fmtHMS(ctx.startTs - nowMs),
      unit: ctx.zh ? '上班' : 'start',
      badge: ctx.zh ? '待上班' : 'Soon',
      accent: 'violet',
      tooltip: ctx.zh
        ? '今天 ' + ctx.startText + ' 上班 · ' + ctx.endText + ' 收工' + (ctx.li ? ' · 午休 ' + toHHMM(ctx.li.start) + ' - ' + toHHMM(ctx.li.end) : '')
        : 'Starts ' + ctx.startText + ' · Ends ' + ctx.endText
    };
    if (ctx.supportsProgress) p.progress = 0;
    if (ctx.supportsCountdown) {
      p.countdownTo = ctx.startTs;
      p.onFinishNext = makeWorkPayload(ctx, ctx.startTs, !!ctx.li);
    }
    return p;
  }

  function buildCurrentDock(nowMs) {
    var ctx = dockCtx();
    var phase;
    var payload;
    if (nowMs < ctx.startTs) {
      phase = 'before';
      payload = makeBeforePayload(ctx, nowMs);
    } else if (nowMs >= ctx.endTs) {
      if (state.cfg.overtime !== false) {
        phase = 'overtime';
        payload = makeOvertimePayload(ctx, nowMs);
      } else {
        phase = 'off';
        payload = makeOffPayload(ctx);
      }
    } else if (ctx.li && nowMs < ctx.lunchStartTs) {
      phase = 'morning';
      payload = makeWorkPayload(ctx, nowMs, true);
    } else if (ctx.li && nowMs < ctx.lunchEndTs) {
      phase = 'lunch';
      payload = makeLunchPayload(ctx, nowMs);
    } else {
      phase = ctx.li ? 'afternoon' : 'working';
      payload = makeWorkPayload(ctx, nowMs, false);
    }
    return { ctx: ctx, phase: phase, payload: payload };
  }

  function syncDock(force) {
    var k = api();
    if (!k || !k.dock || typeof k.dock.set !== 'function') return;
    var now = Date.now();
    var cur = buildCurrentDock(now);
    var phase = cur.phase;
    var payload = cur.payload;
    var progress = cur.ctx.supportsProgress ? payload.progress || 0 : 0;
    var progBucket = Math.floor(progress * 20);

    if ((phase === 'off' || phase === 'overtime') && (state.lastDockPhase === 'afternoon' || state.lastDockPhase === 'working') && state.cfg.remind && state.notifiedOffDate !== todayIso()) {
      state.notifiedOffDate = todayIso();
      if (k.bubble && typeof k.bubble.show === 'function') {
        var b = buildOffBubble(cur.ctx.startText, cur.ctx.endText);
        if (b) {
          try {
            var br = k.bubble.show(b);
            if (br && typeof br.catch === 'function') br.catch(function () {});
          } catch (e) {}
        }
      }
    }

    if (
      !force &&
      cur.ctx.supportsCountdown &&
      phase === state.lastDockPhase &&
      (phase === 'off' || phase === 'overtime' || phase === 'lunch' || !cur.ctx.supportsProgress || progBucket === state.lastProgressBucket)
    ) {
      return;
    }

    var key = [
      phase,
      payload.countdownTo || payload.value,
      payload.unit || '',
      payload.badge || '',
      typeof payload.progress === 'number' ? payload.progress.toFixed(2) : '',
      state.cfg.remind ? '1' : '0',
      cur.ctx.li ? toHHMM(cur.ctx.li.start) + '-' + toHHMM(cur.ctx.li.end) : '0'
    ].join('|');
    state.lastDockPhase = phase;
    state.lastProgressBucket = progBucket;
    if (!force && key === state.lastDockKey) return;
    state.lastDockKey = key;
    try {
      var res = k.dock.set(payload);
      if (res && typeof res.catch === 'function') res.catch(function () {});
    } catch (e) {}
  }

  function handleWindowUnload() {
    var k = api();
    if (!k || !k.dock || typeof k.dock.set !== 'function') return;
    if (k.dock.supportsCountdown) {
      syncDock(true);
      return;
    }
    var now = Date.now();
    var cur = buildCurrentDock(now);
    if (cur.phase === 'off' || cur.phase === 'overtime') return;
    try {
      k.dock.set(cur.payload);
    } catch (e) {}
  }

  function showToast(text) {
    var el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    window.clearTimeout(showToast._t);
    showToast._t = window.setTimeout(function () {
      el.hidden = true;
    }, 1800);
  }

  /* ---------- 双列滚轮时间选择器 ---------- */
  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function syncTimeButtons() {
    var btns = document.querySelectorAll('.time-btn');
    for (var i = 0; i < btns.length; i++) {
      var input = $(btns[i].getAttribute('data-time-for'));
      if (!input) continue;
      btns[i].textContent = input.value;
      btns[i].disabled = !!input.disabled;
      var title = btns[i].getAttribute('data-time-title') || '';
      btns[i].setAttribute('aria-label', '选择' + title + ' ' + input.value);
    }
  }

  function buildPickerColumns() {
    var hEl = $('picker-hours');
    var mEl = $('picker-minutes');
    if (!hEl || !mEl || hEl.children.length || mEl.children.length) return;
    var i;
    var html = '';
    for (i = 0; i < 24; i++) {
      html += '<button type="button" class="picker-item" role="option" data-val="' + i + '">' + pad2(i) + '</button>';
    }
    hEl.innerHTML = html;
    html = '';
    for (i = 0; i < 60; i++) {
      html += '<button type="button" class="picker-item" role="option" data-val="' + i + '">' + pad2(i) + '</button>';
    }
    mEl.innerHTML = html;
  }

  function pickerIndex(el) {
    if (!el || !el.children.length) return 0;
    var idx = Math.round(el.scrollTop / PICKER_ROW);
    return Math.max(0, Math.min(el.children.length - 1, idx));
  }

  function markPickerActive(el) {
    if (!el) return;
    var idx = pickerIndex(el);
    var items = el.children;
    for (var i = 0; i < items.length; i++) {
      var on = i === idx;
      if (on) items[i].classList.add('is-active');
      else items[i].classList.remove('is-active');
      items[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    if (el.id === 'picker-hours') picker.h = idx;
    else picker.m = idx;
  }

  function updatePickerColumn(el, idx) {
    if (!el || !el.children.length) return;
    var maxIdx = el.children.length - 1;
    idx = Math.max(0, Math.min(maxIdx, idx));
    el.scrollTop = idx * PICKER_ROW;
    markPickerActive(el);
  }

  function openTimePicker(inputId, title) {
    var input = $(inputId);
    var backdrop = $('time-picker');
    var hEl = $('picker-hours');
    var mEl = $('picker-minutes');
    if (!input || !backdrop || !hEl || !mEl) return;
    var mins = toMin(input.value);
    var h = mins === null ? 0 : Math.floor(mins / 60);
    var m = mins === null ? 0 : mins % 60;
    picker.inputId = inputId;
    picker.h = h;
    picker.m = m;
    var titleEl = $('picker-title');
    if (titleEl) titleEl.textContent = title || '选择时间';
    backdrop.hidden = false;
    void backdrop.offsetHeight;
    updatePickerColumn(hEl, h);
    updatePickerColumn(mEl, m);
    var ok = $('picker-ok');
    if (ok) ok.focus();
  }

  function closeTimePicker() {
    if (typeof pickerDrag.cleanup === 'function') {
      var fn = pickerDrag.cleanup;
      pickerDrag.cleanup = null;
      fn();
    }
    var lastEl = pickerDrag.lastEl;
    if (lastEl) lastEl.classList.remove('is-dragging');
    if (lastEl && pickerDrag.pointerId !== null) {
      try {
        lastEl.releasePointerCapture(pickerDrag.pointerId);
      } catch (e) {}
    }
    pickerDrag.active = false;
    pickerDrag.el = null;
    pickerDrag.pointerId = null;
    pickerDrag.moved = false;
    var backdrop = $('time-picker');
    if (backdrop) backdrop.hidden = true;
    picker.inputId = null;
  }

  function confirmTimePicker() {
    if (!picker.inputId) return;
    var input = $(picker.inputId);
    var hEl = $('picker-hours');
    var mEl = $('picker-minutes');
    var h = hEl ? pickerIndex(hEl) : picker.h;
    var m = mEl ? pickerIndex(mEl) : picker.m;
    closeTimePicker();
    if (!input) return;
    input.value = pad2(h) + ':' + pad2(m);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function bindTimePicker() {
    buildPickerColumns();
    var btns = document.querySelectorAll('.time-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function (ev) {
        var b = ev.currentTarget;
        if (b.disabled) return;
        openTimePicker(b.getAttribute('data-time-for'), b.getAttribute('data-time-title'));
      });
    }
    var cols = [$('picker-hours'), $('picker-minutes')];
    for (var c = 0; c < cols.length; c++) {
      (function (el) {
        if (!el) return;
        el.addEventListener('scroll', function () {
          markPickerActive(el);
        });
        el.addEventListener('click', function (ev) {
          if (pickerDrag.blockClick && ev.isTrusted) {
            pickerDrag.blockClick = false;
            return;
          }
          pickerDrag.blockClick = false;
          var item = ev.target && ev.target.closest ? ev.target.closest('.picker-item') : null;
          if (!item || item.parentNode !== el) return;
          var idx = -1;
          for (var k = 0; k < el.children.length; k++) {
            if (el.children[k] === item) {
              idx = k;
              break;
            }
          }
          if (idx >= 0) updatePickerColumn(el, idx);
        });

        /* 鼠标/触控笔按住上下拖动滚轮；触屏保留原生滑动 */
        function endDrag(ev) {
          if (!pickerDrag.active || pickerDrag.el !== el) return;
          if (ev && ev.pointerId !== undefined && pickerDrag.pointerId !== null && ev.pointerId !== pickerDrag.pointerId) return;
          var moved = pickerDrag.moved;
          var pid = pickerDrag.pointerId;
          pickerDrag.active = false;
          pickerDrag.el = null;
          pickerDrag.pointerId = null;
          pickerDrag.moved = false;
          if (typeof pickerDrag.cleanup === 'function') {
            var fn = pickerDrag.cleanup;
            pickerDrag.cleanup = null;
            fn();
          }
          el.classList.remove('is-dragging');
          try {
            if (pid !== null) el.releasePointerCapture(pid);
          } catch (e) {}
          if (moved) {
            pickerDrag.blockClick = true;
            updatePickerColumn(el, pickerIndex(el));
          }
        }
        el.addEventListener('pointerdown', function (ev) {
          if (ev.pointerType === 'touch') return;
          if (ev.button !== undefined && ev.button !== 0) return;
          if (pickerDrag.active) return;
          pickerDrag.active = true;
          pickerDrag.el = el;
          pickerDrag.lastEl = el;
          pickerDrag.pointerId = ev.pointerId;
          pickerDrag.startY = ev.clientY;
          pickerDrag.startTop = el.scrollTop;
          pickerDrag.moved = false;
          pickerDrag.blockClick = false;
          function onMove(e) {
            if (!pickerDrag.active || pickerDrag.el !== el || e.pointerId !== pickerDrag.pointerId) return;
            var dy = e.clientY - pickerDrag.startY;
            if (!pickerDrag.moved && Math.abs(dy) < 4) return;
            if (!pickerDrag.moved) {
              pickerDrag.moved = true;
              el.classList.add('is-dragging');
              try {
                el.setPointerCapture(e.pointerId);
              } catch (err) {}
            }
            if (e.cancelable) e.preventDefault();
            el.scrollTop = pickerDrag.startTop - dy;
          }
          function onUp(e) {
            if (e.pointerId !== undefined && pickerDrag.pointerId !== null && e.pointerId !== pickerDrag.pointerId) return;
            endDrag(e);
          }
          function cleanup() {
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', onUp, true);
          }
          pickerDrag.cleanup = cleanup;
          window.addEventListener('pointermove', onMove, true);
          window.addEventListener('pointerup', onUp, true);
          window.addEventListener('pointercancel', onUp, true);
        });
        el.addEventListener('lostpointercapture', function () {
          if (pickerDrag.el === el) endDrag();
        });
      })(cols[c]);
    }
    var backdrop = $('time-picker');
    if (backdrop) {
      backdrop.addEventListener('click', function (ev) {
        if (ev.target === backdrop) closeTimePicker();
      });
    }
    var cancel = $('picker-cancel');
    if (cancel) cancel.addEventListener('click', closeTimePicker);
    var ok = $('picker-ok');
    if (ok) ok.addEventListener('click', confirmTimePicker);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && backdrop && !backdrop.hidden) closeTimePicker();
    });
  }

  /* ---------- 提醒配置同步：交给客户端内核的工作日提醒 ---------- */
  function syncWorkdayConfig() {
    var k = api();
    if (!k || !k.activity || typeof k.activity.setWorkdayConfig !== 'function') return;
    var endText = toHHMM(toMin(state.cfg.end) === null ? toMin(DEFAULT_CFG.end) : toMin(state.cfg.end));
    k.activity
      .setWorkdayConfig({
        enabled: !!state.cfg.remind,
        clockOutTime: endText,
        autoOpen: !!state.cfg.autoOpen
      })
      .catch(function () {});
  }

  /* ---------- 下班预告：写进宿主后台每日提醒，面板关着也能提醒 ---------- */
  function syncPreRemind() {
    var k = api();
    if (!k || !k.reminder || typeof k.reminder.set !== 'function') return;
    var r = readRange();
    var lead = normalizeLead(state.cfg.preLead);
    var preMin = r.endMin - lead;
    var on = !!state.cfg.preRemind && preMin > 0;
    var rule = {
      id: PRE_REMIND_ID,
      kind: 'daily',
      enabled: on,
      time: preMin > 0 ? toHHMM(preMin) : '00:00',
      weekdays: [1, 2, 3, 4, 5],
      title: '快下班啦',
      sub: '还有 ' + lead + ' 分钟收工，收拾一下准备走～',
      icon: '⏳',
      accent: 'amber',
      actionLabel: '看倒计时',
      ttlMs: 25000
    };
    try {
      var res = k.reminder.set(rule);
      if (res && typeof res.catch === 'function') res.catch(function () {});
    } catch (e) {}
  }

  function syncRoutineReminders() {
    var k = api();
    if (!k || !k.reminder || typeof k.reminder.set !== 'function') return;
    var r = readRange();
    var qStart = toHHMM(r.endMin);
    var qEnd = toHHMM(r.startMin);
    var sed = normalizeSed(state.cfg.sedEvery);
    var water = normalizeWater(state.cfg.waterEvery);
    var rules = [
      {
        id: SED_REMIND_ID,
        kind: 'interval',
        enabled: !!state.cfg.sedRemind,
        intervalMinutes: sed,
        quietStart: qStart,
        quietEnd: qEnd,
        title: '起来动一动',
        sub: '已经坐了 ' + sed + ' 分钟，站起来走两步、看看远处吧～',
        icon: '🧘',
        accent: 'violet',
        actionLabel: '已起身',
        ttlMs: 25000,
        reaction: 'stretch',
        sfx: 'notice'
      },
      {
        id: WATER_REMIND_ID,
        kind: 'interval',
        enabled: !!state.cfg.waterRemind,
        intervalMinutes: water,
        quietStart: qStart,
        quietEnd: qEnd,
        title: '该喝水啦',
        sub: '已经 ' + water + ' 分钟没喝水了，去接杯水吧～',
        icon: '💧',
        accent: 'sky',
        actionLabel: '喝口水',
        ttlMs: 25000,
        reaction: 'curious',
        sfx: 'notice'
      }
    ];
    for (var i = 0; i < rules.length; i++) {
      try {
        var res = k.reminder.set(rules[i]);
        if (res && typeof res.catch === 'function') res.catch(function () {});
      } catch (e) {}
    }
  }

  function syncAllReminders() {
    syncPreRemind();
    syncRoutineReminders();
  }

  function savePunch() {
    var k = api();
    if (!k || !k.storage) return;
    k.storage.set(PUNCH_KEY, state.punch).catch(function () {});
  }

  function punchEffectiveMinutes(inMs, outMs) {
    if (!inMs || !outMs || outMs <= inMs) return 0;
    var total = (outMs - inMs) / 60000;
    var inMin = minutesAt(inMs);
    var outMin = minutesAt(outMs);
    var li = getLunch(readRange().startMin, readRange().endMin);
    if (li && outMin >= inMin) {
      var overlap = Math.max(0, Math.min(outMin, li.end) - Math.max(inMin, li.start));
      total -= overlap;
    }
    return Math.max(0, Math.round(total));
  }

  function fmtPunchClock(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /* 小猫出现（技能面板打开）或新一天首次看到面板时，自动打上班卡；当天只打一次 */
  function autoPunchIfNeeded() {
    if (state.cfg.autoPunch === false) return false;
    var today = todayIso();
    if (state.autoSkipDate === today) return false;
    if (state.punch.date && state.punch.date !== today) {
      state.punch = { date: '', inAt: 0, outAt: 0 };
    }
    if (state.punch.inAt && state.punch.date === today) return false;
    state.punch = { date: today, inAt: Date.now(), outAt: 0 };
    savePunch();
    renderPunch();
    return true;
  }

  function tickAutoPunch() {
    if (state.cfg.autoPunch === false) return;
    if (state.punch.inAt && state.punch.date === todayIso()) return;
    /* 面板整夜开着时，等到第二天上班时间才开始自动打卡 */
    if (nowMinutes() < readRange().startMin) return;
    if (autoPunchIfNeeded()) showToast('小猫出现，已自动打上班卡：' + fmtPunchClock(state.punch.inAt));
  }

  function renderPunch() {
    var statusEl = $('punch-status');
    var inBtn = $('punch-in');
    var outBtn = $('punch-out');
    var resetBtn = $('punch-reset');
    if (!statusEl || !inBtn || !outBtn) return;
    if (state.punch.date && state.punch.date !== todayIso()) {
      state.punch = { date: '', inAt: 0, outAt: 0 };
    }
    var inAt = state.punch.inAt || 0;
    var outAt = state.punch.outAt || 0;
    if (!inAt) {
      statusEl.textContent = '今天还没打卡';
      inBtn.textContent = '上班打卡';
      inBtn.disabled = false;
      outBtn.textContent = '下班打卡';
      outBtn.disabled = true;
    } else if (!outAt) {
      var liveEff = punchEffectiveMinutes(inAt, Date.now());
      statusEl.textContent = '上班 ' + fmtPunchClock(inAt) + ' · 在岗中 · 已工作 ' + fmtClock(liveEff);
      inBtn.textContent = '已打上班卡 ' + fmtPunchClock(inAt);
      inBtn.disabled = true;
      outBtn.textContent = '下班打卡';
      outBtn.disabled = false;
    } else {
      var eff = punchEffectiveMinutes(inAt, outAt);
      statusEl.textContent = '上班 ' + fmtPunchClock(inAt) + ' · 下班 ' + fmtPunchClock(outAt) + ' · 已工作 ' + fmtClock(eff);
      inBtn.textContent = '已打上班卡 ' + fmtPunchClock(inAt);
      inBtn.disabled = true;
      outBtn.textContent = '已打下班卡 ' + fmtPunchClock(outAt);
      outBtn.disabled = true;
    }
    if (resetBtn) resetBtn.hidden = !inAt;
    statusEl.title = '打卡工时已扣除午休时段';
  }

  function saveCfg() {
    var k = api();
    if (!k || !k.storage) return;
    k.storage.set(STORAGE_KEY, state.cfg).catch(function () {});
  }

  /* ---------- 渲染 ---------- */
  function renderCountdown() {
    var r = readRange();
    var startMin = r.startMin;
    var endMin = r.endMin;

    var now = nowMinutes();
    var label = $('hero-label');
    var pill = $('hero-pill');
    var timeEl = $('hero-time');
    var subEl = $('hero-sub');
    var fill = $('bar-fill');
    var pctEl = $('bar-pct');
    var noteEl = $('bar-note');
    var workedEl = $('tile-worked');

    var m = workMetrics(now, startMin, endMin);
    var li = m.lunch;
    var total = m.span;
    var pct = Math.max(0, Math.min(100, Math.round(m.pct * 100)));

    $('bar-start').textContent = toHHMM(startMin);
    $('bar-end').textContent = toHHMM(endMin);

    /* 进度条上的午休区间：上午结束时填充刚好走到这里，午休期间停住 */
    var lunchBar = $('bar-lunch');
    if (lunchBar) {
      if (li) {
        lunchBar.hidden = false;
        lunchBar.style.left = (((li.start - startMin) / total) * 100).toFixed(2) + '%';
        lunchBar.style.width = (((li.end - li.start) / total) * 100).toFixed(2) + '%';
        lunchBar.title = '午休 ' + toHHMM(li.start) + ' - ' + toHHMM(li.end);
      } else {
        lunchBar.hidden = true;
      }
    }
    var lunchRange = li ? '午休 ' + toHHMM(li.start) + ' - ' + toHHMM(li.end) : '';

    if (now < startMin) {
      document.body.setAttribute('data-state', 'before');
      label.textContent = '距上班';
      pill.textContent = '还没开始';
      timeEl.textContent = fmtLeft(startMin - now);
      subEl.textContent = '今天 ' + toHHMM(startMin) + ' 开始，' + toHHMM(endMin) + ' 收工' + (li ? ' · ' + lunchRange : '');
      fill.style.width = '0%';
      pctEl.textContent = '0%';
      noteEl.textContent = '还没到上班时间';
      if (workedEl) workedEl.textContent = '0小时00分';
      return;
    }

    if (now >= endMin) {
      var ot = now - endMin;
      if (state.cfg.overtime !== false) {
        document.body.setAttribute('data-state', 'overtime');
        label.textContent = '已加班';
        pill.textContent = '加班中';
        timeEl.textContent = fmtLeft(ot);
        subEl.textContent = '已到下班时间，辛苦了 · 今天累计工作 ' + fmtClock(m.total + ot);
        fill.style.width = '100%';
        pctEl.textContent = '100%';
        noteEl.textContent = '已加班 ' + fmtLeft(ot) + ' · 计入今日总时长' + (li ? '（已扣午休 ' + fmtClock(li.dur) + '）' : '');
        if (workedEl) workedEl.textContent = fmtClock(m.total + ot);
        return;
      }
      document.body.setAttribute('data-state', 'off');
      label.textContent = '今天已下班';
      pill.textContent = '收工啦';
      timeEl.textContent = '+' + fmtLeft(ot);
      subEl.textContent = '已经多待了 ' + fmtLeft(ot) + '，早点回家吧';
      fill.style.width = '100%';
      pctEl.textContent = '100%';
      noteEl.textContent = '今天的 ' + toHHMM(startMin) + ' - ' + toHHMM(endMin) + ' 已走完' + (li ? '（含午休 ' + fmtClock(li.dur) + '）' : '');
      if (workedEl) workedEl.textContent = fmtClock(m.total);
      return;
    }

    if (li && now >= li.start && now < li.end) {
      document.body.setAttribute('data-state', 'lunch');
      label.textContent = '距午休结束';
      pill.textContent = '午休中';
      timeEl.textContent = fmtLeft(li.end - now);
      subEl.textContent = lunchRange + ' 休息中 · 距离下班还有 ' + fmtLeft(endMin - now);
      fill.style.width = pct + '%';
      pctEl.textContent = pct + '%';
      noteEl.textContent = '午休中 · 已完成今天的 ' + pct + '%（午休不计入）';
      if (workedEl) workedEl.textContent = fmtClock(m.worked);
      return;
    }

    document.body.setAttribute('data-state', 'working');
    label.textContent = '距下班';
    pill.textContent = '工作中';
    timeEl.textContent = fmtLeft(endMin - now);
    if (li) {
      subEl.textContent = '预计 ' + toHHMM(endMin) + ' 收工 · ' + lunchRange + (now < li.start ? '' : ' 已休');
    } else {
      subEl.textContent = '预计 ' + toHHMM(endMin) + ' 收工';
    }
    fill.style.width = pct + '%';
    pctEl.textContent = pct + '%';
    noteEl.textContent = '已完成今天的 ' + pct + '%';
    if (workedEl) workedEl.textContent = fmtClock(m.worked);
  }

  function fmtSpanShort(ms) {
    if (ms <= 0) return '0 分钟';
    var totalMin = Math.max(1, Math.ceil(ms / 60000));
    var days = Math.floor(totalMin / 1440);
    var hours = Math.floor((totalMin % 1440) / 60);
    var mins = totalMin % 60;
    if (days > 0) return days + '天 ' + hours + '小时';
    if (hours > 0) return hours + '小时 ' + (mins < 10 ? '0' + mins : mins) + '分';
    return mins + ' 分钟';
  }

  /* ---------- 节奏指标条：本周进度 / 距周末 / 距发薪日 ---------- */
  function renderRhythm() {
    var wv = $('rhythm-week');
    if (!wv) return;
    var now = Date.now();
    var d = new Date(now);
    var day = d.getDay();
    var DAY = 86400000;

    var sinceMon = (day + 6) % 7;
    var weekStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - sinceMon, 0, 0, 0, 0).getTime();
    var weekEnd = weekStart + 7 * DAY;
    var weekPct = Math.max(0, Math.min(100, Math.round(((now - weekStart) / (weekEnd - weekStart)) * 100)));
    wv.textContent = weekPct + '%';
    var wsub = $('rhythm-week-sub');
    if (wsub) wsub.textContent = '今天周' + WEEKDAY_NAMES[day];

    var ev = $('rhythm-weekend');
    var esub = $('rhythm-weekend-sub');
    if (ev) {
      if (day === 0 || day === 6) {
        ev.textContent = '周末愉快';
        if (esub) esub.textContent = day === 6 ? '周六 · 好好休息' : '周日 · 明天要上班';
      } else {
        var sat = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (6 - day), 0, 0, 0, 0).getTime();
        ev.textContent = fmtSpanShort(sat - now);
        if (esub) esub.textContent = '周六起休息';
      }
    }

    var payDay = normalizePayday(state.cfg.payday);
    var y = d.getFullYear();
    var mo = d.getMonth();
    var today = new Date(y, mo, d.getDate(), 0, 0, 0, 0).getTime();
    function paydayAt(year, month) {
      var last = new Date(year, month + 1, 0).getDate();
      return new Date(year, month, Math.min(payDay, last), 0, 0, 0, 0);
    }
    var target = paydayAt(y, mo);
    if (target.getTime() < today) {
      var nm = mo + 1;
      var ny = y;
      if (nm > 11) {
        nm = 0;
        ny++;
      }
      target = paydayAt(ny, nm);
    }
    var daysLeft = Math.round((target.getTime() - today) / DAY);
    var pv = $('rhythm-payday');
    var psub = $('rhythm-payday-sub');
    if (pv) pv.textContent = daysLeft <= 0 ? '今天发薪' : daysLeft + ' 天';
    if (psub) psub.textContent = target.getMonth() + 1 + '月' + target.getDate() + '日';
  }

  function renderHours() {
    var wrap = $('hours');
    if (!wrap) return;
    var keys = (state.today && state.today.hourlyKeys) || [];
    var clicks = (state.today && state.today.hourlyClicks) || [];
    var values = [];
    var max = 0;
    for (var i = 0; i < 24; i++) {
      var v = (keys[i] || 0) + (clicks[i] || 0);
      values.push(v);
      if (v > max) max = v;
    }
    var hourNow = new Date().getHours();
    var html = '';
    for (var h = 0; h < 24; h++) {
      var ratio = max > 0 ? values[h] / max : 0;
      var height = values[h] > 0 ? Math.max(6, Math.round(ratio * 64)) : 3;
      var cls = 'hour-bar';
      if (values[h] > 0) cls += ' on';
      if (h === hourNow) cls += ' now';
      html += '<span class="' + cls + '" style="height:' + height + 'px" title="' + h + ':00"></span>';
    }
    wrap.innerHTML = html;
    var sub = $('hours-sub');
    if (sub) sub.textContent = max > 0 ? '峰值 ' + max + ' 次/时' : '今天还没有记录';
  }

  function renderTiles() {
    var keysEl = $('tile-keys');
    var clicksEl = $('tile-clicks');
    if (!keysEl || !clicksEl) return;
    if (!state.today) {
      keysEl.textContent = '--';
      clicksEl.textContent = '--';
      return;
    }
    keysEl.textContent = String(state.today.totalKeys || 0);
    clicksEl.textContent = String(state.today.totalClicks || 0);
  }

  function renderSwitches() {
    var remind = $('sw-remind');
    var open = $('sw-open');
    var lunch = $('sw-lunch');
    var pre = $('sw-preremind');
    var ot = $('sw-overtime');
    var sed = $('sw-sed');
    var water = $('sw-water');
    var autoPunch = $('sw-autopunch');
    if (remind) remind.setAttribute('aria-checked', state.cfg.remind ? 'true' : 'false');
    if (open) open.setAttribute('aria-checked', state.cfg.autoOpen ? 'true' : 'false');
    if (autoPunch) autoPunch.setAttribute('aria-checked', state.cfg.autoPunch !== false ? 'true' : 'false');
    if (lunch) lunch.setAttribute('aria-checked', state.cfg.lunch ? 'true' : 'false');
    if (pre) pre.setAttribute('aria-checked', state.cfg.preRemind ? 'true' : 'false');
    if (ot) ot.setAttribute('aria-checked', state.cfg.overtime !== false ? 'true' : 'false');
    if (sed) sed.setAttribute('aria-checked', state.cfg.sedRemind !== false ? 'true' : 'false');
    if (water) water.setAttribute('aria-checked', state.cfg.waterRemind !== false ? 'true' : 'false');
  }

  function renderSkin() {
    var skin = normalizeSkin(state.cfg.skin);
    state.cfg.skin = skin;
    document.body.setAttribute('data-skin', skin);
    var chips = document.querySelectorAll('[data-skin-pick]');
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute('aria-checked', chips[i].getAttribute('data-skin-pick') === skin ? 'true' : 'false');
    }
  }

  function renderInputs() {
    var s = $('in-start');
    var e = $('in-end');
    var ls = $('in-lunch-start');
    var le = $('in-lunch-end');
    if (s && document.activeElement !== s) s.value = state.cfg.start;
    if (e && document.activeElement !== e) e.value = state.cfg.end;
    if (ls && document.activeElement !== ls) ls.value = state.cfg.lunchStart;
    if (le && document.activeElement !== le) le.value = state.cfg.lunchEnd;
    if (ls) ls.disabled = !state.cfg.lunch;
    if (le) le.disabled = !state.cfg.lunch;
    var row = $('lunch-times');
    if (row) {
      if (state.cfg.lunch) row.classList.remove('is-off');
      else row.classList.add('is-off');
    }
    var leadSel = $('in-lead');
    if (leadSel) {
      var leadVal = String(normalizeLead(state.cfg.preLead));
      leadSel.value = leadVal;
      leadSel.disabled = !state.cfg.preRemind;
    }
    var preRow = $('pre-row');
    if (preRow) {
      if (state.cfg.preRemind) preRow.classList.remove('is-off');
      else preRow.classList.add('is-off');
    }
    var paySel = $('in-payday');
    if (paySel) paySel.value = String(normalizePayday(state.cfg.payday));
    var sedSel = $('in-sed');
    if (sedSel) {
      sedSel.value = String(normalizeSed(state.cfg.sedEvery));
      sedSel.disabled = state.cfg.sedRemind === false;
    }
    var sedRow = $('sed-row');
    if (sedRow) {
      if (state.cfg.sedRemind === false) sedRow.classList.add('is-off');
      else sedRow.classList.remove('is-off');
    }
    var waterSel = $('in-water');
    if (waterSel) {
      waterSel.value = String(normalizeWater(state.cfg.waterEvery));
      waterSel.disabled = state.cfg.waterRemind === false;
    }
    var waterRow = $('water-row');
    if (waterRow) {
      if (state.cfg.waterRemind === false) waterRow.classList.add('is-off');
      else waterRow.classList.remove('is-off');
    }
    syncTimeButtons();
  }

  function renderAll() {
    renderSkin();
    renderCountdown();
    renderRhythm();
    renderPunch();
    renderTiles();
    renderHours();
    renderSwitches();
    renderInputs();
  }

  /* ---------- 交互 ---------- */
  function applyAndPersist() {
    saveCfg();
    syncWorkdayConfig();
    syncAllReminders();
    renderAll();
    syncDock(true);
  }

  function bind() {
    var s = $('in-start');
    var e = $('in-end');
    var ls = $('in-lunch-start');
    var le = $('in-lunch-end');

    function syncInputs() {
      if (s) s.value = state.cfg.start;
      if (e) e.value = state.cfg.end;
      if (ls) ls.value = state.cfg.lunchStart;
      if (le) le.value = state.cfg.lunchEnd;
      syncTimeButtons();
    }

    bindTimePicker();

    function lunchFits(startMin, endMin) {
      var lstart = toMin(state.cfg.lunchStart);
      var lend = toMin(state.cfg.lunchEnd);
      return lstart !== null && lend !== null && lstart > startMin && lend < endMin && lend > lstart;
    }

    function onTimeChange() {
      var startMin = toMin(s.value);
      var endMin = toMin(e.value);
      if (startMin === null || endMin === null) {
        showToast('时间格式不对，请重新选择');
        syncInputs();
        return;
      }
      if (endMin <= startMin) {
        endMin = startMin + 60;
        showToast('下班时间不能早于上班时间，已顺延 1 小时');
      }
      state.cfg.start = toHHMM(startMin);
      state.cfg.end = toHHMM(endMin);
      var lunchOff = false;
      if (state.cfg.lunch && !lunchFits(startMin, endMin)) {
        state.cfg.lunch = false;
        lunchOff = true;
      }
      applyAndPersist();
      syncInputs();
      showToast(
        '已保存：' + state.cfg.start + ' - ' + state.cfg.end +
          (lunchOff ? '（新时段放不下午休，已关闭中午休息）' : state.cfg.lunch ? ' · 午休 ' + state.cfg.lunchStart + ' - ' + state.cfg.lunchEnd : '')
      );
    }

    function onLunchChange() {
      var startMin = toMin(state.cfg.start);
      var endMin = toMin(state.cfg.end);
      if (startMin === null) startMin = toMin(DEFAULT_CFG.start);
      if (endMin === null) endMin = toMin(DEFAULT_CFG.end);
      if (endMin <= startMin) endMin = startMin + 60;
      var lstart = toMin(ls.value);
      var lend = toMin(le.value);
      if (lstart === null || lend === null) {
        showToast('午休时间格式不对，请重新选择');
        syncInputs();
        return;
      }
      if (lend <= lstart) {
        showToast('午休结束时间要晚于开始时间');
        syncInputs();
        return;
      }
      if (lstart <= startMin || lend >= endMin) {
        showToast('午休时间需要在上班和下班时间之间');
        syncInputs();
        return;
      }
      state.cfg.lunchStart = toHHMM(lstart);
      state.cfg.lunchEnd = toHHMM(lend);
      state.cfg.lunch = true;
      applyAndPersist();
      syncInputs();
      showToast('已保存午休：' + state.cfg.lunchStart + ' - ' + state.cfg.lunchEnd);
    }

    if (s) s.addEventListener('change', onTimeChange);
    if (e) e.addEventListener('change', onTimeChange);
    if (ls) ls.addEventListener('change', onLunchChange);
    if (le) le.addEventListener('change', onLunchChange);

    var lunchSw = $('sw-lunch');
    if (lunchSw) {
      lunchSw.addEventListener('click', function () {
        if (state.cfg.lunch) {
          state.cfg.lunch = false;
          applyAndPersist();
          showToast('已关闭中午休息');
          return;
        }
        var startMin = toMin(state.cfg.start);
        var endMin = toMin(state.cfg.end);
        if (startMin === null) startMin = toMin(DEFAULT_CFG.start);
        if (endMin === null) endMin = toMin(DEFAULT_CFG.end);
        if (endMin <= startMin) endMin = startMin + 60;
        if (!lunchFits(startMin, endMin)) {
          var sug = suggestLunch(startMin, endMin);
          if (!sug) {
            showToast('当前上下班时间放不下午休，先把时间拉开一些');
            return;
          }
          state.cfg.lunchStart = toHHMM(sug.start);
          state.cfg.lunchEnd = toHHMM(sug.end);
        }
        state.cfg.lunch = true;
        applyAndPersist();
        showToast('已开启中午休息：' + state.cfg.lunchStart + ' - ' + state.cfg.lunchEnd);
      });
    }

    var remind = $('sw-remind');
    if (remind) {
      remind.addEventListener('click', function () {
        state.cfg.remind = !state.cfg.remind;
        applyAndPersist();
        showToast(state.cfg.remind ? '到点会提醒你' : '已关闭到点提醒');
      });
    }

    var open = $('sw-open');
    if (open) {
      open.addEventListener('click', function () {
        state.cfg.autoOpen = !state.cfg.autoOpen;
        applyAndPersist();
        showToast(state.cfg.autoOpen ? '提醒时会顺便打开面板' : '提醒时不再自动打开面板');
      });
    }

    var preSw = $('sw-preremind');
    if (preSw) {
      preSw.addEventListener('click', function () {
        if (!state.cfg.preRemind) {
          var r0 = readRange();
          if (r0.endMin - normalizeLead(state.cfg.preLead) <= 0) {
            showToast('下班时间太早，预告时间无效，先把下班时间调晚一点');
            return;
          }
        }
        state.cfg.preRemind = !state.cfg.preRemind;
        applyAndPersist();
        showToast(
          state.cfg.preRemind
            ? '已开启下班前 ' + normalizeLead(state.cfg.preLead) + ' 分钟预告'
            : '已关闭下班前预告'
        );
      });
    }

    var leadSel = $('in-lead');
    if (leadSel) {
      leadSel.addEventListener('change', function () {
        var lead = normalizeLead(leadSel.value);
        var r1 = readRange();
        if (state.cfg.preRemind && r1.endMin - lead <= 0) {
          showToast('当前下班时间太早，放不下 ' + lead + ' 分钟预告');
          leadSel.value = String(normalizeLead(state.cfg.preLead));
          return;
        }
        state.cfg.preLead = lead;
        applyAndPersist();
        showToast('已设置：下班前 ' + lead + ' 分钟预告');
      });
    }

    var otSw = $('sw-overtime');
    if (otSw) {
      otSw.addEventListener('click', function () {
        state.cfg.overtime = state.cfg.overtime === false;
        applyAndPersist();
        showToast(state.cfg.overtime ? '已开启加班模式：到点后继续计加班' : '已关闭加班模式');
      });
    }

    var paySel = $('in-payday');
    if (paySel) {
      if (!paySel.options.length) {
        for (var d = 1; d <= 31; d++) {
          var opt = document.createElement('option');
          opt.value = String(d);
          opt.textContent = d + ' 日';
          paySel.appendChild(opt);
        }
      }
      paySel.value = String(normalizePayday(state.cfg.payday));
      paySel.addEventListener('change', function () {
        state.cfg.payday = normalizePayday(paySel.value);
        paySel.value = String(state.cfg.payday);
        saveCfg();
        renderRhythm();
        showToast('发薪日已设为每月 ' + state.cfg.payday + ' 日');
      });
    }

    var sedSw = $('sw-sed');
    if (sedSw) {
      sedSw.addEventListener('click', function () {
        state.cfg.sedRemind = state.cfg.sedRemind === false;
        applyAndPersist();
        showToast(
          state.cfg.sedRemind
            ? '已开启久坐提醒：每 ' + normalizeSed(state.cfg.sedEvery) + ' 分钟'
            : '已关闭久坐提醒'
        );
      });
    }

    var sedSel = $('in-sed');
    if (sedSel) {
      sedSel.addEventListener('change', function () {
        var n = normalizeSed(sedSel.value);
        state.cfg.sedEvery = n;
        applyAndPersist();
        showToast('久坐提醒间隔已设为 ' + n + ' 分钟');
      });
    }

    var waterSw = $('sw-water');
    if (waterSw) {
      waterSw.addEventListener('click', function () {
        state.cfg.waterRemind = state.cfg.waterRemind === false;
        applyAndPersist();
        showToast(
          state.cfg.waterRemind
            ? '已开启喝水提醒：每 ' + normalizeWater(state.cfg.waterEvery) + ' 分钟'
            : '已关闭喝水提醒'
        );
      });
    }

    var waterSel = $('in-water');
    if (waterSel) {
      waterSel.addEventListener('change', function () {
        var n = normalizeWater(waterSel.value);
        state.cfg.waterEvery = n;
        applyAndPersist();
        showToast('喝水提醒间隔已设为 ' + n + ' 分钟');
      });
    }

    var punchIn = $('punch-in');
    if (punchIn) {
      punchIn.addEventListener('click', function () {
        if (state.punch.inAt && state.punch.date === todayIso()) return;
        state.punch = { date: todayIso(), inAt: Date.now(), outAt: 0 };
        savePunch();
        renderPunch();
        showToast('上班打卡成功：' + fmtPunchClock(state.punch.inAt));
      });
    }

    var punchOut = $('punch-out');
    if (punchOut) {
      punchOut.addEventListener('click', function () {
        if (!state.punch.inAt || state.punch.date !== todayIso() || state.punch.outAt) return;
        var outTs = Math.max(Date.now(), state.punch.inAt);
        state.punch.outAt = outTs;
        savePunch();
        renderPunch();
        showToast(
          '下班打卡成功：' + fmtPunchClock(outTs) + ' · 今日已工作 ' + fmtClock(punchEffectiveMinutes(state.punch.inAt, outTs))
        );
      });
    }

    var punchReset = $('punch-reset');
    if (punchReset) {
      punchReset.addEventListener('click', function () {
        state.punch = { date: '', inAt: 0, outAt: 0 };
        state.autoSkipDate = todayIso();
        savePunch();
        renderPunch();
        showToast('已重置今日打卡');
      });
    }

    var autoSw = $('sw-autopunch');
    if (autoSw) {
      autoSw.addEventListener('click', function () {
        state.cfg.autoPunch = state.cfg.autoPunch === false;
        if (state.cfg.autoPunch) state.autoSkipDate = '';
        saveCfg();
        renderSwitches();
        if (state.cfg.autoPunch && autoPunchIfNeeded()) {
          showToast('已开启自动打上班卡：' + fmtPunchClock(state.punch.inAt));
          return;
        }
        showToast(state.cfg.autoPunch ? '已开启：小猫出现自动打上班卡' : '已关闭自动上班打卡，改为手工打卡');
      });
    }

    var chips = document.querySelectorAll('.chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].addEventListener('click', function (ev) {
        var mode = ev.currentTarget.getAttribute('data-shift');
        if (mode === 'early') {
          var startMin = toMin(state.cfg.start) || toMin(DEFAULT_CFG.start);
          var endMin = (toMin(state.cfg.end) || toMin(DEFAULT_CFG.end)) - 30;
          if (endMin <= startMin) {
            showToast('再提前就比上班还早了');
            return;
          }
          state.cfg.end = toHHMM(endMin);
          if (state.cfg.lunch && !lunchFits(startMin, endMin)) {
            state.cfg.lunch = false;
          }
        } else if (mode === 'lunch') {
          var st = toMin(state.cfg.start) || toMin(DEFAULT_CFG.start);
          var en = toMin(state.cfg.end) || toMin(DEFAULT_CFG.end);
          var dls = toMin(DEFAULT_CFG.lunchStart);
          var dle = toMin(DEFAULT_CFG.lunchEnd);
          if (!(dls > st && dle < en)) {
            showToast('当前上下班时间放不下 12:00 - 13:00，请先调整上下班时间');
            return;
          }
          state.cfg.lunch = true;
          state.cfg.lunchStart = DEFAULT_CFG.lunchStart;
          state.cfg.lunchEnd = DEFAULT_CFG.lunchEnd;
        } else {
          state.cfg.start = DEFAULT_CFG.start;
          state.cfg.end = DEFAULT_CFG.end;
          state.cfg.lunch = DEFAULT_CFG.lunch;
          state.cfg.lunchStart = DEFAULT_CFG.lunchStart;
          state.cfg.lunchEnd = DEFAULT_CFG.lunchEnd;
        }
        applyAndPersist();
        showToast('已调整为 ' + state.cfg.start + ' - ' + state.cfg.end + (state.cfg.lunch ? ' · 午休 ' + state.cfg.lunchStart + ' - ' + state.cfg.lunchEnd : ''));
      });
    }

    var skinBtns = document.querySelectorAll('[data-skin-pick]');
    for (var j = 0; j < skinBtns.length; j++) {
      skinBtns[j].addEventListener('click', function (ev) {
        var next = normalizeSkin(ev.currentTarget.getAttribute('data-skin-pick'));
        if (next === state.cfg.skin) return;
        state.cfg.skin = next;
        saveCfg();
        renderSkin();
        showToast('已切换皮肤：' + SKIN_NAMES[next]);
      });
    }

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        if (autoPunchIfNeeded()) showToast('小猫出现，已自动打上班卡：' + fmtPunchClock(state.punch.inAt));
        renderAll();
        refreshToday();
      }
    });
  }

  /* ---------- 数据 ---------- */
  function refreshToday() {
    var k = api();
    if (!k || !k.activity || typeof k.activity.getDay !== 'function') {
      renderTiles();
      renderHours();
      return Promise.resolve();
    }
    return k.activity
      .getDay(null)
      .then(function (day) {
        state.today = day || null;
        renderTiles();
        renderHours();
      })
      .catch(function () {
        state.today = null;
        renderTiles();
        renderHours();
      });
  }

  function listenEvents() {
    var k = api();
    if (!k || typeof k.on !== 'function') return;
    k.on('activity-tick', function (day) {
      if (day && typeof day === 'object') {
        state.today = day;
        renderTiles();
        renderHours();
      }
    });
    k.on('pet-changed', function (meta) {
      if (meta && meta.name) {
        state.petName = String(meta.name);
      }
    });
  }

  function startTimer() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = window.setInterval(function () {
      renderCountdown();
      renderRhythm();
      renderPunch();
      tickAutoPunch();
      syncDock(false);
    }, TICK_MS);
  }

  async function boot() {
    bind();

    var k = api();
    if (k && typeof k.ready === 'function') {
      try {
        var info = await k.ready();
        if (info && info.locale) state.locale = String(info.locale);
        if (info && info.petMeta && info.petMeta.name) state.petName = String(info.petMeta.name);
      } catch (err) {
        /* 宿主握手失败也照常本地运行 */
      }
    }

    if (k && k.storage) {
      try {
        var saved = await k.storage.get(STORAGE_KEY);
        if (saved && typeof saved === 'object') {
          var lsMin = toMin(saved.lunchStart);
          var leMin = toMin(saved.lunchEnd);
          state.cfg = {
            start: typeof saved.start === 'string' ? saved.start : DEFAULT_CFG.start,
            end: typeof saved.end === 'string' ? saved.end : DEFAULT_CFG.end,
            remind: saved.remind !== false,
            autoOpen: saved.autoOpen === true,
            autoPunch: saved.autoPunch !== false,
            lunch: saved.lunch !== false,
            lunchStart: lsMin !== null ? toHHMM(lsMin) : DEFAULT_CFG.lunchStart,
            lunchEnd: leMin !== null ? toHHMM(leMin) : DEFAULT_CFG.lunchEnd,
            skin: normalizeSkin(saved.skin),
            preRemind: saved.preRemind !== false,
            preLead: normalizeLead(saved.preLead),
            overtime: saved.overtime !== false,
            payday: normalizePayday(saved.payday),
            sedRemind: saved.sedRemind !== false,
            sedEvery: normalizeSed(saved.sedEvery),
            waterRemind: saved.waterRemind !== false,
            waterEvery: normalizeWater(saved.waterEvery)
          };
          var rs = toMin(state.cfg.start);
          var re = toMin(state.cfg.end);
          if (rs !== null && re !== null && re > rs && state.cfg.lunch) {
            var l1 = toMin(state.cfg.lunchStart);
            var l2 = toMin(state.cfg.lunchEnd);
            if (l1 === null || l2 === null || l1 <= rs || l2 >= re || l2 <= l1) state.cfg.lunch = false;
          }
        }
      } catch (err) {
        /* 读不到就用默认值 */
      }
    }

    if (k && k.storage && typeof k.storage.get === 'function') {
      try {
        var savedPunch = await k.storage.get(PUNCH_KEY);
        if (
          savedPunch &&
          typeof savedPunch === 'object' &&
          savedPunch.date === todayIso() &&
          typeof savedPunch.inAt === 'number' &&
          savedPunch.inAt > 0
        ) {
          state.punch = {
            date: savedPunch.date,
            inAt: savedPunch.inAt,
            outAt: typeof savedPunch.outAt === 'number' && savedPunch.outAt >= savedPunch.inAt ? savedPunch.outAt : 0
          };
        }
      } catch (err) {
        /* 读不到打卡记录就按未打卡 */
      }
    }

    var autoPunched = autoPunchIfNeeded();
    renderAll();
    if (autoPunched) {
      showToast('小猫出现，已自动打上班卡：' + fmtPunchClock(state.punch.inAt));
    }
    syncDock(true);
    startTimer();
    syncWorkdayConfig();
    syncAllReminders();
    refreshToday();
    listenEvents();
    window.addEventListener('beforeunload', handleWindowUnload);
    window.addEventListener('pagehide', handleWindowUnload);

    if (k && k.activity && typeof k.activity.getWorkdayConfig === 'function') {
      k.activity
        .getWorkdayConfig()
        .then(function (cfg) {
          if (cfg && cfg.enabled === false && state.cfg.remind) {
            /* 宿主侧被关过，按技能自己的设置重新打开 */
            syncWorkdayConfig();
          }
        })
        .catch(function () {});
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();