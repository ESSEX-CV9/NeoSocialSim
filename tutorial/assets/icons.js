/* 内联 SVG 图标。编辑器用 remixicon 字体包，静态教程站引不了字体，就手写这十几个够用的。
   每条是 <svg> 的内部标记，viewBox 统一 0 0 24 24，描边用 currentColor。 */
(function () {
  'use strict';

  var S = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';

  window.TUT_ICONS = {
    // rail 工作区
    home: '<path ' + S + ' d="M4 6h16M4 12h16M4 18h10"/>',
    overview: '<path ' + S + ' d="M3 10.5 12 3l9 7.5M5.5 9.5V20h13V9.5"/>',
    world: '<path ' + S + ' d="M14.5 5.5 18.5 9.5M3 21l1-4.5L15 5.5a2 2 0 0 1 2.8 0l2.7 2.7a2 2 0 0 1 0 2.8L9.5 20 5 21z"/>',
    npc: '<path ' + S + ' d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8M4.5 20a7.5 7.5 0 0 1 15 0"/>',
    preview: '<path ' + S + ' d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12"/><circle ' + S + ' cx="12" cy="12" r="2.6"/>',
    schedule: '<path ' + S + ' d="M4 6.5h16v14H4zM4 10.5h16M8.5 3.5v4M15.5 3.5v4"/>',
    observe: '<circle ' + S + ' cx="12" cy="12" r="8.5"/><circle ' + S + ' cx="12" cy="12" r="3.5"/><path ' + S + ' d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3"/>',
    llm: '<path ' + S + ' d="M9 3.5v4M15 3.5v4M6.5 7.5h11v6a5.5 5.5 0 0 1-11 0zM12 19v2"/>',
    settings: '<circle ' + S + ' cx="12" cy="12" r="2.8"/><path ' + S + ' d="M12 3.5v2.2M12 18.3v2.2M20.5 12h-2.2M5.7 12H3.5M18 6l-1.6 1.6M7.6 16.4 6 18M18 18l-1.6-1.6M7.6 7.6 6 6"/>',

    // 状态与动作
    check: '<path ' + S + ' d="m4.5 12.5 5 5 10-11"/>',
    checkCircle: '<circle ' + S + ' cx="12" cy="12" r="8.5"/><path ' + S + ' d="m8.2 12.3 2.6 2.6 5-5.4"/>',
    circle: '<circle ' + S + ' cx="12" cy="12" r="8.5"/>',
    play: '<path ' + S + ' d="M7.5 4.8v14.4L19.5 12z"/>',
    stop: '<rect ' + S + ' x="6" y="6" width="12" height="12" rx="1.6"/>',
    plus: '<path ' + S + ' d="M12 5v14M5 12h14"/>',
    chevronDown: '<path ' + S + ' d="m6 9.5 6 6 6-6"/>',
    chevronRight: '<path ' + S + ' d="m9.5 6 6 6-6 6"/>',
    arrowLeft: '<path ' + S + ' d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowRight: '<path ' + S + ' d="M5 12h14M13 6l6 6-6 6"/>',
    info: '<circle ' + S + ' cx="12" cy="12" r="8.5"/><path ' + S + ' d="M12 11v5.5M12 7.8v.2"/>',
    warn: '<path ' + S + ' d="M12 4.5 2.8 20h18.4zM12 10v4.2M12 17.2v.2"/>',
    bulb: '<path ' + S + ' d="M9.5 18h5M10 21h4M8 13.5a5 5 0 1 1 8 0c-.8 1-1.2 1.7-1.4 2.5h-5.2c-.2-.8-.6-1.5-1.4-2.5"/>',
    book: '<path ' + S + ' d="M4 4.5h6a2.5 2.5 0 0 1 2 2.5 2.5 2.5 0 0 1 2-2.5h6v13h-6a2.5 2.5 0 0 0-2 2 2.5 2.5 0 0 0-2-2H4zM12 7v12"/>',
    sun: '<circle ' + S + ' cx="12" cy="12" r="4"/><path ' + S + ' d="M12 2.5v2.2M12 19.3v2.2M21.5 12h-2.2M4.7 12H2.5M18.7 5.3l-1.5 1.5M6.8 17.2l-1.5 1.5M18.7 18.7l-1.5-1.5M6.8 6.8 5.3 5.3"/>',
    moon: '<path ' + S + ' d="M20 14.3A8.5 8.5 0 0 1 9.7 4a8.5 8.5 0 1 0 10.3 10.3"/>',
    menu: '<path ' + S + ' d="M4 7h16M4 12h16M4 17h16"/>',
    close: '<path ' + S + ' d="M6 6l12 12M18 6 6 18"/>',
    lock: '<rect ' + S + ' x="4.5" y="10.5" width="15" height="10" rx="2"/><path ' + S + ' d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
    clock: '<circle ' + S + ' cx="12" cy="12" r="8.5"/><path ' + S + ' d="M12 7v5.2l3.2 2"/>',
    image: '<rect ' + S + ' x="3.5" y="5" width="17" height="14" rx="2"/><circle ' + S + ' cx="8.8" cy="10" r="1.6"/><path ' + S + ' d="m4.5 17.5 4.6-4.3 3.2 2.8 3.4-3.3 4.3 4"/>',
  };

  /** 拿一个图标的完整 <svg>。 */
  window.tutIcon = function (name, cls) {
    var body = window.TUT_ICONS[name] || '';
    return '<svg viewBox="0 0 24 24" aria-hidden="true"' + (cls ? ' class="' + cls + '"' : '') + '>' + body + '</svg>';
  };
})();
