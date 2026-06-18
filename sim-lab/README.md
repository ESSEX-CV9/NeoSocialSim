# sim-lab · 状态机 MVP 沙盒

独立验证 NPC 内态（情绪 / 关系 / 记忆 / Activity 状态机）驱动**可信回复**的隔离沙盒。
完全在内存里跑、不连真实社交站、不碰 world.db。验证打磨完后，把 `engine/` 里的状态机搬回 `simulator`。

## 为什么有它

回复机制的可信度悬在状态机上（回不回 / 回谁 / 什么语气 / 要不要吵起来），而状态机在主路线里排在最后。
与其在沙地上盖楼、等状态机来了全部返工，不如先在这个隔离环境把最不确定的状态机跑通、改对，再装回去。
怎么折腾都不碰主项目。

## 跑

```bash
npm run dev:lab        # 浏览器可视化（顶栏控制 + 时间线 + NPC 内态卡 + 事件日志）
npm run smoke -w @socialsim/sim-lab [ticks]   # headless：跑 N tick 打印事件流与终态（默认 500）
```

可视化里：▶ 播放让世界自己跑、⏭ 单步、速度滑杆、💣 扔炸弹（让最好战的号发挑衅帖搅事）、↺ 重置。

## 验证什么（达到即说明状态机抽象站得住）

1. 性格不同的 NPC，回复行为/语气肉眼可辨地不一样。
2. 情绪随时间起伏，语气跟着变。
3. 关系靠互动攒出来，影响谁爱回谁。
4. 一来一回能升级成吵架，再按输/赢/超时收场。
5. 现场调 `tuning.json`，世界的"感觉"跟着响应——证明抽出来的旋钮是对的。
6. 跑的过程没有"这层抽象明显不对"的硌脚感（有就地改文档和模型）。

## 结构

```
tuning.json              所有可调值（代码不写死）。装回时这些键进 data/global-config/defaults.json
src/fixtures/pools/       data/global-pools + demo scene-pools 的原样拷贝（内容直接复用）
src/fixtures/cast.ts      固定演员表 + 派系对立表
src/engine/
  types.ts                运行时态（Mood/Edge/Memory/Activity…）= 装回时 npc-state.db 的行
  tuning.ts persona.ts    TuningService 最小实现 / alignment→persona 派生
  pools.ts content.ts     内容池加载（含 reply 孪生垫片）/ 选池 + 组装
  intent.ts               回复意图决策（敌意/亲善两分 → attack/mock/support/earnest）★核心
  assembler.ts            桥接真实组装引擎（单一真相源，直接引用 simulator 的）
  world.ts engine.ts      内存世界 + tick 编排（Activity FSM 在此驱动行为系统）
  systems/                mood / memory / relationship / activity / posting / reply
  smoke.ts                headless 冒烟入口
src/ui/                   React 可视化
```

## 已知的 lab 垫片（非真实现，装回时换掉）

- **reply 孪生池**：盘上场景池全是 standalone；`pools.ts` 把它们克隆出 `形态=reply` 的孪生供回复组装。
  真项目 Phase 3.1 会正式写 reply 形态内容池。
- **内容池为拷贝**：fixtures 是主项目数据的快照，不随主项目热更新（沙盒要自包含）。
- **派系对立表**写死在 `cast.ts`（世界数据），非 tuning。

## 装回去时

`engine/systems/{mood,memory,relationship,activity}` + `types.ts` 的运行时态搬进 `simulator/src/`，
落 `npc-state.db`；`tuning.json` 的命名空间并进 `data/global-config/defaults.json`；
reply 选池接真正的 reply 形态池。组装引擎本就是同一份（桥接的），无需翻译。
