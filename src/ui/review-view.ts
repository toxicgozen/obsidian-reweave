import { ItemView, MarkdownRenderer, Notice, type WorkspaceLeaf } from 'obsidian';
import type Reweave from '../main';
import type { ReviewRating } from '../domain/events';
import { formatDueDate, formatInterval, type ReviewCardPresentation } from '../domain/review-session';
import { previewRatings } from '../domain/scheduler';

export const REWEAVE_VIEW_TYPE = 'reweave-review-view';
const ratings = [[1, 'Again'], [2, 'Hard'], [3, 'Good'], [4, 'Easy']] as const;

function button(parent: HTMLElement, text: string, action: () => void) {
  const el = parent.createEl('button', { text });
  el.onclick = event => {
    if (event.detail < 2) action();
  };
  return el;
}

export class ReviewView extends ItemView {
  private revision = 0;
  private audio?: HTMLAudioElement;
  private replay?: () => void;
  private autoplayAttempt?: string;
  private ready = false;

  constructor(leaf: WorkspaceLeaf, private plugin: Reweave) {
    super(leaf);
  }

  getViewType() { return REWEAVE_VIEW_TYPE; }
  getDisplayText() { return 'Reweave'; }
  getIcon() { return 'layers'; }

  protected async onOpen() {
    const root = this.contentEl;
    root.tabIndex = 0;
    root.addClass('reweave-review');
    this.registerDomEvent(root, 'keydown', event => this.onKey(event));
    this.registerDomEvent(root, 'click', event => {
      if (!(event.target as Element).closest('button,a,input,textarea,select,[contenteditable]')) root.focus();
    });
    const { views, session } = this.plugin;
    views.add(this);
    if (views.size === 1 && !this.plugin.refreshing && !['submitting', 'save-error'].includes(session.state)) {
      await this.plugin.refresh();
    } else await this.render();
  }

  protected async onClose() {
    this.plugin.views.delete(this);
    this.revision++;
    this.releaseAudio();
  }

  private releaseAudio() {
    this.replay = undefined;
    if (!this.audio) return;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.audio = undefined;
  }

