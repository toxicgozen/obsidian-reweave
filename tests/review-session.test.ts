import { expect, it, vi } from 'vitest';
import type { ReweaveEvent } from '../src/domain/events';
import { parseVocabNote } from '../src/domain/parser';
import {
  buildCardPresentation, formatDueDate, formatInterval, ReviewSessionController, stripFrontmatterAndAudioEmbeds,
} from '../src/domain/review-session';
import { previewRatings, replayEvents } from '../src/domain/scheduler';
import type { ExerciseId, ExerciseKind } from '../src/domain/types';

const markdown = [
  '---', 'tags: secret', '---', '`/spiːk/`', '说话', '![[Audio/speak.mp3|voice]]',
  '- May I **speak** to her? #secret', '  - 译文：我可以和她谈谈吗？',
  '- We **speak** English. ![[speak.wav]]', '  - 我们说英语。',
].join('\n');
function present(kind: ExerciseKind, showPronunciation = true) {
  return buildCardPresentation({
    kind, itemId: `n:${kind}`, markdown, parsed: parseVocabNote({ basename: 'speak', markdown }),
    notePath: 'Words/speak.md', attemptId: 'attempt', showPronunciation,
  });
}

it('constructs recognition from allowed fields only', () => {
  expect(present('recognition').front).toStrictEqual({ kind: 'recognition', headword: 'speak', pronunciation: '/spiːk/' });
  expect(present('recognition', false).front).toStrictEqual({ kind: 'recognition', headword: 'speak' });
});

it('keeps all answer data and metadata on the back of a cloze', () => {
  const { front, back } = present('cloze');
  expect(front).toStrictEqual({ kind: 'cloze', sentences: ['May I ____ to her?', 'We ____ English.'], prompt: '同一目标词' });
  expect(JSON.stringify(front)).not.toMatch(/headword|speak|Words|mp3|wav|secret|spiːk/i);
  expect(back).toMatchObject({
    headword: 'speak', pronunciation: '/spiːk/', notePath: 'Words/speak.md', audioLinks: ['Audio/speak.mp3', 'speak.wav'],
    revealedSentences: [
      { original: 'May I speak to her? #secret', translations: ['我可以和她谈谈吗？'] },
      { original: 'We speak English.', translations: ['我们说英语。'] },
    ],
  });
  expect(back.bodyMarkdown).not.toMatch(/tags:|mp3|wav/);
});

it('highlights the marked occurrence even after a word with the same prefix', () => {
  const text = '- The speaker can **speak** clearly.\n- Can you **speak** louder?';
  const card = buildCardPresentation({
    kind: 'cloze', itemId: 'n:cloze', markdown: text, parsed: parseVocabNote({ basename: 'speak', markdown: text }),
    notePath: 'speak.md', attemptId: 'a', showPronunciation: false,
  });
  expect(card.back.revealedSentences?.[0]?.offset).toBe('The speaker can '.length);
});

it('removes BOM, YAML and audio embeds without eating other Markdown', () => {
  const body = '正文 ![[a.MP3|voice]]![[b.wav]]![[c.m4a]]![[d.ogg]]![[img.png]]\r\n---\r\n[[note]]';
  expect(stripFrontmatterAndAudioEmbeds('\uFEFF---\r\ntags: words\r\n---\r\n' + body))
    .toBe('正文 ![[img.png]]\r\n---\r\n[[note]]');
});

const now = new Date('2026-10-10T12:00:00Z');
const ids: ExerciseId[] = ['a:recognition', 'b:cloze', 'c:recognition'];
function setup() {
  const events: ReweaveEvent[] = [];
  let next = 0;
  const append = vi.fn(async (event: ReweaveEvent) => {
    events.push(event);
    return { ok: true };
  });
  const session = new ReviewSessionController(() => String(++next), append, () => now);
  session.start([], ids);
  return { session, events, append };
}

