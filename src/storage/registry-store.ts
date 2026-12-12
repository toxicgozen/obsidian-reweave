import type { DataAdapter } from 'obsidian';
import { createEmptyRegistry } from '../domain/registry';
import type { RegistryEntry, RegistryState } from '../domain/types';

function isEntry(value: unknown): value is RegistryEntry {
  if (!value || typeof value !== 'object') return false;
  return 'noteId' in value && typeof value.noteId === 'string' && !!value.noteId &&
    (!('pathReleased' in value) || value.pathReleased === true) &&
    'path' in value && typeof value.path === 'string' &&
    'basename' in value && typeof value.basename === 'string' &&
    'contentHash' in value && typeof value.contentHash === 'string' &&
    'status' in value && (value.status === 'active' || value.status === 'inactive') &&
    'kinds' in value && Array.isArray(value.kinds) &&
    value.kinds.every(kind => kind === 'recognition' || kind === 'cloze');
}

export class RegistryStore {
  private readonly path: string;

  constructor(private adapter: Pick<DataAdapter, 'read' | 'write' | 'exists'>, pluginDir: string) {
    this.path = pluginDir + '/registry.json';
  }

  async load(): Promise<RegistryState> {
    if (!await this.adapter.exists(this.path)) return createEmptyRegistry();
    const data: unknown = JSON.parse(await this.adapter.read(this.path));
    if (data && typeof data === 'object' && 'entries' in data && Array.isArray(data.entries)
        && data.entries.every(isEntry) && new Set(data.entries.map(e => e.noteId)).size === data.entries.length) {
      return { entries: data.entries };
    }
    throw new Error('Invalid Reweave registry. Check ' + this.path);
  }

  async save(state: RegistryState) {
    await this.adapter.write(this.path, JSON.stringify(state));
  }
}
