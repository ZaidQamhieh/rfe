import { calendarDaysBetween } from '../../core/format';

export type RecentBucket = 'Today' | 'Yesterday' | 'Earlier';
/** The labels for the newest two days, shared by the bucket rule and its callers. */
export const TODAY_BUCKET: RecentBucket = 'Today';
export const YESTERDAY_BUCKET: RecentBucket = 'Yesterday';

/** Calendar-day bucket of [modified] relative to [now]; unknown or future times count as Today/Earlier respectively. */
export function bucketOf(modified: string | undefined, now: Date): RecentBucket {
  if (!modified) return 'Earlier';
  const d = new Date(modified);
  if (Number.isNaN(d.getTime())) return 'Earlier';
  const days = calendarDaysBetween(d, now);
  return days <= 0 ? TODAY_BUCKET : days === 1 ? YESTERDAY_BUCKET : 'Earlier';
}
