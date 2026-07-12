/**
 * 编辑器背景图（每世界一张，data/worlds/<id>/editor-background.img）：铺在编辑器画布层，
 * 玻璃面板半透覆盖它（#11）。纯编辑器外观、不入模拟器。存原始字节 + 按魔数嗅探 content-type 回传。
 * 原子落盘（tmp+rename）。只收常见图片类型。
 */
import { mkdir, readFile, rename, writeFile, unlink, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

function bgPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'editor-background.img');
}

/** 按魔数嗅探图片类型；非图片返回 null。 */
export function sniffImageType(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  return null;
}

/** 该世界有没有背景图（不读全文件，stat 即可）。 */
export async function hasBackground(dataDir: string, worldId: string): Promise<boolean> {
  try {
    await stat(bgPath(dataDir, worldId));
    return true;
  } catch {
    return false;
  }
}

/** 读背景图字节 + 类型；无则 null。 */
export async function readBackground(dataDir: string, worldId: string): Promise<{ buf: Buffer; type: string } | null> {
  let buf: Buffer;
  try {
    buf = await readFile(bgPath(dataDir, worldId));
  } catch {
    return null;
  }
  const type = sniffImageType(buf) ?? 'application/octet-stream';
  return { buf, type };
}

/** 写背景图（原子）。非图片字节抛错。 */
export async function writeBackground(dataDir: string, worldId: string, buf: Buffer): Promise<void> {
  if (!sniffImageType(buf)) throw new Error('not a supported image (png/jpeg/gif/webp)');
  const file = bgPath(dataDir, worldId);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, file);
}

/** 删背景图（无则忽略）。 */
export async function deleteBackground(dataDir: string, worldId: string): Promise<void> {
  try {
    await unlink(bgPath(dataDir, worldId));
  } catch {
    /* 无文件即已是目标态 */
  }
}
