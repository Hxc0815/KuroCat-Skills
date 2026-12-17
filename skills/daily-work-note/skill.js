(function () {
  'use strict';

  var STORE_KEY = 'daily-note-v1';
  var REMINDER_ID = 'daily-note-remind';
  var MAX_TEXT = 200;
  var MAX_TASKS_PER_DAY = 100;
  var MAX_DAYS = 180;
  var STORE_BUDGET = 380 * 1024; /* 估算字节预算，给 512 KB 上限留足余量 */
  var WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  var FONT = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';

  var state = {
    days: {},
    prefs: { remind: true, remindTime: '17:25', react: true },
    cur: todayKey(),
    autoFollow: true,
    calOpen: false,
    calY: 0,
    calM: 0,
    editingId: null,
    editCommit: null,
    locale: 'zh-CN',
    catUrl: '',
    dockSig: '',
    fired: {},
    tickTimer: null
  };

  function api() {
    return (typeof window !== 'undefined' && window.KuroSkill) || null;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  function clip(text, max) {
    var s = String(text == null ? '' : text);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)) + '…';
  }

  function uid() {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function byteLen(str) {
    try {
      return new TextEncoder().encode(str).length;
    } catch (e) {
      return str.length * 3;
    }
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function keyToDate(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function shiftKey(key, delta) {
    var dt = keyToDate(key) || new Date();
    dt.setDate(dt.getDate() + delta);
    return dt.getFullYear() + '-' + pad2(dt.getMonth() + 1) + '-' + pad2(dt.getDate());
  }

  function toMin(hm) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(hm || ''));
    if (!m) return null;
    var h = Number(m[1]);
    var mi = Number(m[2]);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }

  function curItems() {
    if (!state.days[state.cur]) state.days[state.cur] = [];
    return state.days[state.cur];
  }

  function countDay(key) {
    var list = state.days[key] || [];
    var done = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].done) done++;
    }
    return { total: list.length, done: done };
  }

  function findTask(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  function firstPending(key) {
    var list = state.days[key] || [];
    for (var i = 0; i < list.length; i++) {
      if (!list[i].done) return list[i].text;
    }
    return '';
  }

  /* ---------------- 宿主桥接 ---------------- */

  function react(action, ms) {
    if (!state.prefs.react) return;
    var ks = api();
    if (!ks || !ks.pet || typeof ks.pet.react !== 'function') return;
    try {
      var r = ks.pet.react(action, ms ? { durationMs: ms } : {});
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  function sfx(name) {
    if (!state.prefs.react) return;
    var ks = api();
    if (!ks || !ks.pet || typeof ks.pet.playSfx !== 'function') return;
    try {
      var r = ks.pet.playSfx(name);
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  function showBubble(payload) {
    var ks = api();
    if (!ks || !ks.bubble || typeof ks.bubble.show !== 'function') return;
    try {
      var r = ks.bubble.show(payload);
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  /* ---------------- 存取 ---------------- */

  function sanitize(raw) {
    var days = {};
    if (raw && typeof raw === 'object' && raw.days && typeof raw.days === 'object') {
      var keys = Object.keys(raw.days);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
        var arr = raw.days[k];
        if (!Array.isArray(arr)) continue;
        var list = [];
        for (var j = 0; j < arr.length && list.length < MAX_TASKS_PER_DAY; j++) {
          var it = arr[j];
          if (!it || typeof it !== 'object') continue;
          var text = clip(String(it.text == null ? '' : it.text).trim(), MAX_TEXT);
          if (!text) continue;
          list.push({
            id: typeof it.id === 'string' && it.id ? it.id : uid(),
            text: text,
            done: it.done === true,
            created: typeof it.created === 'string' ? it.created : ''
          });
        }
        if (list.length) days[k] = list;
      }
    }
    state.days = days;
    var p = raw && typeof raw === 'object' && raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
    state.prefs.remind = p.remind !== false;
    state.prefs.react = p.react !== false;
    state.prefs.remindTime = /^\d{2}:\d{2}$/.test(p.remindTime || '') && toMin(p.remindTime) !== null ? p.remindTime : '17:25';
  }

  function buildPayload() {
    var today = todayKey();
    var keys = Object.keys(state.days)
      .filter(function (k) {
        return state.days[k] && state.days[k].length;
      })
      .sort()
      .reverse();
    var ti = keys.indexOf(today);
    if (ti > 0) {
      keys.splice(ti, 1);
      keys.unshift(today);
    }
    var kept = {};
    var used = 64;
    var keptCount = 0;
    for (var i = 0; i < keys.length; i++) {
      if (keptCount >= MAX_DAYS) break;
      var k = keys[i];
      var list = state.days[k].slice(0, MAX_TASKS_PER_DAY);
      var size = byteLen(JSON.stringify(list)) + k.length + 10;
      if (used + size > STORE_BUDGET) {
        if (keptCount > 0) break;
        /* 连今天这一天都超预算：从末尾裁，直到装得下 */
        while (list.length > 0 && used + byteLen(JSON.stringify(list)) + k.length + 10 > STORE_BUDGET) {
          list.pop();
        }
        if (!list.length) continue;
        size = byteLen(JSON.stringify(list)) + k.length + 10;
      }
      kept[k] = list;
      used += size;
      keptCount++;
    }
    return { v: 1, days: kept, prefs: state.prefs };
  }

  function persist() {
    var ks = api();
    if (!ks || !ks.storage || typeof ks.storage.set !== 'function') return;
    try {
      var r = ks.storage.set(STORE_KEY, buildPayload());
      if (r && typeof r.catch === 'function') {
        r.catch(function () {
          showToast('保存失败：存储空间可能不足');
        });
      }
    } catch (e) {
      showToast('保存失败：存储空间可能不足');
    }
  }

  /* ---------------- 桌面联动 ---------------- */

  function renderDock(force) {
    var ks = api();
    if (!ks || !ks.dock || typeof ks.dock.set !== 'function') return;
    var s = countDay(todayKey());
    var left = s.total - s.done;
    var payload = {
      value: s.done + '/' + s.total,
      unit: '项',
      badge: s.total === 0 ? '待办' : left === 0 ? '全部完成' : '剩 ' + left + ' 项',
      accent: s.total === 0 ? 'violet' : left === 0 ? 'lime' : 'amber',
      tooltip:
        s.total === 0
          ? '今日便签还是空的 · 点开写一条'
          : '今日便签：已完成 ' + s.done + ' / ' + s.total + (left > 0 ? ' · 还剩 ' + left + ' 项' : ' · 全部完成'),
      progress: s.total > 0 ? s.done / s.total : 0
    };
    var sig = JSON.stringify(payload);
    if (!force && sig === state.dockSig) return;
    state.dockSig = sig;
    try {
      var r = ks.dock.set(payload);
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  function removeReminder() {
    var ks = api();
    if (!ks || !ks.reminder || typeof ks.reminder.remove !== 'function') return;
    try {
      var r = ks.reminder.remove(REMINDER_ID);
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  function reminderCopy() {
    var key = todayKey();
    var s = countDay(key);
    var left = s.total - s.done;
    var first = firstPending(key);
    return {
      left: left,
      title: left > 0 ? '今日便签还有 ' + left + ' 项没完成' : '今天的便签都完成啦，收工！',
      sub: left > 0 ? '还没打勾：' + clip(first, 36) + (left > 1 ? ' 等 ' + left + ' 项' : '') : '下班前记得回顾一下今天'
    };
  }

  function syncReminder() {
    var ks = api();
    if (!ks || !ks.reminder || typeof ks.reminder.set !== 'function') return;
    if (!state.prefs.remind) {
      removeReminder();
      return;
    }
    var c = reminderCopy();
    try {
      var r = ks.reminder.set({
        id: REMINDER_ID,
        kind: 'daily',
        enabled: true,
        time: state.prefs.remindTime,
        title: c.title,
        sub: c.sub,
        icon: '📝',
        accent: c.left > 0 ? 'amber' : 'lime',
        actionLabel: '打开便签',
        ttlMs: 16000,
        reaction: 'curious',
        sfx: 'notice'
      });
      if (r && typeof r.catch === 'function') r.catch(function () {});
    } catch (e) {}
  }

  function syncDesk() {
    renderDock(false);
    syncReminder();
  }

  /* ---------------- 渲染 ---------------- */

  function renderPrefs() {
    var swR = $('sw-remind');
    var swC = $('sw-react');
    var t = $('set-time');
    if (swR) swR.setAttribute('aria-checked', state.prefs.remind ? 'true' : 'false');
    if (swC) swC.setAttribute('aria-checked', state.prefs.react ? 'true' : 'false');
    if (t && document.activeElement !== t) t.value = state.prefs.remindTime;
  }

  function renderDate() {
    var el = $('date-txt') || $('date');
    if (!el) return;
    var dt = keyToDate(state.cur);
    if (!dt) {
      el.textContent = state.cur;
      return;
    }
    var label = dt.getMonth() + 1 + '月' + dt.getDate() + '日 ' + WEEK[dt.getDay()];
    if (state.cur === todayKey()) label += ' · 今天';
    el.textContent = label;
    var todayBtn = $('today');
    if (todayBtn) todayBtn.disabled = state.cur === todayKey();
  }

  function renderProgress() {
    var s = countDay(state.cur);
    var pct = s.total > 0 ? Math.round((s.done / s.total) * 100) : 0;
    var fill = $('progress-fill');
    if (fill) fill.style.width = pct + '%';
    var pt = $('progress-text');
    if (pt) pt.textContent = s.done + ' / ' + s.total;
    var countEl = $('count');
    if (countEl) countEl.textContent = '已完成 ' + s.done + '/' + s.total;
    var clearEl = $('clear');
    if (clearEl) clearEl.disabled = s.done === 0;
  }

  function finishEdit(ok) {
    if (typeof state.editCommit === 'function') {
      var fn = state.editCommit;
      fn(ok);
    }
  }

  function renderList() {
    var listEl = $('list');
    if (!listEl) return;
    var items = curItems();
    listEl.textContent = '';
    var emptyEl = $('empty');
    if (emptyEl) emptyEl.classList.toggle('on', items.length === 0);

    for (var i = 0; i < items.length; i++) {
      (function (task) {
        var li = document.createElement('li');
        li.className = 'row' + (task.done ? ' done' : '');
        li.setAttribute('data-id', task.id);

        var tick = document.createElement('button');
        tick.type = 'button';
        tick.className = 'tick';
        tick.textContent = '✓';
        tick.title = task.done ? '取消完成' : '标记完成';
        tick.setAttribute('aria-pressed', task.done ? 'true' : 'false');
        tick.setAttribute('aria-label', task.done ? '取消完成' : '标记完成');
        tick.addEventListener('click', function () {
          toggleTask(task.id);
        });
        li.appendChild(tick);

        if (state.editingId === task.id) {
          var input = document.createElement('input');
          input.type = 'text';
          input.className = 'edit';
          input.maxLength = MAX_TEXT;
          input.value = task.text;
          input.setAttribute('aria-label', '修改事项');
          var commit = function (ok) {
            if (state.editingId !== task.id) return;
            state.editingId = null;
            if (state.editCommit === commit) state.editCommit = null;
            if (ok) {
              var val = input.value.trim();
              if (val) task.text = clip(val, MAX_TEXT);
            }
            persist();
            renderAll();
            syncDesk();
          };
          state.editCommit = commit;
          input.addEventListener('keydown', function (ev) {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commit(true);
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              commit(false);
            }
            ev.stopPropagation();
          });
          input.addEventListener('blur', function () {
            commit(true);
          });
          li.appendChild(input);
          window.setTimeout(function () {
            if (document.body.contains(input)) {
              input.focus();
              input.select();
            }
          }, 0);
        } else {
          var txt = document.createElement('div');
          txt.className = 'txt';
          txt.textContent = task.text;
          txt.title = '单击修改';
          txt.addEventListener('click', function () {
            if (state.editingId) return;
            state.editingId = task.id;
            renderList();
          });
          li.appendChild(txt);
        }

        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'del';
        del.textContent = '✕';
        del.title = '删除';
        del.setAttribute('aria-label', '删除');
        del.addEventListener('click', function () {
          removeTask(task.id);
        });
        li.appendChild(del);

        listEl.appendChild(li);
      })(items[i]);
    }
  }

  /* ---------------- 月历 ---------------- */

  function dayKeyOf(y, m, d) {
    return y + '-' + pad2(m + 1) + '-' + pad2(d);
  }

  function calMonthInit() {
    var dt = keyToDate(state.cur) || new Date();
    state.calY = dt.getFullYear();
    state.calM = dt.getMonth();
  }

  function calDayState(key) {
    var s = countDay(key);
    if (s.total === 0) return { cls: '', tip: '没记录' };
    if (s.done === s.total) return { cls: 'green', tip: '全部完成 ' + s.done + '/' + s.total };
    return { cls: 'gray', tip: '未完成 ' + (s.total - s.done) + ' 项（' + s.done + '/' + s.total + '）' };
  }

  function renderCal() {
    var cal = $('cal');
    if (!cal || cal.hidden) return;
    var title = $('cal-title');
    if (title) title.textContent = state.calY + '年' + (state.calM + 1) + '月';
    var grid = $('cal-grid');
    if (!grid) return;
    grid.textContent = '';
    var first = new Date(state.calY, state.calM, 1);
    var offset = (first.getDay() + 6) % 7; /* 周一开头 */
    var daysInMonth = new Date(state.calY, state.calM + 1, 0).getDate();
    var total = Math.ceil((offset + daysInMonth) / 7) * 7;
    var tKey = todayKey();
    for (var i = 0; i < total; i++) {
      var day = i - offset + 1;
      if (day < 1 || day > daysInMonth) {
        var blank = document.createElement('span');
        blank.className = 'cal-day blank';
        grid.appendChild(blank);
        continue;
      }
      (function (d) {
        var key = dayKeyOf(state.calY, state.calM, d);
        var ds = calDayState(key);
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cal-day' + (key === state.cur ? ' sel' : '') + (key === tKey ? ' today' : '');
        btn.setAttribute('data-key', key);
        var lbl = state.calM + 1 + '月' + d + '日' + (key === tKey ? ' · 今天' : '') + ' · ' + ds.tip;
        btn.title = lbl;
        btn.setAttribute('aria-label', lbl);
        if (key === state.cur) btn.setAttribute('aria-current', 'date');
        var n = document.createElement('span');
        n.className = 'n';
        n.textContent = '' + d;
        btn.appendChild(n);
        var dot = document.createElement('span');
        dot.className = 'dot' + (ds.cls ? ' ' + ds.cls : '');
        if (!ds.cls) dot.style.visibility = 'hidden';
        btn.appendChild(dot);
        btn.addEventListener('click', function () {
          closeCal();
          goto(key);
        });
        grid.appendChild(btn);
      })(day);
    }
    var calToday = $('cal-today');
    if (calToday) calToday.disabled = state.cur === tKey;
  }

  function openCal() {
    var cal = $('cal');
    if (!cal) return;
    calMonthInit();
    cal.hidden = false;
    state.calOpen = true;
    var btn = $('date');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    renderCal();
  }

  function closeCal() {
    var cal = $('cal');
    if (!cal || cal.hidden) return;
    cal.hidden = true;
    state.calOpen = false;
    var btn = $('date');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleCal() {
    if (state.calOpen) closeCal();
    else openCal();
  }

  function renderAll() {
    renderDate();
    renderList();
    renderProgress();
    renderPrefs();
    renderCal();
  }

  function showToast(text) {
    var el = $('toast');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    window.clearTimeout(showToast._t);
    showToast._t = window.setTimeout(function () {
      el.hidden = true;
    }, 1900);
  }

  /* ---------------- 操作 ---------------- */

  function toggleTask(id) {
    if (state.editingId) {
      finishEdit(true);
      return;
    }
    var items = curItems();
    var task = findTask(items, id);
    if (!task) return;
    task.done = !task.done;
    var key = state.cur;
    if (!task.done) delete state.fired['all|' + key];
    persist();
    renderAll();
    if (task.done) {
      react('happy', 1600);
      sfx('chime');
      if (key === todayKey()) {
        var s = countDay(key);
        if (s.total > 0 && s.done === s.total && !state.fired['all|' + key]) {
          state.fired['all|' + key] = 1;
          showBubble({
            title: '今日便签全部完成！',
            sub: '今天 ' + s.total + ' 项全部打勾，干得漂亮',
            icon: '🎉',
            accent: 'lime',
            ttlMs: 14000
          });
          react('cheer', 2200);
          sfx('chime');
        }
      }
    }
    syncDesk();
  }

  function removeTask(id) {
    if (state.editingId) {
      finishEdit(true);
      return;
    }
    var items = curItems();
    var before = items.length;
    var left = items.filter(function (t) {
      return t.id !== id;
    });
    if (left.length === before) return;
    state.days[state.cur] = left;
    persist();
    renderAll();
    syncDesk();
  }

  function addTask() {
    var inputEl = $('input');
    if (!inputEl) return;
    var text = clip(inputEl.value.trim(), MAX_TEXT);
    if (!text) {
      inputEl.focus();
      return;
    }
    if (state.editingId) finishEdit(true);
    var items = curItems();
    if (items.length >= MAX_TASKS_PER_DAY) {
      showToast('这一天最多记 ' + MAX_TASKS_PER_DAY + ' 项');
      return;
    }
    items.push({
      id: uid(),
      text: text,
      done: false,
      created: new Date().toISOString().slice(0, 19)
    });
    inputEl.value = '';
    persist();
    renderAll();
    syncDesk();
    var wrap = $('listwrap');
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
    inputEl.focus();
  }

  function clearDone() {
    if (state.editingId) finishEdit(true);
    var key = state.cur;
    var items = state.days[key] || [];
    var left = items.filter(function (t) {
      return !t.done;
    });
    if (left.length === items.length) {
      showToast('还没有已完成的项目');
      return;
    }
    state.days[key] = left;
    persist();
    renderAll();
    syncDesk();
    showToast('已清空已完成项目');
  }

  function goto(key) {
    if (state.editingId) finishEdit(true);
    state.cur = key;
    state.autoFollow = key === todayKey();
    if (state.calOpen) calMonthInit();
    renderAll();
  }

  /* ---------------- 定时检查 ---------------- */

  function tick() {
    var key = todayKey();
    if (state.autoFollow && key !== state.cur) {
      if (state.editingId) finishEdit(true);
      state.cur = key;
      state.autoFollow = true;
      renderAll();
      syncDesk();
    }

    var ks = api();
    var hostRemind = !!(ks && ks.reminder && typeof ks.reminder.set === 'function');
    if (hostRemind || !state.prefs.remind) return;

    /* 宿主不支持托管提醒时，窗口内到点兜底提醒一次 */
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var rMin = toMin(state.prefs.remindTime);
    var flag = 'remind|' + key;
    if (rMin === null || nowMin < rMin || nowMin > rMin + 60 || state.fired[flag]) return;
    state.fired[flag] = 1;
    var c = reminderCopy();
    showBubble({
      title: c.title,
      sub: c.sub,
      icon: '📝',
      accent: c.left > 0 ? 'amber' : 'lime',
      ttlMs: 16000
    });
    react('curious', 2000);
    sfx('notice');
  }

  /* ---------------- 猫咪抓拍 ---------------- */

  function captureCat() {
    var ks = api();
    if (!ks || !ks.pet || typeof ks.pet.captureSnapshot !== 'function') return Promise.resolve();
    var p;
    try {
      p = ks.pet.captureSnapshot({ pose: 'current', width: 256, height: 256 });
    } catch (e) {
      return Promise.resolve();
    }
    return Promise.resolve(p)
      .then(function (res) {
        if (res && res.dataUrl) {
          state.catUrl = res.dataUrl;
          var img = $('cat-img');
          var fb = $('cat-fallback');
          if (img) {
            img.src = res.dataUrl;
            img.hidden = false;
          }
          if (fb) fb.hidden = true;
        }
      })
      .catch(function () {});
  }

  /* ---------------- 分享图 ---------------- */

  function rrect(ctx, x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arcTo(x + w, y, x + w, y + rr, rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    ctx.lineTo(x + rr, y + h);
    ctx.arcTo(x, y + h, x, y + h - rr, rr);
    ctx.lineTo(x, y + rr);
    ctx.arcTo(x, y, x + rr, y, rr);
    ctx.closePath();
  }

  function wrapText(ctx, text, maxWidth, maxLines) {
    var lines = [];
    var cur = '';
    var truncated = false;
    var s = String(text == null ? '' : text);
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === '\n') ch = ' ';
      if (ctx.measureText(cur + ch).width > maxWidth && cur) {
        if (lines.length === maxLines - 1) {
          truncated = true;
          break;
        }
        lines.push(cur);
        cur = ch;
      } else {
        cur += ch;
      }
    }
    if (truncated) {
      while (cur.length > 0 && ctx.measureText(cur + '…').width > maxWidth) {
        cur = cur.slice(0, -1);
      }
      cur += '…';
    }
    if (cur || lines.length === 0) lines.push(cur);
    return lines;
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        reject(new Error('image load failed'));
      };
      img.src = src;
    });
  }

  function drawPoster() {
    return new Promise(function (resolve, reject) {
      try {
        var W = 1080;
        var H = 1440;
        var cv = document.createElement('canvas');
        cv.width = W;
        cv.height = H;
        var ctx = cv.getContext('2d');
        var key = state.cur;
        var items = state.days[key] || [];
        var s = countDay(key);
        var dt = keyToDate(key);
        var dateLabel = dt ? dt.getMonth() + 1 + '月' + dt.getDate() + '日 · ' + WEEK[dt.getDay()] : key;

        var bg = ctx.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, '#1d2126');
        bg.addColorStop(0.5, '#16181b');
        bg.addColorStop(1, '#101215');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        var glow = ctx.createRadialGradient(120, 80, 10, 120, 80, 540);
        glow.addColorStop(0, 'rgba(142,222,90,0.22)');
        glow.addColorStop(1, 'rgba(142,222,90,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, 760);

        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';

        ctx.fillStyle = '#8ede5a';
        ctx.font = '700 34px ' + FONT;
        ctx.fillText('📝 今日便签', 90, 132);

        ctx.fillStyle = '#e9edf2';
        ctx.font = '700 68px ' + FONT;
        ctx.fillText(dateLabel, 90, 226);

        ctx.fillStyle = '#98a1ac';
        ctx.font = '600 32px ' + FONT;
        ctx.fillText(
          '已完成 ' + s.done + ' / ' + s.total + ' 项' + (s.total > 0 ? ' · ' + Math.round((s.done / s.total) * 100) + '%' : ''),
          90,
          296
        );

        ctx.fillStyle = 'rgba(255,255,255,0.09)';
        rrect(ctx, 90, 336, W - 180, 16, 8);
        ctx.fill();
        if (s.total > 0 && s.done > 0) {
          ctx.fillStyle = '#8ede5a';
          rrect(ctx, 90, 336, Math.max(16, (W - 180) * (s.done / s.total)), 16, 8);
          ctx.fill();
        }

        if (items.length === 0) {
          ctx.fillStyle = 'rgba(139,147,157,0.8)';
          ctx.font = '400 36px ' + FONT;
          ctx.fillText('这一天还没有项目', 90, 470);
        } else {
          var y = 400;
          var bottom = H - 130;
          var maxRows = 9;
          var shown = 0;
          for (var i = 0; i < items.length && shown < maxRows; i++) {
            var it = items[i];
            var done = !!it.done;
            ctx.font = (done ? '400' : '600') + ' 34px ' + FONT;
            var lines = wrapText(ctx, it.text, W - 180 - 118, 2);
            var rowH = lines.length === 1 ? 92 : 138;
            if (y + rowH > bottom) break;

            ctx.fillStyle = done ? '#1f2327' : '#262a2f';
            rrect(ctx, 90, y, W - 180, rowH, 24);
            ctx.fill();
            if (!done) {
              ctx.strokeStyle = 'rgba(255,255,255,0.07)';
              ctx.lineWidth = 2;
              rrect(ctx, 91, y + 1, W - 182, rowH - 2, 23);
              ctx.stroke();
            }

            var cy = y + rowH / 2;
            var cx = 90 + 46;
            ctx.beginPath();
            ctx.arc(cx, cy, 17, 0, Math.PI * 2);
            if (done) {
              ctx.fillStyle = '#8ede5a';
              ctx.fill();
              ctx.strokeStyle = '#0f1a0b';
              ctx.lineWidth = 4;
              ctx.lineCap = 'round';
              ctx.lineJoin = 'round';
              ctx.beginPath();
              ctx.moveTo(cx - 7, cy);
              ctx.lineTo(cx - 2, cy + 5);
              ctx.lineTo(cx + 8, cy - 5);
              ctx.stroke();
            } else {
              ctx.strokeStyle = 'rgba(255,255,255,0.3)';
              ctx.lineWidth = 3;
              ctx.stroke();
            }

            ctx.textAlign = 'left';
            var tx = 90 + 88;
            for (var li = 0; li < lines.length; li++) {
              var baseY = cy + (li - (lines.length - 1) / 2) * 46 + 12;
              ctx.fillStyle = done ? '#8b939d' : '#e9edf2';
              ctx.font = (done ? '400' : '600') + ' 34px ' + FONT;
              ctx.fillText(lines[li], tx, baseY);
              if (done) {
                var tw = ctx.measureText(lines[li]).width;
                ctx.strokeStyle = 'rgba(185,196,208,0.85)';
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.moveTo(tx, baseY - 11);
                ctx.lineTo(tx + tw, baseY - 11);
                ctx.stroke();
              }
            }

            y += rowH + 14;
            shown++;
          }
          if (shown < items.length) {
            ctx.fillStyle = '#8b939d';
            ctx.font = '600 28px ' + FONT;
            ctx.fillText('… 还有 ' + (items.length - shown) + ' 项未显示', 96, Math.min(y + 26, bottom + 10));
          }
        }

        ctx.fillStyle = '#6f7782';
        ctx.font = '500 26px ' + FONT;
        ctx.fillText('🔒 100% 本地离线 · KuroCat · KCS-DAILY-NOTE', 90, H - 62);

        var finish = function (img) {
          if (img) {
            var box = 220;
            var bx = W - 90 - box;
            var by = 76;
            var iw = img.width || box;
            var ih = img.height || box;
            var sc = Math.min(box / iw, box / ih);
            var dw = iw * sc;
            var dh = ih * sc;
            ctx.drawImage(img, bx + (box - dw) / 2, by + (box - dh) / 2, dw, dh);
          }
          resolve(cv.toDataURL('image/png'));
        };

        if (state.catUrl) {
          loadImage(state.catUrl)
            .then(finish)
            .catch(function () {
              finish(null);
            });
        } else {
          finish(null);
        }
      } catch (e) {
        reject(e);
      }
    });
  }

  function exportPng(mode) {
    var ks = api();
    if (!ks || !ks.image || typeof ks.image.savePng !== 'function') {
      showToast('当前宿主不支持导出图片');
      return;
    }
    drawPoster()
      .then(function (dataUrl) {
        if (mode === 'copy' && typeof ks.image.copyPng === 'function') {
          return ks.image.copyPng(dataUrl).then(function () {
            showToast('分享图已复制到剪贴板');
          });
        }
        return ks.image.savePng(dataUrl, '每日便签-' + state.cur + '.png').then(function () {
          showToast('分享图已保存');
        });
      })
      .catch(function () {
        showToast('导出失败，请稍后再试');
      });
  }

  /* ---------------- 事件 ---------------- */

  function bind() {
    var prev = $('prev');
    var next = $('next');
    var today = $('today');
    if (prev)
      prev.addEventListener('click', function () {
        goto(shiftKey(state.cur, -1));
      });
    if (next)
      next.addEventListener('click', function () {
        goto(shiftKey(state.cur, 1));
      });
    if (today)
      today.addEventListener('click', function () {
        goto(todayKey());
      });

    var dateBtn = $('date');
    if (dateBtn) dateBtn.addEventListener('click', toggleCal);
    var calPrev = $('cal-prev');
    if (calPrev)
      calPrev.addEventListener('click', function () {
        state.calM--;
        if (state.calM < 0) {
          state.calM = 11;
          state.calY--;
        }
        renderCal();
      });
    var calNext = $('cal-next');
    if (calNext)
      calNext.addEventListener('click', function () {
        state.calM++;
        if (state.calM > 11) {
          state.calM = 0;
          state.calY++;
        }
        renderCal();
      });
    var calToday = $('cal-today');
    if (calToday)
      calToday.addEventListener('click', function () {
        closeCal();
        goto(todayKey());
      });
    document.addEventListener('mousedown', function (ev) {
      if (!state.calOpen) return;
      var t = ev.target;
      if (!t) return;
      var cal = $('cal');
      if (cal && cal.contains(t)) return;
      if (dateBtn && (t === dateBtn || dateBtn.contains(t))) return;
      closeCal();
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && state.calOpen) closeCal();
    });

    var addBtn = $('add');
    if (addBtn) addBtn.addEventListener('click', addTask);
    var inputEl = $('input');
    if (inputEl) {
      inputEl.addEventListener('keydown', function (ev) {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          addTask();
        }
      });
    }

    var clearBtn = $('clear');
    if (clearBtn) clearBtn.addEventListener('click', clearDone);

    var settingsBtn = $('btn-settings');
    if (settingsBtn) {
      settingsBtn.addEventListener('click', function () {
        var panel = $('settings');
        if (!panel) return;
        var open = panel.hidden === true;
        panel.hidden = !open;
        settingsBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) closeCal();
      });
    }

    var swR = $('sw-remind');
    if (swR) {
      swR.addEventListener('click', function () {
        state.prefs.remind = !state.prefs.remind;
        persist();
        renderPrefs();
        syncReminder();
        renderDock(false);
        showToast(
          state.prefs.remind ? '到 ' + state.prefs.remindTime + ' 会提醒你今天还剩几项' : '已关闭下班前提醒'
        );
      });
    }

    var swC = $('sw-react');
    if (swC) {
      swC.addEventListener('click', function () {
        state.prefs.react = !state.prefs.react;
        persist();
        renderPrefs();
        showToast(state.prefs.react ? '完成时会逗猫并响一声' : '已关闭完成逗猫与提示音');
      });
    }

    var timeInput = $('set-time');
    if (timeInput) {
      timeInput.addEventListener('change', function () {
        var v = timeInput.value;
        if (/^\d{2}:\d{2}$/.test(v) && toMin(v) !== null) {
          state.prefs.remindTime = v;
          persist();
          syncReminder();
          showToast('提醒时间已改为 ' + v);
        } else {
          timeInput.value = state.prefs.remindTime;
        }
      });
    }

    var saveBtn = $('btn-save-png');
    if (saveBtn)
      saveBtn.addEventListener('click', function () {
        exportPng('save');
      });
    var copyBtn = $('btn-copy-png');
    if (copyBtn)
      copyBtn.addEventListener('click', function () {
        exportPng('copy');
      });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        tick();
        renderDock(true);
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  function boot() {
    bind();
    var ks = api();
    var readyP = null;
    if (ks && typeof ks.ready === 'function') {
      try {
        readyP = ks.ready();
      } catch (e) {
        readyP = null;
      }
    }
    Promise.resolve(readyP)
      .catch(function () {
        return null;
      })
      .then(function (info) {
        if (info && info.locale) state.locale = String(info.locale);
        if (ks && ks.storage && typeof ks.storage.get === 'function') {
          try {
            return Promise.resolve(ks.storage.get(STORE_KEY)).catch(function () {
              return null;
            });
          } catch (e) {
            return null;
          }
        }
        return null;
      })
      .then(function (raw) {
        sanitize(raw);
        state.cur = todayKey();
        state.autoFollow = true;
        renderAll();
        renderDock(true);
        syncReminder();
        captureCat();
        if (ks && typeof ks.on === 'function') {
          ks.on('pet-changed', function () {
            captureCat();
          });
        }
        if (state.tickTimer) window.clearInterval(state.tickTimer);
        state.tickTimer = window.setInterval(tick, 30000);
      })
      .catch(function () {
        renderAll();
        renderDock(true);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();