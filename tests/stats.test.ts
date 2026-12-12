import { expect, it } from 'vitest';
import { REVIEW_PROFILE, type ReweaveEvent } from '../src/domain/events';
import { replayEvents } from '../src/domain/scheduler';
import { computeDashboardStats } from '../src/domain/stats';
import type { ExerciseId, RegistryEntry } from '../src/domain/types';

const now = new Date('2026-12-12T12:00:00Z');
const entries: RegistryEntry[] = [
  { noteId: 'n1', path: 'Material/bolster.md', basename: 'bolster', contentHash: 'h1', kinds: ['recognition', 'cloze'], status: 'active' },
  { noteId: 'n2', path: 'Material/quirk.md', basename: 'quirk', contentHash: 'h2', kinds: ['recognition'], status: 'active' },
  { noteId: 'n3', path: 'Material/old.md', basename: 'old', contentHash: 'h3', kinds: ['recognition'], status: 'inactive' },
];
const activeIds: ExerciseId[] = ['n1:recognition', 'n1:cloze', 'n2:recognition'];

it('reports null independent rate with zero samples and counts coverage accurately', () => {
  const schedule = replayEvents([], activeIds, now);
  const stats = computeDashboardStats({ events: [], entries, schedule, now });
  expect(stats.coverage).toEqual({
    activeNotes: 2, totalExercises: 3, recognitionCount: 2, clozeCount: 1, recognitionOnlyNotes: 1,
  });
  expect(stats.today).toEqual({
    dueInQueue: 0, newInQueue: 3, totalRemaining: 3, reviewedToday: 0, estimatedMinutes: 2,
  });
  expect(stats.last7Days.independentRate).toBeNull();
  expect(stats.dailySeries).toHaveLength(7);
  expect(stats.flaggedItems).toEqual([]);
});

it('separates independent recall from lapses, ignores undone reviews, and lists unresolved flags', () => {
  const events: ReweaveEvent[] = [
    { ...REVIEW_PROFILE, type: 'review', eventId: 'e1', attemptId: 'a1', sessionId: 's1', itemId: 'n1:recognition', prevEventId: null, ts: '2026-12-10T10:00:00Z', rating: 3 },
    { ...REVIEW_PROFILE, type: 'review', eventId: 'e2', attemptId: 'a2', sessionId: 's1', itemId: 'n1:cloze', prevEventId: null, ts: '2026-12-12T08:00:00Z', rating: 1 },
    { ...REVIEW_PROFILE, type: 'review', eventId: 'e3', attemptId: 'a3', sessionId: 's1', itemId: 'n2:recognition', prevEventId: null, ts: '2026-12-12T09:00:00Z', rating: 4 },
    { type: 'undo', eventId: 'u1', sessionId: 's1', itemId: 'n2:recognition', targetEventId: 'e3', ts: '2026-12-12T09:01:00Z' },
    { type: 'flag_ambiguous', eventId: 'f1', sessionId: 's1', itemId: 'n1:cloze', ts: '2026-12-12T10:00:00Z', reason: 'two synonyms fit' },
    { type: 'flag_ambiguous', eventId: 'f2', sessionId: 's1', itemId: 'n2:recognition', ts: '2026-12-12T10:05:00Z' },
    { type: 'resolve_flag', eventId: 'r2', sessionId: 's1', itemId: 'n2:recognition', targetEventId: 'f2', ts: '2026-12-12T10:06:00Z' },
  ];
  const schedule = replayEvents(events, activeIds, now);
  const stats = computeDashboardStats({ events, entries, schedule, now });
  expect(stats.last7Days).toEqual({
    effectiveReviews: 2, independentCount: 1, againCount: 1, independentRate: 0.5, activeDays: 2,
  });
  expect(stats.dailySeries.find(d => d.date === '2026-12-10')).toMatchObject({ total: 1, independent: 1, again: 0 });
  expect(stats.dailySeries.find(d => d.date === '2026-12-12')).toMatchObject({ total: 1, independent: 0, again: 1 });
  expect(stats.flaggedItems).toEqual([
    { itemId: 'n1:cloze', eventId: 'f1', headword: 'bolster', notePath: 'Material/bolster.md', kind: 'cloze', reason: 'two synonyms fit', flaggedAt: '2026-12-12T10:00:00Z' },
  ]);
});
