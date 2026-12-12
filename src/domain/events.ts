import type { ExerciseId } from './types';

export type ReviewRating = 1 | 2 | 3 | 4;

export const REVIEW_PROFILE = {
  algorithm: 'fsrs',
  fsrsVersion: 'ts-fsrs@5',
  paramsRef: 'fsrs-5-default-nofuzz',
} as const;

interface EventBase {
  eventId: string;
  sessionId: string;
  itemId: ExerciseId;
  ts: string;
}

export interface ReviewEvent extends EventBase {
  type: 'review';
  attemptId: string;
  prevEventId: string | null;
  rating: ReviewRating;
  algorithm: 'fsrs';
  fsrsVersion: string;
  paramsRef: string;
}

export interface UndoEvent extends EventBase {
  type: 'undo';
  targetEventId: string;
}

export interface FlagAmbiguousEvent extends EventBase {
  type: 'flag_ambiguous';
  reason?: string;
  alternative?: string;
}

export interface ResolveFlagEvent extends EventBase {
  type: 'resolve_flag';
  targetEventId: string;
}

export type ReweaveEvent = ReviewEvent | UndoEvent | FlagAmbiguousEvent | ResolveFlagEvent;

function id(value: unknown): value is string {
  return typeof value === 'string' && !!value && !/\s/.test(value);
}

function timestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

function validate(value: unknown): asserts value is ReweaveEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected event object');
  const e = value as Record<string, unknown>;
  const keys = ['type', 'eventId', 'sessionId', 'itemId', 'ts'];
  if (!id(e.eventId) || !id(e.sessionId) || !/^[a-zA-Z0-9_-]+$/.test(e.sessionId) ||
      !id(e.itemId) || !/^[^:]+:(recognition|cloze)$/.test(e.itemId) || !timestamp(e.ts)) {
    throw new Error('Invalid event identity or UTC timestamp');
  }
  switch (e.type) {
    case 'review':
      keys.push('attemptId', 'prevEventId', 'rating', 'algorithm', 'fsrsVersion', 'paramsRef');
      if (!id(e.attemptId) || (e.prevEventId !== null && !id(e.prevEventId)) ||
          typeof e.rating !== 'number' || ![1, 2, 3, 4].includes(e.rating) ||
          e.algorithm !== 'fsrs' || !id(e.fsrsVersion) || !id(e.paramsRef)) throw new Error('Invalid review');
      break;
    case 'undo':
    case 'resolve_flag':
      keys.push('targetEventId');
      if (!id(e.targetEventId)) throw new Error('Invalid target');
      break;
    case 'flag_ambiguous':
      keys.push('reason', 'alternative');
      if ((e.reason !== undefined && typeof e.reason !== 'string') ||
          (e.alternative !== undefined && typeof e.alternative !== 'string')) throw new Error('Invalid flag');
      break;
    default:
      throw new Error('Unknown event type');
  }
  if (Object.keys(e).some(key => !keys.includes(key))) throw new Error('Unexpected event field');
}

export function parseEventLine(rawLine: string): ReweaveEvent {
  const value: unknown = JSON.parse(rawLine);
  validate(value);
  return value;
}

export function serializeEventLine(event: ReweaveEvent): string {
  validate(event);
  return JSON.stringify(event, Object.keys(event).sort());
}
