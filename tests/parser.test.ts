import { expect, it } from 'vitest';
import { parseVocabNote } from '../src/domain/parser';
import { DEFAULT_SCOPE, matchesScope } from '../src/domain/scope';
import { contentHash } from '../src/domain/hash';

it('matches emoji and nested tags across independent vault layouts', () => {
  const note = { path: 'Words/en/speak.md', tags: ['#🧠srs/flashcard/en'] };
  expect(matchesScope(note, DEFAULT_SCOPE)).toBe(true);
  expect(matchesScope({ ...note, tags: ['🧠srs/flashcards'] }, DEFAULT_SCOPE)).toBe(false);
  const scope = { tags: ['#srs', 'dict'], folders: ['Words/', 'Cards'], excludeFolders: ['Cards/old'] };
  const match = (path: string, tag = 'srs/flashcard') => matchesScope({ path, tags: [tag] }, scope);
  expect(match('Cards/ja/丁寧.md')).toBe(true);
  expect(match(note.path, '#Dict')).toBe(true);
  expect(match('Cards/old/a.md')).toBe(false);
  expect(match('Cards/older/a.md')).toBe(true);
  expect(match('Cards2/a.md')).toBe(false);
  expect(match(note.path, 'srs2')).toBe(false);
  expect(matchesScope(note, { ...scope, tags: [] })).toBe(true);
});

it('hashes UTF-8 content deterministically with FNV-1a 64', () => {
  expect(contentHash('hello')).toBe('a430d84680aabd0b');
  expect(contentHash('丁寧')).not.toBe(contentHash('丁宁'));
});

const first = '- May I **speak** to the night manager?';
const second = '* Both nurses **speak** fluent Welsh.';
const parse = (body: string) => parseVocabNote({
  basename: 'speak', markdown: '动词：说话\n' + body, frontmatter: { forms: ['spoke'] },
});

it('binds only direct translations and keeps answer data off both fronts', () => {
  const input = Object.freeze({
    basename: 'Speak',
    frontmatter: { aliases: ['talk'], forms: ['spoke'] },
    markdown: [
      '---', '- **Speak** hidden', '---', '`/spiːk/`', '动词：说话',
      '![[en/Speak.mp3|audio]] ![[a.wav]] ![[b.m4a]] ![[c.ogg]] ![[d.png]]',
      '### 例句', first, '  - 译文：可以和经理聊聊吗？', '    - 忽略 **speak**', '  * 另一译文',
      '* Both nurses **SPOKE** fluent Welsh. ![[Speak.png]]', '\t- 她们说威尔士语。',
      'CQ | **Speak** |', '^learnkit-123',
    ].join('\r\n'),
  });
  const before = JSON.stringify(input);
  const parsed = parseVocabNote(input);
  expect(JSON.stringify(input)).toBe(before);
  expect(parsed).toMatchObject({
    headword: 'Speak', aliases: ['talk'], forms: ['spoke'], pronunciation: '/spiːk/',
    audioLinks: ['en/Speak.mp3', 'a.wav', 'b.m4a', 'c.ogg'], recognitionReady: true,
    cloze: { status: 'ready', sentences: [
      { masked: 'May I ____ to the night manager?', translations: ['可以和经理聊聊吗？', '另一译文'], answer: 'speak' },
      { masked: 'Both nurses ____ fluent Welsh.', translations: ['她们说威尔士语。'], answer: 'SPOKE' },
    ] },
  });
});

it('supports minimal and Japanese recognition without cloze syntax', () => {
  expect(parseVocabNote({ basename: 'quirk', markdown: '怪癖\nCQ | **quirk** |\n^learnkit-123' }))
    .toMatchObject({ recognitionReady: true, cloze: { status: 'none', reason: 'no-candidates' } });
  expect(parseVocabNote({ basename: '丁寧', markdown: '`ていねい`\n礼貌\n- **丁寧**な人\n- **丁寧**です' }))
    .toMatchObject({ pronunciation: 'ていねい', recognitionReady: true, cloze: { status: 'none' } });
  expect(parseVocabNote({ basename: 'quirk', markdown: '# quirk\n`/kwɜːk/`\n![[a.wav]]\n#flashcard' })
    .recognitionReady).toBe(false);
  expect(parseVocabNote({ basename: 'discrepancy', markdown: '`/dɪˈskrep.ən.si/` (UK/US)\n差异' }).pronunciation)
    .toBe('/dɪˈskrep.ən.si/ (UK/US)');
  expect(parseVocabNote({ basename: 'bolster', markdown: '`/ˈbəʊl.stər/` (UK) · `/ˈboʊl.stɚ/` (US)\n加强' }).pronunciation)
    .toBe('/ˈbəʊl.stər/ (UK) · /ˈboʊl.stɚ/ (US)');
});

it.each([
  ['- A speaker can speak.\n- **speaker**\n- He **spoken**.', 'none', 'no-candidates'],
  [first, 'none', 'insufficient-sentences'],
  [first + ' **speak**\n' + second, 'paused', 'multiple-targets-in-sentence'],
  [first + '\n' + second + '\n- **speak** and **speaks**', 'paused', 'multiple-targets-in-sentence'],
  [first + ' (Spoke)\n' + second, 'paused', 'unmasked-residual-target'],
  [first + ' SPEAK!\n' + second, 'paused', 'unmasked-residual-target'],
  [first + '\n' + first.toUpperCase().replace('MAY', ' MAY '), 'paused', 'duplicate-sentences'],
  [first + '\n### other sense\n' + second, 'paused', 'different-sections'],
  [first + ' **other**\n' + second, 'paused', 'conflicting-bold'],
  [first + '\n- **speak**er', 'paused', 'conflicting-bold'],
  [first + '\n- **speak**', 'paused', 'missing-context'],
])('diagnoses %s without disabling recognition', (body, status, reason) => {
  expect(parse(body)).toMatchObject({ recognitionReady: true, cloze: { status, reason } });
});

it('ignores fenced and inline code, comments, embeds and link destinations', () => {
  const parsed = parse([
    '````md', first, '```', '![[hidden.wav]]', '````', '~~~', first, '~~~',
    '%%', first, '![[hidden.mp3]]', '%%', '- `**speak**`', '- ![**speak**](x.png)',
    '- [sample](https://example.org/**speak**)', '- [[**speak**|sample]]',
    '- A speaker **speaks** [well](https://speak.org) %% speak %% ![[speak.mp3]]',
    '- Try **speaking** `speak` today.', second,
  ].join('\n'));
  expect(parsed.audioLinks).toEqual(['speak.mp3']);
  expect(parsed.cloze).toMatchObject({ status: 'ready', sentences: [
    { masked: 'A speaker ____ well' }, { masked: 'Try ____  today.' },
  ] });
});

it.each(['C++', 'look up', 'a.b'])('masks %s as one literal range and detects residuals', basename => {
  const markdown = `术语\n- Try **${basename}** today.\n- Use **${basename}** here.`;
  expect(parseVocabNote({ basename, markdown }).cloze).toMatchObject({
    status: 'ready', sentences: [{ masked: 'Try ____ today.' }, { masked: 'Use ____ here.' }],
  });
  expect(parseVocabNote({ basename, markdown: markdown + ' (' + basename + ')' }).cloze)
    .toEqual({ status: 'paused', reason: 'unmasked-residual-target' });
});
