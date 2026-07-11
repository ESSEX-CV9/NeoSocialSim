import { formatWorldDate, isCustomCalendar } from '@socialsim/shared';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { useWorld } from '../world/WorldContext';

/** 跳动的模拟时间钟（含世界历法名；自定义历法世界日期按世界历法显示） */
export function SimClockDisplay() {
  const { world, simNow } = useWorld();
  const { t, locale } = useI18n();
  const [now, setNow] = useState(simNow());

  useEffect(() => {
    const timer = setInterval(() => setNow(simNow()), 1000);
    return () => clearInterval(timer);
  }, [simNow]);

  if (!world) return null;
  const cal = world.meta.calendar;
  const text = isCustomCalendar(cal)
    ? `${formatWorldDate(now, cal)} ${new Date(now).toLocaleTimeString(locale)}`
    : new Date(now).toLocaleString(locale);
  return (
    <div>
      {t('worlds.simTime')}（{cal.label}）:{' '}
      <span className="font-mono text-x-text">{text}</span>
    </div>
  );
}
