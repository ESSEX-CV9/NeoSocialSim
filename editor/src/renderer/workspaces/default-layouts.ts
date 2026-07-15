import type { SerializedDockview } from "dockview-react";

/**
 * 部分工作区的默认布局是上下两排/堆叠的 2D 排布，columns（单排横向）表达不了，
 * 故直接以 dockview 序列化布局作默认（DockLayout.buildDefault 优先 fromJSON 这里）。
 * 内容来自作者在编辑器里拖好的排布（抓取自 tide 存档），面板参数均为通用类型（labelKey/panelId），不含世界数据。
 * 改这些默认：在编辑器里拖好某工作区 → 从 data/worlds/<id>/editor-layouts.json 的 last.dock[ws] 复制过来覆盖对应项。
 * 注：orientation 等字段是 dockview 枚举，此处为纯 JSON 字面量，故整体 as 转型（运行时值正确，fromJSON 接受）。
 */
export const DEFAULT_LAYOUTS = ({
  "overview": {
    "grid": {
      "root": {
        "type": "branch",
        "data": [
          {
            "type": "leaf",
            "data": { "views": ["overview:0:overview"], "activeView": "overview:0:overview", "id": "1" },
            "size": 500
          },
          {
            "type": "leaf",
            "data": { "views": ["overview:1:world-manager"], "activeView": "overview:1:world-manager", "id": "2" },
            "size": 520
          },
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": { "views": ["overview:2:console"], "activeView": "overview:2:console", "id": "3" },
                "size": 464
              },
              {
                "type": "leaf",
                "data": { "views": ["overview:2:row0:stats"], "activeView": "overview:2:row0:stats", "id": "4" },
                "size": 465
              }
            ],
            "size": 366
          }
        ],
        "size": 929
      },
      "width": 1386,
      "height": 929,
      "orientation": "HORIZONTAL"
    },
    "panels": {
      "overview:0:overview": { "id": "overview:0:overview", "contentComponent": "editorPanel", "params": { "labelKey": "col.overview", "panelId": "overview" }, "title": "世界总览" },
      "overview:1:world-manager": { "id": "overview:1:world-manager", "contentComponent": "editorPanel", "params": { "labelKey": "col.world", "panelId": "world-manager" }, "title": "世界管理" },
      "overview:2:console": { "id": "overview:2:console", "contentComponent": "editorPanel", "params": { "labelKey": "col.console", "panelId": "console" }, "title": "控制台" },
      "overview:2:row0:stats": { "id": "overview:2:row0:stats", "contentComponent": "editorPanel", "params": { "labelKey": "col.stats", "panelId": "stats" }, "title": "数据统计" }
    },
    "activeGroup": "2"
  },
  "world": {
    "grid": {
      "root": {
        "type": "branch",
        "data": [
          {
            "type": "leaf",
            "data": {
              "views": [
                "world:0:worldSetup"
              ],
              "activeView": "world:0:worldSetup",
              "id": "1"
            },
            "size": 693
          },
          {
            "type": "leaf",
            "data": {
              "views": [
                "world:1:params-tuning"
              ],
              "activeView": "world:1:params-tuning",
              "id": "2"
            },
            "size": 693
          }
        ],
        "size": 929
      },
      "width": 1386,
      "height": 929,
      "orientation": "HORIZONTAL"
    },
    "panels": {
      "world:0:worldSetup": {
        "id": "world:0:worldSetup",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.worldSetup",
          "special": "worldSetup"
        },
        "title": "世界设置"
      },
      "world:1:params-tuning": {
        "id": "world:1:params-tuning",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.paramsTuning",
          "panelId": "params-tuning"
        },
        "title": "参数与调参"
      }
    },
    "activeGroup": "1"
  },
  "schedule": {
    "grid": {
      "root": {
        "type": "branch",
        "data": [
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "schedule:1:history"
                  ],
                  "activeView": "schedule:1:history",
                  "id": "6"
                },
                "size": 689
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "agent-runs:3:2814976"
                  ],
                  "activeView": "agent-runs:3:2814976",
                  "id": "11"
                },
                "size": 689
              }
            ],
            "size": 422
          },
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "schedule:0:timeline"
                  ],
                  "activeView": "schedule:0:timeline",
                  "id": "5"
                },
                "size": 1094
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "schedule:2:inspector"
                  ],
                  "activeView": "schedule:2:inspector",
                  "id": "7"
                },
                "size": 284
              }
            ],
            "size": 499
          }
        ],
        "size": 1386
      },
      "width": 1386,
      "height": 929,
      "orientation": "VERTICAL"
    },
    "panels": {
      "schedule:1:history": {
        "id": "schedule:1:history",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.history",
          "panelId": "history"
        },
        "title": "铺历史"
      },
      "agent-runs:3:2814976": {
        "id": "agent-runs:3:2814976",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "panel.npc.title",
          "panelId": "npc"
        },
        "title": "NPC 设计器"
      },
      "schedule:0:timeline": {
        "id": "schedule:0:timeline",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.timeline",
          "panelId": "timeline"
        },
        "title": "时间轴"
      },
      "schedule:2:inspector": {
        "id": "schedule:2:inspector",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.inspect",
          "panelId": "inspector"
        },
        "title": "检视"
      }
    },
    "activeGroup": "7"
  },
  "observe": {
    "grid": {
      "root": {
        "type": "branch",
        "data": [
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "observe:1:roster",
                    "observe:3:stats"
                  ],
                  "activeView": "observe:3:stats",
                  "id": "9"
                },
                "size": 455.6666666666667
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "console:4:2910797"
                  ],
                  "activeView": "console:4:2910797",
                  "id": "14"
                },
                "size": 455.6666666666667
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "observe:2:inventory"
                  ],
                  "activeView": "observe:2:inventory",
                  "id": "11"
                },
                "size": 458.6666666666667
              }
            ],
            "size": 425
          },
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "observe:0:timeline"
                  ],
                  "activeView": "observe:0:timeline",
                  "id": "8"
                },
                "size": 1117
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "inspector:5:2955239"
                  ],
                  "activeView": "inspector:5:2955239",
                  "id": "15"
                },
                "size": 261
              }
            ],
            "size": 496
          }
        ],
        "size": 1386
      },
      "width": 1386,
      "height": 929,
      "orientation": "VERTICAL"
    },
    "panels": {
      "observe:1:roster": {
        "id": "observe:1:roster",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.roster",
          "panelId": "roster"
        },
        "title": "人口册"
      },
      "observe:3:stats": {
        "id": "observe:3:stats",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.stats",
          "panelId": "stats"
        },
        "title": "数据统计"
      },
      "console:4:2910797": {
        "id": "console:4:2910797",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "panel.console.title",
          "panelId": "console"
        },
        "title": "控制台"
      },
      "observe:2:inventory": {
        "id": "observe:2:inventory",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.inventory",
          "panelId": "inventory"
        },
        "title": "库存"
      },
      "observe:0:timeline": {
        "id": "observe:0:timeline",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "col.timeline",
          "panelId": "timeline"
        },
        "title": "时间轴"
      },
      "inspector:5:2955239": {
        "id": "inspector:5:2955239",
        "contentComponent": "editorPanel",
        "params": {
          "labelKey": "panel.inspector.title",
          "panelId": "inspector"
        },
        "title": "检视器"
      }
    },
    "activeGroup": "8"
  },
  "npc": {
    "grid": {
      "root": {
        "type": "branch",
        "data": [
          {
            "type": "branch",
            "data": [
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "npc:0:npc",
                    "npc:0:tab0:aura"
                  ],
                  "activeView": "npc:0:npc",
                  "id": "5"
                },
                "size": 590
              },
              {
                "type": "leaf",
                "data": {
                  "views": [
                    "npc:2:graph"
                  ],
                  "activeView": "npc:2:graph",
                  "id": "7"
                },
                "size": 331
              }
            ],
            "size": 667
          },
          {
            "type": "leaf",
            "data": {
              "views": [
                "npc:1:variables"
              ],
              "activeView": "npc:1:variables",
              "id": "6"
            },
            "size": 711
          }
        ],
        "size": 929
      },
      "width": 1386,
      "height": 929,
      "orientation": "HORIZONTAL"
    },
    "panels": {
      "npc:0:npc": {
        "id": "npc:0:npc",
        "contentComponent": "editorPanel",
        "tabComponent": "props.defaultTabComponent",
        "params": {
          "labelKey": "col.character",
          "panelId": "npc"
        },
        "title": "角色"
      },
      "npc:0:tab0:aura": {
        "id": "npc:0:tab0:aura",
        "contentComponent": "editorPanel",
        "tabComponent": "props.defaultTabComponent",
        "params": {
          "labelKey": "col.player",
          "panelId": "aura"
        },
        "title": "真人玩家"
      },
      "npc:2:graph": {
        "id": "npc:2:graph",
        "contentComponent": "editorPanel",
        "tabComponent": "props.defaultTabComponent",
        "params": {
          "labelKey": "col.graph",
          "panelId": "graph"
        },
        "title": "社交图谱"
      },
      "npc:1:variables": {
        "id": "npc:1:variables",
        "contentComponent": "editorPanel",
        "tabComponent": "props.defaultTabComponent",
        "params": {
          "labelKey": "col.variables",
          "panelId": "variables"
        },
        "title": "变量"
      }
    },
    "activeGroup": "6"
  }
} as unknown) as Record<string, SerializedDockview>;
