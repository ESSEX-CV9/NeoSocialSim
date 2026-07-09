// 迁移长期话题存储：evergreen-topics.json（所有话题挤一个文件）-> topics/<话题名>/dossier.json（一话题一文件夹）。
// 设计 docs/m5-topic-dossier.md §三：原 desc 放进 background、audience/keywords/language/watermark 照搬、
// 新增字段（angles/viewpoints/voice/pins）留空待作者在编辑器里补。迁移后原文件改名 .migrated 留档，代码只认文件夹。
// 用法：node scripts/migrate-topics-to-dossier.mjs [worldId ...]   不带参数 = data/worlds 下有该文件的全部世界。
import fs from 'node:fs';
import path from 'node:path';

const dataRoot = path.resolve('data', 'worlds');
const args = process.argv.slice(2);
const worlds = args.length
  ? args
  : fs.existsSync(dataRoot)
    ? fs.readdirSync(dataRoot).filter((d) => fs.existsSync(path.join(dataRoot, d, 'evergreen-topics.json')))
    : [];

if (!worlds.length) {
  console.log('没有待迁移的世界（data/worlds 下无 evergreen-topics.json）。');
  process.exit(0);
}

for (const w of worlds) {
  const file = path.join(dataRoot, w, 'evergreen-topics.json');
  if (!fs.existsSync(file)) {
    console.log(`- ${w}: 无 evergreen-topics.json，跳过`);
    continue;
  }
  let text = fs.readFileSync(file, 'utf-8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const topics = JSON.parse(text);
  let n = 0;
  for (const [name, def] of Object.entries(topics)) {
    const dir = path.join(dataRoot, w, 'topics', name);
    fs.mkdirSync(dir, { recursive: true });
    const dossier = {
      lifespan: 'evergreen',
      ...(def.desc ? { background: def.desc } : {}),
      ...(def.audience ? { audience: def.audience } : {}),
      ...(def.keywords ? { keywords: def.keywords } : {}),
      ...(def.language ? { language: def.language } : {}),
      ...(def.watermark ? { watermark: def.watermark } : {}),
    };
    fs.writeFileSync(path.join(dir, 'dossier.json'), JSON.stringify(dossier, null, 2), 'utf-8'); // 无 BOM
    n++;
  }
  fs.renameSync(file, `${file}.migrated`);
  console.log(`✓ ${w}: 迁移 ${n} 个长期话题 -> topics/，原文件改名 evergreen-topics.json.migrated`);
}
