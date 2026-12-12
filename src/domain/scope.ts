import type { ScopeConfig } from './types';

export const DEFAULT_SCOPE: ScopeConfig = {
  tags: ['🧠srs/flashcard'],
  folders: [],
  excludeFolders: [],
};

function tagName(value: string) {
  return value.trim().replace(/^#/, '').toLowerCase();
}

export function matchesScope(note: { path: string; tags: string[] }, scope: ScopeConfig): boolean {
  const inFolder = (folder: string) => {
    const prefix = folder.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return note.path.startsWith(prefix + '/');
  };
  if (scope.excludeFolders.some(inFolder)) return false;
  if (scope.folders.length && !scope.folders.some(inFolder)) return false;
  const tags = note.tags.map(tagName);
  return !scope.tags.length || scope.tags.some(value => {
    const prefix = tagName(value);
    return tags.some(tag => tag === prefix || tag.startsWith(prefix + '/'));
  });
}
