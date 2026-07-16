/* ============================================================
   教程站的 i18n 机制 —— 只有机制，没有文案。
   文案在 i18n.<locale>.js（每语言一个文件），章节正文在 <locale>/ 目录。
   加一门语言：
     1. 抄 i18n.zh.js → i18n.en.js 逐条翻译；
     2. 在下面 LOCALES 里登记；
     3. 把 zh/ 的页面翻一份到 en/（页面里把 i18n.zh.js 换成 i18n.en.js）。
   语言由 URL 路径段决定（/zh/03-lore.html），不猜浏览器、不硬编码。
   ============================================================ */
(function () {
  'use strict';

  /** 登记语言。顺序即语言切换器里的循环顺序。 */
  var LOCALES = [
    { id: 'zh', label: '中文', html: 'zh-Hans' },
    // { id: 'en', label: 'English', html: 'en' },
  ];

  var DEFAULT_LOCALE = 'zh';
  var MESSAGES = window.TUT_MESSAGES || {};

  /** 从 URL 路径里认语言：/tutorial/zh/03-lore.html → zh。认不出就用默认。 */
  function detectLocale() {
    var segs = location.pathname.split('/');
    var ids = LOCALES.map(function (l) { return l.id; });
    for (var i = 0; i < segs.length; i++) {
      if (ids.indexOf(segs[i]) !== -1) return segs[i];
    }
    return DEFAULT_LOCALE;
  }

  var current = detectLocale();

  /**
   * t('nav.progress.count', {done:2, total:7})
   * 缺键先回退默认语言，再缺就把键原样吐出来——漏翻的地方一眼看得见，不会静默显示空白。
   */
  function t(key, vars) {
    var s = (MESSAGES[current] && MESSAGES[current][key]) ||
      (MESSAGES[DEFAULT_LOCALE] && MESSAGES[DEFAULT_LOCALE][key]) || key;
    if (vars) {
      Object.keys(vars).forEach(function (k) {
        s = s.split('{' + k + '}').join(String(vars[k]));
      });
    }
    return s;
  }

  /** 换语言 = 换 URL 里的语言段，停在同一章。 */
  function urlForLocale(id) {
    var segs = location.pathname.split('/');
    var ids = LOCALES.map(function (l) { return l.id; });
    for (var i = 0; i < segs.length; i++) {
      if (ids.indexOf(segs[i]) !== -1) { segs[i] = id; return segs.join('/'); }
    }
    return location.pathname;
  }

  window.TUT_I18N = {
    locales: LOCALES,
    locale: current,
    t: t,
    urlForLocale: urlForLocale,
    htmlLang: (LOCALES.filter(function (l) { return l.id === current; })[0] || LOCALES[0]).html,
  };
  window.t = t;
})();
