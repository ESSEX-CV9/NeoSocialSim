/* ============================================================
   教程站外壳 —— 页头、侧栏目录、阅读进度、上下章、主题与语言切换。
   每个章节页只写自己的正文，外壳全由这里注入：加一章不用碰任何别的页面。
   路径全部从本脚本自己的 src 推出来，所以同一份文件在 zh/ 和 zh/advanced/
   两层深度都对，GitHub Pages 与本地直接双击打开（file://）也都对。
   ============================================================ */
(function () {
  'use strict';

  var I18N = window.TUT_I18N;
  var CH = window.TUT_CHAPTERS;
  var t = I18N.t;
  var icon = window.tutIcon;

  // ---- 路径 ----
  var assetsDir = (function () {
    var s = document.currentScript || (function () {
      var all = document.getElementsByTagName('script');
      return all[all.length - 1];
    })();
    return s.src.replace(/[^/]*$/, ''); // .../tutorial/assets/
  })();
  var tutorialRoot = assetsDir.replace(/assets\/$/, ''); // .../tutorial/
  var localeBase = tutorialRoot + I18N.locale + '/'; // .../tutorial/zh/

  function hrefFor(ch) { return localeBase + ch.file; }

  // ---- 阅读进度（只存本机） ----
  var READ_KEY = 'tut.read';

  function readSet() {
    try {
      var raw = localStorage.getItem(READ_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  }
  function markRead(key) {
    var s = readSet();
    if (s.indexOf(key) !== -1) return;
    s.push(key);
    try { localStorage.setItem(READ_KEY, JSON.stringify(s)); } catch (e) { /* 存不下就不存 */ }
    renderSidebar();
  }
  function resetRead() {
    try { localStorage.removeItem(READ_KEY); } catch (e) { /* noop */ }
    renderSidebar();
  }

  var currentKey = document.body.getAttribute('data-chapter') || '';

  // ---- 页头 ----
  function renderHeader() {
    var host = document.getElementById('t-header');
    if (!host) return;
    var mode = document.documentElement.getAttribute('data-mode');
    var langBtn = I18N.locales.length > 1
      ? '<button class="ui-iconbtn" id="t-lang" title="' + t('lang.switch') + '" aria-label="' + t('lang.switch') + '">' +
        '<span style="font-size:11px;font-weight:700">' + I18N.locale.toUpperCase() + '</span></button>'
      : '';

    host.className = 't-header';
    host.innerHTML =
      // 手册首页没有侧栏，汉堡就不该出现（点了什么也不会发生）
      (document.getElementById('t-sidebar')
        ? '<button class="ui-iconbtn t-burger" id="t-burger" aria-label="' + t('nav.open') + '" aria-expanded="false">' + icon('menu') + '</button>'
        : '') +
      // 字标两半各去各处：logo 与站名回项目主页，「模拟器手册」回手册首页。
      // 一律指到 index.html 而不是目录：file:// 没有「目录默认找 index.html」这回事，
      // 指目录的话，从硬盘打开时会看到一个文件夹列表。
      '<span class="t-wordmark">' +
        '<a class="t-wordmark-main" href="' + tutorialRoot + '../index.html">' +
          '<img class="mark" src="' + tutorialRoot + '../assets/logo.png" alt="" width="24" height="24" draggable="false">' +
          '<span>' + t('site.wordmark') + '</span>' +
        '</a>' +
        '<a class="sub" href="' + localeBase + 'index.html">' + t('site.name') + '</a>' +
      '</span>' +
      '<span class="t-header-spacer"></span>' +
      '<span class="t-header-tools">' + langBtn +
        '<span class="t-pop-host">' +
          '<button class="ui-iconbtn" id="t-bg" title="' + t('bg.title') + '" aria-label="' + t('bg.title') + '" aria-expanded="false">' + icon('image') + '</button>' +
          '<span class="t-pop" id="t-bg-pop" hidden>' +
            '<span class="t-pop-title">' + t('bg.title') + '</span>' +
            '<button class="t-pop-item" data-bg="default">' + t('bg.default') + '</button>' +
            '<button class="t-pop-item" data-bg="custom">' + t('bg.custom') + '</button>' +
            '<button class="t-pop-item" data-bg="none">' + t('bg.none') + '</button>' +
            '<input type="file" accept="image/*" id="t-bg-file" hidden>' +
          '</span>' +
        '</span>' +
        '<button class="ui-iconbtn" id="t-mode" title="' + t(mode === 'dark' ? 'theme.toLight' : 'theme.toDark') + '" ' +
          'aria-label="' + t(mode === 'dark' ? 'theme.toLight' : 'theme.toDark') + '">' +
          icon(mode === 'dark' ? 'sun' : 'moon') +
        '</button>' +
      '</span>';

    wireBackgroundMenu();

    document.getElementById('t-mode').addEventListener('click', function () {
      var next = document.documentElement.getAttribute('data-mode') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-mode', next);
      try { localStorage.setItem('tut.mode', next); } catch (e) { /* noop */ }
      renderHeader();
    });

    var lang = document.getElementById('t-lang');
    if (lang) {
      lang.addEventListener('click', function () {
        var ids = I18N.locales.map(function (l) { return l.id; });
        var next = ids[(ids.indexOf(I18N.locale) + 1) % ids.length];
        location.href = I18N.urlForLocale(next);
      });
    }

    var burger = document.getElementById('t-burger');
    if (burger) burger.addEventListener('click', function () { toggleSidebar(true); });
  }

  // ---- 背景菜单 ----
  function wireBackgroundMenu() {
    var btn = document.getElementById('t-bg');
    var pop = document.getElementById('t-bg-pop');
    var file = document.getElementById('t-bg-file');
    if (!btn || !pop || !file) return;

    function close() { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    function mark() {
      var m = window.TUT_BG ? window.TUT_BG.get().mode : 'default';
      pop.querySelectorAll('[data-bg]').forEach(function (b) {
        b.setAttribute('aria-current', b.getAttribute('data-bg') === m ? 'true' : 'false');
      });
    }

    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      pop.hidden = !pop.hidden;
      btn.setAttribute('aria-expanded', pop.hidden ? 'false' : 'true');
      if (!pop.hidden) mark();
    });
    pop.addEventListener('click', function (e) {
      var b = e.target.closest('[data-bg]');
      if (!b) return;
      var m = b.getAttribute('data-bg');
      if (m === 'custom') { file.click(); return; }
      if (m === 'default') void window.TUT_BG.restoreDefault().then(mark);
      if (m === 'none') void window.TUT_BG.clear().then(mark);
      close();
    });
    file.addEventListener('change', function () {
      if (file.files && file.files[0]) void window.TUT_BG.setFile(file.files[0]).then(mark);
      file.value = '';
      close();
    });
    document.addEventListener('click', close);
  }

  // ---- 侧栏 ----
  function tocRow(ch, read) {
    var isCur = ch.key === currentKey;
    var isDone = read.indexOf(ch.key) !== -1;
    var n = CH.numberOf(ch.key);
    // 序号槽一律占位：序显示「序」、进阶章留空——不然那些行的标题会比别人往左窜、对不齐。
    var num = n ? String(n) : ch.preface ? t('nav.preface') : '';
    return '<li><a href="' + hrefFor(ch) + '"' +
      (isCur ? ' aria-current="page"' : '') +
      (isDone ? ' class="is-done"' : '') + '>' +
      '<span class="tick">' + icon(isDone ? 'checkCircle' : 'circle') + '</span>' +
      '<span class="num">' + num + '</span>' +
      '<span class="label">' + t('ch.' + ch.key + '.title') + (ch.star ? ' ★' : '') + '</span>' +
      '</a></li>';
  }

  function renderSidebar() {
    var host = document.getElementById('t-sidebar');
    if (!host) return;
    var read = readSet();
    // 分母只数「章」——序不是章，不该被算成 1/9。
    var total = CH.counted.length;
    var done = CH.counted.filter(function (c) { return read.indexOf(c.key) !== -1; }).length;
    var pct = total ? Math.round((done / total) * 100) : 0;

    host.className = 't-sidebar' + (host.classList.contains('is-open') ? ' is-open' : '');
    host.innerHTML =
      // 回手册首页（那张章节地图）——读到一半想看看还有什么章，从这走。
      '<a class="t-back" href="' + localeBase + 'index.html">' +
        icon('arrowLeft') + t('nav.allChapters') +
      '</a>' +
      '<div class="t-progress-head">' +
        '<div class="t-progress-title">' + t('nav.progress.title') + ' · ' + t('nav.progress.count', { done: done, total: total }) + '</div>' +
        '<div class="t-progress-sub">' + t('nav.progress.sub') + '</div>' +
        '<div class="t-progress-bar"><div class="t-progress-fill" style="width:' + pct + '%"></div></div>' +
      '</div>' +
      '<ul class="t-toc">' + CH.main.map(function (c) { return tocRow(c, read); }).join('') + '</ul>' +
      '<div class="t-toc-sep">' + t('nav.advanced') + '</div>' +
      '<ul class="t-toc">' + CH.advanced.map(function (c) { return tocRow(c, read); }).join('') + '</ul>' +
      (done ? '<button class="ui-btn ui-btn--sm ui-btn--ghost" id="t-reset" style="margin-top:16px;width:100%">' + t('nav.reset') + '</button>' : '');

    var reset = document.getElementById('t-reset');
    if (reset) reset.addEventListener('click', resetRead);
  }

  function toggleSidebar(open) {
    var side = document.getElementById('t-sidebar');
    if (!side) return;
    side.classList.toggle('is-open', open);
    var burger = document.getElementById('t-burger');
    if (burger) burger.setAttribute('aria-expanded', open ? 'true' : 'false');

    var scrim = document.getElementById('t-scrim');
    if (open && !scrim) {
      scrim = document.createElement('button');
      scrim.id = 't-scrim';
      scrim.className = 't-scrim';
      scrim.setAttribute('aria-label', t('nav.close'));
      scrim.addEventListener('click', function () { toggleSidebar(false); });
      document.body.appendChild(scrim);
    } else if (!open && scrim) {
      scrim.remove();
    }
  }

  // ---- 手册首页的章节卡 ----
  // 先给一张地图（几章、每章讲什么、读到哪了），再让人进正文。
  function renderIndexCards() {
    var host = document.getElementById('t-chapter-grid');
    if (!host) return;
    var read = readSet();

    function card(ch) {
      var n = CH.numberOf(ch.key);
      var isDone = read.indexOf(ch.key) !== -1;
      // 只有序显示「序」；进阶章没有编号，留空（别把它们也标成序）。
      var num = n ? String(n) : ch.preface ? t('nav.preface') : '';
      return '<a class="t-card' + (isDone ? ' is-done' : '') + '" href="' + hrefFor(ch) + '">' +
        '<span class="n">' + num +
          (isDone ? '<span class="tick">' + icon('checkCircle') + '</span>' : '') + '</span>' +
        '<span class="h">' + t('ch.' + ch.key + '.title') + (ch.star ? ' ★' : '') + '</span>' +
        '<span class="d">' + t('ch.' + ch.key + '.desc') + '</span>' +
        '</a>';
    }

    host.innerHTML =
      '<div class="t-cards">' + CH.main.map(card).join('') + '</div>' +
      '<div class="t-index-sep">' + t('nav.advanced') + '</div>' +
      '<div class="t-cards">' + CH.advanced.map(card).join('') + '</div>';

    // 「从头开始读 / 接着读」：读过就指向第一章没读完的
    var cta = document.getElementById('t-start');
    if (cta) {
      var next = CH.all.filter(function (c) { return read.indexOf(c.key) === -1; })[0];
      var resumed = next && next.key !== CH.main[0].key;
      cta.href = hrefFor(next || CH.main[0]);
      cta.textContent = resumed ? t('home.resume') : t('home.start');
    }
  }

  // ---- 上下章 ----
  function renderPager() {
    var host = document.getElementById('t-pager');
    if (!host) return;
    var nb = CH.neighbors(currentKey);
    host.className = 't-pager';
    var html = '';
    if (nb.prev) {
      html += '<a href="' + hrefFor(nb.prev) + '"><span class="dir">' + icon('arrowLeft') + ' ' + t('nav.prev') + '</span>' +
        '<span class="name">' + t('ch.' + nb.prev.key + '.title') + '</span></a>';
    }
    if (nb.next) {
      html += '<a class="next" href="' + hrefFor(nb.next) + '"><span class="dir">' + t('nav.next') + ' ' + icon('arrowRight') + '</span>' +
        '<span class="name">' + t('ch.' + nb.next.key + '.title') + '</span></a>';
    }
    host.innerHTML = html;

    // 读到页脚 = 这章读完了 → 自动打钩
    if (currentKey && 'IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; })) {
          markRead(currentKey);
          io.disconnect();
        }
      }, { rootMargin: '0px 0px -10% 0px' });
      io.observe(host);
    } else {
      markRead(currentKey);
    }
  }

  // ---- 开场与转场 ----
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function playIntro() {
    if (reduceMotion) return;
    // 眼皮：动完撤掉，否则会挡住整页的点击
    var lid = document.createElement('div');
    lid.id = 'blink';
    document.body.appendChild(lid);
    lid.addEventListener('animationend', function () { lid.remove(); });
    setTimeout(function () { if (lid.parentNode) lid.remove(); }, 1400); // 动画没触发也兜住

    // 内容由糊到清；跑完摘类，免得残留的 filter 影响侧栏 sticky
    var host = document.querySelector('.t-layout') || document.querySelector('.t-index');
    if (!host) return;
    host.classList.add('focus-in');
    host.addEventListener('animationend', function once(e) {
      if (e.target !== host) return; // 别被子元素的动画误触
      host.classList.remove('focus-in');
      host.removeEventListener('animationend', once);
    });
  }

  /** 站内跳转先"闭眼"。浏览器原生视图转场能接管时不做，免得两套打架。 */
  function wireLeave() {
    if (reduceMotion || document.startViewTransition) return;
    document.addEventListener('click', function (e) {
      var a = e.target.closest('a');
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (a.target === '_blank' || a.hasAttribute('download')) return;
      if (!href || href.charAt(0) === '#') return;
      if (/^(https?:)?\/\//.test(href) && a.origin !== location.origin) return; // 外链照旧
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      document.body.classList.add('leaving');
      var to = a.href;
      setTimeout(function () { location.href = to; }, 250);
    });
  }

  // ---- 起 ----
  document.documentElement.setAttribute('lang', I18N.htmlLang);
  // 站标由外壳注入，章节页不用各写一行。
  // 注意别叫 icon——本文件上头的 var icon 是取 SVG 图标的函数，重名会把它盖掉、整个外壳挂掉。
  if (!document.querySelector('link[rel="icon"]')) {
    var iconLink = document.createElement('link');
    iconLink.rel = 'icon';
    iconLink.href = tutorialRoot + '../assets/logo.png';
    document.head.appendChild(iconLink);
  }
  // 背景层由外壳注入，章节页不用各写一遍（加一章少一件要记的事）。
  if (!document.querySelector('.t-bg')) {
    var bg = document.createElement('div');
    bg.className = 't-bg';
    document.body.insertBefore(bg, document.body.firstChild);
  }
  if (window.TUT_BG) void window.TUT_BG.apply();
  renderHeader();
  renderSidebar();
  renderIndexCards();
  renderPager();
  playIntro();
  wireLeave();

  window.addEventListener('resize', function () {
    if (window.innerWidth > 900) toggleSidebar(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') toggleSidebar(false);
  });
})();
