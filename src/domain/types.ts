export type ExerciseKind = 'recognition' | 'cloze';
export type ExerciseId = `${string}:${ExerciseKind}`;

export interface ScopeConfig {
  tags: string[];
  folders: string[];
  excludeFolders: string[];
}

export interface PluginSettings {
  dailyNewLimit: number;
  dailyReviewLimit: number;
  scope: ScopeConfig;
  autoplayAudio: boolean;
  showPronunciation: boolean;
}

export interface ClozeSentence {
  original: string;
  masked: string;
  answer: string;
  translations: string[];
}

export type ClozeDiagnostic =
  | { status: 'ready'; sentences: [ClozeSentence, ClozeSentence] }
  | { status: 'none'; reason: 'no-candidates' | 'insufficient-sentences' }
  | { status: 'paused'; reason:
      | 'multiple-targets-in-sentence'
      | 'unmasked-residual-target'
      | 'duplicate-sentences'
      | 'conflicting-bold'
      | 'different-sections'
      | 'missing-context' };

export interface ParsedVocabNote {
  headword: string;
  aliases: string[];
  forms: string[];
  pronunciation?: string;
  audioLinks: string[];
  recognitionReady: boolean;
  cloze: ClozeDiagnostic;
}

export interface ScannedNote {
  path: string;
  basename: string;
  contentHash: string;
  kinds: ExerciseKind[];
}

export interface RegistryEntry extends ScannedNote {
  noteId: string;
  status: 'active' | 'inactive';
  pathReleased?: true;
}

export interface RegistryState {
  entries: RegistryEntry[];
}

export interface AmbiguousMatch {
  note: ScannedNote;
  candidateIds: string[];
}

export interface ReconcileResult {
  state: RegistryState;
  ambiguities: AmbiguousMatch[];
}
