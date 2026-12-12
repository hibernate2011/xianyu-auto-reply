const GROUP_GAP_MS = 5 * 60 * 1000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 用本地日期计算日差，避免夏令时影响“昨天”的判断。
function calendarDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function chatTimeLabel(time: number, previous: number | undefined, now: Date): string {
  const date = new Date(time);
  if (!time || !Number.isFinite(date.getTime())) return '';
  const day = calendarDay(date);
  if (previous && time - previous < GROUP_GAP_MS && calendarDay(new Date(previous)) === day) {
    return '';
  }

  const hour = date.getHours();
  const period = hour < 6 ? '凌晨' : hour < 12 ? '上午' : hour < 13 ? '中午' : hour < 18 ? '下午' : '晚上';
  const clock = `${period}${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;
  const daysAgo = calendarDay(now) - day;
  if (daysAgo === 0) return clock;
  if (daysAgo === 1) return `昨天 ${clock}`;
  if (daysAgo > 1 && daysAgo < 7) return `${WEEKDAYS[date.getDay()]} ${clock}`;
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}年`;
  return `${year}${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
}
