import { expect, it, vi } from 'vitest';
import Reweave from '../src/main';
import { loadSettings } from '../src/settings';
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
  const commands = new Map<string, string>();
  const registerView = vi.fn();
  const addRibbonIcon = vi.fn();
  const events = {
    rename: (_file: File, _oldPath: string) => {},
    sync: async () => {},
  };
  const vault = {
    getFileByPath: (path: string) => files.find(note => note.path === path),
    getMarkdownFiles: () => files,
    cachedRead: async (note: File) => note.markdown,
    on: (event: 'rename', handler: typeof events.rename) => { events[event] = handler; },
    adapter: {
      mkdir: async (path: string) => data.set(path, ''),
      list: async (path: string) => {
        const children = [...data.keys()].filter(key => key.slice(0, key.lastIndexOf('/')) === path);
        return { files: children.filter(key => data.get(key)), folders: children.filter(key => !data.get(key)) };
      },
      exists: async (path: string) => data.has(path),
      read: async (path: string) => data.get(path),
      write: async (path: string, text: string) => data.set(path, text),
    },
  };
  const rootSplit = { id: 'root' };
  const rightSplit = { id: 'right' };
  type MockLeaf = {
    root: object;
    detached: boolean;
    view?: { contentEl: { focus: () => void } };
    getRoot: () => object;
    setViewState: (state: unknown) => Promise<void>;
    detach: () => void;
  };
  let leaves: MockLeaf[] = [];
  const makeLeaf = (root: object): MockLeaf => {
    const leaf: MockLeaf = {
      root,
      detached: false,
      getRoot: () => leaf.root,
      setViewState: async () => {},
      detach: () => {
        leaf.detached = true;
        leaves = leaves.filter(item => item !== leaf);
      },
    };
    leaves.push(leaf);
    return leaf;
  };
  const workspace = {
    rootSplit,
    rightSplit,
    getLeavesOfType: () => [...leaves],
    getLeaf: () => makeLeaf(rootSplit),
    getRightLeaf: () => makeLeaf(rightSplit),
    revealLeaf: async () => {},
    setActiveLeaf: () => {},
  };
  class Plugin {
    app = { vault, workspace, metadataCache: { getFileCache: (note: File) => ({ tags: note.tags }) } };
    manifest = { dir: 'custom/plugins/obsidian-reweave' };
    async loadData() { return {}; }
    registerEvent() {}
    addSettingTab() {}
    registerView = registerView;
    addRibbonIcon = addRibbonIcon;
    addCommand(command: { id: string; name: string; callback: typeof events.sync }) {
      commands.set(command.id, command.name);
      if (command.id === 'sync-vocabulary-index') events.sync = command.callback;
    }
  }
  return { Plugin, File, events, file, files, data, notices, commands, registerView, addRibbonIcon, workspace, resetLeaves: () => { leaves = []; } };
});

vi.mock('obsidian', () => ({
  Plugin: host.Plugin,
  ItemView: class {},
  TFile: host.File,
  PluginSettingTab: class {},
  Notice: class { constructor(message: string) { host.notices.push(message); } },
  getAllTags: (cache: { tags: string[] }) => cache.tags,
  setIcon: () => {},
}));

