import { afterEach, beforeEach, expect, it } from 'vitest';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REVIEW_PROFILE, serializeEventLine, type ReviewEvent } from '../src/domain/events';
import { replayEvents } from '../src/domain/scheduler';
import type { ExerciseId } from '../src/domain/types';
import { SessionStore } from '../src/storage/session-store';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'reweave-')); });
afterEach(async () => { await rm(root, { recursive: true }); });

const adapter = {
  exists: async (path: string) => existsSync(path),
  mkdir: async (path: string) => { await mkdir(path); },
  read: (path: string) => readFile(path, 'utf8'),
  write: (path: string, data: string) => writeFile(path, data),
  append: (path: string, data: string) => appendFile(path, data),
  async list(path: string) {
    const files: string[] = [], folders: string[] = [];
    for (const entry of await readdir(path, { withFileTypes: true })) {
      (entry.isDirectory() ? folders : files).push(path + '/' + entry.name);
    }
    return { files, folders };
  },
};
const now = new Date('2026-03-01T00:00:00.000Z');
const first: ReviewEvent = {
  ...REVIEW_PROFILE, type: 'review', sessionId: 's', itemId: 'speak:cloze', rating: 1,
  ts: '2026-02-28T23:59:00.000Z', eventId: 'one', attemptId: 'a', prevEventId: null,
};
const next = { ...first, ts: now.toISOString(), eventId: 'two', attemptId: 'b', prevEventId: 'one' };

it('serializes concurrent submissions with native append and fallback writes', async () => {
  for (const sessionId of ['native', 'fallback']) {
    const store = new SessionStore(sessionId === 'native' ? adapter : { ...adapter, append: undefined }, root);
    const events = Array.from({ length: 8 }, (_, i) => ({
      ...first, sessionId, attemptId: 'a' + i, eventId: 'e' + i,
    }));
    const results = await Promise.all(events.map(event => store.appendEvent(sessionId, event)));
    const path = root + '/reviews/2026/02/' + sessionId + '.jsonl';
    results.forEach((result, i) => expect(result).toEqual({ ok: true, path, event: events[i] }));
    expect(await adapter.read(path)).toBe(events.map(serializeEventLine).join('\n') + '\n');
  }
});

it('rebuilds the prior card and daily budget after an undo across UTC month directories', async () => {
  const store = new SessionStore(adapter, root);
  const reload = async () => {
    const { events } = await new SessionStore(adapter, root).loadAllEvents();
    return replayEvents(events, [first.itemId], now);
  };
  await store.appendEvent('s', first);
  const before = await reload();
  expect(before.items.get(first.itemId)?.effectiveReps).toBe(1);
  expect(await store.appendEvent('s', next)).toEqual({ ok: true, path: root + '/reviews/2026/03/s.jsonl', event: next });
  expect((await reload()).items.get(first.itemId)?.card.reps).toBe(2);
  await store.appendEvent('s', {
    type: 'undo', eventId: 'u', sessionId: 's', itemId: first.itemId, targetEventId: 'two', ts: next.ts,
  });
  expect(await reload()).toEqual(before);
});

it('preserves the payload after an uncertain append and deduplicates retries', async () => {
  let fail = true;
  const store = new SessionStore({ ...adapter, async append(path, data) {
    await adapter.append(path, data);
    if (fail) throw new Error('lost acknowledgement');
  } }, root);
  const result = await store.appendEvent('s', first);
  if (result.ok) throw new Error('Expected failure');
  expect(result.error).toContain('lost acknowledgement');
  expect(result.event).toBe(first);
  fail = false;
  expect((await store.appendEvent('s', result.event)).ok).toBe(true);
  const { events } = await store.loadAllEvents();
  expect(events).toEqual([first, first]);
  expect(replayEvents(events, [first.itemId], now).items.get(first.itemId)?.card.reps).toBe(1);
  expect((await store.appendEvent('other', first)).ok).toBe(false);
});

it('recovers complete lines around corruption and separates appends after a torn tail', async () => {
  const store = new SessionStore(adapter, root);
  await store.appendEvent('s', first);
  const path = root + '/reviews/2026/02/s.jsonl';
  await adapter.append(path, '{"broken"');
  const copy = root + '/reviews/conflict (copy).jsonl';
  await adapter.write(copy, 'bad\r\n' + serializeEventLine(next));
  const expected = [
    { path, lineNumber: 2, raw: '{"broken"' },
    { path: copy, lineNumber: 1, raw: 'bad' },
  ];
  expect(await store.loadAllEvents()).toEqual({ events: [first, next], malformedLines: expected });
  await store.appendEvent('s', first);
  expect(await store.loadAllEvents()).toEqual({ events: [first, first, next], malformedLines: expected });
});

it('loads and schedules 1,000 reviews from 200 session files', async () => {
  const dir = root + '/reviews/2026/03';
  await mkdir(dir, { recursive: true });
  const ids = Array.from({ length: 200 }, (_, i): ExerciseId => `note${i}:recognition`);
  await Promise.all(ids.map((itemId, i) => {
    const sessionId = 'session-' + i;
    const lines = Array.from({ length: 5 }, (_, j) => serializeEventLine({
      ...first, sessionId, itemId, ts: new Date(+now + j * 60000).toISOString(),
      eventId: i + '-' + j, attemptId: i + '-' + j, prevEventId: j ? i + '-' + (j - 1) : null,
    }));
    return adapter.write(dir + '/' + sessionId + '.jsonl', lines.join('\n') + '\n');
  }));
  const store = new SessionStore(adapter, root);
  const at = new Date(+now + 3600000);
  const start = performance.now();
  const { events, malformedLines } = await store.loadAllEvents();
  const loaded = performance.now();
  const result = replayEvents(events, ids, at);
  const end = performance.now();
  expect(malformedLines).toEqual([]);
  expect(events).toHaveLength(1000);
  expect(new Set(events.map(event => event.sessionId)).size).toBe(200);
  expect(result.conflicts).toEqual([]);
  expect(result.stats.reviewedToday).toBe(1000);
  for (const id of ids) expect(result.items.get(id)?.card.reps).toBe(5);
  console.log(`200 files / 1000 reviews: load ${(loaded-start).toFixed(2)} ms, replay ${(end-loaded).toFixed(2)} ms, total ${(end-start).toFixed(2)} ms`);
});
