/* ============================================================
   章节表 —— 侧栏目录、上下章导航、阅读进度都从这一份数据渲染。
   加一章 = 在这里加一行 + 在 i18n.js 里补它的标题键 + 写那个 html 文件。
   文案不写在这里（走 i18n 的 title/desc 键），结构才写在这里。
   ============================================================ */
(function () {
  'use strict';

  /**
   * 正文章节（进度分母 = 这些）。key 同时是 i18n 键前缀：ch.boot.title / ch.boot.desc。
   * 文件名不带序号——序号是这张表的排序算出来的（numberOf），不是文件的身份。
   * 这样插章、调序都不用改文件名，也不会把已经发出去的链接搞失效。
   */
  var MAIN = [
    // 序不是「章」：不编号、也不计进进度分母（分母是 8 章）。
    // index.html 让给手册首页——直接把人扔进一篇长文，第一眼全是字，会劝退。
    { key: 'intro',     file: 'intro.html', preface: true },
    { key: 'boot',      file: 'boot.html'      },
    { key: 'world',     file: 'world.html'     },
    { key: 'lore',      file: 'lore.html'      },
    { key: 'npc',       file: 'npc.html'       },
    // 接 AI 属正文不属进阶：不接模型，主角就不会开口，这程序的核心根本看不到。
    { key: 'llm',       file: 'llm.html'       },
    { key: 'pools',     file: 'pools.html'     },
    { key: 'variables', file: 'variables.html', star: true },
    { key: 'run',       file: 'run.html'       },
  ];

  /** 进阶章（不计进度）。 */
  var ADVANCED = [
    // 内容经济排在进阶第一篇：铺历史/排剧情都建立在"批量生成 + 有主 + 氛围号"之上。
    { key: 'adv-content',  file: 'advanced/content.html'  },
    { key: 'adv-topics',   file: 'advanced/topics.html'   },
    { key: 'adv-history',  file: 'advanced/history.html'  },
    { key: 'adv-story',    file: 'advanced/story.html'    },
    { key: 'adv-player',   file: 'advanced/player.html'   },
    { key: 'adv-observe',  file: 'advanced/observe.html'  },
  ];

  var ALL = MAIN.concat(ADVANCED);

  window.TUT_CHAPTERS = {
    main: MAIN,
    advanced: ADVANCED,
    all: ALL,
    /** 计进度的章（序不算）——进度分母取这个。 */
    counted: MAIN.filter(function (c) { return !c.preface; }),
    /** 序号：序不编号（返回 null），正文章节 1..8。 */
    numberOf: function (key) {
      var i = MAIN.map(function (c) { return c.key; }).indexOf(key);
      return i > 0 ? i : null;
    },
    byKey: function (key) {
      return ALL.filter(function (c) { return c.key === key; })[0] || null;
    },
    /** 进阶章挂在正文最后一章后面，连成一条线。 */
    neighbors: function (key) {
      var i = ALL.map(function (c) { return c.key; }).indexOf(key);
      return { prev: i > 0 ? ALL[i - 1] : null, next: i >= 0 && i < ALL.length - 1 ? ALL[i + 1] : null };
    },
  };
})();
