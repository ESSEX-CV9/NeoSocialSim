/**
 * 桥接：直接复用真实组装引擎（simulator/src/content-pool/assembler.ts，纯函数、只依赖 shared 类型）。
 * 全 lab 只在此一处引用其跨工作区路径；它是单一真相源——沙盒测的就是真引擎，装回时无需翻译。
 * Vite 的 server.fs.allow 已放开到仓库根以允许此越界导入（见 vite.config.ts）。
 */
export {
  assembleDetailed,
  assemble,
  poolShape,
  poolsForShape,
  seededRng,
  weightedPick,
  type AssembleContext,
  type AssembleResult,
} from '../../../simulator/src/content-pool/assembler';
