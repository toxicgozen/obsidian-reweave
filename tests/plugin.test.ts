import { expect, it, vi } from 'vitest';
import Reweave from '../src/main';
import { exerciseIds } from '../src/domain/registry';
import type { RegistryState } from '../src/domain/types';

const host = vi.hoisted(() => {
  class File {
    basename = 'speak';
    path = 'en/speak.md';
    markdown = '';
    tags = ['#🧠srs/flashcard'];
  }
  const file = new File();
  const data = new Map<string, string>();
  const notices: string[] = [];
  const files = [file];
  const events = {
    rename: (_file: File, _oldPath: string) => {},
    sync: async () => {},
  };
  const vault = {
    getMarkdownFiles: () => files,
    cachedRead: async (note: File) => note.markdown,
    on: (event: 'rename', handler: typeof events.rename) => { events[event] = handler; },
    adapter: {
      exists: async (path: string) => data.has(path),
      read: async (path: string) => data.get(path),
      write: async (path: string, text: string) => data.set(path, text),
    },
  };
  class Plugin {
    app = { vault, metadataCache: { getFileCache: (note: File) => ({ tags: note.tags }) } };
    manifest = { dir: 'custom/plugins/obsidian-reweave' };
    async loadData() { return {}; }
    registerEvent() {}
    addSettingTab() {}
    addCommand(command: { callback: typeof events.sync }) { events.sync = command.callback; }
  }
  return { Plugin, File, events, file, files, data, notices };
});

vi.mock('obsidian', () => ({
  Plugin: host.Plugin,
  TFile: host.File,
  PluginSettingTab: class {},
  Notice: class { constructor(message: string) { host.notices.push(message); } },
  getAllTags: (cache: { tags: string[] }) => cache.tags,
}));

it('syncs read-only notes, preserves both IDs across edits and reloads, and reports a copy', async () => {
  const { file, files, events, data, notices } = host;
  const path = 'custom/plugins/obsidian-reweave/registry.json';
  const load = async () => {
    const plugin: Reweave = Reflect.construct(Reweave, []);
    await plugin.onload();
  };
  const sync = async () => {
    const before = files.map(note => note.markdown);
    await events.sync();
    expect(files.map(note => note.markdown)).toEqual(before);
    expect([...data.keys()]).toEqual([path]);
    const registry: RegistryState = JSON.parse(data.get(path) ?? '');
    return registry.entries;
  };
  const one = '- I **speak** English.';
  const two = '- Can you **speak** to him?';
  file.markdown = ['说话', one, two].join('\n');
  await load();
  const [entry] = await sync();
  if (!entry) throw new Error('expected a vocabulary entry');
  const ids = [entry.noteId + ':recognition', entry.noteId + ':cloze'];
  expect(exerciseIds(entry)).toEqual(ids);
  file.markdown = ['说话', two, one].join('\n');
  expect((await sync()).flatMap(exerciseIds)).toEqual(ids);
  file.markdown = '说话';
  expect((await sync()).flatMap(exerciseIds)).toEqual(ids.slice(0, 1));
  file.markdown = ['说话', two, one].join('\n');
  file.tags = [];
  expect(await sync()).toMatchObject([{ status: 'inactive' }]);
  file.path = 'moved/speak.md';
  events.rename(file, 'en/speak.md');
  await vi.waitFor(() => expect(data.get(path)).toContain(file.path));
  file.tags = ['🧠srs/flashcard'];
  await load();
  expect((await sync()).flatMap(exerciseIds)).toEqual(ids);
  const copy = new host.File();
  copy.markdown = file.markdown;
  files.push(copy);
  expect((await sync()).flatMap(exerciseIds)).toEqual(ids);
  expect(notices[notices.length - 1]).toBe('Reweave · 1 active notes · 2 exercises · 1 pending matches');
});
