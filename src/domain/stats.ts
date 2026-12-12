import { type FlagAmbiguousEvent, type ReviewEvent, type ReweaveEvent } from './events';
import type { replayEvents } from './scheduler';
import type { ExerciseId, ExerciseKind, RegistryEntry } from './types';

export interface DailyActivityPoint {
  date: string;
  label: string;
  total: number;
  independent: number;
  again: number;
}

export interface WindowPerformance {
  effectiveReviews: number;
  independentCount: number;
  againCount: number;
  independentRate: number | null;
  activeDays: number;
}

export interface FlaggedItemSummary {
  itemId: ExerciseId;
  eventId: string;
  headword: string;
  notePath: string;
  kind: ExerciseKind;
  reason?: string;
  flaggedAt: string;
}

export interface DashboardStats {
  today: {
    dueInQueue: number;
    newInQueue: number;
    totalRemaining: number;
    reviewedToday: number;
    estimatedMinutes: number;
  };
  coverage: {
    activeNotes: number;
    totalExercises: number;
    recognitionCount: number;
    clozeCount: number;
    recognitionOnlyNotes: number;
  };
  last7Days: WindowPerformance;
  last30Days: WindowPerformance;
  dailySeries: DailyActivityPoint[];
  flaggedItems: FlaggedItemSummary[];
}

function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

function shiftUtcDays(anchor: Date, deltaDays: number) {
  const copy = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), anchor.getUTCDate()));
  copy.setUTCDate(copy.getUTCDate() + deltaDays);
  return copy;
}

function activeRecords(events: ReweaveEvent[]) {
  const seen = new Map<string, ReweaveEvent>();
  const attempts = new Set<string>();
  const cancelled = new Set<string>();
  const reviews: ReviewEvent[] = [];

  for (const event of events) {
    if (seen.has(event.eventId)) continue;
    seen.set(event.eventId, event);
  }

  for (const event of seen.values()) {
    if (event.type === 'review') {
      if (attempts.has(event.attemptId)) continue;
      attempts.add(event.attemptId);
      reviews.push(event);
    } else if (event.type === 'undo' || event.type === 'resolve_flag') {
      const target = seen.get(event.targetEventId);
      const expected = event.type === 'undo' ? 'review' : 'flag_ambiguous';
      if (target?.type === expected && target.itemId === event.itemId) cancelled.add(target.eventId);
    }
  }

  const effectiveReviews = reviews.filter(event => !cancelled.has(event.eventId));
  const activeFlags = new Map<ExerciseId, FlagAmbiguousEvent>();
  for (const event of seen.values()) {
    if (event.type !== 'flag_ambiguous' || cancelled.has(event.eventId)) continue;
    const prev = activeFlags.get(event.itemId);
    if (!prev || Date.parse(event.ts) >= Date.parse(prev.ts)) {
      activeFlags.set(event.itemId, event);
    }
  }

  return { effectiveReviews, activeFlags };
}

function summarizeWindow(reviews: ReviewEvent[], startDayKey: string, endDayKey: string): WindowPerformance {
  let effectiveReviews = 0;
  let independentCount = 0;
  let againCount = 0;
  const days = new Set<string>();

  for (const event of reviews) {
    const day = event.ts.slice(0, 10);
    if (day < startDayKey || day > endDayKey) continue;
    effectiveReviews++;
    days.add(day);
    if (event.rating === 1) againCount++;
    else independentCount++;
  }

  return {
    effectiveReviews,
    independentCount,
    againCount,
    independentRate: effectiveReviews > 0 ? independentCount / effectiveReviews : null,
    activeDays: days.size,
  };
}

export function computeDashboardStats(input: {
  events: ReweaveEvent[];
  entries: RegistryEntry[];
  schedule: ReturnType<typeof replayEvents>;
  now: Date;
}): DashboardStats {
  const { events, entries, schedule, now } = input;
  const activeEntries = entries.filter(entry => entry.status === 'active');
  const entryById = new Map(activeEntries.map(entry => [entry.noteId, entry]));

  let recognitionCount = 0;
  let clozeCount = 0;
  let recognitionOnlyNotes = 0;
  for (const entry of activeEntries) {
    const hasRec = entry.kinds.includes('recognition');
    const hasCloze = entry.kinds.includes('cloze');
    if (hasRec) recognitionCount++;
    if (hasCloze) clozeCount++;
    if (hasRec && !hasCloze) recognitionOnlyNotes++;
  }

  let newInQueue = 0;
  for (const id of schedule.queue) {
    if (schedule.items.get(id)?.isNew) newInQueue++;
  }
  const totalRemaining = schedule.queue.length;
  const dueInQueue = totalRemaining - newInQueue;

  const { effectiveReviews, activeFlags } = activeRecords(events);
  const todayKey = dayKey(now);
  const start7 = dayKey(shiftUtcDays(now, -6));
  const start30 = dayKey(shiftUtcDays(now, -29));

  const dailyBuckets = new Map<string, DailyActivityPoint>();
  const dailySeries: DailyActivityPoint[] = [];
  for (let offset = -6; offset <= 0; offset++) {
    const date = dayKey(shiftUtcDays(now, offset));
    const point: DailyActivityPoint = { date, label: date.slice(5), total: 0, independent: 0, again: 0 };
    dailyBuckets.set(date, point);
    dailySeries.push(point);
  }
  for (const event of effectiveReviews) {
    const bucket = dailyBuckets.get(event.ts.slice(0, 10));
    if (!bucket) continue;
    bucket.total++;
    if (event.rating === 1) bucket.again++;
    else bucket.independent++;
  }

  const flaggedItems: FlaggedItemSummary[] = [];
  for (const [itemId, flagEvent] of activeFlags) {
    const [noteId, kind] = itemId.split(':') as [string, ExerciseKind];
    const entry = entryById.get(noteId);
    if (!entry || !entry.kinds.includes(kind)) continue;
    flaggedItems.push({
      itemId,
      eventId: flagEvent.eventId,
      headword: entry.basename,
      notePath: entry.path,
      kind,
      reason: flagEvent.reason,
      flaggedAt: flagEvent.ts,
    });
  }
  flaggedItems.sort((a, b) => Date.parse(b.flaggedAt) - Date.parse(a.flaggedAt));

  return {
    today: {
      dueInQueue,
      newInQueue,
      totalRemaining,
      reviewedToday: schedule.stats.reviewedToday,
      estimatedMinutes: totalRemaining > 0 ? Math.max(1, Math.ceil(totalRemaining * 0.4)) : 0,
    },
    coverage: {
      activeNotes: activeEntries.length,
      totalExercises: recognitionCount + clozeCount,
      recognitionCount,
      clozeCount,
      recognitionOnlyNotes,
    },
    last7Days: summarizeWindow(effectiveReviews, start7, todayKey),
    last30Days: summarizeWindow(effectiveReviews, start30, todayKey),
    dailySeries,
    flaggedItems,
  };
}
