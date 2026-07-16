/* 在 <head> 里同步跑（很小）——在首次绘制前把主题定下来，避免深色用户看到一闪的白。
   两轴沿用编辑器自己的令牌系统：data-palette（配色）× data-mode（浅/深）。 */
(function () {
  'use strict';
  var el = document.documentElement;
  el.setAttribute('data-palette', 'slate');
  var saved = null;
  try { saved = localStorage.getItem('tut.mode'); } catch (e) { /* 隐私模式下不可用，无所谓 */ }
  var mode = saved || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  el.setAttribute('data-mode', mode);
})();
