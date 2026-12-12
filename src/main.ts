import { getAllTags, Notice, Plugin, TFile } from 'obsidian';
import { contentHash } from './domain/hash';
import { exerciseKinds, parseVocabNote } from './domain/parser';
import { applyRename, createEmptyRegistry, exerciseIds, reconcileNotes } from './domain/registry';
import { matchesScope } from './domain/scope';
import type { RegistryState, ScannedNote } from './domain/types';
import { loadSettings, ReweaveSettingsTab } from './settings';
import { RegistryStore } from './storage/registry-store';

function generateNoteId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export default class Reweave extends Plugin {
  settings = loadSettings(null);
  private registry = createEmptyRegistry();
  private queue = Promise.resolve();

  async onload() {
    this.settings = loadSettings(await this.loadData());
    const { vault } = this.app;
    const dir = this.manifest.dir ?? `${vault.configDir}/plugins/${this.manifest.id}`;
    const store = new RegistryStore(vault.adapter, dir);
    this.registry = await store.load();
    this.addSettingTab(new ReweaveSettingsTab(this));

    const update = (run: () => Promise<void>) => {
      this.queue = this.queue.then(run).catch(error => {
        console.error(error);
        new Notice('Reweave index update failed. ' + String(error));
      });
      return this.queue;
    };
    const save = async (next: RegistryState) => {
      await store.save(next);
      this.registry = next;
    };

    this.registerEvent(vault.on('rename', (file, oldPath) => {
      if (!(file instanceof TFile)) return;
      const { path, basename } = file;
      void update(async () => {
        const next = applyRename(this.registry, oldPath, path, basename);
        if (next !== this.registry) await save(next);
      });
    }));

    this.addCommand({
      id: 'sync-vocabulary-index',
      name: 'Sync vocabulary index',
      callback: () => update(async () => {
        const notes = await this.scan();
        const { state, ambiguities } = reconcileNotes(this.registry, notes, generateNoteId);
        await save(state);
        const active = state.entries.filter(entry => entry.status === 'active');
        const count = active.reduce((sum, entry) => sum + exerciseIds(entry).length, 0);
        new Notice(`Reweave · ${active.length} active notes · ${count} exercises · ${ambiguities.length} pending matches`);
      }),
    });
  }

  private async scan() {
    const { vault, metadataCache } = this.app;
    const notes: ScannedNote[] = [];
    const scope = { ...this.settings.scope };
    const files = vault.getMarkdownFiles().map(file => ({ file, path: file.path, basename: file.basename }));
    for (const { file, path, basename } of files) {
      const cache = metadataCache.getFileCache(file);
      if (!cache && (file.stat?.size ?? 1) > 0 && matchesScope({ path, tags: [] }, { ...scope, tags: [] })) {
        throw new Error('Metadata unavailable for ' + path);
      }
      const tags = cache ? getAllTags(cache) ?? [] : [];
      if (!matchesScope({ path, tags }, scope)) continue;
      const markdown = await vault.cachedRead(file);
      const parsed = parseVocabNote({ basename, markdown, frontmatter: cache?.frontmatter });
      notes.push({ path, basename, contentHash: contentHash(markdown), kinds: exerciseKinds(parsed) });
    }
    return notes;
  }
}
