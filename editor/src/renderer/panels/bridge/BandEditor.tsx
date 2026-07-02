import type { BandExample, BandExampleGenre, PersonaBand } from '@socialsim/shared';
import { btn, input } from '../npc/ui.js';

/** 单个档的编辑区：档名 / 行为指导 / 结构化例帖 / 语气·爱聊·底线 / 自由扩展段。受控组件，改动经 onChange 回传。 */

const GENRES: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];

export function BandEditor({
  band,
  readOnly,
  onChange,
  onDelete,
}: {
  band: PersonaBand;
  readOnly: boolean;
  onChange: (b: PersonaBand) => void;
  onDelete: () => void;
}) {
  // 值传 undefined = 删该字段（exactOptionalPropertyTypes 下用显式 undefined 型的补丁）。
  type BandPatch = { [K in keyof PersonaBand]?: PersonaBand[K] | undefined };
  const patch = (p: BandPatch): void => {
    const merged = { ...band, ...p } as Record<string, unknown>;
    for (const [k, v] of Object.entries(p)) if (v === undefined) delete merged[k];
    onChange(merged as unknown as PersonaBand);
  };
  const setExample = (i: number, p: Partial<BandExample>): void => {
    const arr = [...(band.examples ?? [])];
    arr[i] = { ...arr[i]!, ...p };
    patch({ examples: arr });
  };
  const extraEntries = Object.entries(band.extra ?? {});
  const setExtra = (entries: [string, string][]): void => {
    patch({ extra: entries.length ? Object.fromEntries(entries) : undefined });
  };

  return (
    <div className={`flex flex-col gap-3 ${readOnly ? 'opacity-50 pointer-events-none' : ''}`}>
      <div className="flex items-center gap-2">
        <input
          className={`${input} w-44 font-semibold`}
          placeholder="档名（作者给这一档起的名）"
          value={band.name ?? ''}
          onChange={(e) => patch({ name: e.target.value || undefined })}
        />
        <span className="text-(--dim) text-xs tabular-nums">
          {band.min ?? '−∞'} ~ {band.max ?? '+∞'}
        </span>
        <button className={`${btn} ml-auto`} onClick={onDelete} title="删掉这一档">删档</button>
      </div>

      <div>
        <div className="text-[11px] text-(--dim) mb-1">
          行为指导 <span className="opacity-70">— 这一档下怎么说话、在乎什么、如何反应、避开什么；写满写具体，别一句话</span>
        </div>
        <textarea
          className={`${input} w-full min-h-24 resize-y leading-relaxed`}
          value={band.behavior}
          onChange={(e) => patch({ behavior: e.target.value })}
        />
      </div>

      <div>
        <div className="text-[11px] text-(--dim) mb-1 flex items-center">
          例帖 <span className="opacity-70 ml-1">— 每条标清体裁和场景，模型不用猜语境</span>
          <button
            className="ml-auto text-(--blue) text-[11px] cursor-pointer"
            onClick={() => patch({ examples: [...(band.examples ?? []), { genre: '帖子', text: '' }] })}
          >
            + 加一条
          </button>
        </div>
        <div className="space-y-1.5">
          {(band.examples ?? []).map((ex, i) => (
            <div key={i} className="border border-(--border) rounded-lg p-2 space-y-1.5 bg-(--panel)">
              <div className="flex items-center gap-1.5">
                <select
                  className={input}
                  value={ex.genre}
                  onChange={(e) => setExample(i, { genre: e.target.value as BandExampleGenre })}
                >
                  {GENRES.map((g) => <option key={g}>{g}</option>)}
                </select>
                <input
                  className={`${input} flex-1`}
                  placeholder="场景 / 对什么人什么事（如：对方发了条晒成绩的帖）"
                  value={ex.ctx ?? ''}
                  onChange={(e) => {
                    const arr = [...(band.examples ?? [])];
                    const { ctx: _drop, ...rest } = arr[i]!;
                    arr[i] = e.target.value ? { ...arr[i]!, ctx: e.target.value } : (rest as BandExample);
                    patch({ examples: arr });
                  }}
                />
                <button
                  className="text-(--dim) hover:text-(--pink) cursor-pointer text-xs"
                  title="删这条"
                  onClick={() => patch({ examples: (band.examples ?? []).filter((_, j) => j !== i) })}
                >
                  ✕
                </button>
              </div>
              <textarea
                className={`${input} w-full min-h-9 resize-y`}
                placeholder="内容"
                value={ex.text}
                onChange={(e) => setExample(i, { text: e.target.value })}
              />
            </div>
          ))}
          {!(band.examples ?? []).length && (
            <div className="text-(--dim) text-[11px]">（这一档还没有例帖——基础示例库 fewshot.yaml 仍会喂给模型，这里只放"此状态下才会说的话"）</div>
          )}
        </div>
      </div>

      <div>
        <div className="text-[11px] text-(--dim) mb-1">语气 / 爱聊 / 底线</div>
        <div className="grid grid-cols-3 gap-2">
          <input className={input} placeholder="语气（如：松弛、爱玩梗）" value={band.tone ?? ''}
            onChange={(e) => patch({ tone: e.target.value || undefined })} />
          <input className={input} placeholder="爱聊（如：cos 进度、商单）" value={band.topics ?? ''}
            onChange={(e) => patch({ topics: e.target.value || undefined })} />
          <input className={input} placeholder="底线 / 禁忌（如：不端架子）" value={band.taboo ?? ''}
            onChange={(e) => patch({ taboo: e.target.value || undefined })} />
        </div>
      </div>

      <div>
        <div className="text-[11px] text-(--dim) mb-1 flex items-center">
          自由扩展段 <span className="opacity-70 ml-1">— 推荐模板外想加什么小节就加什么</span>
          <button
            className="ml-auto text-(--blue) text-[11px] cursor-pointer"
            onClick={() => setExtra([...extraEntries, ['', '']])}
          >
            + 加一段
          </button>
        </div>
        <div className="space-y-1.5">
          {extraEntries.map(([title, body], i) => (
            <div key={i} className="border border-(--border) rounded-lg p-2 space-y-1.5 bg-(--panel)">
              <div className="flex items-center gap-1.5">
                <input
                  className={`${input} w-44 font-semibold`}
                  placeholder="小标题"
                  value={title}
                  onChange={(e) => setExtra(extraEntries.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))}
                />
                <button
                  className="ml-auto text-(--dim) hover:text-(--pink) cursor-pointer text-xs"
                  onClick={() => setExtra(extraEntries.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </div>
              <textarea
                className={`${input} w-full min-h-9 resize-y`}
                placeholder="内容"
                value={body}
                onChange={(e) => setExtra(extraEntries.map((x, j) => (j === i ? [x[0], e.target.value] : x)))}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
