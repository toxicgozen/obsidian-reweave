import { REVIEW_PROFILE, type ReviewRating, type ReweaveEvent } from './events';
import { replayEvents, type DEFAULT_LIMITS } from './scheduler';
import type { ExerciseId, ExerciseKind, ParsedVocabNote } from './types';

export function stripFrontmatterAndAudioEmbeds(markdown: string) {
  return markdown
    .replace(/^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)/, '')
    .replace(/!\[\[[^\]|\r\n]+\.(?:mp3|wav|m4a|ogg)[ \t]*(?:\|[^\]\r\n]*)?\]\]/gi, '');
}

export function formatInterval(days: number) {
  const minutes = days * 1440;
  if (minutes < 1) return '<1 分钟';
  if (minutes < 60) return Math.round(minutes) + ' 分钟';
  if (days < 1) return Math.round(days * 24) + ' 小时';
  if (days < 30) return Math.round(days) + ' 天';
  return Math.round(days / 30) + ' 个月';
}

export function formatDueDate(due: Date) {
  return due.toISOString().slice(0, 10);
}

type Front =
  | { kind: 'recognition'; headword: string; pronunciation?: string }
  | { kind: 'cloze'; sentences: [string, string]; prompt: string };

export interface ReviewCardPresentation {
  itemId: ExerciseId;
  attemptId: string;
  front: Front;
  back: {
    headword: string;
    pronunciation?: string;
    notePath: string;
    bodyMarkdown: string;
    audioLinks: string[];
    revealedSentences?: { original: string; answer: string; offset: number; translations: string[] }[];
  };
}