  private onKey(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing ||
        (event.target as Element).closest('input,textarea,select,[contenteditable]')) return;
    const key = event.key.toLowerCase();
    const { state, lastCommitted } = this.plugin.session;
    if (!this.ready) return;
    let action: (() => void) | undefined;
    if (key === 'z' && lastCommitted) action = () => this.act('undo');
    if (state === 'front' || state === 'back') {
      if (key === 's') action = () => this.act('skip');
      if (key === 'f') action = () => this.act('flagAmbiguous');
      if (state === 'front' && (key === ' ' || key === 'enter') &&
          !(event.target as Element).closest('button,a')) action = () => this.act('flip');
      if (state === 'back' && /^[1-4]$/.test(key)) action = () => this.act('rate', Number(key) as ReviewRating);
      if (state === 'back' && key === 'r') action = this.replay;
    }
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  }

  private async act(action: 'flip' | 'skip' | 'flagAmbiguous' | 'rate' | 'undo' | 'retry', rating?: ReviewRating) {
    const { session } = this.plugin;
    if (this.plugin.refreshing || (!this.ready && action !== 'retry' && action !== 'undo' && action !== 'skip')) return;
    this.contentEl.focus();
    if (action === 'flip') this.autoplayAttempt = session.current?.attemptId;
    const saving = action === 'rate' ? session.rate(rating!) : session[action]();
    this.plugin.redraw();
    if (saving) {
      await saving;
      this.plugin.redraw();
    }
  }

  async render() {
    const revision = ++this.revision;
    this.ready = false;
    this.releaseAudio();
    const { session, refreshing, refreshFailed, ambiguities, malformedLines } = this.plugin;
    const { current, schedule, state, lastCommitted } = session;
    const root = this.contentEl;
    const busy = state === 'submitting' || state === 'save-error';
    if (busy && root.querySelector('.reweave-card')) {
      root.querySelectorAll('button').forEach(el => el.disabled = true);
      root.querySelector('.reweave-save')?.remove();
      this.saveStatus(root);
      return;
    }
    root.empty();
    root.scrollTop = 0;
    const bar = root.createDiv('reweave-actions');
    button(bar, '专注标签', () => this.plugin.activateView('tab'));
    button(bar, '刷新同步', () => {
      root.focus();
      void this.plugin.refresh();
    }).disabled = refreshing || busy;
    button(bar, '撤销', () => this.act('undo')).disabled = !lastCommitted || refreshing || busy;
    const { reviewedToday } = schedule.stats;
    const fresh = schedule.queue.filter(id => schedule.items.get(id)?.isNew).length;
    root.createDiv({ cls: 'reweave-muted', text:
      `待复习 ${schedule.queue.length - fresh} · 新词 ${fresh} · 今日已完成 ${reviewedToday}` });
    const warnings = [ambiguities && '待确认 ' + ambiguities, malformedLines && '损坏日志行 ' + malformedLines,
      schedule.conflicts.length && '冲突事件 ' + schedule.conflicts.length].filter(Boolean);
    if (warnings.length) root.createDiv({ cls: 'reweave-warning', text: warnings.join(' · ') });
    if (busy) return this.saveStatus(root);
    if (refreshing || refreshFailed) {
      root.createDiv({ text: refreshing ? '正在同步…' : '同步失败，请刷新同步' });
      return;
    }
    if (lastCommitted) root.createDiv({ cls: 'reweave-muted', text: '已本地保存 · 下次 ' + formatDueDate(lastCommitted.due) });
    if (!current) {
      this.ready = true;
      root.createEl('h3', { text: state === 'done' ? '本轮已完成' : '暂无待复习内容' });
      return;
    }
    const panel = root.createDiv('reweave-card');
    try {
      const card = await this.plugin.currentPresentation(current);
      if (revision !== this.revision) return;
      if (state === 'front') this.renderFront(panel, card.front);
      else {
        await this.renderBack(panel, card.back);
        if (revision !== this.revision) return;
        this.mountAudio(panel, card);
        const previews = previewRatings(schedule.items.get(current.itemId)!.card, new Date());
        const grid = panel.createDiv('reweave-ratings');
        for (const [rating, label] of ratings) {
          const el = button(grid, rating + ' ' + label, () => this.act('rate', rating));
          el.createEl('small', { text: formatInterval(previews[rating].intervalDays) });
        }
      }
      const row = panel.createDiv('reweave-actions');
      button(row, '跳过 (S)', () => this.act('skip'));
      button(row, '标疑 (F)', () => this.act('flagAmbiguous'));
      if (state === 'back') button(row, '打开原笔记', () =>
        this.plugin.openSourceNote(card.back.notePath).catch(() => new Notice('无法打开原笔记')));
      this.ready = true;
    } catch {
      if (revision !== this.revision) return;
      panel.empty();
      panel.createDiv({ text: '词卡加载失败，请刷新同步或跳过' });
      button(panel, '跳过', () => this.act('skip'));
    }
  }

  private saveStatus(root: HTMLElement) {
    const error = this.plugin.session.state === 'save-error';
    const status = root.createDiv({ cls: 'reweave-save', text: error ? '本地保存失败' : '正在保存…' });
    root.prepend(status);
    if (error) button(status, '重试保存', () => this.act('retry'));
    root.scrollTop = 0;
  }

  private renderFront(panel: HTMLElement, front: ReviewCardPresentation['front']) {
    if (front.kind === 'recognition') {
      panel.createEl('h2', { text: front.headword });
      if (front.pronunciation) panel.createDiv({ cls: 'reweave-muted', text: front.pronunciation });
    } else {
      panel.createDiv({ cls: 'reweave-muted', text: front.prompt });
      for (const sentence of front.sentences) {
        const line = panel.createDiv();
        sentence.split('____').forEach((part, index) => {
          if (index) line.createSpan({ cls: 'reweave-blank', text: '____' });
          line.appendText(part);
        });
      }
    }
    button(panel, '显示答案 (Space)', () => this.act('flip')).addClass('mod-cta');
  }

  private async renderBack(panel: HTMLElement, back: ReviewCardPresentation['back']) {
    if (back.revealedSentences) {
      for (const { original, answer, offset, translations } of back.revealedSentences) {
        const line = panel.createDiv();
        line.appendText(original.slice(0, offset));
        line.createEl('mark', { text: answer });
        line.appendText(original.slice(offset + answer.length));
        for (const text of translations) line.createDiv({ cls: 'reweave-muted', text });
      }
      panel.createEl('hr');
    }
    panel.createEl('h2', { text: back.headword });
    const body = panel.createDiv('markdown-rendered');
    await MarkdownRenderer.render(this.app, back.bodyMarkdown, body, back.notePath, this);
  }

  private mountAudio(panel: HTMLElement, { attemptId, back }: ReviewCardPresentation) {
    if (!back.audioLinks.length) return;
    const row = panel.createDiv('reweave-actions');
    const fail = (text: string) => {
      this.releaseAudio();
      row.setText(text + '，可继续评分');
    };
    try {
      const file = back.audioLinks.map(link =>
        this.app.metadataCache.getFirstLinkpathDest(link, back.notePath)).find(Boolean);
      if (!file) return fail('本地音频未找到');
      const audio = this.audio = new Audio(this.app.vault.getResourcePath(file));
      const failed = () => {
        if (this.audio === audio) fail('本地音频播放失败');
      };
      audio.onerror = failed;
      const play = button(row, '播放发音 (R)', () => this.replay?.());
      this.replay = () => {
        audio.currentTime = 0;
        play.setText('重播发音 (R)');
        void audio.play().catch(failed);
      };
      if (this.autoplayAttempt === attemptId && this.plugin.settings.autoplayAudio) {
        this.autoplayAttempt = undefined;
        this.replay();
      }
    } catch {
      fail('本地音频播放失败');
    }
  }
}
