import { expect, it } from 'vitest';
import { createEmptyCard } from 'ts-fsrs';
import { parseEventLine, serializeEventLine, type ReviewEvent, type ReweaveEvent } from '../src/domain/events';
import { previewRatings, replayEvents } from '../src/domain/scheduler';

const a = 'speak:recognition';
const b = 'speak:cloze';
const now = new Date('2026-05-02T00:00:00Z');
const first: ReviewEvent = {
  type: 'review', eventId: 'first', attemptId: 'a', sessionId: 's', itemId: a, prevEventId: null,
  ts: '2026-05-01T22:00:00Z', rating: 1, algorithm: 'fsrs', fsrsVersion: 'ts-fsrs@5', paramsRef: 'fsrs-5-default-nofuzz',
};
const second: ReviewEvent = {
  ...first, eventId: 'second', attemptId: 'b', itemId: b, rating: 4, ts: '2026-05-01T23:00:00Z',
};
const base = { sessionId: 's', itemId: a, ts: now.toISOString() } as const;

it('rejects malformed identities, dates, ratings and variant fields at the JSONL boundary', () => {
  expect(parseEventLine(serializeEventLine(first))).toEqual(first);
  for (const invalid of [
    { rating: 0 }, { rating: '3' }, { type: 'other' }, { ts: '2026-02-30T00:00:00Z' },
    { ts: '2026-01-01T00:00:00' }, { sessionId: '../escape' }, { itemId: ':cloze' },
    { prevEventId: undefined }, { attemptId: '' }, { algorithm: 'other' }, { targetEventId: 'extra' },
  ]) expect(() => parseEventLine(JSON.stringify({ ...first, ...invalid }))).toThrow();
  expect(() => serializeEventLine({ ...first, sessionId: 'a/b' })).toThrow();
  expect(() => parseEventLine(JSON.stringify({ ...base, type: 'undo', eventId: 'u' }))).toThrow();
  expect(() => parseEventLine(JSON.stringify({ ...base, type: 'flag_ambiguous', eventId: 'f', reason: 1 }))).toThrow();
});

it('keeps Again recognition and Easy cloze independent across later reviews', () => {
  const both = replayEvents([first, second], [a, b], now);
  const recognition = both.items.get(a)!.card;
  const cloze = both.items.get(b)!.card;
  expect(recognition.due.toISOString()).toBe('2026-05-01T22:01:00.000Z');
  expect(cloze.due.getTime()).toBeGreaterThan(now.getTime());
  expect(recognition.stability).toBeLessThan(cloze.stability);
  expect([recognition.reps, cloze.reps]).toEqual([1, 1]);
  const next = { ...first, ...base, eventId: 'third', attemptId: 'c', prevEventId: 'first' };
  const later = replayEvents([next, second, first], [a, b], now);
  expect(later.items.get(a)?.card.reps).toBe(2);
  expect(later.items.get(b)?.card).toEqual(cloze);
  expect(later).toEqual(replayEvents([first, second, next], [a, b], now));
});

it('retains the first event and attempt, reporting only divergent content', () => {
  const retry = parseEventLine(serializeEventLine(first));
  const conflict = { ...second, eventId: first.eventId };
  const duplicate = { ...first, eventId: 'click', rating: 4 } as const;
  const result = replayEvents([first, retry, duplicate, conflict], [a, b], now);
  expect(result.conflicts).toEqual([{ eventId: 'first', original: first, conflicting: conflict }]);
  expect(result.items).toEqual(replayEvents([first], [a, b], now).items);
  const undo = { ...base, type: 'undo', targetEventId: 'first', eventId: 'u' } as const;
  expect(replayEvents([first, duplicate, undo], [a], now).items.get(a)?.isNew).toBe(true);
  expect(replayEvents([undo, first, { ...second, itemId: a }], [a], now).items.get(a)?.card)
    .toEqual(replayEvents([second], [b], now).items.get(b)?.card);
});

it('keeps due state and every FSRS field while each unresolved flag suspends the exercise', () => {
  const run = (...events: ReweaveEvent[]) => replayEvents([first, ...events], [a], now);
  const original = run();
  expect(original.queue).toEqual([a]);
  const flag = { ...base, type: 'flag_ambiguous', eventId: 'f', alternative: 'talk' } as const;
  const other = { ...flag, eventId: 'g' };
  const resolve = { ...base, type: 'resolve_flag', targetEventId: 'f', eventId: 'r' } as const;
  const paused = run(flag, other, resolve);
  expect(paused.items.get(a)).toEqual({ ...original.items.get(a), flagged: true });
  expect(paused.queue).toEqual([]);
  expect(paused.stats.flaggedCount).toBe(1);
  expect(run(resolve, flag)).toEqual(original);
  expect(run(flag, { ...resolve, itemId: b }).queue).toEqual([]);
});

it('orders eligible due items before new ones and subtracts effective UTC daily usage', () => {
  const recent = { ...second, rating: 1 } as const;
  const today = { ...first, ...base, eventId: 'today', attemptId: 't', itemId: 't:cloze' } as const;
  const ids = [b, a, today.itemId, 'x:cloze', 'y:cloze'] as const;
  const result = replayEvents([today, recent, first], [...ids], now, { dailyNewLimit: 2, dailyReviewLimit: 4 });
  expect(result.queue).toEqual([a, b, 'x:cloze']);
  expect(result.stats).toEqual({ dueCount: 2, newCount: 2, reviewedToday: 1, flaggedCount: 0 });
  expect(replayEvents([today, first], [...ids], now, { dailyReviewLimit: 1 }).queue).toEqual([]);
  expect(replayEvents([], [...ids], now, { dailyNewLimit: 0 }).queue).toEqual([]);
});

it('isolates unknown scheduling parameters without losing another exercise', () => {
  const unknown = { ...second, paramsRef: 'future-profile' };
  const result = replayEvents([first, unknown], [a, b], now);
  expect(result.unsupportedReviews).toEqual([unknown]);
  expect(result.queue).toEqual([a]);
});

it('previews all ratings including minute intervals without changing the card', () => {
  const card = createEmptyCard(now);
  const choices = previewRatings(card, now);
  expect(choices[1].intervalDays).toBeCloseTo(1 / 1440, 8);
  for (const rating of [1, 2, 3, 4] as const) {
    const state = replayEvents([{ ...first, ...base, rating }], [a], now).items.get(a);
    expect(choices[rating].due).toEqual(state?.card.due);
  }
  expect(card).toEqual(createEmptyCard(now));
});
