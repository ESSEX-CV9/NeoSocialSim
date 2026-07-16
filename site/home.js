/* ============================================================
   项目主页的脚本：开场动效、滚动显形、卡片高光、以及从 GitHub 拉最新 Release。
   传统 <script>（不是 ES module）——这样直接双击本地文件打开也能跑。
   ============================================================ */
(function () {
  'use strict';

  var REPO = 'ESSEX-CV9/NeoSocialSim';
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---- 主题：跟随系统，可点按钮切 ----
  (function theme() {
    var el = document.documentElement;
    el.setAttribute('data-palette', 'slate');
    var saved = null;
    try { saved = localStorage.getItem('site.mode'); } catch (e) { /* 隐私模式 */ }
    var mode = saved || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    el.setAttribute('data-mode', mode);

    document.addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode-toggle]');
      if (!b) return;
      var next = el.getAttribute('data-mode') === 'dark' ? 'light' : 'dark';
      el.setAttribute('data-mode', next);
      try { localStorage.setItem('site.mode', next); } catch (err) { /* noop */ }
    });
  })();

  // ---- 开场那片"眼皮"：动完就撤掉，免得挡住点击 ----
  (function blink() {
    var el = document.getElementById('blink');
    if (!el) return;
    if (reduce) { el.remove(); return; }
    el.addEventListener('animationend', function () { el.remove(); });
    setTimeout(function () { if (el.parentNode) el.remove(); }, 1600); // 动画没触发也兜住
  })();

  // ---- 滚到了才显形 ----
  (function reveal() {
    var items = document.querySelectorAll('.reveal');
    if (!items.length) return;
    if (reduce || !('IntersectionObserver' in window)) {
      items.forEach(function (n) { n.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        // 同一组里的元素依次亮，不要齐刷刷
        var i = +(en.target.getAttribute('data-i') || 0);
        setTimeout(function () { en.target.classList.add('in'); }, i * 90);
        io.unobserve(en.target);
      });
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach(function (n) { io.observe(n); });
  })();

  // ---- 卡片跟手高光 ----
  (function spotlight() {
    if (reduce) return;
    document.addEventListener('mousemove', function (e) {
      var c = e.target.closest('.card');
      if (!c) return;
      var r = c.getBoundingClientRect();
      c.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      c.style.setProperty('--my', (e.clientY - r.top) + 'px');
    });
  })();

  // ---- 顶栏滚动后加条边 ----
  (function stickyNav() {
    var nav = document.querySelector('.nav');
    if (!nav) return;
    var on = function () { nav.classList.toggle('stuck', window.scrollY > 8); };
    on();
    window.addEventListener('scroll', on, { passive: true });
  })();

  // ---- 站内跳转时先"闭眼"（浏览器原生转场接管时不做，免得打架） ----
  (function leave() {
    if (reduce) return;
    if (document.startViewTransition) return; // 支持视图转场的浏览器交给它
    document.addEventListener('click', function (e) {
      var a = e.target.closest('a');
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (a.target === '_blank' || a.hasAttribute('download')) return;
      if (!href || href.charAt(0) === '#' || /^(https?:)?\/\//.test(href)) return; // 外链照旧
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      document.body.classList.add('leaving');
      setTimeout(function () { location.href = href; }, 300);
    });
  })();

  // ---- 最新 Release：现拉，不写死在页面里 ----
  (function release() {
    var host = document.getElementById('release');
    if (!host) return;

    function esc(s) {
      return String(s).replace(/[&<>"]/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
      });
    }
    function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }

    /** 只认更新说明里真会用到的那几样 markdown，够用且不引库。 */
    function md(src) {
      var out = [];
      var list = null;
      String(src || '').split(/\r?\n/).forEach(function (line) {
        var h = /^(#{2,3})\s+(.*)$/.exec(line);
        var li = /^[-*]\s+(.*)$/.exec(line);
        if (h) {
          if (list) { out.push('</ul>'); list = null; }
          out.push('<h3>' + inline(h[2]) + '</h3>');
        } else if (li) {
          if (!list) { out.push('<ul>'); list = true; }
          out.push('<li>' + inline(li[1]) + '</li>');
        } else if (!line.trim()) {
          if (list) { out.push('</ul>'); list = null; }
        } else {
          if (list) { out.push('</ul>'); list = null; }
          out.push('<p>' + inline(line) + '</p>');
        }
      });
      if (list) out.push('</ul>');
      return out.join('');
    }
    function inline(s) {
      return esc(s)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    }

    var DL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v11M7.5 10.5l4.5 4.5 4.5-4.5M4.5 19.5h15"/></svg>';

    /** 用户真会去点的两个；nupkg / releases.win.json 那些是更新器用的，不摆出来。 */
    function pickAssets(assets) {
      var want = [
        { re: /Portable\.zip$/i, label: '便携版 .zip' },
        { re: /Setup\.exe$/i, label: '安装器 .exe' },
      ];
      var out = [];
      want.forEach(function (w) {
        var a = assets.filter(function (x) { return w.re.test(x.name); })[0];
        if (a) out.push({ label: w.label, url: a.browser_download_url, size: a.size });
      });
      return out;
    }

    fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (rel) {
        var dls = pickAssets(rel.assets || []);
        var date = rel.published_at ? new Date(rel.published_at).toLocaleDateString('zh-CN') : '';
        host.innerHTML =
          '<div class="release-head">' +
            '<span class="release-tag">' + esc(rel.tag_name || '') + '</span>' +
            '<span class="release-date">' + esc(date) + '</span>' +
            '<span style="flex:1"></span>' +
            '<a class="badge" href="' + esc(rel.html_url) + '" target="_blank" rel="noopener">在 GitHub 上看 ↗</a>' +
          '</div>' +
          '<div class="release-body">' +
            '<div class="release-notes">' + md(rel.body) + '</div>' +
            (dls.length
              ? '<div class="release-dl">' + dls.map(function (d) {
                  return '<a class="dl" href="' + esc(d.url) + '">' + DL_ICON + esc(d.label) +
                    '<span class="size">' + mb(d.size) + '</span></a>';
                }).join('') + '</div>'
              : '') +
          '</div>';
      })
      .catch(function () {
        // 拉不到（限流 / 离线 / 还没发过版）就给个直达链接，别把这块开天窗
        host.innerHTML =
          '<div class="release-body">' +
            '<p class="release-loading">这里本来显示最新版本的说明，现在没取到。</p>' +
            '<div class="release-dl"><a class="dl" href="https://github.com/' + REPO + '/releases/latest" target="_blank" rel="noopener">' +
              DL_ICON + '去 GitHub 看所有版本</a></div>' +
          '</div>';
      });
  })();
})();
