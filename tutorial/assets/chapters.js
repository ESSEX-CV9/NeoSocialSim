/* ============================================================
   章节表 —— 侧栏目录、上下章导航、阅读进度都从这一份数据渲染。
   加一章 = 在这里加一行 + 在 i18n.js 里补它的标题键 + 写那个 html 文件。
   文案不写在这里（走 i18n 的 title/desc 键），结构才写在这里。
   ============================================================ */
(function () {
  'use strict';

  /** 正文章节（进度分母 = 这些）。key 同时是 i18n 键前缀：ch.boot.title / ch.boot.desc。 */
  var MAIN = [
    { key: 'intro',     file: 'index.html'        },
    { key: 'boot',      file: '01-boot.html'      },
    { key: 'world',     file: '02-world.html'     },
    { key: 'lore',      file: '03-lore.html'      },
    { key: 'npc',       file: '04-npc.html'       },
    { key: 'pools',     file: '05-pools.html'     },
    { key: 'variables', file: '06-variables.html', star: true },
    { key: 'run',       file: '07-run.html'       },
  ];

  /** 进阶章（不计进度）。 */
  var ADVANCED = [
    { key: 'adv-llm',      file: 'advanced/llm.html'      },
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
    /** 序号：序章不编号，正文章节 1..7。 */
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