it('saves one rating, undoes it, skips locally and flags without changing FSRS', async () => {
  const { session, events } = setup();
  const original = session.current;
  const previous = session.schedule.items.get('b:cloze')!;
  expect(session.state).toBe('front');
  await session.rate(3);
  session.flip();
  expect(session.state).toBe('back');
  expect(events).toEqual([]);
  const save = session.rate(3);
  expect(session.state).toBe('submitting');
  session.skip();
  await Promise.all([save, session.rate(4), session.flagAmbiguous()]);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ ...original, type: 'review', rating: 3 });
  expect(session.current?.itemId).toBe(ids[1]);
  expect(session.lastCommitted).toEqual({
    itemId: ids[0], rating: 3, eventId: events[0]!.eventId, due: previewRatings(previous.card, now)[3].due,
  });
  await session.undo();
  expect(events[1]).toMatchObject({ type: 'undo', targetEventId: events[0]!.eventId });
  expect(session.current?.itemId).toBe(ids[0]);
  expect(session.current?.attemptId).not.toBe(original?.attemptId);
  session.skip();
  expect(events).toHaveLength(2);
  session.flip();
  await session.flagAmbiguous('two answers');
  expect(events[2]).toMatchObject({ type: 'flag_ambiguous', itemId: ids[1], reason: 'two answers' });
  expect(session.schedule.items.get('b:cloze')).toEqual({ ...previous, flagged: true });
  expect(session.schedule.queue).toEqual([ids[2]]);
  session.skip();
  expect(session.state).toBe('done');
  session.start(events, ids);
  expect(session.schedule.queue).toEqual([ids[0], ids[2]]);
  session.start([], []);
  expect(session.state).toBe('empty');
});

it('retries the exact event even if a failed append reached disk', async () => {
  const { session, append, events } = setup();
  append.mockImplementationOnce(async event => {
    events.push(event);
    return { ok: false };
  });
  const original = session.current;
  session.flip();
  await session.rate(3);
  expect(session.state).toBe('save-error');
  session.skip();
  await session.rate(1);
  expect(session.current).toBe(original);
  expect(session.schedule.stats.reviewedToday).toBe(0);
  await Promise.all([session.retry(), session.retry()]);
  expect(append).toHaveBeenCalledTimes(2);
  expect(events[0]).toEqual(events[1]);
  expect(session.current?.itemId).toBe(ids[1]);
  expect(session.schedule.stats.reviewedToday).toBe(1);
  expect(replayEvents(events, ids, now).items.get('a:recognition')?.effectiveReps).toBe(1);
});

it('formats FSRS intervals and UTC due dates', () => {
  expect([0, 0.5 / 1440, 1 / 1440, 10 / 1440, 1 / 24, 1, 4, 60].map(formatInterval))
    .toEqual(['<1 分钟', '<1 分钟', '1 分钟', '10 分钟', '1 小时', '1 天', '4 天', '2 个月']);
  expect(formatDueDate(now)).toBe('2026-10-10');
});

it('returns to home with round summary when a round finishes, supports undo back into review, and resolves flags', async () => {
  const { session, events } = setup();
  expect(session.screen).toBe('home');
  session.beginReview();
  expect(session.screen).toBe('review');
  session.flip();
  await session.rate(3);
  await session.flagAmbiguous('ambiguous');
  session.skip();
  expect(session.state).toBe('done');
  expect(session.screen).toBe('home');
  expect(session.lastRoundSummary).toEqual({ completed: 1, independent: 1, again: 0, skipped: 1, flagged: 1 });

  // Undo immediately after round completion re-opens review on the undone card
  await session.undo();
  expect(session.screen).toBe('review');
  expect(session.current?.itemId).toBe(ids[0]);
  session.returnHome();
  expect(session.screen).toBe('home');

  // Resolving a flagged item from Home restores it to the queue without forcing review mode
  const flagEvent = events.find(e => e.type === 'flag_ambiguous')!;
  await session.resolveFlag(flagEvent.itemId, flagEvent.eventId);
  expect(session.screen).toBe('home');
  expect(session.schedule.queue).toContain(flagEvent.itemId);
});