it('registers review entry points and loads both presentations from indexed Markdown', async () => {
  const plugin: Reweave = Reflect.construct(Reweave, []);
  host.file.markdown = ['说话', '![[en/speak.mp3]]', '- I **speak** English.', '- Can you **speak** to him?'].join('\n');
  await plugin.onload();
  expect(host.registerView).toHaveBeenCalledWith('reweave-review-view', expect.any(Function));
  const view = host.registerView.mock.calls[0]![1]({});
  expect(view.getDisplayText()).toBe('Reweave');
  expect(view.getIcon()).toBe('layers');
  expect(host.addRibbonIcon).toHaveBeenCalledWith('layers', 'Open Reweave', expect.any(Function));
  expect([...host.commands.values()].sort()).toEqual([
    'Open review in focus tab', 'Open review sidebar', 'Sync vocabulary index',
  ]);
  await host.events.sync();
  const [first, second] = plugin.session.schedule.queue;
  const attempt = plugin.session.current!;
  const sidebar = plugin.currentPresentation(attempt);
  expect(plugin.currentPresentation(attempt)).toBe(sidebar);
  expect((await sidebar).attemptId).toBe(attempt.attemptId);
  expect((await plugin.loadCardPresentation(first!, 'a')).front).toEqual({ kind: 'recognition', headword: 'speak' });
  const card = await plugin.loadCardPresentation(second!, 'b');
  expect(card.front).toEqual({ kind: 'cloze', sentences: ['I ____ English.', 'Can you ____ to him?'], prompt: '同一目标词' });
  expect(card.back).toMatchObject({ notePath: host.file.path, audioLinks: ['en/speak.mp3'] });
  expect(card.back.bodyMarkdown).not.toContain('.mp3');
  plugin.session.flip();
  await plugin.session.rate(3);
  expect((await plugin.sessionStore.loadAllEvents()).events).toHaveLength(1);
  await plugin.session.undo();
  expect((await plugin.loadSchedule()).queue).toEqual([first, second]);

  // Single-surface sidebar <-> tab handoff detaches the previous panel
  host.resetLeaves();
  await plugin.activateView('sidebar');
  expect(host.workspace.getLeavesOfType()).toHaveLength(1);
  expect(host.workspace.getLeavesOfType()[0]!.getRoot()).toBe(host.workspace.rightSplit);
  await plugin.activateView('tab');
  expect(host.workspace.getLeavesOfType()).toHaveLength(1);
  expect(host.workspace.getLeavesOfType()[0]!.getRoot()).toBe(host.workspace.rootSplit);
  await plugin.openDefaultView();
  expect(host.workspace.getLeavesOfType()).toHaveLength(1);
  await plugin.activateView('sidebar');
  expect(host.workspace.getLeavesOfType()).toHaveLength(1);
  expect(host.workspace.getLeavesOfType()[0]!.getRoot()).toBe(host.workspace.rightSplit);
  host.data.clear();
});

it('loads safe daily limits and preserves an explicit zero', () => {
  expect(loadSettings({ dailyReviewLimit: -1, dailyNewLimit: 0.5 }))
    .toMatchObject({ dailyReviewLimit: 200, dailyNewLimit: 20 });
  expect(loadSettings({ dailyNewLimit: 0, dailyReviewLimit: 9 }))
    .toMatchObject({ dailyNewLimit: 0, dailyReviewLimit: 9 });
});

it('persists one rating per double click and restores active exercises through the plugin API', async () => {
  const plugin: Reweave = Reflect.construct(Reweave, []);
  const now = new Date('2026-10-10T00:00:00Z');
  host.file.markdown = 'To say something';
  await plugin.onload();
  await host.events.sync();
  const [itemId] = (await plugin.loadSchedule(now)).queue;
  if (!itemId) throw new Error('Expected an active exercise');
  const sessionId = plugin.createSessionId();
  const input = { itemId, sessionId, attemptId: 'a', prevEventId: null, rating: 3 } as const;
  await Promise.all([plugin.recordReview(input, now), plugin.recordReview(input, now)]);
  const { events } = await plugin.sessionStore.loadAllEvents();
  expect(events).toHaveLength(1);
  const review = events[0]!;
  expect(review).toMatchObject(input);
  await plugin.undoReview(sessionId, itemId, review.eventId, now);
  await plugin.flagAmbiguous({ itemId, sessionId, reason: 'two answers' }, now);
  expect((await plugin.loadSchedule(now)).queue).toEqual([]);
  const flag = (await plugin.sessionStore.loadAllEvents()).events[2]!;
  await plugin.resolveFlag(sessionId, itemId, flag.eventId, now);
  const reloaded: Reweave = Reflect.construct(Reweave, []);
  await reloaded.onload();
  expect((await reloaded.loadSchedule(now)).queue).toEqual([itemId]);
  reloaded.settings.dailyNewLimit = 0;
  expect((await reloaded.loadSchedule(now)).queue).toEqual([]);
  host.data.clear();
});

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
