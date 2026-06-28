import fs from 'node:fs';
import path from 'node:path';
import type { WorldManager } from '../../core/world/world-manager.js';
import { NotFoundError, ValidationError } from '../../core/errors/app-error.js';

export interface LoreFile {
  filename: string;
  summary: string;
  sizeBytes: number;
  /** 文件内 [[双链]] 目标（原始 token，路径解析交给客户端）。 */
  outlinks: string[];
}

export interface LoreIndex {
  files: LoreFile[];
}

export interface LoreSearchHit {
  filename: string;
  line: number;
  snippet: string;
  count: number;
}

export class LoreService {
  constructor(private readonly worldManager: WorldManager) {}

  private loreDir(): string {
    const ctx = this.worldManager.current();
    const dir = path.join(this.worldManager.getWorldDir(ctx.worldId), 'lore');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  list(): LoreIndex {
    const dir = this.loreDir();
    // 递归列举（Node ≥20），把 OS 分隔符归一化为 '/'，filename 携带相对子路径
    const entries = fs
      .readdirSync(dir, { recursive: true })
      .map(e => String(e).split(path.sep).join('/'))
      .filter(f => f.endsWith('.md'));
    const files: LoreFile[] = entries.map(filename => {
      const content = fs.readFileSync(path.join(dir, filename), 'utf-8').replace(/^﻿/, '');
      return {
        filename,
        summary: this.extractSummary(content),
        sizeBytes: Buffer.byteLength(content, 'utf-8'),
        outlinks: this.extractOutlinks(content),
      };
    });
    return { files };
  }

  /** 全文搜索：遍历 lore 全文，命中文件返回首个匹配行 + 计数（大小写不敏感）。 */
  search(q: string): LoreSearchHit[] {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    const dir = this.loreDir();
    const entries = fs
      .readdirSync(dir, { recursive: true })
      .map(e => String(e).split(path.sep).join('/'))
      .filter(f => f.endsWith('.md'));
    const hits: LoreSearchHit[] = [];
    for (const filename of entries) {
      const content = fs.readFileSync(path.join(dir, filename), 'utf-8').replace(/^﻿/, '');
      const lines = content.split('\n');
      let firstLine = -1;
      let snippet = '';
      let count = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.toLowerCase().includes(needle)) {
          count++;
          if (firstLine < 0) {
            firstLine = i + 1;
            snippet = line.trim().slice(0, 200);
          }
        }
      }
      if (count > 0) hits.push({ filename, line: firstLine, snippet, count });
    }
    return hits;
  }

  read(filename: string): { filename: string; content: string } {
    this.validateFilename(filename);
    const filePath = path.join(this.loreDir(), filename);
    if (!fs.existsSync(filePath)) throw new NotFoundError(`Lore file "${filename}" not found`);
    const content = fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
    return { filename, content };
  }

  write(filename: string, content: string): void {
    this.validateFilename(filename);
    const full = path.join(this.loreDir(), filename);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf-8');
  }

  remove(filename: string): void {
    this.validateFilename(filename);
    const dir = this.loreDir();
    const filePath = path.join(dir, filename);
    if (!fs.existsSync(filePath)) throw new NotFoundError(`Lore file "${filename}" not found`);
    fs.unlinkSync(filePath);
    // 清理因删除而空掉的子文件夹（向上至 lore 根，遇非空即停），避免遗留空分组
    let parent = path.dirname(filePath);
    while (parent !== dir && parent.startsWith(dir + path.sep)) {
      if (fs.readdirSync(parent).length > 0) break;
      fs.rmdirSync(parent);
      parent = path.dirname(parent);
    }
  }

  private validateFilename(filename: string): void {
    if (!filename.endsWith('.md')) throw new ValidationError('Lore files must be .md');
    // 允许 '/' 作子文件夹分隔，但挡反斜杠、前导斜杠、'..' 段，并纵深校验解析路径不越界
    if (filename.includes('\\') || filename.startsWith('/')) {
      throw new ValidationError('Invalid filename');
    }
    if (filename.split('/').some(seg => seg === '..' || seg === '')) {
      throw new ValidationError('Invalid filename');
    }
    const dir = this.loreDir();
    const full = path.resolve(dir, filename);
    if (full !== dir && !full.startsWith(dir + path.sep)) {
      throw new ValidationError('Invalid filename');
    }
  }

  /** 提取文件内 [[双链]] 目标，去重。 */
  private extractOutlinks(content: string): string[] {
    const out = new Set<string>();
    for (const m of content.matchAll(/\[\[([^\]]+)\]\]/g)) {
      const t = m[1]!.trim();
      if (t) out.add(t);
    }
    return [...out];
  }

  private extractSummary(content: string): string {
    const frontmatterMatch = content.match(/^---\s*\n([\s\S]*?)\n---/);
    if (frontmatterMatch) {
      const fm = frontmatterMatch[1]!;
      const descMatch = fm.match(/(?:summary|description):\s*(.+)/i);
      if (descMatch) return descMatch[1]!.trim();
    }
    const lines = content.split('\n').filter(l => l.trim() && !l.startsWith('#') && !l.startsWith('---'));
    return lines[0]?.trim().slice(0, 200) ?? '';
  }
}
