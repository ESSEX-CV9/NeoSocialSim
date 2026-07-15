import type { BandExample, BandExampleGenre, PersonaBand } from '@socialsim/shared';
import { Button, useI18n } from '@socialsim/ui';

/** 单个档的编辑区：档名 / 行为指导 / 结构化例帖 / 语气·爱聊·底线 / 自由扩展段。受控组件，改动经 onChange 回传。 */

const GENRES: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];
/** 体裁值是数据（BandExampleGenre），只本地化显示标签，option value 仍存原值。 */
const GENRE_KEY: Record<BandExampleGenre, string> = {
  帖子: 'bridge.genre.post',
  回复: 'bridge.genre.reply',
  引用: 'bridge.genre.quote',
  私信: 'bridge.genre.dm',
};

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
  const { t } = useI18n();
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
        {band.value !== undefined ? (
          // 文本变量：值本身就是这段提示词的身份，不需要档名。
          <span className="font-semibold text-sm">「{band.value}」</span>
        ) : (
          <>
            <input
              className="ui-input w-44 font-semibold"
              placeholder={t('bridge.band.name.ph')}
              value={band.name ?? ''}
              onChange={(e) => patch({ name: e.target.value || undefined })}
            />
            <span className="text-(--text-dim) text-xs tabular-nums">{band.min ?? '−∞'} ~ {band.max ?? '+∞'}</span>
          </>
        )}
        <Button size="sm" className="ml-auto" onClick={onDelete} title={t('bridge.band.delete.title')}>{t('bridge.band.delete')}</Button>
      </div>

      <div>
        <div className="text-[11px] text-(--text-dim) mb-1">
          {t('bridge.band.behavior')} <span className="opacity-70">{t('bridge.band.behavior.hint')}</span>
        </div>
        <textarea
          className="ui-input w-full min-h-24 resize-y leading-relaxed"
          value={band.behavior}
          onChange={(e) => patch({ behavior: e.target.value })}
        />
      </div>

      <div>
        <div className="text-[11px] text-(--text-dim) mb-1 flex items-center">
          {t('bridge.band.examples')} <span className="opacity-70 ml-1">{t('bridge.band.examples.hint')}</span>
          <button
            className="ml-auto text-(--accent) text-[11px] cursor-pointer"
            onClick={() => patch({ examples: [...(band.examples ?? []), { genre: '帖子', text: '' }] })}
          >
            {t('bridge.band.addExample')}
          </button>
        </div>
        <div className="space-y-1.5">
          {(band.examples ?? []).map((ex, i) => (
            <div key={i} className="border border-(--border) rounded-lg p-2 space-y-1.5 bg-(--surface)">
              <div className="flex items-center gap-1.5">
                <select
                  className="ui-input"
                  value={ex.genre}
                  onChange={(e) => setExample(i, { genre: e.target.value as BandExampleGenre })}
                >
                  {GENRES.map((g) => <option key={g} value={g}>{t(GENRE_KEY[g])}</option>)}
                </select>
                <input
                  className="ui-input flex-1"
                  placeholder={t('bridge.band.example.ctx.ph')}
                  value={ex.ctx ?? ''}
                  onChange={(e) => {
                    const arr = [...(band.examples ?? [])];
                    const { ctx: _drop, ...rest } = arr[i]!;
                    arr[i] = e.target.value ? { ...arr[i]!, ctx: e.target.value } : (rest as BandExample);
                    patch({ examples: arr });
                  }}
                />
                <button
                  className="text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs"
                  title={t('bridge.band.deleteExample.title')}
                  onClick={() => patch({ examples: (band.examples ?? []).filter((_, j) => j !== i) })}
                >
                  ✕
                </button>
              </div>
              <textarea
                className="ui-input w-full min-h-9 resize-y"
                placeholder={t('bridge.band.content.ph')}
                value={ex.text}
                onChange={(e) => setExample(i, { text: e.target.value })}
              />
            </div>
          ))}
          {!(band.examples ?? []).length && (
            <div className="text-(--text-dim) text-[11px]">{t('bridge.band.examples.empty')}</div>
          )}
        </div>
      </div>

      <div>
        <div className="text-[11px] text-(--text-dim) mb-1">{t('bridge.band.tone3')}</div>
        <div className="grid grid-cols-3 gap-2">
          <input className="ui-input" placeholder={t('bridge.band.tone.ph')} value={band.tone ?? ''}
            onChange={(e) => patch({ tone: e.target.value || undefined })} />
          <input className="ui-input" placeholder={t('bridge.band.topics.ph')} value={band.topics ?? ''}
            onChange={(e) => patch({ topics: e.target.value || undefined })} />
          <input className="ui-input" placeholder={t('bridge.band.taboo.ph')} value={band.taboo ?? ''}
            onChange={(e) => patch({ taboo: e.target.value || undefined })} />
        </div>
      </div>

      <div>
        <div className="text-[11px] text-(--text-dim) mb-1 flex items-center">
          {t('bridge.band.extra')} <span className="opacity-70 ml-1">{t('bridge.band.extra.hint')}</span>
          <button
            className="ml-auto text-(--accent) text-[11px] cursor-pointer"
            onClick={() => setExtra([...extraEntries, ['', '']])}
          >
            {t('bridge.band.addExtra')}
          </button>
        </div>
        <div className="space-y-1.5">
          {extraEntries.map(([title, body], i) => (
            <div key={i} className="border border-(--border) rounded-lg p-2 space-y-1.5 bg-(--surface)">
              <div className="flex items-center gap-1.5">
                <input
                  className="ui-input w-44 font-semibold"
                  placeholder={t('bridge.band.subtitle.ph')}
                  value={title}
                  onChange={(e) => setExtra(extraEntries.map((x, j) => (j === i ? [e.target.value, x[1]] : x)))}
                />
                <button
                  className="ml-auto text-(--text-dim) hover:text-(--crit) cursor-pointer text-xs"
                  onClick={() => setExtra(extraEntries.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </div>
              <textarea
                className="ui-input w-full min-h-9 resize-y"
                placeholder={t('bridge.band.content.ph')}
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
