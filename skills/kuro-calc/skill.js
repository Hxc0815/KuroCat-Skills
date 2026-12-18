(function () {
  'use strict';

  var STORE_KEY = 'kuro-calc-prefs';
  var OP_SIGN = { '+': '+', '-': '−', '*': '×', '/': '÷' };

  var state = {
    current: '0',
    acc: null,
    pendingOp: null,
    justEvaluated: false,
    awaitingOperand: false,
    exprText: '',
    theme: 'dark',
    settingsOpen: false,
    toastTimer: null
  };

  function api() {
    return (typeof window !== 'undefined' && window.KuroSkill) || null;
  }

  function $(id) {
    return document.getElementById(id);
  }

  var exprEl = $('expr');
  var resultEl = $('result');
  var padEl = $('pad');
  var toastEl = $('toast');
  var settingsEl = $('settings');
  var btnSettings = $('btn-settings');

  /* ---------------- 数字格式化 ---------------- */

  function groupNumber(raw) {
    var neg = raw.charAt(0) === '-';
    var body = neg ? raw.slice(1) : raw;
    var dot = body.indexOf('.');
    var intPart = dot >= 0 ? body.slice(0, dot) : body;
    var fracPart = dot >= 0 ? body.slice(dot) : '';
    var grouped;
    if (/^\d+$/.test(intPart)) {
      grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    } else {
      grouped = intPart;
    }
    return (neg ? '-' : '') + grouped + fracPart;
  }

  function formatValue(v) {
    if (!isFinite(v)) return '错误';
    var rounded = Number.parseFloat(v.toPrecision(10));
    if (Math.abs(rounded) >= 1e12) {
      return rounded.toExponential(5).replace('e+', 'e');
    }
    return String(rounded);
  }

  function toNumber(raw) {
    var v = Number.parseFloat(raw);
    return isFinite(v) ? v : 0;
  }

  /* ---------------- 渲染 ---------------- */

  function paint() {
    exprEl.textContent = state.exprText;
    var text = state.current === '错误' ? '错误' : groupNumber(state.current);
    resultEl.textContent = text;
    var len = text.length;
    resultEl.classList.toggle('shrink-1', len > 10 && len <= 13);
    resultEl.classList.toggle('shrink-2', len > 13 && len <= 16);
    resultEl.classList.toggle('shrink-3', len > 16);
    var ops = padEl.querySelectorAll('.key.op');
    for (var i = 0; i < ops.length; i++) {
      var btn = ops[i];
      btn.classList.toggle('on', !!state.pendingOp && btn.getAttribute('data-k') === state.pendingOp);
    }
  }

  /* ---------------- 计算内核 ---------------- */

  function compute(a, b, op) {
    switch (op) {
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        return b === 0 ? NaN : a / b;
    }
    return NaN;
  }

  function resetAll() {
    state.current = '0';
    state.acc = null;
    state.pendingOp = null;
    state.justEvaluated = false;
    state.awaitingOperand = false;
    state.exprText = '';
  }

  function startFresh() {
    state.acc = null;
    state.pendingOp = null;
    state.exprText = '';
    state.current = '0';
    state.justEvaluated = false;
    state.awaitingOperand = false;
  }

  function inputDigit(d) {
    if (state.current === '错误') resetAll();
    if (state.justEvaluated) startFresh();
    if (state.awaitingOperand) {
      state.awaitingOperand = false;
      state.current = d;
    } else if (state.current === '0') {
      state.current = d;
    } else if (state.current.replace(/[-.]/g, '').length < 12) {
      state.current += d;
    }
    paint();
  }

  function inputDot() {
    if (state.current === '错误') resetAll();
    if (state.justEvaluated) startFresh();
    if (state.awaitingOperand) {
      state.awaitingOperand = false;
      state.current = '0.';
    } else if (state.current.indexOf('.') < 0) {
      state.current += '.';
    }
    paint();
  }

  function applyPending() {
    var b = toNumber(state.current);
    if (state.acc === null || state.pendingOp === null) return b;
    return compute(state.acc, b, state.pendingOp);
  }

  function pressOp(op) {
    if (state.current === '错误') {
      resetAll();
      paint();
      return;
    }
    if (state.awaitingOperand && state.acc !== null) {
      state.pendingOp = op;
      state.exprText = groupNumber(formatValue(state.acc)) + ' ' + OP_SIGN[op];
      paint();
      return;
    }
    var value = applyPending();
    state.acc = value;
    state.pendingOp = op;
    state.justEvaluated = false;
    state.awaitingOperand = true;
    /* 按完运算符后把当前数留在输入区（12 × 后仍显示 12） */
    state.current = formatValue(value);
    state.exprText = groupNumber(formatValue(value)) + ' ' + OP_SIGN[op];
    paint();
  }

  function pressEquals() {
    if (state.current === '错误') {
      resetAll();
      paint();
      return;
    }
    if (state.pendingOp === null || state.acc === null) {
      state.exprText = '';
      state.justEvaluated = true;
      paint();
      persist();
      return;
    }
    if (state.awaitingOperand) {
      /* 12 × 后直接按 = → 用左操作数当右操作数（12 × 12 = 144） */
      state.current = formatValue(state.acc);
      state.awaitingOperand = false;
    }
    var b = toNumber(state.current);
    var left = state.acc;
    var op = state.pendingOp;
    var value = compute(left, b, op);
    state.exprText =
      groupNumber(formatValue(left)) + ' ' + OP_SIGN[op] + ' ' + groupNumber(formatValue(b)) + ' =';
    state.current = formatValue(value);
    state.acc = null;
    state.pendingOp = null;
    state.justEvaluated = true;
    paint();
    persist();
  }

  function pressClear() {
    resetAll();
    paint();
    persist();
  }

  function pressNeg() {
    if (state.current === '错误') resetAll();
    state.awaitingOperand = false;
    if (state.current === '0') return;
    state.current = state.current.charAt(0) === '-' ? state.current.slice(1) : '-' + state.current;
    paint();
  }

  function pressPct() {
    if (state.current === '错误') resetAll();
    state.awaitingOperand = false;
    state.current = formatValue(toNumber(state.current) / 100);
    state.justEvaluated = false;
    paint();
  }

  function pressBackspace() {
    if (state.current === '错误' || state.justEvaluated) {
      pressClear();
      return;
    }
    state.awaitingOperand = false;
    state.current = state.current.length > 1 ? state.current.slice(0, -1) : '0';
    if (state.current === '-') state.current = '0';
    paint();
  }

  function pressPi() {
    if (state.current === '错误') resetAll();
    if (state.justEvaluated) startFresh();
    state.awaitingOperand = false;
    state.current = formatValue(Math.PI);
    paint();
  }

  function pressSqrt() {
    if (state.current === '错误') resetAll();
    state.awaitingOperand = false;
    var v = toNumber(state.current);
    state.current = v < 0 ? '错误' : formatValue(Math.sqrt(v));
    state.justEvaluated = false;
    paint();
  }

  function pressSquare() {
    if (state.current === '错误') resetAll();
    state.awaitingOperand = false;
    var v = toNumber(state.current);
    state.current = formatValue(v * v);
    state.justEvaluated = false;
    paint();
  }

  function handleKey(k) {
    if (k >= '0' && k <= '9') inputDigit(k);
    else if (k === '.') inputDot();
    else if (k === 'clear') pressClear();
    else if (k === 'neg') pressNeg();
    else if (k === 'pct') pressPct();
    else if (k === 'back') pressBackspace();
    else if (k === 'pi') pressPi();
    else if (k === 'sqrt') pressSqrt();
    else if (k === 'sqr') pressSquare();
    else if (k === '=') pressEquals();
    else if (k === '+' || k === '-' || k === '*' || k === '/') pressOp(k);
  }

  /* ---------------- 提示与复制 ---------------- */

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastEl.classList.add('show');
    if (state.toastTimer !== null) window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      toastEl.classList.remove('show');
      state.toastTimer = window.setTimeout(function () {
        toastEl.hidden = true;
      }, 200);
    }, 1400);
  }

  function copyResult() {
    var text = state.current === '错误' ? '' : formatValue(toNumber(state.current));
    if (!text) return;
    var ok = false;
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) {
      ok = false;
    }
    showToast(ok ? '已复制结果' : '复制失败');
  }

  /* ---------------- 主题与持久化 ---------------- */

  function applyTheme(theme) {
    var next = theme === 'cream' ? 'cream' : 'dark';
    state.theme = next;
    document.body.setAttribute('data-theme', next);
    var btns = document.querySelectorAll('[data-theme-pick]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-theme-pick') === next);
    }
  }

  function prefsPayload() {
    var hasLast = state.justEvaluated || (state.current !== '0' && state.current !== '错误');
    return {
      v: 1,
      theme: state.theme,
      last: hasLast
        ? {
            current: state.current,
            expr: state.exprText,
            justEvaluated: state.justEvaluated
          }
        : null
    };
  }

  function persist() {
    var ks = api();
    if (!ks || !ks.storage || typeof ks.storage.set !== 'function') return;
    try {
      var r = ks.storage.set(STORE_KEY, prefsPayload());
      if (r && typeof r.catch === 'function') {
        r.catch(function () {
          showToast('保存失败：存储空间可能不足');
        });
      }
    } catch (e) {
      showToast('保存失败：存储空间可能不足');
    }
  }

  function loadPrefs() {
    var ks = api();
    if (!ks || !ks.storage || typeof ks.storage.get !== 'function') return Promise.resolve(null);
    try {
      return Promise.resolve(ks.storage.get(STORE_KEY)).catch(function () {
        return null;
      });
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function sanitizePrefs(raw) {
    if (!raw || typeof raw !== 'object') return;
    applyTheme(raw.theme === 'cream' ? 'cream' : 'dark');
    var last = raw.last;
    if (!last || typeof last !== 'object') return;
    var cur = typeof last.current === 'string' ? last.current : '';
    if (cur !== '错误' && !/^-?\d+(\.\d+)?(e[+-]?\d+)?$/.test(cur)) return;
    if (cur.length > 32) return;
    state.current = cur;
    state.exprText = typeof last.expr === 'string' ? last.expr.slice(0, 120) : '';
    state.justEvaluated = last.justEvaluated === true;
    state.acc = null;
    state.pendingOp = null;
    state.awaitingOperand = false;
  }

  function setSettingsOpen(open) {
    state.settingsOpen = !!open;
    settingsEl.hidden = !state.settingsOpen;
    btnSettings.setAttribute('aria-expanded', state.settingsOpen ? 'true' : 'false');
  }

  /* ---------------- 事件绑定 ---------------- */

  padEl.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('.key') : null;
    if (!btn) return;
    var k = btn.getAttribute('data-k');
    if (k) handleKey(k);
  });

  var fnRow = document.querySelector('.fn-row');
  if (fnRow) {
    fnRow.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('.key') : null;
      if (!btn) return;
      var k = btn.getAttribute('data-k');
      if (k) handleKey(k);
    });
  }

  btnSettings.addEventListener('click', function () {
    setSettingsOpen(!state.settingsOpen);
  });

  var btnCopy = $('btn-copy');
  if (btnCopy) {
    btnCopy.addEventListener('click', function () {
      copyResult();
    });
  }

  settingsEl.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-theme-pick]') : null;
    if (!btn) return;
    applyTheme(btn.getAttribute('data-theme-pick'));
    persist();
  });

  window.addEventListener('keydown', function (ev) {
    var k = ev.key;
    if (ev.ctrlKey || ev.metaKey) {
      if (k === 'c' || k === 'C') {
        ev.preventDefault();
        copyResult();
      }
      return;
    }
    if (ev.altKey) return;
    if (k === 'Escape') {
      ev.preventDefault();
      if (state.settingsOpen) setSettingsOpen(false);
      else pressClear();
      return;
    }
    if (k === 'Enter' || k === '=') {
      ev.preventDefault();
      pressEquals();
      return;
    }
    if (k === 'Backspace') {
      ev.preventDefault();
      pressBackspace();
      return;
    }
    if (k === 'Delete') {
      ev.preventDefault();
      pressClear();
      return;
    }
    if (k === 'c' || k === 'C') {
      pressClear();
      return;
    }
    if (k === '%') {
      pressPct();
      return;
    }
    if (k === '+' || k === '-') {
      ev.preventDefault();
      pressOp(k);
      return;
    }
    if (k === '*' || k === 'x' || k === 'X') {
      ev.preventDefault();
      pressOp('*');
      return;
    }
    if (k === '/') {
      ev.preventDefault();
      pressOp('/');
      return;
    }
    if (k >= '0' && k <= '9') {
      inputDigit(k);
      return;
    }
    if (k === '.') {
      inputDot();
    }
  });

  /* ---------------- 启动 ---------------- */

  applyTheme('dark');
  paint();
  loadPrefs().then(function (raw) {
    sanitizePrefs(raw);
    paint();
  });
})();