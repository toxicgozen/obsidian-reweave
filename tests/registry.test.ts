import { expect, it, vi } from 'vitest';
import { applyRename, createEmptyRegistry, exerciseIds, reconcileNotes, resolveAmbiguity } from '../src/domain/registry';
import type { RegistryState, ScannedNote } from '../src/domain/types';
import { RegistryStore } from '../src/storage/registry-store';

const note: ScannedNote = {
  path: 'a/word.md', basename: 'word', contentHash: 'abc', kinds: ['recognition', 'cloze'],
};
const copy = { ...note, path: 'b/word.md' };
const initial = reconcileNotes(createEmptyRegistry(), [note], () => 'one').state;
const noId = (): never => { throw new Error('unexpected new identity'); };

function checkIdentity(state: RegistryState, path: string) {
  expect(state.entries).toMatchObject([{ noteId: 'one', path, status: 'active' }]);
  expect(state.entries.flatMap(exerciseIds)).toEqual(['one:recognition', 'one:cloze']);
}

it('preserves identities on live rename, move, scope exit, reentry and offline rename', () => {
  const renamed = applyRename(initial, note.path, 'b/term.md', 'term');
  checkIdentity(renamed, 'b/term.md');
  expect(renamed.entries[0]?.basename).toBe('term');
  const removed = reconcileNotes(renamed, [], noId).state;
  expect(removed.entries[0]?.status).toBe('inactive');
  expect(removed.entries.flatMap(exerciseIds)).toEqual(['one:recognition', 'one:cloze']);
  const restored = reconcileNotes(removed, [copy], noId).state;
  checkIdentity(restored, copy.path);
  const moved = reconcileNotes(restored, [{ ...note, contentHash: 'edited' }], noId).state;
  checkIdentity(moved, note.path);
  expect(moved.entries[0]?.contentHash).toBe('edited');
  checkIdentity(initial, note.path);
});

it('keeps an active original and requires explicit creation for a copy', () => {
  const { state, ambiguities } = reconcileNotes(initial, [copy, note], noId);
  checkIdentity(state, note.path);
  expect(ambiguities).toEqual([{ note: copy, candidateIds: ['one'] }]);
  const match = { note: copy, candidateIds: ['one'] };
  expect(() => resolveAmbiguity(state, { ...match, action: 'reuse', noteId: 'one' })).toThrow();
  const resolved = resolveAmbiguity(state, { ...match, action: 'new', noteId: 'two' });
  expect(reconcileNotes(resolved, [note, copy], noId)).toEqual({ state: resolved, ambiguities: [] });
});

it('never awards a contested history to the first path scanned', () => {
  const third = { ...copy, path: 'c/word.md' };
  for (const notes of [[copy, third], [third, copy]]) {
    const result = reconcileNotes(initial, notes, noId);
    expect(result.ambiguities).toHaveLength(2);
    expect(result.state.entries[0]?.status).toBe('inactive');
  }
  expect(reconcileNotes(createEmptyRegistry(), [copy, third], noId).ambiguities).toHaveLength(2);
});

it('requires confirmation when hash and basename point to different histories', () => {
  const other = { ...note, basename: 'term', path: 'term.md', contentHash: 'xyz' };
  const both = reconcileNotes(initial, [note, other], () => 'two').state;
  const edited = { ...copy, contentHash: 'xyz' };
  const result = reconcileNotes(both, [edited], noId);
  expect(result.ambiguities).toEqual([{ note: edited, candidateIds: ['two', 'one'] }]);
  const [match] = result.ambiguities;
  if (!match) throw new Error('expected conflict');
  const resolved = resolveAmbiguity(result.state, { ...match, action: 'reuse', noteId: 'two' });
  expect(resolved.entries).toMatchObject([{ noteId: 'one', status: 'inactive' }, { noteId: 'two', path: copy.path }]);
});

it('retains displaced history after resolving two records at one path', () => {
  const both = resolveAmbiguity(initial, { action: 'new', note: copy, candidateIds: ['one'], noteId: 'two' });
  const collision = applyRename(both, note.path, copy.path, copy.basename);
  const { state, ambiguities: [match] } = reconcileNotes(collision, [copy], noId);
  if (!match) throw new Error('expected conflict');
  expect(match.candidateIds).toEqual(['one', 'two']);
  const resolved = resolveAmbiguity(state, { ...match, action: 'reuse', noteId: 'one' });
  expect(resolved.entries).toHaveLength(2);
  expect(reconcileNotes(resolved, [copy], noId).ambiguities).toEqual([]);
});

it('round trips only private registry data and rejects invalid input without overwriting it', async () => {
  const write = vi.fn(async () => {});
  const read = vi.fn(async () => JSON.stringify(initial));
  const store = new RegistryStore({ exists: async () => true, read, write }, 'private/plugin');
  await store.save(initial);
  expect(write).toHaveBeenCalledWith('private/plugin/registry.json', JSON.stringify(initial));
  expect(await store.load()).toEqual(initial);
  read.mockResolvedValueOnce('{"entries":[{}]}');
  await expect(store.load()).rejects.toThrow();
  expect(write).toHaveBeenCalledTimes(1);
});
