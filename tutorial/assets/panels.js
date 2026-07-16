/* ============================================================
   复刻面板 —— 编辑器界面的静态替身：长得一样、能点，但不连后端。
   为什么复刻而不是搬真组件：真面板绑着后端 fetch、跨面板 store、Electron IPC，
   搬进静态页要把这些全 mock 掉，且编辑器一改教程就跟着坏。复刻件只依赖同一套
   设计令牌（theme.css），长得一样、稳定、能单独演示某一个状态。

   用法：章节页里写 <div data-replica="control-center"></div>，本文件扫描并填充。
   面板的界面文字一律走 t('rp.*')，跟章节正文一样可翻译。
   ============================================================ */
(function () {
  'use strict';

  var t = window.t;
  var icon = window.tutIcon;
  var esc = function (s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  };

  // ---------------- 演示世界（自造中性虚构：一个中文游戏圈的小社区） ----------------
  var DEMO = {
    worldId: 'pixel-bar',
    worldName: '像素酒馆',
    npcs: [
      { handle: 'laochen_live', nick: '老陈直播间', mode: '纯 LLM', interests: ['游戏', '直播', '吐槽'] },
      { handle: 'mocha_figure', nick: '摩卡', mode: '半 LLM', interests: ['手办', '晒柜'] },
      { handle: 'xiaowang_ot', nick: '加班小王', mode: '纯模拟', interests: ['游戏', '打工'] },
    ],
  };
  window.TUT_DEMO = DEMO;

  // ---------------- 外框 ----------------

  var RAIL = [
    { id: 'home', icon: 'home' },
    { id: 'overview', icon: 'overview' },
    { id: 'world', icon: 'world' },
    { id: 'npc', icon: 'npc' },
    { id: 'preview', icon: 'preview' },
    { id: 'schedule', icon: 'schedule' },
    { id: 'observe', icon: 'observe' },
    { sep: true },
    { id: 'llm', icon: 'llm' },
    { id: 'settings', icon: 'settings' },
  ];

  function railHtml(current) {
    return '<nav class="rp-rail" aria-label="' + t('nav.toc') + '">' + RAIL.map(function (r) {
      if (r.sep) return '<div class="rp-rail-sep"></div>';
      return '<button class="rp-rail-item" type="button" tabindex="-1"' +
        (r.id === current ? ' aria-current="true"' : '') + '>' +
        icon(r.icon) + '<span>' + t('rp.rail.' + r.id) + '</span></button>';
    }).join('') + '</nav>';
  }

  /** opts: { rail, cols:[{label, width, html}], noRail } */
  function shell(opts) {
    var cols = opts.cols.map(function (c) {
      return '<section class="rp-col"' + (c.width ? ' style="width:' + c.width + 'px;flex:none"' : ' style="flex:1"') + '>' +
        '<header class="rp-col-head"><span>' + esc(c.label) + '</span>' + icon('chevronDown', 'chev') + '</header>' +
        '<div class="rp-col-body">' + c.html + '</div>' +
        '</section>';
    }).join('');

    return '<div class="rp-caption">' +
        '<span class="dot"></span><span class="dot"></span><span class="dot"></span>' +
        '<span>' + esc(opts.caption || t('panel.replica')) + '</span>' +
        '<span class="live">' + t('panel.demo') + '</span>' +
      '</div>' +
      '<div class="rp-body">' + (opts.noRail ? '' : railHtml(opts.rail)) + '<div class="rp-cols">' + cols + '</div></div>';
  }

  function btn(label, variant, attrs) {
    return '<button type="button" class="ui-btn ui-btn--sm ui-btn--' + (variant || 'ghost') + '" ' + (attrs || '') + '>' + esc(label) + '</button>';
  }

  // ---------------- 面板注册表 ----------------
  var PANELS = {};

  // ===== 控制中心 =====
  PANELS['control-center'] = function (el) {
    var state = { server: 'idle', sim: 'idle' };

    function svcCard(id, running) {
      var st = state[id];
      var chipCls = st === 'running' ? 'ui-chip--good' : st === 'starting' ? 'ui-chip--warn' : '';
      var stLabel = t('rp.cc.state.' + st);
      return '<div class="rp-section rp-svc">' +
        '<span class="ui-chip ' + chipCls + '"><span class="dot"></span>' + stLabel + '</span>' +
        '<div class="rp-svc-main">' +
          '<div class="rp-svc-name">' + t('rp.cc.' + id + '.name') + '</div>' +
          '<div class="rp-svc-desc">' + t('rp.cc.' + id + '.desc') + '</div>' +
          '<div class="rp-svc-note">' + t('rp.cc.' + id + '.note') + '</div>' +
        '</div>' +
        (st === 'running'
          ? btn(t('rp.cc.stop'), 'ghost', 'data-act="stop" data-svc="' + id + '"')
          : btn(t('rp.cc.start'), 'primary', 'data-act="start" data-svc="' + id + '"' + (id === 'sim' && state.server !== 'running' ? ' disabled' : ''))) +
        '</div>';
    }

    function body() {
      var n = (state.server === 'running' ? 1 : 0) + (state.sim === 'running' ? 1 : 0);
      var health = n === 0 ? t('rp.cc.health.allStopped') : t('rp.cc.health.ready');
      return '<div class="rp-h">' +
          '<span class="ui-chip ' + (n ? 'ui-chip--good' : '') + '">' + n + '/2</span>' +
          '<span class="count">' + health + '</span>' +
          '<span class="grow"></span>' +
          btn(t('rp.cc.startAll'), 'ghost', 'data-act="all-start"') +
          btn(t('rp.cc.stopAll'), 'ghost', 'data-act="all-stop"') +
        '</div>' +
        '<div class="rp-group-label">' + t('rp.cc.sec.basic') + '</div>' +
        svcCard('server') +
        '<div class="rp-group-label">' + t('rp.cc.sec.dep') + '</div>' +
        svcCard('sim');
    }

    function render() {
      el.innerHTML = shell({
        rail: 'home',
        cols: [{ label: t('rp.col.serviceControl'), html: body() }],
      });
    }

    function boot(id) {
      if (state[id] !== 'idle') return;
      state[id] = 'starting';
      render();
      setTimeout(function () { state[id] = 'running'; render(); }, 700);
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.getAttribute('data-act');
      var svc = b.getAttribute('data-svc');
      if (act === 'start') boot(svc);
      if (act === 'stop') { state[svc] = 'idle'; if (svc === 'server') state.sim = 'idle'; render(); }
      if (act === 'all-start') { boot('server'); setTimeout(function () { boot('sim'); }, 750); }
      if (act === 'all-stop') { state.server = 'idle'; state.sim = 'idle'; render(); }
    });

    render();
  };

  // ===== 世界管理 =====
  PANELS['world-manager'] = function (el, opts) {
    var worlds = opts.empty ? [] : [{ id: DEMO.worldId, name: DEMO.worldName, active: true }];
    var dlg = false;
    var form = { id: '', name: '' };

    function rows() {
      if (!worlds.length) return '<div class="rp-empty">' + t('rp.wm.empty') + '</div>';
      return '<div class="rp-list">' + worlds.map(function (w) {
        return '<div class="rp-row" aria-selected="' + (w.active ? 'true' : 'false') + '">' +
          '<div class="rp-row-main"><div class="rp-row-t">' + esc(w.id) + '</div>' +
          '<div class="rp-row-s">' + esc(w.name) + '</div></div>' +
          (w.active ? '<span class="ui-chip ui-chip--good">' + t('rp.wm.active') + '</span>'
                    : btn(t('rp.wm.switch'), 'ghost', 'data-act="activate" data-id="' + esc(w.id) + '"')) +
          '</div>';
      }).join('') + '</div>';
    }

    function dialog() {
      var bad = form.id && !/^[a-z0-9][a-z0-9-]{1,49}$/.test(form.id);
      return '<div class="rp-section" style="border-color:var(--accent)">' +
        '<div class="rp-section-title">' + t('rp.wm.dlg.title') + '</div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.id') + '</label>' +
          '<input class="ui-input" data-f="id" placeholder="tide" value="' + esc(form.id) + '">' +
          (bad ? '<div class="rp-hint" style="color:var(--crit)">' + t('rp.wm.dlg.idError') + '</div>' : '') +
        '</div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.name') + '</label>' +
          '<input class="ui-input" data-f="name" placeholder="潮汐" value="' + esc(form.name) + '"></div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.desc') + '</label>' +
          '<textarea class="ui-input" rows="2"></textarea></div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.lang') + '</label>' +
          '<select class="ui-input"><option>' + t('rp.wm.dlg.lang.zh') + '</option><option>' + t('rp.wm.dlg.lang.en') + '</option></select></div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.rating') + '</label>' +
          '<select class="ui-input"><option>' + t('rp.wm.dlg.rating.safe') + '</option><option>' + t('rp.wm.dlg.rating.all') + '</option></select></div>' +
        '<div class="rp-field"><label class="rp-label">' + t('rp.wm.dlg.era') + '</label>' +
          '<input class="ui-input" value="公元"></div>' +
        '<label class="rp-hint" style="display:flex;gap:6px;align-items:center;margin-bottom:10px">' +
          '<input type="checkbox" checked> ' + t('rp.wm.dlg.activate') + '</label>' +
        '<div style="display:flex;gap:8px;justify-content:flex-end">' +
          btn(t('rp.wm.dlg.cancel'), 'ghost', 'data-act="cancel"') +
          btn(t('rp.wm.dlg.create'), 'primary', 'data-act="create"' + (!form.id || bad ? ' disabled' : '')) +
        '</div></div>';
    }

    function render() {
      el.innerHTML = shell({
        rail: 'overview',
        cols: [{
          label: t('rp.col.world'),
          html: '<div class="rp-h"><span class="title">' + t('rp.wm.title') + '</span><span class="grow"></span>' +
            btn(t('rp.wm.refresh')) + btn(t('rp.wm.import')) + btn(t('rp.wm.new'), 'primary', 'data-act="new"') +
            '</div>' + rows() + (dlg ? dialog() : ''),
        }],
      });
      var f = el.querySelector('[data-f="id"]');
      if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
    }

    el.addEventListener('input', function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f');
      if (!f) return;
      form[f] = e.target.value;
      render();
    });

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.getAttribute('data-act');
      if (act === 'new') { dlg = true; form = { id: '', name: '' }; }
      if (act === 'cancel') dlg = false;
      if (act === 'create') {
        worlds.forEach(function (w) { w.active = false; });
        worlds.push({ id: form.id, name: form.name || form.id, active: true });
        dlg = false;
      }
      if (act === 'activate') {
        worlds.forEach(function (w) { w.active = w.id === b.getAttribute('data-id'); });
      }
      render();
    });

    render();
  };

  // ===== 设定文档 =====
  PANELS['lore'] = function (el, opts) {
    var files = opts.empty ? [] : [
      { name: '这个社区是什么.md', group: '', body: '# 像素酒馆\n\n一个几百人的中文游戏圈小社区。大家白天上班，晚上上线。\n\n没有大 V，最有名的也就是个几千粉的主播。' },
      { name: '大家在玩什么.md', group: '背景', body: '# 在玩什么\n\n主要是几款老游戏。新游戏出了会有人开帖聊，但热度两三天就过。' },
      { name: '不成文的规矩.md', group: '背景', body: '# 规矩\n\n- 晒收藏可以，标价格会被说\n- 吵架归吵架，不扒人现实身份' },
    ];
    var sel = files.length ? 0 : -1;
    var view = 'split';

    function left() {
      if (!files.length) return '<div class="rp-empty">' + t('rp.lore.empty') + '</div>';
      var groups = {};
      files.forEach(function (f, i) { (groups[f.group || t('rp.lore.ungrouped')] = groups[f.group || t('rp.lore.ungrouped')] || []).push(i); });
      return Object.keys(groups).map(function (g) {
        return '<div class="rp-group-label">' + esc(g) + '</div><div class="rp-list">' +
          groups[g].map(function (i) {
            return '<button class="rp-row" data-act="sel" data-i="' + i + '" aria-selected="' + (i === sel) + '">' +
              '<div class="rp-row-main"><div class="rp-row-t">' + esc(files[i].name) + '</div></div></button>';
          }).join('') + '</div>';
      }).join('');
    }

    function right() {
      if (sel < 0) return '<div class="rp-empty">' + t('rp.lore.pick') + '</div>';
      var f = files[sel];
      var src = '<pre style="margin:0;height:100%;white-space:pre-wrap">' + esc(f.body) + '</pre>';
      var prev = '<div style="font-size:13px">' + f.body.split('\n').map(function (l) {
        if (l.indexOf('# ') === 0) return '<div style="font-size:17px;font-weight:700;margin:4px 0 8px">' + esc(l.slice(2)) + '</div>';
        if (l.indexOf('- ') === 0) return '<div style="margin-left:14px">· ' + esc(l.slice(2)) + '</div>';
        return l ? '<div style="margin-bottom:6px;color:var(--text-dim)">' + esc(l) + '</div>' : '';
      }).join('') + '</div>';
      return '<div class="rp-h">' +
          '<div class="ui-seg">' +
            ['src', 'split', 'preview'].map(function (v) {
              return '<button data-act="view" data-v="' + v + '" aria-pressed="' + (view === v) + '">' + t('rp.lore.' + v) + '</button>';
            }).join('') +
          '</div><span class="grow"></span>' + btn(t('rp.lore.save'), 'primary') + btn(t('rp.lore.delete'), 'danger') +
        '</div>' +
        '<div style="display:flex;gap:10px">' +
          (view !== 'preview' ? '<div class="rp-section" style="flex:1;margin:0">' + src + '</div>' : '') +
          (view !== 'src' ? '<div class="rp-section" style="flex:1;margin:0">' + prev + '</div>' : '') +
        '</div>' +
        '<div class="rp-hint" style="margin-top:10px">' + t('rp.lore.backlinks', { n: 0 }) + '</div>';
    }

    function render() {
      el.innerHTML = shell({
        rail: 'world',
        cols: [
          { label: t('rp.col.worldSetup'), width: 232, html:
            '<div class="rp-h"><input class="ui-input" placeholder="' + t('rp.lore.search') + '" style="flex:1"></div>' +
            '<div class="rp-h">' + btn(t('rp.lore.new'), 'primary') + '</div>' + left() },
          { label: '设定文档', html: right() },
        ],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.getAttribute('data-act') === 'sel') sel = +b.getAttribute('data-i');
      if (b.getAttribute('data-act') === 'view') view = b.getAttribute('data-v');
      render();
    });

    render();
  };

  // ===== NPC 设计器 =====
  PANELS['npc'] = function (el, opts) {
    var list = opts.empty ? [] : DEMO.npcs.slice();
    var sel = list.length ? 0 : -1;
    var tab = opts.tab || 'identity';
    var TABS = ['identity', 'numbers', 'rp', 'life', 'media'];

    function left() {
      if (!list.length) return '<div class="rp-empty">' + t('rp.npc.emptyLeft') + '</div>';
      return '<div class="rp-list">' + list.map(function (n, i) {
        return '<button class="rp-row" data-act="sel" data-i="' + i + '" aria-selected="' + (i === sel) + '">' +
          '<div class="rp-row-main"><div class="rp-row-t">@' + esc(n.handle) + '</div>' +
          '<div class="rp-row-s">' + esc(n.mode) + ' · ' + (n.interests.join(' · ') || '—') + '</div></div></button>';
      }).join('') + '</div>';
    }

    function tabBody(n) {
      if (tab === 'identity') {
        return '<div class="rp-field"><label class="rp-label">昵称</label><input class="ui-input" value="' + esc(n.nick) + '"></div>' +
          '<div class="rp-field"><label class="rp-label">简介</label><textarea class="ui-input" rows="2">晚上八点开播，白天睡觉。</textarea></div>' +
          '<div class="rp-field"><label class="rp-label">认证</label><select class="ui-input"><option>个人</option><option>机构</option><option>无</option></select></div>';
      }
      if (tab === 'numbers') {
        return '<div class="rp-field"><label class="rp-label">驱动模式</label>' +
            '<select class="ui-input"><option>纯 LLM</option><option>半 LLM</option><option>纯模拟</option></select>' +
            '<div class="rp-hint">决定这个角色的内容由谁产出：大模型自己写，还是引擎按模板拼。</div></div>' +
          '<div class="rp-field"><label class="rp-label">兴趣</label><input class="ui-input" value="' + esc(n.interests.join(', ')) + '"></div>' +
          '<div class="rp-field"><label class="rp-label">发帖档位</label><select class="ui-input"><option>话痨</option><option>正常</option><option>潜水</option></select></div>';
      }
      if (tab === 'rp') {
        return '<div class="rp-field"><label class="rp-label">人设</label>' +
          '<textarea class="ui-input" rows="4">直播打游戏五年了，嘴碎，爱吐槽，但心不坏。粉丝三千出头，一直没火。</textarea></div>' +
          '<div class="rp-section"><div class="rp-section-title">例帖库</div>' +
          '<div class="rp-hint">按体裁分组，一组几条他真会说的话——这是他说话方式的第一手依据。</div></div>';
      }
      if (tab === 'life') {
        return '<div class="rp-section"><div class="rp-section-title">生活线</div>' +
          '<div class="rp-hint">他这段时间在忙什么。大模型写内容时会读，让他的帖子前后连得上。</div></div>';
      }
      return '<div class="rp-empty">给这个角色备的图。发帖配图会从这里挑。</div>';
    }

    function right() {
      if (sel < 0) return '<div class="rp-empty">' + t('rp.npc.emptyRight') + '</div>';
      var n = list[sel];
      return '<div class="rp-h"><span class="title">@' + esc(n.handle) + '</span>' +
          '<span class="count">(id ' + (100 + sel) + ')</span></div>' +
        '<div class="ui-seg" style="margin-bottom:12px">' + TABS.map(function (x) {
          return '<button data-act="tab" data-t="' + x + '" aria-pressed="' + (tab === x) + '">' + t('rp.npc.tab.' + x) + '</button>';
        }).join('') + '</div>' + tabBody(n);
    }

    function render() {
      el.innerHTML = shell({
        rail: 'npc',
        cols: [
          { label: t('rp.col.character'), width: 236, html:
            '<div class="rp-h">' + btn(t('rp.npc.new'), 'primary', 'style="width:100%"') + '</div>' + left() },
          { label: t('rp.col.character'), html: right() },
        ],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.getAttribute('data-act') === 'sel') sel = +b.getAttribute('data-i');
      if (b.getAttribute('data-act') === 'tab') tab = b.getAttribute('data-t');
      render();
    });

    render();
  };

  // ===== 内容池 =====
  PANELS['pools'] = function (el, opts) {
    var layer = opts.layer || 'component';
    var DATA = {
      component: [
        { name: '语气词', sub: '12 片段', body: '哈哈\n草\n服了\n绷不住了' },
        { name: '游戏名', sub: '6 片段', body: '那个老游戏\n新出的那个\n我那个本命' },
        { name: '时间词', sub: '5 片段', body: '刚刚\n昨晚\n今天下午' },
      ],
      grammar: [
        { name: '随口一句', sub: '2 槽', body: '{时间词}又打了两把{游戏名}，{语气词}' },
        { name: '发牢骚', sub: '1 槽', body: '{游戏名}这平衡性是真没救了' },
      ],
      pool: [
        { name: '日常水贴', sub: '体裁=顶层帖 · 语气=随意', body: '随口一句\n发牢骚' },
      ],
    };
    var sel = 0;

    function render() {
      var items = DATA[layer];
      var cur = items[sel] || null;
      el.innerHTML = shell({
        rail: 'world',
        cols: [
          { label: t('rp.col.worldSetup'), width: 250, html:
            '<div class="ui-seg" style="margin-bottom:10px">' +
              [['pool', 'rp.pools.pool'], ['grammar', 'rp.pools.grammar'], ['component', 'rp.pools.component']].map(function (p) {
                return '<button data-act="layer" data-l="' + p[0] + '" aria-pressed="' + (layer === p[0]) + '">' + t(p[1]) + '</button>';
              }).join('') +
            '</div>' +
            '<div class="rp-h">' + btn(t('rp.pools.new'), 'primary') + '</div>' +
            (items.length ? '<div class="rp-list">' + items.map(function (it, i) {
              return '<button class="rp-row" data-act="sel" data-i="' + i + '" aria-selected="' + (i === sel) + '">' +
                '<div class="rp-row-main"><div class="rp-row-t">' + esc(it.name) + '</div>' +
                '<div class="rp-row-s">' + esc(it.sub) + '</div></div></button>';
            }).join('') + '</div>' : '<div class="rp-empty">' + t('rp.pools.empty') + '</div>') },
          { label: '内容池', html: cur
            ? '<div class="rp-h"><span class="title">' + esc(cur.name) + '</span></div>' +
              '<div class="rp-field"><label class="rp-label">' + t('rp.pools.layer') + '</label>' +
                '<select class="ui-input"><option>' + t('rp.pools.layer.world') + '</option><option>' + t('rp.pools.layer.global') + '</option></select></div>' +
              '<div class="rp-field"><label class="rp-label">内容</label>' +
                '<textarea class="ui-input" rows="5">' + esc(cur.body) + '</textarea></div>' +
              '<div style="display:flex;gap:8px">' + btn(t('rp.pools.previewBtn')) + btn(t('rp.pools.save'), 'primary') + btn(t('rp.pools.delete'), 'danger') + '</div>'
            : '<div class="rp-empty">' + t('rp.pools.pick') + '</div>' },
        ],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.getAttribute('data-act') === 'layer') { layer = b.getAttribute('data-l'); sel = 0; }
      if (b.getAttribute('data-act') === 'sel') sel = +b.getAttribute('data-i');
      render();
    });

    render();
  };

  // ===== 控制台 =====
  PANELS['console'] = function (el) {
    var st = { paused: true, speed: 1, simMs: Date.UTC(2027, 2, 14, 20, 30, 0), steps: 0, simOn: false };
    var timer = null;

    function fmt(ms) {
      var d = new Date(ms);
      function p(n) { return String(n).padStart(2, '0'); }
      return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' +
        p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    }

    function render() {
      el.innerHTML = shell({
        rail: 'overview',
        cols: [{ label: t('rp.col.console'), html:
          '<div class="rp-section">' +
            '<div class="rp-section-title">' + t('rp.console.world') + '</div>' +
            row(t('rp.console.name'), DEMO.worldName) +
            row(t('rp.console.langRating'), '中文 / 安全') +
            row(t('rp.console.simTime'), '<span style="font-family:var(--font-num)">' + fmt(st.simMs) + '</span>') +
            row(t('rp.console.speed'), t(st.paused ? 'rp.console.paused' : 'rp.console.running', { n: st.speed })) +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:10px">' +
              btn(t(st.paused ? 'rp.console.resume' : 'rp.console.pause'), st.paused ? 'primary' : 'ghost', 'data-act="toggle"') +
              '<span class="rp-label" style="margin:0 0 0 6px">' + t('rp.console.speed') + '</span>' +
              [1, 2, 5, 20, 60].map(function (s) {
                return '<button type="button" class="ui-btn ui-btn--sm ui-btn--' + (st.speed === s ? 'primary' : 'ghost') + '" data-act="speed" data-s="' + s + '">×' + s + '</button>';
              }).join('') +
            '</div>' +
            '<div style="display:flex;gap:6px;align-items:center;margin-top:8px">' +
              '<span class="rp-label" style="margin:0">' + t('rp.console.jump') + '</span>' +
              btn(t('rp.console.jump1h'), 'ghost', 'data-act="jump" data-h="1"') +
              btn(t('rp.console.jump1d'), 'ghost', 'data-act="jump" data-h="24"') +
            '</div>' +
          '</div>' +
          '<div class="rp-section">' +
            '<div class="rp-section-title">' + t('rp.console.sim') + '</div>' +
            '<div style="margin-bottom:8px"><span class="ui-chip ' + (st.simOn ? 'ui-chip--good' : '') + '"><span class="dot"></span>' +
              t(st.simOn ? 'rp.console.simRunning' : 'rp.console.simIdle') + '</span></div>' +
            row(t('rp.console.drivingWorld'), st.simOn ? DEMO.worldId : '—') +
            row(t('rp.console.drivenAccounts'), st.simOn ? '3' : '—') +
            row(t('rp.console.steps'), '<span style="font-family:var(--font-num)">' + st.steps + '</span>') +
            '<div class="rp-hint">' + t('rp.console.steps.info') + '</div>' +
          '</div>',
        }],
      });
    }

    function row(k, v) {
      return '<div style="display:flex;gap:10px;font-size:12px;padding:3px 0">' +
        '<span style="color:var(--text-dim);min-width:104px">' + k + '</span><span>' + v + '</span></div>';
    }

    function tick() {
      if (st.paused) return;
      st.simMs += 1000 * st.speed;
      if (st.simOn) st.steps += 1;
      render();
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var a = b.getAttribute('data-act');
      if (a === 'toggle') { st.paused = !st.paused; st.simOn = !st.paused; }
      if (a === 'speed') st.speed = +b.getAttribute('data-s');
      if (a === 'jump') st.simMs += +b.getAttribute('data-h') * 3600e3;
      render();
    });

    render();
    timer = setInterval(tick, 1000);
    // 面板滚出视口就停表，免得后台空转
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(function (es) {
        var vis = es[0].isIntersecting;
        if (!vis && timer) { clearInterval(timer); timer = null; }
        else if (vis && !timer) timer = setInterval(tick, 1000);
      }).observe(el);
    }
  };

  // ===== 变量面板 ★ =====
  PANELS['variables'] = function (el, opts) {
    var BUILTIN = [
      { key: 'mood', name: t('rp.var.n.mood'), type: 'accum', src: 'runtime', lo: -100, hi: 100, bands: [
        { lo: -100, hi: -40, name: '低落', text: '你今天心情很差。话少，语气冲，别人说什么都懒得接。' },
        { lo: -40, hi: 30, name: '平常', text: '心情一般，没什么特别的。' },
        { lo: 30, hi: 100, name: '高兴', text: '你今天心情很好。愿意多聊两句，看谁都顺眼。' },
      ] },
      { key: 'energy', name: t('rp.var.n.energy'), type: 'accum', src: 'runtime', lo: 0, hi: 100, bands: [
        { lo: 0, hi: 35, name: '累', text: '你很累了。说话短，能不回就不回。' },
        { lo: 35, hi: 100, name: '有劲', text: '' },
      ] },
      { key: 'confidence', name: t('rp.var.n.confidence'), type: 'accum', src: 'runtime', lo: 0, hi: 100, bands: [] },
      { key: 'boredom', name: t('rp.var.n.boredom'), type: 'accum', src: 'runtime', lo: 0, hi: 100, bands: [] },
      { key: 'volatility', name: t('rp.var.n.volatility'), type: 'accum', src: 'runtime', lo: 0, hi: 100, bands: [] },
      { key: 'aggression', name: t('rp.var.n.aggression'), type: 'derived', src: 'profile', lo: 0, hi: 100, bands: [] },
      { key: 'jargon', name: t('rp.var.n.jargon'), type: 'derived', src: 'profile', lo: 0, hi: 100, bands: [] },
      { key: 'patience', name: t('rp.var.n.patience'), type: 'derived', src: 'profile', lo: 0, hi: 100, bands: [] },
      { key: 'affinity', name: t('rp.var.n.affinity'), type: 'derived', src: 'target', lo: -100, hi: 100, bands: [] },
      { key: 'familiarity', name: t('rp.var.n.familiarity'), type: 'derived', src: 'target', lo: 0, hi: 1, bands: [] },
    ];
    var WORLD = opts.withWorldVar === false ? [] : [
      { key: 'outfit', name: '今天穿什么', type: 'text', src: 'runtime', values: [
        { v: '睡衣', text: '你现在穿着睡衣，刚从床上爬起来。' },
        { v: '常服', text: '' },
        { v: '出门装', text: '你今天出了门，穿得整齐。' },
      ] },
    ];

    var sel = opts.select || 'mood';
    var tryVal = 55;
    var q = '';

    function find(k) {
      return WORLD.concat(BUILTIN).filter(function (v) { return v.key === k; })[0] || null;
    }

    function missing(v) {
      if (v.type === 'text') {
        var n = v.values.filter(function (x) { return !x.text; }).length;
        return n ? t('rp.var.warn.values', { n: n }) : '';
      }
      if (!v.bands.length) return t('rp.var.warn.none');
      var m = v.bands.filter(function (b) { return !b.text; }).length;
      return m ? t('rp.var.warn.bands', { n: m }) : '';
    }

    function listGroup(label, arr, emptyMsg) {
      var hit = arr.filter(function (v) { return !q || v.name.indexOf(q) !== -1; });
      return '<div class="rp-group-label">' + label + '</div>' +
        (hit.length ? '<div class="rp-list">' + hit.map(function (v) {
          var warn = missing(v);
          return '<button class="rp-row" data-act="sel" data-k="' + v.key + '" aria-selected="' + (sel === v.key) + '">' +
            '<div class="rp-row-main"><div class="rp-row-t">' + esc(v.name) + '</div>' +
            '<div class="rp-row-s">' + t('rp.var.type.' + (v.type === 'accum' ? 'accum' : v.type === 'text' ? 'text' : 'derived')) +
              ' · ' + t('rp.var.src.' + v.src) + '</div>' +
            (warn ? '<div class="rp-warn-text">' + warn + '</div>' : '') +
            '</div></button>';
        }).join('') + '</div>' : '<div class="rp-hint" style="padding:0 4px">' + emptyMsg + '</div>');
    }

    function bandsUi(v) {
      var hitI = -1;
      v.bands.forEach(function (b, i) { if (tryVal >= b.lo && tryVal <= b.hi) hitI = i; });
      if (!v.bands.length) {
        return '<div class="rp-empty">' + t('rp.var.bands.emptyNum') + '</div>';
      }
      return '<div class="rp-bands">' + v.bands.map(function (b, i) {
        return '<div class="rp-band' + (b.text ? '' : ' rp-band--empty') + (i === hitI ? ' is-hit' : '') + '">' +
          '<span class="rp-band-range">' + b.lo + ' ~ ' + b.hi + '</span>' +
          '<span style="flex:1;min-width:0"><span class="rp-band-name">' + esc(b.name) + '</span>' +
          '<span class="rp-band-text">' + (b.text ? esc(b.text) : '（这一档没写提示词 = 落在这档时不往人设里加话）') + '</span></span>' +
          '</div>';
      }).join('') + '</div>' +
      '<div style="display:flex;align-items:center;gap:9px;margin-top:12px">' +
        '<span class="rp-label" style="margin:0">' + t('rp.var.bands.try') + '</span>' +
        '<input type="range" min="' + v.lo + '" max="' + v.hi + '" value="' + tryVal + '" data-act="try" style="flex:1;accent-color:var(--accent)">' +
        '<span style="font-family:var(--font-num);font-size:12px;min-width:34px;text-align:right">' + tryVal + '</span>' +
      '</div>' +
      '<div class="rp-legend">' + t('rp.var.bands.tryHint') + '</div>';
    }

    function valuesUi(v) {
      return '<div class="rp-bands">' + v.values.map(function (x) {
        return '<div class="rp-band' + (x.text ? '' : ' rp-band--empty') + '">' +
          '<span style="flex:1;min-width:0"><span class="rp-band-name">' + esc(x.v) + '</span>' +
          '<span class="rp-band-text">' + (x.text ? esc(x.text) : '（点击给这个值开一段提示词）') + '</span></span></div>';
      }).join('') + '</div>' + '<div class="rp-legend">' + t('rp.var.bands.legend') + '</div>';
    }

    function right() {
      var v = find(sel);
      if (!v) return '<div class="rp-empty">' + t('rp.var.pick') + '</div>';
      var isBuiltin = BUILTIN.indexOf(v) !== -1;
      var readonly = v.src === 'profile' || v.src === 'target';

      return '<div class="rp-h">' +
          '<input class="ui-input" value="' + esc(v.name) + '" style="width:130px">' +
          '<span class="ui-chip">' + v.key + ' ' + icon('lock') + '</span>' +
          '<span class="ui-chip">' + t('rp.var.type.' + (v.type === 'accum' ? 'accum' : v.type === 'text' ? 'text' : 'derived')) + ' ' + icon('lock') + '</span>' +
          '<span class="grow"></span>' + btn(t('rp.var.save'), 'primary') +
        '</div>' +

        '<div class="rp-section"><div class="rp-section-title">' + t('rp.var.sec.def') + '</div>' +
          (readonly ? '<div class="rp-hint" style="margin-bottom:8px">' + t('rp.var.def.readonly') + '</div>' : '') +
          (v.type === 'text'
            ? '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.candidates') + '</label>' +
                v.values.map(function (x) { return '<input class="ui-input" value="' + esc(x.v) + '" style="margin-bottom:4px">'; }).join('') +
                '<div class="rp-hint">+ 加一个候选值</div></div>' +
              '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.initial') + '</label>' +
                '<input class="ui-input" placeholder="（第一个候选值）"></div>'
            : '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.range') + '</label>' +
                '<div style="display:flex;gap:6px"><input class="ui-input" value="' + v.lo + '"><input class="ui-input" value="' + v.hi + '"></div></div>' +
              (v.src === 'runtime'
                ? '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.baseline') + '</label><input class="ui-input" value="0"></div>' +
                  '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.decay') + '</label>' +
                    '<select class="ui-input"><option>' + t('rp.var.decay.linear') + '</option><option>' + t('rp.var.decay.ease') + '</option><option>' + t('rp.var.decay.none') + '</option></select>' +
                    '<div class="rp-hint">没有事件推它的时候，它自己慢慢回到基线——所以心情会平复、精力会恢复。</div></div>'
                : '<div class="rp-field"><label class="rp-label">' + t('rp.var.f.formula') + '</label>' +
                    '<input class="ui-input" value="100 - {耐心} * 0.6" placeholder="如：100 - {压力} * 0.6"></div>')
          ) +
        '</div>' +

        '<div class="rp-section"><div class="rp-section-title">' + t('rp.var.sec.scope') + '</div>' +
          '<div class="ui-seg"><button aria-pressed="true">' + t('rp.var.scope.all') + '</button>' +
          '<button aria-pressed="false">' + t('rp.var.scope.list') + '</button></div></div>' +

        '<div class="rp-section"><div class="rp-section-title">' +
          t(v.type === 'text' ? 'rp.var.sec.values' : 'rp.var.sec.bands') + '</div>' +
          (v.type === 'text' ? valuesUi(v) : bandsUi(v)) + '</div>' +

        '<div class="rp-section"><div class="rp-section-title">' + t('rp.var.perChar') + '</div>' +
          '<div class="rp-hint">' + t('rp.var.perChar.empty') + '</div></div>';
    }

    function render() {
      el.innerHTML = shell({
        rail: 'npc',
        cols: [
          { label: t('rp.col.variables'), width: 244, html:
            '<div class="rp-h"><span class="title">' + t('rp.var.title') + '</span>' +
              '<span class="count">' + (WORLD.length + BUILTIN.length) + '</span>' +
              '<span class="grow"></span>' + btn(t('rp.var.new'), 'primary') + '</div>' +
            '<input class="ui-input" placeholder="' + t('rp.var.search') + '" value="' + esc(q) + '" data-act="q" style="width:100%;margin-bottom:10px">' +
            listGroup(t('rp.var.grp.world'), WORLD, t('rp.var.grp.worldEmpty')) +
            listGroup(t('rp.var.grp.builtin'), BUILTIN, '') },
          { label: t('rp.col.variables'), html: right() },
        ],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="sel"]');
      if (!b) return;
      sel = b.getAttribute('data-k');
      var v = find(sel);
      if (v && v.type !== 'text') tryVal = Math.round((v.lo + v.hi) / 2);
      render();
    });

    el.addEventListener('input', function (e) {
      var a = e.target.getAttribute && e.target.getAttribute('data-act');
      if (a === 'try') {
        tryVal = +e.target.value;
        var v = find(sel);
        // 只重画分档区，免得拖滑杆时输入焦点被冲掉
        var host = el.querySelectorAll('.rp-section');
        var box = host[host.length - 2];
        if (box && v) box.innerHTML = '<div class="rp-section-title">' + t('rp.var.sec.bands') + '</div>' + bandsUi(v);
      }
      if (a === 'q') { q = e.target.value; render(); var f = el.querySelector('[data-act="q"]'); if (f) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); } }
    });

    render();
  };

  // ===== 时间轴（+ 检视栏：点方块看「为什么」） =====
  // 时间轴的方块此前是死的——点了没反应，而「点开看为什么」恰恰是这个面板存在的理由。
  // 现在点方块 → 右栏检视器出这条帖的来龙去脉。
  PANELS['timeline'] = function (el, opts) {
    var POSTS = [
      { row: 0, at: 6, w: 21, text: '又是被血月支配的一晚', time: '03-14 22:41', src: '大模型现写',
        mood: -18, energy: 62, trigger: '到点了，没人惹他——自己想发',
        why: '生活线里写着他这周在冲那个成就，连着几晚失败。心情偏低但没到低落档，所以语气是自嘲不是发火。' },
      { row: 0, at: 44, w: 17, text: '这平衡性真没救了', time: '03-15 01:12', src: '大模型现写',
        mood: -55, energy: 24, trigger: '摩卡回了他上一条，提到官方改动',
        why: '心情掉进「低落」档 + 精力进「累」档，两段提示词都进了人设卡——所以这条又短又冲。' },
      { row: 1, at: 20, w: 25, text: '新到的那只，柜子满了', time: '03-14 20:05', src: '大模型现写',
        mood: 41, energy: 78, trigger: '到点了，自己想发',
        why: '心情在「高兴」档。半 LLM：引擎定了「发个晒图帖」，措辞归模型。' },
      { row: 1, at: 68, w: 15, text: '灯一开就是不一样', time: '03-15 21:30', src: '大模型现写',
        mood: 35, energy: 55, trigger: '被老陈的帖勾起来了',
        why: '老陈那条提到了摆位，正好撞上她的兴趣词，于是她接了话。' },
      { row: 2, at: 52, w: 23, text: '加班到现在，就想上线摸两把', time: '03-15 23:48', src: '内容池模板',
        mood: 0, energy: 30, trigger: '到点了（他的活跃时段刚开始）',
        why: '纯模拟角色不调模型：从「日常水贴」池里拼了一句。这就是底噪——它不重要，但它得在。' },
    ];
    var names = DEMO.npcs.map(function (n) { return '@' + n.handle; });
    var sel = typeof opts.select === 'number' ? opts.select : -1;

    function inspector() {
      if (sel < 0) {
        return '<div class="rp-empty">点左边任意一个方块，这里会显示他当时<strong>为什么</strong>发那条。</div>';
      }
      var p = POSTS[sel];
      return '<div class="rp-section" style="margin-bottom:10px">' +
          '<div style="font-size:12.5px;line-height:1.5">' + esc(p.text) + '</div>' +
          '<div class="rp-hint" style="margin-top:5px">' + esc(names[p.row]) + ' · ' + esc(p.time) + '</div>' +
        '</div>' +
        '<div class="rp-section">' +
          '<div class="rp-section-title">当时的状态</div>' +
          bar('心情', p.mood, -100, 100) + bar('精力', p.energy, 0, 100) +
        '</div>' +
        '<div class="rp-section">' +
          '<div class="rp-section-title">为什么是这时候</div>' +
          '<div class="rp-hint">' + esc(p.trigger) + '</div>' +
        '</div>' +
        '<div class="rp-section">' +
          '<div class="rp-section-title">内容哪来的</div>' +
          '<span class="ui-chip ' + (p.src === '内容池模板' ? '' : 'ui-chip--good') + '">' + esc(p.src) + '</span>' +
          '<div class="rp-hint" style="margin-top:6px">' + esc(p.why) + '</div>' +
        '</div>';
    }

    function bar(label, v, lo, hi) {
      var pct = Math.round(((v - lo) / (hi - lo)) * 100);
      return '<div style="margin-bottom:7px">' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--text-dim)">' +
          '<span>' + label + '</span><span style="font-family:var(--font-num)">' + v + '</span></div>' +
        '<div style="height:4px;border-radius:var(--r-pill);background:var(--glass-2);margin-top:3px">' +
          '<div style="height:100%;width:' + pct + '%;border-radius:var(--r-pill);background:var(--grad-accent)"></div>' +
        '</div></div>';
    }

    function render() {
      el.innerHTML = shell({
        rail: 'observe',
        cols: [
          { label: t('rp.col.timeline'), html:
            '<div class="rp-h"><span class="title">' + t('rp.col.timeline') + '</span><span class="grow"></span>' +
              '<label class="rp-hint" style="display:flex;gap:5px;align-items:center"><input type="checkbox"> ' + t('rp.tl.longtail') + '</label></div>' +
            '<div style="border:1px solid var(--border);border-radius:var(--r-sm);overflow:hidden">' +
              names.map(function (nm, r) {
                return '<div class="rp-track">' +
                  '<div class="rp-track-name">' + esc(nm) + '</div>' +
                  POSTS.map(function (p, i) {
                    if (p.row !== r) return '';
                    return '<button class="rp-post" data-act="post" data-i="' + i + '"' +
                      (i === sel ? ' aria-selected="true"' : '') +
                      ' style="left:calc(92px + ' + p.at + '%);width:' + p.w + '%" title="' + esc(p.text) + '">' + esc(p.text) + '</button>';
                  }).join('') +
                '</div>';
              }).join('') +
            '</div>' +
            '<div class="rp-hint" style="margin-top:8px">横轴是世界的时间，每行一个账号，每个方块一条帖子。<strong>点一个方块试试。</strong></div>' },
          { label: t('rp.col.inspect'), width: 260, html: inspector() },
        ],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="post"]');
      if (!b) return;
      sel = +b.getAttribute('data-i');
      render();
    });

    render();
  };

  // ===== 库存 =====
  PANELS['inventory'] = function (el) {
    var ITEMS = [
      { topic: '那个老游戏', stance: 'earnest', owner: '@xiaowang_ot', ownerKind: 'sim',
        text: '打了三年了还在打，图啥呢。图便宜。', kind: 'loose' },
      { topic: '那个老游戏', stance: 'mock', owner: '@pinelight_22', ownerKind: 'ambient',
        text: '这游戏的新手引导还是十年前那个，笑死', kind: 'loose' },
      { topic: '手办晒柜', stance: 'support', owner: '@boxbox_hoard', ownerKind: 'ambient',
        text: '柜子第四层终于满了，下一个买柜子', kind: 'loose' },
      { topic: '砍套路风波', stance: 'attack', owner: '', ownerKind: 'new', topical: true,
        text: '玩了三年的东西一句话没了，补偿呢？', kind: 'package', replies: 6 },
      { topic: '手办晒柜', stance: 'neutral', owner: '@mint_shelf', ownerKind: 'ambient',
        text: '灯打斜一点，质感差很多', kind: 'loose', retired: true },
    ];
    var kind = 'all';
    var withRetired = false;

    function render() {
      var list = ITEMS.filter(function (i) {
        if (kind !== 'all' && i.kind !== kind) return false;
        if (!withRetired && i.retired) return false;
        return true;
      });
      el.innerHTML = shell({
        rail: 'observe',
        cols: [{ label: t('rp.col.inventory'), html:
          '<div class="rp-h"><span class="title">' + t('rp.inv.title') + '</span>' +
            '<span class="count">' + t('rp.inv.count', { n: list.length }) + '</span>' +
            '<span class="grow"></span>' +
            '<span class="ui-chip">' + t('rp.inv.waterline', { standalone: 4, reply: 0 }) + '</span></div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px">' +
            '<select class="ui-input"><option>' + t('rp.inv.topic.all') + '</option></select>' +
            '<div class="ui-seg">' +
              [['all', 'rp.inv.kind.all'], ['loose', 'rp.inv.kind.loose'], ['package', 'rp.inv.kind.package']].map(function (k) {
                return '<button data-act="kind" data-k="' + k[0] + '" aria-pressed="' + (kind === k[0]) + '">' + t(k[1]) + '</button>';
              }).join('') +
            '</div>' +
            '<label class="rp-hint" style="display:flex;gap:5px;align-items:center">' +
              '<input type="checkbox" data-act="retired"' + (withRetired ? ' checked' : '') + '> ' + t('rp.inv.includeRetired') + '</label>' +
          '</div>' +
          (list.length ? '<div class="rp-list">' + list.map(function (i) {
            return '<div class="rp-section" style="margin-bottom:6px' + (i.retired ? ';opacity:.55' : '') + '">' +
              '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:5px">' +
                '<span class="ui-chip">' + esc(i.topic) + '</span>' +
                (i.topical ? '<span class="ui-chip ui-chip--warn">' + t('rp.inv.topical') + '</span>' : '') +
                '<span class="ui-chip">' + t('rp.inv.stance.' + i.stance) + '</span>' +
                (i.kind === 'package' ? '<span class="ui-chip ui-chip--good">' + t('rp.inv.kind.package') + '</span>' : '') +
                (i.retired ? '<span class="ui-chip">' + t('rp.inv.retired') + '</span>' : '') +
              '</div>' +
              '<div style="font-size:12px;line-height:1.55">' + esc(i.text) + '</div>' +
              '<div class="rp-hint" style="margin-top:5px" title="' + t('rp.inv.owner.title') + '">' +
                '归属 ' + (i.ownerKind === 'new' ? t('rp.inv.newPersona') : esc(i.owner)) +
                (i.kind === 'package' ? ' · ' + t('rp.inv.replyTree', { n: i.replies }) : '') +
              '</div>' +
              (i.retired ? '<div style="margin-top:6px">' + btn(t('rp.inv.revive'), 'ghost') + '</div>' : '') +
            '</div>';
          }).join('') + '</div>' : '<div class="rp-empty">' + t('rp.inv.empty') + '</div>'),
        }],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="kind"]');
      if (b) { kind = b.getAttribute('data-k'); render(); }
    });
    el.addEventListener('change', function (e) {
      if (e.target.getAttribute('data-act') === 'retired') { withRetired = e.target.checked; render(); }
    });

    render();
  };

  // ===== 账号列表（人口册） =====
  PANELS['roster'] = function (el) {
    var ANCHORS = [
      { handle: 'pixelbar_news', name: '像素酒馆日报', sketch: '社区的公告号，通报体，只发活动和维护通知，从不掺和吵架' },
    ];
    var ENTRIES = [
      { handle: 'pinelight_22', name: '松灯', anchor: false, activity: 'night', used: 3, pro: '老玩家',
        sketch: '上班族，只在深夜上线，话少，爱阴阳怪气但没恶意' },
      { handle: 'boxbox_hoard', name: '盒子怪', anchor: false, activity: 'day', used: 1, pro: '',
        sketch: '手办入坑半年，什么都想买，感叹号多' },
      { handle: 'pixelbar_news', name: '像素酒馆日报', anchor: true, activity: 'all', used: 12, pro: '',
        sketch: '社区的公告号，通报体，只发活动和维护通知，从不掺和吵架' },
    ];
    var layer = 'all';

    function render() {
      var list = ENTRIES.filter(function (e2) {
        return layer === 'all' || (layer === 'anchor' ? e2.anchor : !e2.anchor);
      });
      el.innerHTML = shell({
        rail: 'observe',
        cols: [{ label: t('rp.col.roster'), html:
          '<div class="rp-h"><span class="title">' + t('rp.roster.title') + '</span>' +
            '<span class="count">' + t('rp.roster.stats', { anchor: 1, longtail: 2 }) + '</span></div>' +
          '<div class="rp-section">' +
            '<div style="display:flex;align-items:center;gap:6px;margin-bottom:6px">' +
              '<span class="rp-section-title" style="margin:0">' + t('rp.roster.anchors.title') + '</span>' +
              '<span class="grow" style="flex:1"></span>' + btn(t('rp.roster.anchors.add')) + btn(t('rp.roster.anchors.sync'), 'primary') +
            '</div>' +
            '<div class="rp-hint" style="margin-bottom:7px">' + t('rp.roster.anchors.subtitle', { n: ANCHORS.length }) + '</div>' +
            ANCHORS.map(function (a) {
              return '<div style="border:1px solid var(--border);border-radius:var(--r-sm);padding:7px 9px">' +
                '<div style="font-size:12px;font-weight:620">' + esc(a.name) + ' <span style="color:var(--text-dim);font-weight:400">@' + esc(a.handle) + '</span></div>' +
                '<div class="rp-hint">' + esc(a.sketch) + '</div></div>';
            }).join('') +
          '</div>' +
          '<div class="ui-seg" style="margin-bottom:8px">' +
            [['all', 'rp.roster.layer.all'], ['anchor', 'rp.roster.layer.anchor'], ['longtail', 'rp.roster.layer.longtail']].map(function (l) {
              return '<button data-act="layer" data-l="' + l[0] + '" aria-pressed="' + (layer === l[0]) + '">' + t(l[1]) + '</button>';
            }).join('') +
          '</div>' +
          '<input class="ui-input" placeholder="' + t('rp.roster.search') + '" style="width:100%;margin-bottom:8px">' +
          '<div class="rp-group-label">' + t('rp.roster.entries.count', { n: list.length }) + '</div>' +
          '<div class="rp-list">' + list.map(function (e2) {
            return '<div class="rp-section" style="margin-bottom:6px">' +
              '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px">' +
                '<span style="font-size:12px;font-weight:620">' + esc(e2.name) + '</span>' +
                '<span style="font-size:11px;color:var(--text-dim)">@' + esc(e2.handle) + '</span>' +
                (e2.anchor ? '<span class="ui-chip ui-chip--good">' + t('rp.roster.badge.anchor') + '</span>' : '') +
                '<span class="ui-chip">' + t('rp.roster.activity.' + e2.activity) + '</span>' +
              '</div>' +
              '<div class="rp-hint">' + esc(e2.sketch) + '</div>' +
              '<div class="rp-hint" style="margin-top:4px">' + t('rp.roster.entry.faceCount', { n: e2.used }) +
                (e2.pro ? ' · ' + t('rp.roster.entry.pro', { f: e2.pro }) : '') + '</div>' +
            '</div>';
          }).join('') + '</div>',
        }],
      });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act="layer"]');
      if (b) { layer = b.getAttribute('data-l'); render(); }
    });

    render();
  };

  // ---------------- 扫描并渲染 ----------------
  function boot() {
    var nodes = document.querySelectorAll('[data-replica]');
    Array.prototype.forEach.call(nodes, function (el) {
      var name = el.getAttribute('data-replica');
      var fn = PANELS[name];
      if (!fn) { el.innerHTML = '<div class="rp-empty">未知面板：' + esc(name) + '</div>'; return; }
      var opts = {};
      try { opts = JSON.parse(el.getAttribute('data-opts') || '{}'); } catch (e) { opts = {}; }
      el.classList.add('rp');
      fn(el, opts);
    });
  }

  window.TUT_PANELS = { registry: PANELS, boot: boot };
  boot();
})();
