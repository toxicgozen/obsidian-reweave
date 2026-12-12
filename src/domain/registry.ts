import type {
  AmbiguousMatch, ExerciseId, ReconcileResult, RegistryEntry, RegistryState, ScannedNote,
} from './types';

export function createEmptyRegistry(): RegistryState {
  return { entries: [] };
}

export function exerciseIds(entry: RegistryEntry): ExerciseId[] {
  return entry.kinds.map<ExerciseId>(kind => `${entry.noteId}:${kind}`);
}

export function applyRename(state: RegistryState, oldPath: string, newPath: string, newBasename: string): RegistryState {
  const matches = state.entries.filter(entry => !entry.pathReleased && entry.path === oldPath);
  if (matches.length !== 1) return state;
  return {
    entries: state.entries.map(entry => entry === matches[0]
      ? { ...entry, path: newPath, basename: newBasename }
      : entry),
  };
}

function groupBy<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const value = key(item);
    const group = groups.get(value);
    if (group) group.push(item);
    else groups.set(value, [item]);
  }
  return groups;
}

function active(note: ScannedNote, noteId: string): RegistryEntry {
  return { path: note.path, basename: note.basename, contentHash: note.contentHash,
    kinds: note.kinds, noteId, status: 'active' };
}

export function reconcileNotes(
  state: RegistryState, scannedNotes: ScannedNote[], idGenerator: () => string,
): ReconcileResult {
  const paths = groupBy(state.entries.filter(entry => !entry.pathReleased), entry => entry.path);
  const entries = new Map<string, RegistryEntry>(state.entries.map(entry =>
    [entry.noteId, { ...entry, status: 'inactive' }]));
  const unmatched: ScannedNote[] = [];
  const ambiguities: AmbiguousMatch[] = [];

  for (const note of scannedNotes) {
    const exact = paths.get(note.path);
    if (!exact) unmatched.push(note);
    else if (exact.length === 1 && exact[0]) {
      const id = exact[0].noteId;
      entries.set(id, active(note, id));
    } else {
      ambiguities.push({ note, candidateIds: exact.map(entry => entry.noteId) });
    }
  }

  const history = [...entries.values()];
  const names = groupBy(history, entry => entry.basename);
  const hashes = groupBy(history, entry => entry.contentHash);
  const newNames = groupBy(unmatched, note => note.basename);
  const newHashes = groupBy(unmatched, note => note.contentHash);
  // Reserve all claims before assigning IDs, including contested exact paths.
  const claims = unmatched.map(note => {
    const candidates = new Set([...(hashes.get(note.contentHash) ?? []), ...(names.get(note.basename) ?? [])]);
    return { note, candidateIds: [...candidates].map(entry => entry.noteId) };
  });
  const owners = groupBy([...claims, ...ambiguities].flatMap(match => match.candidateIds), id => id);
  for (const match of claims) {
    const { note, candidateIds } = match;
    const [id] = candidateIds;
    const duplicate = (newNames.get(note.basename)?.length ?? 0) > 1 ||
      (newHashes.get(note.contentHash)?.length ?? 0) > 1;
    if (duplicate || candidateIds.length > 1 ||
        (id && (entries.get(id)?.status === 'active' || owners.get(id)?.length !== 1))) {
      ambiguities.push(match);
      continue;
    }
    const noteId = id ?? idGenerator();
    if (!noteId || (!id && entries.has(noteId))) throw new Error('Invalid or duplicate note ID');
    entries.set(noteId, active(note, noteId));
  }
  return { state: { entries: [...entries.values()] }, ambiguities };
}

type Resolution = AmbiguousMatch & { action: 'reuse' | 'new'; noteId: string };

export function resolveAmbiguity(state: RegistryState, resolution: Resolution): RegistryState {
  const { note, noteId, action, candidateIds } = resolution;
  const previous = state.entries.find(entry => entry.noteId === noteId);
  if (!noteId || (action === 'new' ? !!previous : !candidateIds.includes(noteId) || previous?.status !== 'inactive')) {
    throw new Error('Invalid identity resolution');
  }
  if (state.entries.some(entry => entry.path === note.path && entry.status === 'active')) {
    throw new Error('Path already active');
  }
  const entries = state.entries.filter(entry => entry.noteId !== noteId)
    .map<RegistryEntry>(entry => entry.path === note.path ? { ...entry, pathReleased: true } : entry);
  return { entries: [...entries, active(note, noteId)] };
}
