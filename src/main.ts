import { getAllTags, Notice, Plugin, TFile } from 'obsidian';
import { buildCardPresentation, ReviewSessionController, type ReviewCardPresentation } from './domain/review-session';
import { computeDashboardStats } from './domain/stats';
import { REWEAVE_VIEW_TYPE, ReviewView } from './ui/review-view';
import { REVIEW_PROFILE, type FlagAmbiguousEvent, type ReviewEvent } from './domain/events';
import { contentHash } from './domain/hash';
import { exerciseKinds, parseVocabNote } from './domain/parser';
import { applyRename, createEmptyRegistry, exerciseIds, reconcileNotes } from './domain/registry';
import { replayEvents } from './domain/scheduler';
import { matchesScope } from './domain/scope';
import type { ExerciseId, RegistryState, ScannedNote } from './domain/types';
import { loadSettings, ReweaveSettingsTab } from './settings';
import { RegistryStore } from './storage/registry-store';
import { SessionStore, type AppendResult } from './storage/session-store';

function generateId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export default class Reweave extends Plugin {
  settings = loadSettings(null);
  private registry = createEmptyRegistry();
  private queue = Promise.resolve();
  private registryStore!: RegistryStore;
  readonly session = new ReviewSessionController(generateId, event =>
    this.sessionStore.appendEvent(event.sessionId, event));
  readonly views = new Set<ReviewView>();
  private presentation?: { attemptId: string; card: Promise<ReviewCardPresentation> };
  ambiguities = 0;
  malformedLines = 0;
  initialized = false;
  refreshing = false;
  refreshFailed = false;
  sessionStore!: SessionStore;
  private lastSubmission?: { attemptId: string; result: Promise<AppendResult> };

  async onload() {
    this.settings = loadSettings(await this.loadData());
    const { vault } = this.app;
    const dir = this.manifest.dir ?? `${vault.configDir}/plugins/${this.manifest.id}`;
    this.registryStore = new RegistryStore(vault.adapter, dir);
    this.sessionStore = new SessionStore(vault.adapter, dir);
    this.registry = await this.registryStore.load();
    this.addSettingTab(new ReweaveSettingsTab(this));

    this.registerView(REWEAVE_VIEW_TYPE, leaf => new ReviewView(leaf, this));
    this.addRibbonIcon('layers', 'Open Reweave', () => this.openDefaultView());
    this.addCommand({ id: 'open-review-sidebar', name: 'Open review sidebar', callback: () => this.activateView('sidebar') });
    this.addCommand({ id: 'open-review-tab', name: 'Open review in focus tab', callback: () => this.activateView('tab') });

    this.registerEvent(vault.on('rename', (file, oldPath) => {
      if (!(file instanceof TFile)) return;
      const { path, basename } = file;
      void this.update(async () => {
        const next = applyRename(this.registry, oldPath, path, basename);
        if (next !== this.registry) await this.saveRegistry(next);
      }).catch(() => new Notice('Reweave 索引更新失败'));
    }));

    this.addCommand({
      id: 'sync-vocabulary-index',
      name: 'Sync vocabulary index',
      callback: () => this.refresh(true),
    });
  }

  private update<T>(run: () => Promise<T>) {
    const task = this.queue.then(run);
    this.queue = task.then(() => {}, error => console.error(error));
    return task;
  }

  private async saveRegistry(state: RegistryState) {
    await this.registryStore.save(state);
    this.registry = state;
  }

  syncIndex() {
    return this.update(async () => {
      const { state, ambiguities } = reconcileNotes(this.registry, await this.scan(), generateId);
      await this.saveRegistry(state);
      const active = state.entries.filter(entry => entry.status === 'active');
      return { active, ambiguities: ambiguities.length };
    });
  }

  redraw() {
    if (this.presentation?.attemptId !== this.session.current?.attemptId) this.presentation = undefined;
    for (const view of this.views) void view.render();
  }

  currentPresentation({ itemId, attemptId }: { itemId: ExerciseId; attemptId: string }) {
    if (this.presentation?.attemptId !== attemptId) {
      this.presentation = { attemptId, card: this.loadCardPresentation(itemId, attemptId) };
    }
    return this.presentation.card;
  }

  async refresh(notify = false) {
    if (this.refreshing || this.session.state === 'submitting' || this.session.state === 'save-error') return;
    this.refreshing = true;
    this.refreshFailed = false;
    this.redraw();
    try {
      const { active, ambiguities } = await this.syncIndex();
      const ids = active.flatMap(exerciseIds);
      const { events, malformedLines } = await this.sessionStore.loadAllEvents();
      this.ambiguities = ambiguities;
      this.malformedLines = malformedLines.length;
      this.session.start(events, ids, this.settings);
      this.initialized = true;
      if (notify) new Notice(`Reweave · ${active.length} active notes · ${ids.length} exercises · ${ambiguities} pending matches`);
    } catch {
      this.refreshFailed = true;
      new Notice('Reweave 同步失败，请重试');
    } finally {
      this.refreshing = false;
      this.redraw();
    }
  }

  getEntryForItem(itemId: ExerciseId) {
    const [id, kind] = itemId.split(':');
    return this.registry.entries.find(entry => entry.status === 'active' && entry.noteId === id &&
      entry.kinds.some(value => value === kind));
  }

  async loadCardPresentation(itemId: ExerciseId, attemptId: string) {
    await this.queue;
    const entry = this.getEntryForItem(itemId);
    const file = entry && this.app.vault.getFileByPath(entry.path);
    if (!file) throw new Error('Note unavailable');
    const markdown = await this.app.vault.cachedRead(file);
    const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const parsed = parseVocabNote({ basename: file.basename, markdown, frontmatter });
    const kind = exerciseKinds(parsed).find(k => itemId === entry.noteId + ':' + k);
    if (!kind) throw new Error('Exercise unavailable');
    return buildCardPresentation({ itemId, attemptId, kind, notePath: file.path, markdown, parsed,
      showPronunciation: this.settings.showPronunciation });
  }

  async openSourceNote(path: string) {
    const file = this.app.vault.getFileByPath(path);
    if (!file) return void new Notice('原笔记未找到');
    await this.app.workspace.getLeaf('tab').openFile(file, { active: true });
  }

  getDashboardStats(now = new Date()) {
    return computeDashboardStats({
      events: [...this.session.allEvents],
      entries: this.registry.entries,
      schedule: this.session.schedule,
      now,
    });
  }

  async openDefaultView() {
    const existing = this.app.workspace.getLeavesOfType(REWEAVE_VIEW_TYPE)[0];
    if (existing) {
      await this.app.workspace.revealLeaf(existing);
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      if (existing.view instanceof ReviewView) existing.view.contentEl.focus();
      return;
    }
    await this.activateView('sidebar');
  }

  async activateView(target: 'sidebar' | 'tab') {
    const workspace = this.app.workspace;
    const root = target === 'tab' ? workspace.rootSplit : workspace.rightSplit;
    const allLeaves = workspace.getLeavesOfType(REWEAVE_VIEW_TYPE);
    const existing = allLeaves.find(leaf => leaf.getRoot() === root);
    const leaf = existing ?? (target === 'tab' ? workspace.getLeaf('tab') : workspace.getRightLeaf(false));
    if (!leaf) return;
    if (!existing) await leaf.setViewState({ type: REWEAVE_VIEW_TYPE, active: true });
    for (const other of allLeaves) {
      if (other !== leaf) other.detach();
    }
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.view instanceof ReviewView) leaf.view.contentEl.focus();
  }

  createSessionId() {
    return generateId();
  }

  async loadSchedule(now = new Date()) {
    await this.queue;
    const { events, malformedLines } = await this.sessionStore.loadAllEvents();
    const ids = this.registry.entries.filter(entry => entry.status === 'active').flatMap(exerciseIds);
    return { ...replayEvents(events, ids, now, this.settings), malformedLines };
  }

  recordReview(input: Pick<ReviewEvent, 'sessionId' | 'itemId' | 'attemptId' | 'prevEventId' | 'rating'>, now = new Date()) {
    const previous = this.lastSubmission;
    const result = previous?.attemptId === input.attemptId
      ? previous.result.then(saved => saved.ok ? saved : this.sessionStore.appendEvent(saved.event.sessionId, saved.event))
      : this.sessionStore.appendEvent(input.sessionId, {
        ...input, ...REVIEW_PROFILE, type: 'review', eventId: generateId(), ts: now.toISOString(),
      });
    this.lastSubmission = { attemptId: input.attemptId, result };
    return result;
  }

  undoReview(sessionId: string, itemId: ExerciseId, targetEventId: string, now = new Date()) {
    return this.sessionStore.appendEvent(sessionId, {
      type: 'undo', sessionId, itemId, targetEventId, eventId: generateId(), ts: now.toISOString(),
    });
  }

  flagAmbiguous(input: Pick<FlagAmbiguousEvent, 'sessionId' | 'itemId' | 'reason' | 'alternative'>, now = new Date()) {
    return this.sessionStore.appendEvent(input.sessionId, {
      ...input, type: 'flag_ambiguous', eventId: generateId(), ts: now.toISOString(),
    });
  }

  resolveFlag(sessionId: string, itemId: ExerciseId, targetEventId: string, now = new Date()) {
    return this.sessionStore.appendEvent(sessionId, {
      type: 'resolve_flag', sessionId, itemId, targetEventId, eventId: generateId(), ts: now.toISOString(),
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