function frontText(text: string) {
  return text.replace(/(?:^|\s)#[^\s]+/gu, '')
    .replace(/\S+\.(?:mp3|wav|m4a|ogg|md)\b/gi, '')
    .replace(/(?:[A-Za-z]:)?\S*[\\/]\S+/g, '')
    .trim();
}

export function buildCardPresentation(input: {
  itemId: ExerciseId; kind: ExerciseKind; notePath: string; markdown: string;
  parsed: ParsedVocabNote; attemptId: string; showPronunciation: boolean;
}): ReviewCardPresentation {
  const { itemId, attemptId, parsed, kind, notePath, markdown } = input;
  const { headword, pronunciation, audioLinks, cloze } = parsed;
  const back: ReviewCardPresentation['back'] = {
    headword, pronunciation, notePath, audioLinks, bodyMarkdown: stripFrontmatterAndAudioEmbeds(markdown),
  };
  if (kind === 'recognition') {
    const front: Front = { kind, headword };
    const ipa = pronunciation?.match(/^\/[^/]+\//)?.[0] ?? pronunciation;
    if (input.showPronunciation && ipa && !/\.(mp3|wav|m4a|ogg|md)\b|[#\\]|\[\[|:\/\//i.test(ipa) &&
        (!ipa.includes('/') || /^\/[^/]+\/$/.test(ipa))) {
      front.pronunciation = ipa;
    }
    return { itemId, attemptId, front, back };
  }
  if (cloze.status !== 'ready') throw new Error('Cloze unavailable');
  const [a, b] = cloze.sentences;
  back.revealedSentences = cloze.sentences.map(({ original, answer, translations }) => {
    const target = '**' + answer + '**';
    return { original: original.replace(target, () => answer), answer, offset: original.indexOf(target), translations };
  });
  const sentences: [string, string] = [frontText(a.masked), frontText(b.masked)];
  return { itemId, attemptId, front: { kind, sentences, prompt: '同一目标词' }, back };
}

type Phase = 'empty' | 'front' | 'back' | 'submitting' | 'save-error' | 'done';
export type ScreenMode = 'home' | 'review';
type Commit = { itemId: ExerciseId; eventId: string; rating: ReviewRating; due: Date };
type Attempt = { itemId: ExerciseId; attemptId: string };

export interface RoundSummary {
  completed: number;
  independent: number;
  again: number;
  skipped: number;
  flagged: number;
}

function emptyRound(): RoundSummary {
  return { completed: 0, independent: 0, again: 0, skipped: 0, flagged: 0 };
}

export class ReviewSessionController {
  screen: ScreenMode = 'home';
  state: Phase = 'empty';
  current?: Attempt;
  lastCommitted?: Commit;
  roundTotal = 0;
  roundStats: RoundSummary = emptyRound();
  lastRoundSummary?: RoundSummary;
  schedule: ReturnType<typeof replayEvents> = replayEvents([], [], new Date());
  private pending?: ReweaveEvent;
  private skipped = new Set<ExerciseId>();
  private events: ReweaveEvent[] = [];
  private ids: ExerciseId[] = [];
  private limits: Partial<typeof DEFAULT_LIMITS> = {};
  private readonly sessionId: string;

  constructor(
    private newId: () => string,
    private append: (event: ReweaveEvent) => Promise<{ ok: boolean }>,
    private clock = () => new Date(),
  ) {
    this.sessionId = newId();
  }

  get allEvents(): readonly ReweaveEvent[] {
    return this.events;
  }

  start(events: ReweaveEvent[], ids: ExerciseId[], limits: Partial<typeof DEFAULT_LIMITS> = {}) {
    if (this.pending) return;
    this.events = [...events];
    this.ids = ids;
    this.limits = limits;
    this.skipped.clear();
    this.lastCommitted = undefined;
    this.roundStats = emptyRound();
    this.screen = 'home';
    this.rebuild();
    this.roundTotal = this.schedule.queue.length;
    if (!this.current) this.state = 'empty';
  }

  beginReview() {
    if (this.pending || !this.current) return;
    this.roundStats = emptyRound();
    this.roundTotal = this.schedule.queue.length;
    this.lastRoundSummary = undefined;
    this.screen = 'review';
  }

  returnHome() {
    if (this.pending) return;
    if (this.roundStats.completed > 0 || this.roundStats.skipped > 0 || this.roundStats.flagged > 0) {
      this.lastRoundSummary = { ...this.roundStats };
    }
    this.screen = 'home';
  }

  private rebuild(preferred?: ExerciseId) {
    this.schedule = replayEvents(this.events, this.ids, this.clock(), this.limits);
    this.schedule.queue = this.schedule.queue.filter(id => !this.skipped.has(id));
    if (preferred && this.schedule.queue.includes(preferred)) {
      this.schedule.queue = [preferred, ...this.schedule.queue.filter(id => id !== preferred)];
    }
    this.advance();
  }

  private advance() {
    const itemId = this.schedule.queue[0];
    this.current = itemId ? { itemId, attemptId: this.newId() } : undefined;
    if (itemId) {
      this.state = 'front';
      return;
    }
    this.state = 'done';
    if (this.screen === 'review') {
      this.lastRoundSummary = { ...this.roundStats };
      this.screen = 'home';
    }
  }

  flip() {
    if (this.state === 'front') this.state = 'back';
  }

  skip() {
    if (!this.current || (this.state !== 'front' && this.state !== 'back')) return;
    this.roundStats.skipped++;
    this.skipped.add(this.current.itemId);
    this.schedule.queue.shift();
    this.advance();
  }

  private identity(itemId: ExerciseId) {
    return { itemId, sessionId: this.sessionId, eventId: this.newId(), ts: this.clock().toISOString() };
  }

  async rate(rating: ReviewRating) {
    if (this.state !== 'back' || !this.current) return;
    const { itemId, attemptId } = this.current;
    const prevEventId = this.schedule.items.get(itemId)!.lastEventId;
    await this.submit({ ...this.identity(itemId), ...REVIEW_PROFILE, type: 'review', attemptId, prevEventId, rating });
  }

  async flagAmbiguous(reason?: string) {
    if (!this.current || (this.state !== 'front' && this.state !== 'back')) return;
    await this.submit({ ...this.identity(this.current.itemId), type: 'flag_ambiguous', reason });
  }

  async resolveFlag(itemId: ExerciseId, targetEventId: string) {
    if (this.pending) return;
    await this.submit({ ...this.identity(itemId), type: 'resolve_flag', targetEventId });
  }

  async undo() {
    if (this.pending || !this.lastCommitted) return;
    const { itemId, eventId } = this.lastCommitted;
    await this.submit({ ...this.identity(itemId), type: 'undo', targetEventId: eventId });
  }

  async retry() {
    if (this.state === 'save-error' && this.pending) await this.submit(this.pending);
  }

  private async submit(event: ReweaveEvent) {
    this.pending = event;
    this.state = 'submitting';
    try {
      if (!(await this.append(event)).ok) {
        this.state = 'save-error';
        return;
      }
    } catch {
      this.state = 'save-error';
      return;
    }
    this.pending = undefined;
    this.events.push(event);
    if (event.type === 'undo') {
      if (this.lastCommitted) {
        this.roundStats.completed = Math.max(0, this.roundStats.completed - 1);
        if (this.lastCommitted.rating === 1) this.roundStats.again = Math.max(0, this.roundStats.again - 1);
        else this.roundStats.independent = Math.max(0, this.roundStats.independent - 1);
      }
      this.lastCommitted = undefined;
      this.skipped.delete(event.itemId);
      this.screen = 'review';
      this.rebuild(event.itemId);
      return;
    }
    if (event.type === 'flag_ambiguous') {
      this.roundStats.flagged++;
    } else if (event.type === 'review') {
      this.roundStats.completed++;
      if (event.rating === 1) this.roundStats.again++;
      else this.roundStats.independent++;
    }
    this.rebuild();
    if (event.type === 'resolve_flag') {
      if (!this.current) this.state = 'empty';
      return;
    }
    if (event.type === 'review') {
      const { itemId, eventId, rating } = event;
      this.lastCommitted = { itemId, eventId, rating, due: this.schedule.items.get(itemId)!.card.due };
    }
  }
}
