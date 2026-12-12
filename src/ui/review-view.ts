import { ItemView, MarkdownRenderer, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type Reweave from '../main';
import type { ReviewRating } from '../domain/events';
import { formatDueDate, formatInterval, type ReviewCardPresentation } from '../domain/review-session';
import { previewRatings } from '../domain/scheduler';
import type { DashboardStats, FlaggedItemSummary } from '../domain/stats';
import type { ExerciseId } from '../domain/types';

export const REWEAVE_VIEW_TYPE = 'reweave-review-view';

const RATING_SPECS = [
  { rating: 1 as ReviewRating, label: 'Again', cls: 'is-again' },
  { rating: 2 as ReviewRating, label: 'Hard', cls: 'is-hard' },
  { rating: 3 as ReviewRating, label: 'Good', cls: 'is-good' },
  { rating: 4 as ReviewRating, label: 'Easy', cls: 'is-easy' },
] as const;

function clickOnce(el: HTMLButtonElement, action: () => void) {
  el.type = 'button';
  el.onclick = event => {
    if (event.detail < 2) action();
  };
  return el;
}

function iconButton(parent: HTMLElement, icon: string, label: string, action: () => void) {
  const el = parent.createEl('button', { cls: 'clickable-icon reweave-icon-btn' });
  el.setAttribute('aria-label', label);
  el.setAttribute('title', label);
  setIcon(el, icon);
  return clickOnce(el, action);
}

function appendButtonIcon(parent: HTMLElement, icon: string) {
  const ic = parent.createSpan('reweave-btn-icon');
  setIcon(ic, icon);
}

function ghostButton(parent: HTMLElement, text: string, action: () => void, icon?: string) {
  const el = parent.createEl('button', { cls: 'reweave-ghost-btn' });
  if (icon) appendButtonIcon(el, icon);
  el.createSpan({ text });
  return clickOnce(el, action);
}

export class ReviewView extends ItemView {
  navigation = true;
  private revision = 0;
  private audio?: HTMLAudioElement;
  private replay?: () => void;
  private autoplayAttempt?: string;
  private ready = false;
  private syncingHistory = false;

  constructor(leaf: WorkspaceLeaf, private plugin: Reweave) {
    super(leaf);
  }

  getViewType() { return REWEAVE_VIEW_TYPE; }
  getDisplayText() { return 'Reweave'; }
  getIcon() { return 'layers'; }

  getState(): Record<string, unknown> {
    return { screen: this.plugin.session.screen };
  }

  async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    if (this.syncingHistory) return;
    const screen = (state as { screen?: unknown } | null)?.screen;
    const { session, refreshing } = this.plugin;
    if (refreshing || session.state === 'submitting' || session.state === 'save-error') return;
    if (screen === 'home' && session.screen !== 'home') {
      session.returnHome();
      this.plugin.redraw();
    } else if (screen === 'review' && session.screen !== 'review' && session.current) {
      session.beginReview();
      this.plugin.redraw();
    }
  }

  private async pushScreenHistory(screen: 'home' | 'review') {
    if (!this.isMainTab() || this.syncingHistory) return;
    this.syncingHistory = true;
    try {
      await this.leaf.setViewState(
        { type: REWEAVE_VIEW_TYPE, active: true, state: { screen } },
        { history: true },
      );
    } finally {
      this.syncingHistory = false;
    }
  }

  private isMainTab() {
    return this.leaf.getRoot() === this.app.workspace.rootSplit;
  }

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
    if ((!this.plugin.initialized || (views.size === 1 && session.screen === 'home' && !session.lastRoundSummary)) &&
        !this.plugin.refreshing && !['submitting', 'save-error'].includes(session.state)) {
      await this.plugin.refresh();
    } else {
      await this.render();
    }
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
    const { screen, state, current, lastCommitted } = this.plugin.session;
    if (!this.ready) return;

    let action: (() => void) | undefined;
    if (key === 'z' && lastCommitted) {
      action = () => this.act('undo');
    } else if (screen === 'home') {
      if ((key === ' ' || key === 'enter') && current && !(event.target as Element).closest('button,a')) {
        action = () => this.beginReview();
      }
    } else if (state === 'front' || state === 'back') {
      if (key === 'escape') action = () => this.returnHome();
      if (key === 's') action = () => this.act('skip');
      if (key === 'f') action = () => this.act('flagAmbiguous');
      if (state === 'front' && (key === ' ' || key === 'enter') &&
          !(event.target as Element).closest('button,a')) action = () => this.act('flip');
      if (state === 'back' && /^[1-4]$/.test(key)) action = () => this.act('rate', Number(key) as ReviewRating);
      if (key === 'r') action = this.replay;
    }

    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) action();
  }

  private beginReview() {
    if (this.plugin.refreshing) return;
    const prev = this.plugin.session.screen;
    this.plugin.session.beginReview();
    this.contentEl.focus();
    this.plugin.redraw();
    if (prev !== 'review' && this.plugin.session.screen === 'review') {
      void this.pushScreenHistory('review');
    }
  }

  private returnHome() {
    if (this.plugin.refreshing) return;
    const prev = this.plugin.session.screen;
    this.plugin.session.returnHome();
    this.contentEl.focus();
    this.plugin.redraw();
    if (prev !== 'home' && this.plugin.session.screen === 'home') {
      void this.pushScreenHistory('home');
    }
  }

  private async resolveFlagItem(itemId: ExerciseId, eventId: string) {
    if (this.plugin.refreshing) return;
    await this.plugin.session.resolveFlag(itemId, eventId);
    this.plugin.redraw();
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

    const { session, refreshing, refreshFailed } = this.plugin;
    const { screen, current, schedule, state } = session;
    const root = this.contentEl;
    const busy = state === 'submitting' || state === 'save-error';

    if (busy && root.querySelector('.reweave-stage')) {
      root.querySelectorAll('button').forEach(el => { el.disabled = true; });
      const footer = root.querySelector<HTMLElement>('.reweave-footer-inner') ?? root;
      footer.querySelector('.reweave-save')?.remove();
      this.renderSaveStatus(footer);
      return;
    }

    root.empty();
    const modeSlot = this.renderHeader(root, busy);

    const stage = root.createDiv('reweave-stage');
    const inner = stage.createDiv('reweave-inner');

    if (refreshing || refreshFailed) {
      const box = inner.createDiv('reweave-panel reweave-empty');
      box.createDiv({ text: refreshing ? '正在同步词库…' : '同步失败，请点击右上角刷新重试' });
      this.ready = !refreshing;
      return;
    }

    if (busy) {
      this.renderSaveStatus(inner);
      return;
    }

    if (screen === 'home' || !current) {
      this.renderHome(inner);
      this.ready = true;
      return;
    }

    const footer = root.createDiv('reweave-footer');
    const footerInner = footer.createDiv('reweave-footer-inner');

    try {
      const card = await this.plugin.currentPresentation(current);
      if (revision !== this.revision) return;

      if (modeSlot) this.renderHeaderMode(modeSlot, card.front);

      if (state === 'front') {
        const audioSlot = this.renderFrontStage(inner, card.front, card.back.audioLinks.length > 0);
        if (audioSlot) this.mountAudio(audioSlot, card, false);
        this.renderFrontFooter(footerInner);
      } else {
        const audioSlot = await this.renderBackStage(inner, card);
        if (revision !== this.revision) return;
        this.mountAudio(audioSlot, card, true);
        this.renderBackFooter(footerInner, card, schedule.items.get(current.itemId)!.card);
      }
      this.ready = true;
    } catch {
      if (revision !== this.revision) return;
      inner.empty();
      const err = inner.createDiv('reweave-panel reweave-empty');
      err.createDiv({ text: '词卡加载失败，请刷新同步或跳过本题' });
      footerInner.empty();
      const row = footerInner.createDiv('reweave-sub-actions');
      ghostButton(row, '跳过 (S)', () => this.act('skip'), 'skip-forward');
      ghostButton(row, '返回主页', () => this.returnHome(), 'arrow-left');
    }
  }

  private renderHeader(root: HTMLElement, busy: boolean): HTMLElement | undefined {
    const { session, refreshing } = this.plugin;
    const { screen, schedule, lastCommitted, roundTotal, roundStats } = session;
    const header = root.createDiv('reweave-header');
    const left = header.createDiv('reweave-header-left');
    let modeSlot: HTMLElement | undefined;

    if (screen === 'review') {
      iconButton(left, 'home', '返回主页 (Esc)', () => this.returnHome()).disabled = refreshing || busy;
      modeSlot = left.createSpan('reweave-header-mode');
      const doneInRound = roundStats.completed + roundStats.skipped + roundStats.flagged;
      const remaining = schedule.queue.length;
      left.createSpan({
        cls: 'reweave-header-meta',
        text: `剩余 ${remaining} · 已完成 ${doneInRound}`,
      });
    } else {
      left.createSpan({ cls: 'reweave-header-title', text: 'Reweave' });
      left.createSpan({ cls: 'reweave-header-meta', text: '词汇复习' });
    }

    const tools = header.createDiv('reweave-header-tools');
    const undoBtn = iconButton(tools, 'undo-2', '撤销上一条 (Z)', () => this.act('undo'));
    undoBtn.disabled = !lastCommitted || refreshing || busy;

    const syncBtn = iconButton(tools, 'refresh-cw', '刷新同步', () => {
      this.contentEl.focus();
      void this.plugin.refresh();
    });
    syncBtn.disabled = refreshing || busy;

    if (this.isMainTab()) {
      iconButton(tools, 'panel-right', '收回到右侧栏', () => {
        void this.plugin.activateView('sidebar');
      }).disabled = busy;
    } else {
      iconButton(tools, 'maximize-2', '在主标签页专注打开', () => {
        void this.plugin.activateView('tab');
      }).disabled = busy;
    }

    if (screen === 'review' && roundTotal > 0) {
      const doneInRound = Math.min(roundTotal, roundStats.completed + roundStats.skipped + roundStats.flagged);
      const track = header.createDiv('reweave-progress-track');
      const fill = track.createDiv('reweave-progress-fill');
      fill.style.width = `${Math.round((doneInRound / roundTotal) * 100)}%`;
    }
    return modeSlot;
  }

  private renderHeaderMode(slot: HTMLElement, front: ReviewCardPresentation['front']) {
    slot.empty();
    const pill = slot.createSpan('reweave-header-pill');
    if (front.kind === 'recognition') {
      pill.setText('识义');
      pill.setAttribute('title', '识义练习');
      return;
    }
    pill.createSpan({ text: '双语境填空' });
    if (front.prompt) {
      pill.createSpan({ cls: 'reweave-header-prompt', text: ` · ${front.prompt}` });
      pill.setAttribute('title', `双语境填空 · ${front.prompt}`);
    }
  }

  private renderHome(inner: HTMLElement) {
    const { session, ambiguities, malformedLines } = this.plugin;
    const stats = this.plugin.getDashboardStats();

    if (session.lastRoundSummary) {
      const s = session.lastRoundSummary;
      const parts = [`本轮完成 ${s.completed} 题`];
      if (s.completed > 0) parts.push(`独立答出 ${s.independent}`);
      if (s.again > 0) parts.push(`重学 ${s.again}`);
      if (s.skipped > 0) parts.push(`跳过 ${s.skipped}`);
      if (s.flagged > 0) parts.push(`标疑 ${s.flagged}`);
      const banner = inner.createDiv('reweave-banner');
      banner.createSpan({ text: parts.join(' · ') });
      if (session.lastCommitted) {
        banner.createSpan({
          cls: 'reweave-banner-sub',
          text: `上次已本地保存 · 下次 ${formatDueDate(session.lastCommitted.due)}`,
        });
      }
    }

    const warnings = [
      ambiguities && `待确认同名/重复词条 ${ambiguities}`,
      malformedLines && `损坏日志行 ${malformedLines}`,
      session.schedule.conflicts.length && `冲突事件 ${session.schedule.conflicts.length}`,
    ].filter(Boolean);
    if (warnings.length) {
      inner.createDiv({ cls: 'reweave-warning', text: warnings.join(' · ') });
    }

    const grid = inner.createDiv('reweave-home-grid');
    this.renderTodayCard(grid, stats);
    this.renderPerformanceCard(grid, stats);

    if (stats.flaggedItems.length > 0) {
      this.renderFlaggedCard(inner, stats.flaggedItems);
    }
  }

  private renderTodayCard(container: HTMLElement, stats: DashboardStats) {
    const panel = container.createDiv('reweave-panel');
    panel.createDiv({ cls: 'reweave-panel-title', text: '今日队列' });

    const kpis = panel.createDiv('reweave-kpi-grid');
    const metric = (value: number, label: string, accent = false) => {
      const cell = kpis.createDiv('reweave-kpi');
      cell.createDiv({ cls: accent ? 'reweave-kpi-value is-accent' : 'reweave-kpi-value', text: String(value) });
      cell.createDiv({ cls: 'reweave-kpi-label', text: label });
    };
    metric(stats.today.dueInQueue, '待复习', stats.today.dueInQueue > 0);
    metric(stats.today.newInQueue, '新词');
    metric(stats.today.reviewedToday, '今日已完成');

    const hint = stats.today.totalRemaining > 0
      ? `共 ${stats.today.totalRemaining} 项待刷 · 预计约 ${stats.today.estimatedMinutes} 分钟`
      : stats.coverage.activeNotes > 0
        ? '今日队列已清空，可稍后再来或继续积累新词'
        : '当前范围暂无已收录词条，请检查标签设置后刷新同步';
    panel.createDiv({ cls: 'reweave-muted', text: hint });

    const cta = panel.createEl('button', { cls: 'mod-cta reweave-primary-btn' });
    appendButtonIcon(cta, stats.today.totalRemaining > 0 ? 'play' : 'check');
    cta.createSpan({ text: stats.today.totalRemaining > 0 ? '开始复习' : '今日已完成' });
    if (stats.today.totalRemaining > 0) cta.createEl('kbd', { text: 'Space' });
    cta.disabled = stats.today.totalRemaining === 0;
    clickOnce(cta, () => this.beginReview());
  }

  private renderPerformanceCard(container: HTMLElement, stats: DashboardStats) {
    const panel = container.createDiv('reweave-panel');
    panel.createDiv({ cls: 'reweave-panel-title', text: '近 7 天表现与词库覆盖' });

    const chart = panel.createDiv('reweave-sparkline');
    const maxTotal = Math.max(1, ...stats.dailySeries.map(d => d.total));
    for (const day of stats.dailySeries) {
      const col = chart.createDiv('reweave-bar-col');
      col.setAttribute('title', `${day.date} · 共 ${day.total} 次（独立 ${day.independent} · 重学 ${day.again}）`);
      const track = col.createDiv('reweave-bar-track');
      if (day.total > 0) {
        const bar = track.createDiv('reweave-bar-stack');
        bar.style.height = `${Math.max(12, Math.round((day.total / maxTotal) * 100))}%`;
        if (day.again > 0) {
          const againSeg = bar.createDiv('reweave-bar-again');
          againSeg.style.flexGrow = String(day.again);
        }
        if (day.independent > 0) {
          const okSeg = bar.createDiv('reweave-bar-ok');
          okSeg.style.flexGrow = String(day.independent);
        }
      }
      col.createDiv({ cls: 'reweave-bar-label', text: day.label.slice(3) });
    }

    const rows = panel.createDiv('reweave-stat-list');
    const addRow = (label: string, value: string) => {
      const row = rows.createDiv('reweave-stat-row');
      row.createSpan({ cls: 'reweave-muted', text: label });
      row.createSpan({ cls: 'reweave-stat-value', text: value });
    };
    const rate7 = stats.last7Days.independentRate === null
      ? '暂无记录'
      : `${Math.round(stats.last7Days.independentRate * 100)}% (${stats.last7Days.independentCount}/${stats.last7Days.effectiveReviews})`;
    addRow('7 天独立答出率', rate7);
    addRow('30 天活跃天数', `${stats.last30Days.activeDays} 天 · 共 ${stats.last30Days.effectiveReviews} 次`);
    addRow('词库覆盖', `${stats.coverage.activeNotes} 词 · 识义 ${stats.coverage.recognitionCount} / 语境 ${stats.coverage.clozeCount}`);
  }

  private renderFlaggedCard(inner: HTMLElement, items: FlaggedItemSummary[]) {
    const panel = inner.createDiv('reweave-panel');
    panel.createDiv({ cls: 'reweave-panel-title', text: `待处理标疑 (${items.length})` });
    const list = panel.createDiv('reweave-flag-list');
    for (const item of items) {
      const row = list.createDiv('reweave-flag-row');
      const info = row.createDiv('reweave-flag-info');
      info.createSpan({ cls: 'reweave-flag-word', text: item.headword });
      info.createSpan({ cls: 'reweave-badge', text: item.kind === 'cloze' ? '语境' : '识义' });
      if (item.reason) info.createSpan({ cls: 'reweave-muted', text: item.reason });

      const actions = row.createDiv('reweave-flag-actions');
      ghostButton(actions, '打开原笔记', () => {
        void this.plugin.openSourceNote(item.notePath).catch(() => new Notice('无法打开原笔记'));
      }, 'external-link');
      ghostButton(actions, '解除标疑', () => {
        void this.resolveFlagItem(item.itemId, item.eventId);
      }, 'flag-off');
    }
  }

  private renderFrontStage(inner: HTMLElement, front: ReviewCardPresentation['front'], hasAudio: boolean): HTMLElement | undefined {
    const card = inner.createDiv('reweave-card-surface');
    if (front.kind === 'recognition') {
      card.createEl('h2', { cls: 'reweave-headword', text: front.headword });
      if (!front.pronunciation && !hasAudio) return undefined;
      const meta = card.createDiv('reweave-front-meta');
      if (front.pronunciation) meta.createDiv({ cls: 'reweave-pronunciation', text: front.pronunciation });
      return hasAudio ? meta.createDiv('reweave-audio-slot') : undefined;
    }
    const list = card.createDiv('reweave-sentence-list');
    for (const sentence of front.sentences) {
      const line = list.createDiv('reweave-sentence');
      setIcon(line.createSpan('reweave-sentence-icon'), 'quote');
      const text = line.createSpan('reweave-sentence-text');
      sentence.split('____').forEach((part, index) => {
        if (index) text.createSpan({ cls: 'reweave-blank', text: '____' });
        text.appendText(part);
      });
    }
    return undefined;
  }

  private renderFrontFooter(footerInner: HTMLElement) {
    const { lastCommitted } = this.plugin.session;
    if (lastCommitted) {
      footerInner.createDiv({
        cls: 'reweave-saved-note',
        text: `已本地保存 · 下次 ${formatDueDate(lastCommitted.due)}`,
      });
    }
    const cta = footerInner.createEl('button', { cls: 'mod-cta reweave-primary-btn' });
    appendButtonIcon(cta, 'eye');
    cta.createSpan({ text: '显示答案' });
    cta.createEl('kbd', { text: 'Space' });
    clickOnce(cta, () => this.act('flip'));

    const sub = footerInner.createDiv('reweave-sub-actions');
    ghostButton(sub, '跳过 (S)', () => this.act('skip'), 'skip-forward');
    ghostButton(sub, '标疑 (F)', () => this.act('flagAmbiguous'), 'flag');
  }

  private async renderBackStage(inner: HTMLElement, card: ReviewCardPresentation) {
    const { back } = card;
    const surface = inner.createDiv('reweave-card-surface');

    const head = surface.createDiv('reweave-back-head');
    const titleGroup = head.createDiv('reweave-back-title-group');
    titleGroup.createEl('h2', { cls: 'reweave-headword is-back', text: back.headword });
    if (back.pronunciation) titleGroup.createSpan({ cls: 'reweave-pronunciation', text: back.pronunciation });
    const audioSlot = head.createDiv('reweave-audio-slot');

    if (back.revealedSentences) {
      const list = surface.createDiv('reweave-revealed-list');
      for (const { original, answer, offset, translations } of back.revealedSentences) {
        const block = list.createDiv('reweave-revealed-item');
        const line = block.createDiv('reweave-sentence');
        setIcon(line.createSpan('reweave-sentence-icon'), 'quote');
        const text = line.createSpan('reweave-sentence-text');
        if (offset >= 0) {
          text.appendText(original.slice(0, offset));
          text.createEl('mark', { text: answer });
          text.appendText(original.slice(offset + answer.length));
        } else {
          text.appendText(original);
        }
        for (const item of translations) block.createDiv({ cls: 'reweave-translation', text: item });
      }
      surface.createEl('hr', { cls: 'reweave-divider' });
    }

    const body = surface.createDiv('reweave-markdown markdown-rendered');
    await MarkdownRenderer.render(this.app, back.bodyMarkdown, body, back.notePath, this);
    return audioSlot;
  }

  private renderBackFooter(footerInner: HTMLElement, card: ReviewCardPresentation, fsrsCard: Parameters<typeof previewRatings>[0]) {
    const previews = previewRatings(fsrsCard, new Date());
    const grid = footerInner.createDiv('reweave-ratings');
    for (const { rating, label, cls } of RATING_SPECS) {
      const el = grid.createEl('button', { cls: `reweave-rate-btn ${cls}` });
      const top = el.createDiv('reweave-rate-top');
      top.createEl('kbd', { text: String(rating) });
      top.createSpan({ text: label });
      el.createDiv({ cls: 'reweave-rate-interval', text: formatInterval(previews[rating].intervalDays) });
      clickOnce(el, () => this.act('rate', rating));
    }

    const sub = footerInner.createDiv('reweave-sub-actions');
    ghostButton(sub, '跳过 (S)', () => this.act('skip'), 'skip-forward');
    ghostButton(sub, '标疑 (F)', () => this.act('flagAmbiguous'), 'flag');
    ghostButton(sub, '打开原笔记', () => {
      void this.plugin.openSourceNote(card.back.notePath).catch(() => new Notice('无法打开原笔记'));
    }, 'external-link');
  }

  private renderSaveStatus(container: HTMLElement) {
    const error = this.plugin.session.state === 'save-error';
    const status = container.createDiv({ cls: error ? 'reweave-save is-error' : 'reweave-save' });
    status.createSpan({ text: error ? '本地保存失败，未丢失本次作答' : '正在保存…' });
    if (error) ghostButton(status, '重试保存', () => this.act('retry'), 'rotate-cw');
    container.prepend(status);
  }

  private mountAudio(slot: HTMLElement, { attemptId, back }: ReviewCardPresentation, allowAutoplay: boolean) {
    if (!back.audioLinks.length) return;
    const fail = (text: string) => {
      this.releaseAudio();
      slot.empty();
      slot.createSpan({ cls: 'reweave-audio-missing', text: `${text}，可继续作答` });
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
      const playBtn = slot.createEl('button', { cls: 'clickable-icon reweave-audio-btn' });
      playBtn.setAttribute('aria-label', '播放发音 (R)');
      playBtn.setAttribute('title', '播放发音 (R)');
      appendButtonIcon(playBtn, 'volume-2');
      playBtn.createEl('kbd', { text: 'R' });
      clickOnce(playBtn, () => this.replay?.());
      this.replay = () => {
        audio.currentTime = 0;
        playBtn.setAttribute('aria-label', '重播发音 (R)');
        playBtn.setAttribute('title', '重播发音 (R)');
        void audio.play().catch(failed);
      };
      if (allowAutoplay && this.autoplayAttempt === attemptId && this.plugin.settings.autoplayAudio) {
        this.autoplayAttempt = undefined;
        this.replay();
      }
    } catch {
      fail('本地音频播放失败');
    }
  }
}
