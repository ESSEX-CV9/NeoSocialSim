/* ============================================================
   教程站背景图 —— 与编辑器同一口径（见 editor/src/renderer/state/editor-bg.ts）：
   默认用编辑器那张内置图，可换成自己的图（存 IndexedDB，离线持久），也可以清成无图。

   注意：背景铺在 .t-bg 这个固定定位的独立元素上，不是 body 的 background-attachment: fixed。
   fixed 背景会被提到独立合成层，后代的 backdrop-filter 就模糊不到它——编辑器为此写过警告。
   ============================================================ */
(function () {
  'use strict';

  var assetsDir = (function () {
    var s = document.currentScript || (function () {
      var all = document.getElementsByTagName('script');
      return all[all.length - 1];
    })();
    return s.src.replace(/[^/]*$/, '');
  })();
  var DEFAULT_URL = assetsDir + 'default-background.jpg';

  var DB_NAME = 'socialsim-tutorial';
  var STORE = 'kv';
  var KEY = 'background';

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function readRecord() {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(STORE, 'readonly');
        var r = tx.objectStore(STORE).get(KEY);
        r.onsuccess = function () { resolve(r.result || { mode: 'default' }); };
        r.onerror = function () { resolve({ mode: 'default' }); };
      });
    }).catch(function () { return { mode: 'default' }; });
  }

  function writeRecord(rec) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(rec, KEY);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    }).catch(function () { /* 存不下就只当次生效 */ });
  }

  var objectUrl = null;
  var current = { mode: 'default', url: DEFAULT_URL };
  var listeners = [];

  function emit() { listeners.forEach(function (cb) { cb(current); }); }

  /** 铺到 .t-bg：有图设 --bg-image + data-bg，无图清掉回落主题画布。 */
  function paint() {
    var el = document.querySelector('.t-bg');
    if (!el) return;
    if (current.url) {
      document.documentElement.style.setProperty('--bg-image', 'url("' + current.url + '")');
      el.setAttribute('data-bg', '1');
    } else {
      document.documentElement.style.removeProperty('--bg-image');
      el.removeAttribute('data-bg');
    }
  }

  function setCurrent(next) {
    if (objectUrl && next.url !== objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = null; }
    current = next;
    paint();
    emit();
  }

  window.TUT_BG = {
    get: function () { return current; },
    subscribe: function (cb) { listeners.push(cb); cb(current); },

    /** 应用已存的选择（每页加载调一次）。 */
    apply: function () {
      return readRecord().then(function (rec) {
        if (rec.mode === 'custom' && rec.blob) {
          objectUrl = URL.createObjectURL(rec.blob);
          setCurrent({ mode: 'custom', url: objectUrl });
        } else if (rec.mode === 'none') {
          setCurrent({ mode: 'none', url: '' });
        } else {
          setCurrent({ mode: 'default', url: DEFAULT_URL });
        }
      });
    },
    setFile: function (file) {
      return writeRecord({ mode: 'custom', blob: file }).then(function () {
        objectUrl = URL.createObjectURL(file);
        setCurrent({ mode: 'custom', url: objectUrl });
      });
    },
    restoreDefault: function () {
      return writeRecord({ mode: 'default' }).then(function () {
        setCurrent({ mode: 'default', url: DEFAULT_URL });
      });
    },
    clear: function () {
      return writeRecord({ mode: 'none' }).then(function () {
        setCurrent({ mode: 'none', url: '' });
      });
    },
  };
})();
