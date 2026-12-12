import type { ClozeDiagnostic, ClozeSentence, ExerciseKind, ParsedVocabNote } from './types';

interface NoteInput {
  basename: string;
  markdown: string;
  frontmatter?: Record<string, unknown>;
}

function strings(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean);
}

function visibleBody(markdown: string) {
  const audioLinks: string[] = [];
  const lines: string[] = [];
  let pronunciation: string | undefined;
  let fence: string | undefined;
  let comment = false;
  const body = markdown.replace(/^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)/, '');

  for (let line of body.split(/\r?\n/)) {
    if (fence) {
      const close = line.trim();
      if (close.startsWith(fence) && /^`+$|^~+$/.test(close)) fence = undefined;
      continue;
    }
    if (!comment) {
      fence = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
      if (fence) continue;
      pronunciation ??=
        line.match(/^\s*`([^`]+)`\s*$/)?.[1]?.trim() ??
        (line.match(/^\s*`\/[^`]+\/`/) ? line.replace(/`/g, '').trim() : undefined);
    }
    line = line.replace(/%%|(`+).*?\1|(?:(?!%%|`).)+|`/g, token => {
      if (token === '%%') comment = !comment;
      return comment || token === '%%' || token.startsWith('`') ? '' : token;
    });
    line = line
      .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, target: string) => {
        if (/\.(mp3|wav|m4a|ogg)$/i.test(target.trim())) audioLinks.push(target.trim());
        return '';
      })
      .replace(/\[\[([^\]]+)\]\]/g, (_, link: string) => {
        const [target, label] = link.split('|');
        return label ?? target?.split('/').pop() ?? '';
      })
      .replace(/(!?)\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, (_, embed, label) => embed ? '' : label)
      .replace(/<?https?:\/\/[^\s>]+>?/gi, '')
      .trimEnd();
    if (line.trim()) lines.push(line);
  }
  return { lines, pronunciation, audioLinks };
}

function targetForms(headword: string, forms: string[]) {
  const base = headword.toLowerCase();
  const known = new Set([base, ...forms.map(form => form.toLowerCase())]);
  if (/^[a-z]+$/.test(base)) {
    for (const suffix of ['s', 'es', 'ed', 'ing']) known.add(base + suffix);
    if (base.endsWith('e')) {
      known.add(base + 'd');
      known.add(base.slice(0, -1) + 'ing');
    }
  }
  return known;
}

interface Candidate {
  original: string;
  translations: string[];
  section: number;
  indent: number;
  childIndent?: number;
}

function diagnose(candidates: Candidate[], known: Set<string>): ClozeDiagnostic {
  const [first, second] = candidates;
  if (!first) return { status: 'none', reason: 'no-candidates' };
  const seen = new Set<string>();
  const sentences: ClozeSentence[] = [];
  const residuals = [...known].map(form => {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    return new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?![\\p{L}\\p{N}])', 'u');
  });
  for (const sentence of candidates) {
    const targets: string[] = [];
    let conflict = false;
    const masked = sentence.original.replace(/\*\*([^*]+)\*\*/g, (bold, word: string, offset: number) => {
      const before = sentence.original.slice(0, offset);
      const after = sentence.original.slice(offset + bold.length);
      if (!known.has(word.toLowerCase()) || /[\p{L}\p{N}]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after)) {
        conflict = true;
        return bold;
      }
      targets.push(word);
      return '____';
    });
    if (targets.length > 1) return { status: 'paused', reason: 'multiple-targets-in-sentence' };
    if (conflict || !targets[0]) return { status: 'paused', reason: 'conflicting-bold' };
    if (!/[\p{L}\p{N}]/u.test(masked)) return { status: 'paused', reason: 'missing-context' };
    const lower = masked.toLowerCase();
    const visible = lower.replace(/[*_~]/g, '');
    if (residuals.some(pattern => pattern.test(visible) || pattern.test(lower))) {
      return { status: 'paused', reason: 'unmasked-residual-target' };
    }
    const key = lower.replace(/\s/g, '');
    if (seen.has(key)) return { status: 'paused', reason: 'duplicate-sentences' };
    seen.add(key);
    sentences.push({ original: sentence.original, masked, answer: targets[0], translations: sentence.translations });
  }
  const [a, b] = sentences;
  if (!second || !a || !b) return { status: 'none', reason: 'insufficient-sentences' };
  if (first.section !== second.section) return { status: 'paused', reason: 'different-sections' };
  return { status: 'ready', sentences: [a, b] };
}

export function parseVocabNote({ basename, markdown, frontmatter }: NoteInput): ParsedVocabNote {
  const aliases = strings(frontmatter?.aliases);
  const forms = strings(frontmatter?.forms);
  const known = targetForms(basename, forms);
  const { lines, pronunciation, audioLinks } = visibleBody(markdown);
  const english = /[a-z]/i.test(basename) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(basename);
  const candidates: Candidate[] = [];
  let parent: Candidate | undefined;
  let section = 0;
  let definition = false;
  for (const line of lines) {
    if (/^\s*#{1,6}\s/.test(line)) {
      section++;
      parent = undefined;
      continue;
    }
    const item = line.match(/^(\s*)[-*]\s+(.+)$/);
    const indent = (item?.[1] ?? '').replace(/\t/g, '    ').length;
    const text = item?.[2] ?? line.trim();
    if (parent && indent > parent.indent) {
      parent.childIndent ??= indent;
      if (indent === parent.childIndent) parent.translations.push(text.replace(/^译文\s*[:：]\s*/, ''));
      continue;
    }
    parent = undefined;
    if (item && english &&
        [...text.matchAll(/\*\*([^*]+)\*\*/g)].some(m => known.has(m[1]?.toLowerCase() ?? ''))) {
      parent = { indent, section, original: text, translations: [] };
      candidates.push(parent);
    } else if (/[\p{L}\p{N}]/u.test(text.replace(/(?:^|\s)#[^\s]+/g, ''))) {
      definition = true;
    }
  }
  return {
    headword: basename, aliases, forms, pronunciation, audioLinks,
    recognitionReady: !!basename.trim() && definition,
    cloze: diagnose(candidates, known),
  };
}

export function exerciseKinds(note: ParsedVocabNote): ExerciseKind[] {
  const kinds: ExerciseKind[] = [];
  if (note.recognitionReady) kinds.push('recognition');
  if (note.cloze.status === 'ready') kinds.push('cloze');
  return kinds;
}
