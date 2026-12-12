import { createEmptyCard, fsrs, generatorParameters, type Card } from 'ts-fsrs';
import { REVIEW_PROFILE, serializeEventLine, type ReviewEvent, type ReviewRating, type ReweaveEvent } from './events';
import type { ExerciseId } from './types';

export const DEFAULT_LIMITS = { dailyNewLimit: 20, dailyReviewLimit: 200 };

export interface ExerciseScheduleState {
  card: Card;
  lastEventId: string | null;
  effectiveReps: number;
  flagged: boolean;
  isNew: boolean;
  isDue: boolean;
}

export interface EventConflict {
  eventId: string;
  original: ReweaveEvent;
  conflicting: ReweaveEvent;
}

function scheduler() {
  return fsrs(generatorParameters({ enable_fuzz: false }));
}

export function previewRatings(card: Card, now: Date): Record<ReviewRating, { due: Date; intervalDays: number }> {
  const choices = scheduler().repeat(card, now);
  const preview = (rating: ReviewRating) => {
    const due = choices[rating].card.due;
    return { due, intervalDays: (due.getTime() - now.getTime()) / 86_400_000 };
  };
  return { 1: preview(1), 2: preview(2), 3: preview(3), 4: preview(4) };
}

function effectiveEvents(events: ReweaveEvent[]) {
  const seen = new Map<string, ReweaveEvent>();
  const attempts = new Set<string>();
  const conflicts: EventConflict[] = [];
  const reviews: ReviewEvent[] = [];
  const flags = new Set<ExerciseId>();
  const cancelled = new Set<string>();
  for (const event of events) {
    const original = seen.get(event.eventId);
    if (original) {
      if (serializeEventLine(original) !== serializeEventLine(event)) {
        conflicts.push({ eventId: event.eventId, original, conflicting: event });
      }
      continue;
    }
    seen.set(event.eventId, event);
  }

  // Resolve references against the whole log, even across separately synced files.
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
  for (const event of seen.values()) {
    if (event.type === 'flag_ambiguous' && !cancelled.has(event.eventId)) flags.add(event.itemId);
  }
  return {
    reviews: reviews
      .filter(event => !cancelled.has(event.eventId))
      .sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.eventId.localeCompare(b.eventId)),
    flagged: flags, conflicts,
  };
}

export function replayEvents(
  events: ReweaveEvent[], activeItemIds: ExerciseId[], now: Date, options: Partial<typeof DEFAULT_LIMITS> = {},
) {
  const { reviews, flagged, conflicts } = effectiveEvents(events);
  const engine = scheduler();
  const items = new Map<ExerciseId, ExerciseScheduleState>();
  const unsupportedReviews: ReviewEvent[] = [];
  const blocked = new Set<ExerciseId>();
  const today = now.toISOString().slice(0, 10);
  let reviewedToday = 0;
  let introducedToday = 0;
  for (const itemId of new Set(activeItemIds)) {
    items.set(itemId, {
      card: createEmptyCard(now), lastEventId: null, effectiveReps: 0,
      flagged: flagged.has(itemId), isNew: true, isDue: false,
    });
  }
  for (const event of reviews) {
    const state = items.get(event.itemId);
    if (!state) continue;
    if (event.paramsRef !== REVIEW_PROFILE.paramsRef || event.fsrsVersion !== REVIEW_PROFILE.fsrsVersion) {
      unsupportedReviews.push(event);
      blocked.add(event.itemId);
    }
    if (blocked.has(event.itemId)) continue;
    if (event.ts.slice(0, 10) === today) {
      reviewedToday++;
      if (state.isNew) introducedToday++;
    }
    const time = new Date(event.ts);
    state.card = engine.next(state.isNew ? createEmptyCard(time) : state.card, time, event.rating).card;
    state.effectiveReps++;
    state.lastEventId = event.eventId;
    state.isNew = false;
    state.isDue = state.card.due <= now;
  }

  const due: ExerciseId[] = [];
  const fresh: ExerciseId[] = [];
  let flaggedCount = 0;
  for (const [id, state] of items) {
    if (state.flagged) flaggedCount++;
    else if (blocked.has(id)) continue;
    else if (state.isNew) fresh.push(id);
    else if (state.isDue) due.push(id);
  }
  due.sort((a, b) => items.get(a)!.card.due.getTime() - items.get(b)!.card.due.getTime());
  const remainingNew = Math.max(0, (options.dailyNewLimit ?? DEFAULT_LIMITS.dailyNewLimit) - introducedToday);
  const remainingTotal = Math.max(0, (options.dailyReviewLimit ?? DEFAULT_LIMITS.dailyReviewLimit) - reviewedToday);
  return {
    items, conflicts, unsupportedReviews,
    queue: due.concat(fresh.slice(0, remainingNew)).slice(0, remainingTotal),
    stats: { dueCount: due.length, newCount: fresh.length, reviewedToday, flaggedCount },
  };
}
