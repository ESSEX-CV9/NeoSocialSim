// 图片资源导入（vite 打包为 URL 字符串）。此文件无顶层 import/export，是全局脚本，
// 内的 declare module 为全局环境声明，供 renderer 各处 import 图片资源。
declare module '*.jpg' {
  const src: string;
  export default src;
}
declare module '*.png' {
  const src: string;
  export default src;
}
declare module '*.webp' {
  const src: string;
  export default src;
}
