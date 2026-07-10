import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import type { NpcProfile, PostFormsConfig } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { ApiClient } from '../api-client.js';
import { MediaSession, createMediaToolExecutor, mediaToolDefs, withEmbeds } from './media-tools.js';
import type { ToolContext } from './tools.js';
import { samplePostForm } from '../systems/sm/forms.js';
import { buildTask } from '../content-source/llm-content-source.js';

/**
 * 视频帖冒烟（纯本地，fixture 现写现清，零网络）：
 *  A 工具面（mediaToolDefs 带/不带视频、search_video 候选整形、搜索不可用诚实报错）；
 *  B attach 引入（嵌入站→链接卡且一帖一段 / 下载站→轮询任务到 done 收 mediaId / 任务失败与超时收 failed）；
 *  C withEmbeds（附正文末尾/已含不重复/无嵌入原样）；
 *  D 形态抽签与任务块（视频帖抽出 mediaKind、任务块出配视频行）。
 * 跑：npm run smoke:video -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'video-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
// 轮询等待压短便于断言超时
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({ media: { videoIngestTimeoutMs: 250, videoPollIntervalMs: 40 } }), 'utf-8');

class FakeApi {
  unavailable = false;
  taskStatuses: string[] = [];
  private taskIdx = 0;
  ingestCalls: string[] = [];
  videoSearch(_t: string, q: string): Promise<{ results: unknown[] }> {
    if (this.unavailable) return Promise.reject(new Error('yt-dlp 未安装'));
    return Promise.resolve({
      results: [
        { url: `https://youtube.com/watch?v=${q}1`, title: `${q} 精剪`, thumbnail: 'https://i/1.jpg', durationMs: 205_000, source: 'youtube' },
        { url: `https://smallsite.example/v/${q}2`, title: `${q} 实拍`, thumbnail: null, durationMs: 3_725_000, source: 'rule34video' },
      ],
    });
  }
  videoIngest(_t: string, url: string): Promise<{ embed?: { embedUrl: string }; task?: { id: string } }> {
    this.ingestCalls.push(url);
    if (url.includes('youtube.com')) return Promise.resolve({ embed: { embedUrl: url } });
    this.taskIdx = 0;
    return Promise.resolve({ task: { id: 't1' } });
  }
  videoTask(_t: string, _id: string): Promise<{ task: { status: string; media?: { id: number }; errorMessage?: string } }> {
    const status = this.taskStatuses[Math.min(this.taskIdx++, this.taskStatuses.length - 1)] ?? 'downloading';
    if (status === 'done') return Promise.resolve({ task: { status, media: { id: 501 } } });
    if (status === 'error') return Promise.resolve({ task: { status, errorMessage: '源站拒绝' } });
    return Promise.resolve({ task: { status } });
  }
}

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const api = new FakeApi();
const toolCtx: ToolContext = { token: 'tok', adminToken: 'k', userId: '9201', handle: 'va' };

async function exec(session: MediaSession, name: string, input: Record<string, unknown>): Promise<string> {
  const executor = createMediaToolExecutor(api as unknown as ApiClient, tuning, session, { includeVideo: true });
  const r = await executor.execute(name, input, toolCtx);
  return typeof r === 'string' ? r : r.content;
}

async function run(): Promise<void> {
  console.log('A. 工具面');
  ok(mediaToolDefs(true).map((d) => d.name).join(',') === 'search_media,search_video,read_line_media,attach_media', 'A1 带视频=四件');
  ok(mediaToolDefs().map((d) => d.name).join(',') === 'search_media,read_line_media,attach_media', 'A2 缺省仍三件（半 LLM 没抽中视频帖拿不到）');
  const s1 = new MediaSession();
  const res = JSON.parse(await exec(s1, 'search_video', { query: '开箱' })) as Array<{ n: number; kind: string; duration?: string }>;
  ok(res.length === 2 && res.every((r) => r.kind === 'video'), 'A3 候选带 kind=video');
  ok(res[0]!.duration === '3:25' && res[1]!.duration === '1:02:05', 'A4 时长格式化（分秒/时分秒）');
  api.unavailable = true;
  const bad = JSON.parse(await exec(s1, 'search_video', { query: 'x' })) as { error?: string };
  ok(!!bad.error && bad.error.includes('不可用'), 'A5 yt-dlp 未装：诚实报不可用不抛');
  api.unavailable = false;

  console.log('B. attach 引入');
  // 嵌入站（候选 1）→ 链接卡
  const r1 = JSON.parse(await exec(s1, 'attach_media', { ns: [1] })) as { attached: unknown[] };
  ok(r1.attached.length === 1 && s1.embedUrls.length === 1 && s1.attachments.length === 0, 'B1 嵌入站：进 embedUrls 不占附件');
  // 再来一段：一帖一段
  const again = JSON.parse(await exec(s1, 'search_video', { query: '第二段' })) as Array<{ n: number }>;
  const r2 = JSON.parse(await exec(s1, 'attach_media', { ns: [again[0]!.n] })) as { failed?: Array<{ error: string }> };
  ok(!!r2.failed?.length && r2.failed[0]!.error.includes('一段就够'), 'B2 链接卡一帖一段');
  // 下载站（候选 2）→ 轮询到 done
  api.taskStatuses = ['downloading', 'downloading', 'done'];
  const r3 = JSON.parse(await exec(s1, 'attach_media', { ns: [2] })) as { attached: unknown[] };
  ok(r3.attached.length === 1 && s1.attachments.some((a) => a.mediaId === '501'), 'B3 下载站：等任务完成收 mediaId 进附件');
  // 任务失败
  const s2 = new MediaSession();
  await exec(s2, 'search_video', { query: '翻车' });
  api.taskStatuses = ['error'];
  const r4 = JSON.parse(await exec(s2, 'attach_media', { ns: [2] })) as { failed?: Array<{ error: string }> };
  ok(!!r4.failed?.length && r4.failed[0]!.error.includes('源站拒绝'), 'B4 任务失败：failed 带原因');
  // 超时
  api.taskStatuses = ['downloading'];
  const r5 = JSON.parse(await exec(s2, 'attach_media', { ns: [2] })) as { failed?: Array<{ error: string }> };
  ok(!!r5.failed?.length && r5.failed[0]!.error.includes('超时'), 'B5 一直下不完：超时放弃不卡死');

  console.log('C. withEmbeds');
  ok(withEmbeds('看这段', s1) === `看这段\n${s1.embedUrls[0]}`, 'C1 链接卡附正文末尾');
  ok(withEmbeds(`正文自带 ${s1.embedUrls[0]} 了`, s1) === `正文自带 ${s1.embedUrls[0]} 了`, 'C2 正文已含不重复附');
  ok(withEmbeds('无视频', new MediaSession()) === '无视频', 'C3 无嵌入原样');

  console.log('D. 形态抽签与任务块');
  // 世界覆盖：全局各类别归零、只留视频帖——抽样必中，断言 mediaKind 透传
  const globalForms = JSON.parse(readFileSync(path.join(dataDir, 'global-config', 'post-forms.json'), 'utf-8').replace(/^﻿/, '')) as PostFormsConfig;
  const zeroed: Record<string, { weight: number }> = {};
  for (const name of Object.keys(globalForms)) if (name !== '视频帖') zeroed[name] = { weight: 0 };
  writeFileSync(path.join(worldDir, 'post-form-overrides.json'), JSON.stringify({ va: zeroed }), 'utf-8');
  const profile: NpcProfile = { userId: 9201, handle: 'va', drivingMode: 'half_llm', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced' };
  const registry = new EntityRegistry();
  const entity = registry.register({ userId: '9201', displayName: 'va', profile }, tuning);
  const form = samplePostForm(entity, () => 0.1, tuning, dataDir);
  ok(!!form && form.category === '视频帖' && form.mediaKind === 'video' && form.mediaCount === 1, 'D1 抽中视频帖带 mediaKind');
  const task = buildTask({ entity, shape: 'standalone', form: { category: form!.category, desc: form!.desc, lengthTier: form!.lengthTier }, media: { count: 1, kind: 'video' } });
  ok(task.includes('search_video') && task.includes('never reference a video'), 'D2 任务块出配视频行（工具指引 + 不指涉未挂载视频）');
  const taskImg = buildTask({ entity, shape: 'standalone', media: { count: 2 } });
  ok(taskImg.includes('image(s)') && !taskImg.includes('search_video'), 'D3 配图行不受影响');

  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:video ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
