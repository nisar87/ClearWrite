// The on-device checking engine, running in its own thread. Every sentence goes through two steps:
//   1. spelling (Harper + word statistics) and grammar rules: a few milliseconds;
//   2. the grammar models, in another thread, which read the sentence with step 1's corrections.
// Step 1 is reported at once ('partial'), the complete result when the models have answered.
// Both steps are remembered per sentence, so editing one sentence rechecks only that sentence.
import { commonCorrection } from './common-misspellings.js';
import { parentPort } from 'node:worker_threads';
import { selectSpellingCandidate, spellingDistance } from './spelling-selection.js';
import { loadContextSpeller, protectedSpans } from './context-spelling.js';
import { dialectVerdict } from './model-filter.js';
import { composeText } from './finding-edits.js';
import { applyEdits, byPosition, composeEdits } from './edit-compose.js';
import { grammarFinding, harperMessage } from './finding-messages.js';
import { UNCOUNTABLE, ruleFindings } from './grammar-rules.js';
import { isKnownTerm, isLikelyName, isSpellingVariant } from './vocabulary.js';
import { loadWordForms } from './word-forms.js';
import { isModelSentence, sentenceEdits, splitSentences, warmGrammarModel } from './grammar-model.js';

const [{ LocalLinter, Dialect }, { binaryInlined }] = await Promise.all([
  import('harper.js'),
  import('harper.js/binaryInlined'),
]);

// Starts as American English; ClearWrite sends the user's dialect and personal dictionary
// in a 'configure' message before the first check.
const linter = new LocalLinter({ binary: binaryInlined, dialect: Dialect.American });
const DIALECTS = { american: Dialect.American, british: Dialect.British, australian: Dialect.Australian, canadian: Dialect.Canadian, indian: Dialect.Indian };
let dialect = 'american';
await linter.setup();
// Rules turned off in ClearWrite: style preferences that change correct text, measured as false
// alarms on the clean-prose benchmark (OxfordComma added a comma to "pricing, onboarding and support").
const DISABLED_RULES = { OxfordComma: false };

// Benchmark-only switch (never set by the app): enable every Harper rule, or a comma-separated
// list of extra rules, to measure which disabled rules help without false alarms.
const ruleOverride = process.env.CLEARWRITE_HARPER_RULES || '';
async function applyRuleOverrides() {
  const config = await linter.getLintConfig();
  if (!ruleOverride) { await linter.setLintConfig({ ...config, ...DISABLED_RULES }); return; }
  const names = ruleOverride === 'all' ? Object.keys(config) : ruleOverride.split(',').map((name) => name.trim()).filter(Boolean);
  await linter.setLintConfig({ ...config, ...Object.fromEntries(names.map((name) => [name, true])) });
}
await applyRuleOverrides();
const forms = await loadWordForms();
const useContext = process.env.CLEARWRITE_OFFLINE_CONTEXT !== '0';
const useModel = process.env.CLEARWRITE_OFFLINE_MODEL !== '0';
let contextSpeller;
let contextUnavailable = false;
if (useContext) {
  try { contextSpeller = await loadContextSpeller(); } catch { contextUnavailable = true; }
}
parentPort.postMessage({ type: 'ready' });
// Starts loading in its own thread; nothing here waits for it.
if (useModel) void warmGrammarModel().then(({ available }) => { modelAvailable = available; });

const englishClues = new Set('a about all am an and any are as at be because been but by can cannot could did do does done for from good great had has have he hello her here him his how i if in into is it just know let me more my need new no not now of on one or our out please she should so some thanks that the their them then there these they this those time to today tomorrow up us very was we were what when where which who why will with work would yes yesterday you your im ive youre youve dont doesnt didnt isnt wasnt cant wont thats whats its theyre lets'.split(' '));
// Misspelled in English, but ordinary words elsewhere.
const SPANISH_OR_FRENCH = new Set(['responsable', 'profesional', 'posible', 'excede', 'persistant', 'apparant']);
const ENGLISH_ONLY = 'This local checker currently supports English text.';
const SENTENCE_CACHE = 800;
const sentenceCache = new Map();
const spellingCache = new Map();

const points = (text) => [...text].length;
// Code-point ranges from protectedSpans, as UTF-16 ranges.
function utf16Ranges(text, ranges) {
  if (!ranges.length || points(text) === text.length) return ranges;
  const offsets = [0];
  for (const character of text) offsets.push(offsets.at(-1) + character.length);
  return ranges.map(({ start, end }) => ({ start: offsets[start], end: offsets[end] }));
}

async function isMisspelled(word) {
  if (!spellingCache.has(word)) {
    const lints = await linter.lint(word, { language: 'plaintext' });
    const lint = lints.find((item) => item.lint_kind() === 'Spelling');
    if (spellingCache.size > 5000) spellingCache.clear();
    spellingCache.set(word, lint ? { suggestions: lint.suggestions().map((item) => item.get_replacement_text()) } : null);
  }
  return spellingCache.get(word);
}

// "wont" -> "won't": a negative contraction missing its apostrophe, when Harper accepts the
// result as correctly spelled. Only n't endings: others ("were" -> "we're") are usually right as typed.
async function apostropheVariant(word) {
  if (!/nt$/i.test(word)) return '';
  const variant = `${word.slice(0, -1)}'${word.slice(-1)}`;
  return await isMisspelled(variant) ? '' : variant;
}

// "popups", "gazebos": the ordinary plural of a word the dictionary does have. Words that have no
// plural ("informations") or an irregular one ("childs") stay flagged.
async function isRegularPlural(word) {
  if (!/^[a-z]{3,}[^s'’]s$/.test(word)) return false;
  const stem = word.slice(0, -1);
  if (/(?:[^aeiou]y|x|z|ch|sh|fe?|man)$/.test(stem) || UNCOUNTABLE.has(stem) || NO_PLURAL.has(stem) || forms.hasIrregularPlural(stem)) return false;
  return isKnownTerm(stem) || !(await isMisspelled(stem));
}

function skipped(reason) {
  return { supported: false, correctedText: '', findings: [], reason };
}

const WORD_CHARACTER = /[\p{L}\p{N}'’]/u;
// The smallest whole-word edit that turns `before` into `after`.
function wholeWordEdit(before, after) {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let end = before.length;
  let tail = after.length;
  while (end > start && tail > start && before[end - 1] === after[tail - 1]) { end -= 1; tail -= 1; }
  const spacing = /^\s*$/.test(before.slice(start, end)) && /^\s*$/.test(after.slice(start, tail));
  if (!spacing) {
    while (start > 0 && WORD_CHARACTER.test(before[start - 1]) && (WORD_CHARACTER.test(before[start] ?? '') || WORD_CHARACTER.test(after[start] ?? ''))) start -= 1;
    while (end < before.length && WORD_CHARACTER.test(before[end]) && (WORD_CHARACTER.test(before[end - 1] ?? '') || WORD_CHARACTER.test(after[tail - 1] ?? ''))) { end += 1; tail += 1; }
  }
  return { start, end, text: after.slice(start, tail) };
}

const NO_PLURAL = new Set('machinery jewelry jewellery scenery weather money music staff slang traffic progress research cash rice bread butter trash garbage poetry clothing transportation accommodation vocabulary stationery hardware shopping housework electricity happiness health fun sheep fish deer aircraft offspring'.split(' '));
// Harper kinds that express taste rather than a mistake.
const TASTE = new Set(['Style', 'Enhancement', 'Readability', 'Redundancy']);
// Harper guesses grammar from a few neighbouring words; the grammar models read the whole
// sentence, so apart from "a"/"an" its grammar is used only when the models are missing.
const TRUSTED = new Set(['Spelling', 'Typo', 'BoundaryError']);
let modelAvailable = false;
const SPLIT_PAIRS = new Set(['eachother', 'everytime', 'thankyou', 'goodmorning', 'aslong', 'ofcourse', 'noone', 'incase', 'nevermind']);
const overlaps = (a, b) => a.start < b.end && a.end > b.start;

async function harperFindings(sentence, ranges) {
  const found = [];
  for (const lint of await linter.lint(sentence, { language: 'plaintext' })) {
    const { start, end } = lint.span();
    const span = { start, end };
    if (ranges.some((range) => overlaps(range, span))) continue;
    const original = sentence.slice(start, end);
    const kind = lint.lint_kind();
    const isWord = /^[A-Za-z]{3,24}$/.test(original);
    const suggestions = lint.suggestions();
    let candidates = suggestions.map((suggestion) => suggestion.get_replacement_text());
    const spelling = kind === 'Spelling' || (kind === 'Typo' && isWord);
    // Two words written as one ("alot"), but not an ordinary compound the dictionary lacks ("bartending").
    const split = isWord && candidates.length === 1 && candidates[0].replace(' ', '').toLowerCase() === original.toLowerCase();
    if (split && kind === 'Spelling' && candidates[0].split(' ').every((part) => part.length > 2) && !SPLIT_PAIRS.has(original.toLowerCase())) continue;
    if ((original.match(/\p{L}[\p{L}\p{N}'’-]*/gu) || []).some(isKnownTerm)) continue;
    if (spelling && candidates.some((candidate) => original.includes('-') && candidate.toLowerCase() === original.replace(/-/g, '').toLowerCase())) continue;
    // "déjà vu": the dictionary has plain letters only.
    if (spelling && /[^\x00-\x7F’]/.test(original)) continue;
    // "c. 1818", "un-detectable", "A&M"
    if (/^[\p{L}.]{1,4}$/u.test(original) && (/[-&]$/.test(sentence.slice(0, start)) || /^[-&]/.test(sentence.slice(end)) || (/^\p{L}{1,2}\.$/u.test(original)))) continue;
    // "Node.js", "notes.txt"
    if (/[\p{L}\d]\.$/u.test(sentence.slice(0, start)) && /^\p{Ll}/u.test(original)) continue;
    if (kind === 'Spelling' && await isRegularPlural(original)) continue;
    if (kind === 'Repetition' && /^(?:that that|had had)$/i.test(original)) continue;
    // Sentence capitals are handled by the rules, which know where a sentence really starts.
    if (kind === 'Capitalization' && start === 0) continue;
    // A real word that is also a contraction without its apostrophe ("wont" -> "won't") is
    // ambiguous: offer the contraction first and let the writer choose.
    const contraction = kind !== 'Spelling' && isWord ? await apostropheVariant(original) : '';
    if (TASTE.has(kind) && !contraction) continue;
    if (!TRUSTED.has(kind) && modelAvailable && !contraction && !spelling && !(/^an?$/i.test(original) && /^an?$/i.test(candidates[0] || ''))) continue;
    if (contraction && /(?:^|\s)(?:his|her|its|their|my|our|the|of|and|a)\s+$/i.test(sentence.slice(0, start))) continue;
    if (contraction && /^\s+to\b/i.test(sentence.slice(end))) continue;
    if (kind === 'Formatting' && /^\.{3}$/.test(original)) continue;
    let selected = contraction ? -1 : suggestions.length === 1 ? 0 : kind === 'Spelling'
      ? selectSpellingCandidate({ text: sentence, start: points(sentence.slice(0, start)), end: points(sentence.slice(0, end)), candidates }) : -1;
    if (spelling && contextSpeller) {
      const ranked = contextSpeller.rank({ text: sentence, start: points(sentence.slice(0, start)), end: points(sentence.slice(0, end)), candidates });
      ({ candidates, selected } = ranked);
      // The frequency list is dialect-neutral. Harper remains the authority on
      // whether a selected expansion is valid in the user's configured dialect.
      if (selected >= 0 && await isMisspelled(candidates[selected])) selected = -1;
      // A word from another variety of English ("recognise") is never offered as its own correction.
      const chosen = candidates[selected];
      candidates = candidates.filter((candidate) => candidate !== original);
      if (kind === 'Spelling' && !SPLIT_PAIRS.has(original.toLowerCase())) {
        candidates = candidates.filter((candidate) => !candidate.includes(' ') || candidate.replace(/ /g, '').toLowerCase() !== original.toLowerCase() || candidate.split(' ').some((part) => part.length < 3));
        if (!candidates.length) continue;
      }
      selected = chosen === undefined ? -1 : candidates.indexOf(chosen);
      if (kind === 'Spelling' && /^\p{Lu}/u.test(original)) {
        // Being close to another name ("Adriano", "Adrian") does not make a name a misspelling.
        const near = [];
        for (const candidate of candidates.slice(0, 8)) if (!(await isMisspelled(candidate.toLowerCase()))) near.push(candidate);
        if (isLikelyName(original, near, (word) => contextSpeller.commonness(word))) continue;
      }
    }
    const order = (selected >= 0 ? [selected, ...candidates.keys()].filter((index, at, all) => all.indexOf(index) === at) : [...candidates.keys()]).slice(0, 3);
    const options = [];
    for (const index of order) {
      options.push(spelling ? { start, end, text: candidates[index] } : wholeWordEdit(sentence, await linter.applySuggestion(sentence, lint, suggestions[index])));
    }
    const labels = order.map((index) => candidates[index]);
    if (contraction && !labels.includes(contraction)) {
      options.unshift({ start, end, text: contraction });
      labels.unshift(contraction);
    }
    const choice = selected >= 0 ? 0 : -1;
    // Without one clear correction, only spelling is worth interrupting for.
    if (choice < 0 && !spelling && !contraction) continue;
    const usage = (word) => contextSpeller?.commonness(word) ?? 0;
    // Clear enough for "Fix all": nearer than every other suggestion, or as near as them and far
    // more common ("teh" is "the", hardly "eth"). "definat" is nearest to
    // "defiant", but "definite" has the same consonants and is far more common: the writer decides.
    const slip = (word) => spellingDistance(original.toLowerCase(), word.toLowerCase());
    // Only the capital or the variety of English differs ("gothic", "organise"), two words are
    // joined ("post war"), or it is somebody who does something ("pleaser").
    // A rare suggestion, or a word between two names ("Galleria degli Uffizi"), proves little.
    const betweenNames = /\p{Lu}[\p{L}'’]*\s+$/u.test(sentence.slice(0, start)) && /^\s+\p{Lu}/u.test(sentence.slice(end));
    const arguable = spelling && labels.length > 0 && ((contextSpeller && !contraction && !/['’\s]/.test(labels[0]) && usage(labels[0].toLowerCase()) < 2_000_000) || betweenNames || slip(labels[0]) > 1.3 || sentence[end] === '-' || sentence[start - 1] === '-' || (labels[0][0].toLowerCase() !== original[0].toLowerCase() && labels[0][1]?.toLowerCase() !== original[0].toLowerCase()) || /\s/.test(original) || isSpellingVariant(original, labels[0]) || labels[0].toLowerCase() === original.toLowerCase() || (/er$/.test(original) && (forms.isBase(original.slice(0, -1)) || forms.isBase(original.slice(0, -2)))));
    // A quoted word is often foreign or a name.
    const quoted = /["“'‘]$/.test(sentence.slice(0, start)) && /^["”'’]/.test(sentence.slice(end));
    const consonants = (word) => word.toLowerCase().replace(/[aeiou]/g, '');
    const clearest = !spelling || (choice === 0 && labels.slice(1).every((label) => (slip(label) >= slip(labels[0]) + 0.25 && !(usage(label) >= 3 * usage(labels[0]) && consonants(label) === consonants(original)))
      || (slip(label) + 0.1 >= slip(labels[0]) && slip(labels[0]) <= 1 && usage(labels[0]) >= 1_000_000 && usage(labels[0]) >= 20 * usage(label))));
    // Of Harper's grammar only "a"/"an" is certain enough for "Fix all".
    const sure = choice === 0 && clearest && !quoted && !arguable && !(spelling && /^\p{Lu}/u.test(original) && slip(labels[0]) > 0.76) && (spelling || (/^an?$/i.test(original) && /^an?$/i.test(labels[0]) && /^\s+\p{Ll}/u.test(sentence.slice(end))));
    found.push({
      origin: spelling || split ? 'spelling' : 'harper', kind: kind === 'Typo' && spelling ? 'Spelling' : kind, start, end, original, options, labels, choice,
      message: harperMessage(spelling ? 'Spelling' : kind, lint.message(), original, labels[0] ?? ''), confidence: sure ? 'high' : 'review',
    });
  }
  // Next to an unknown word with no clear correction, a word may belong to another language.
  for (const finding of found) {
    if (finding.origin !== 'spelling' || finding.confidence !== 'high') continue;
    const doubt = found.some((other) => other !== finding && other.origin === 'spelling' && other.choice < 0
      && (sentence.slice(Math.min(finding.end, other.end), Math.max(finding.start, other.start)).match(/\p{L}+/gu) || []).length <= 1);
    if (doubt) finding.confidence = 'review';
  }
  return found;
}

// "untill" is always "until": the famous misspellings have one answer, which neither closeness
// nor word statistics reliably finds. The other suggestions stay available behind it.
async function withKnownMisspellings(sentence, opens, ranges, found) {
  let result = found;
  for (const match of sentence.matchAll(/(?<![\p{L}\p{N}_'’-])\p{L}{3,}(?![\p{L}\p{N}_-]|['’]\p{L})/gu)) {
    const [original] = match;
    const span = { start: match.index, end: match.index + original.length };
    const known = commonCorrection(original, opens && !/\p{L}/u.test(sentence.slice(0, span.start)));
    if (!known || ownWords.has(original.toLowerCase()) || ranges.some((range) => overlaps(range, span))) continue;
    const text = await inDialect(known);
    if (!text) continue;
    const earlier = result.find((finding) => finding.origin === 'spelling' && finding.start === span.start && finding.end === span.end);
    const labels = [text, ...(earlier?.labels || []).filter((label) => label !== text)].slice(0, 3);
    const quoted = /["“'‘]$/.test(sentence.slice(0, span.start)) && /^["”'’]/.test(sentence.slice(span.end));
    result = result.filter((finding) => !overlaps(finding, span));
    result.push({
      origin: 'spelling', kind: 'Spelling', ...span, original, labels, choice: 0, options: labels.map((label) => ({ ...span, text: label })),
      message: `Did you mean “${text}”?`, confidence: quoted ? 'review' : 'high',
    });
  }
  return result;
}

// Step 1 for one sentence. Offsets are UTF-16 within the sentence.
async function checkSentence(sentence, opens) {
  const key = `${opens ? 1 : 0}${modelAvailable ? 1 : 0}${sentence}`;
  const known = sentenceCache.get(key);
  if (known) { sentenceCache.delete(key); sentenceCache.set(key, known); return known; }
  const ranges = utf16Ranges(sentence, protectedSpans(sentence));
  const harper = await withKnownMisspellings(sentence, opens, ranges, await harperFindings(sentence, ranges));
  const wordCount = (sentence.match(/\p{L}+/gu) || []).length;
  // A sentence that is mostly unknown words is not English: leave its grammar alone.
  const foreign = wordCount >= 3 && harper.filter((finding) => finding.origin === 'spelling' && !commonCorrection(finding.original, true)).length / wordCount >= 0.5;
  const rules = foreign ? [] : ruleFindings(sentence, { forms, opens, protectedRanges: ranges });
  const findings = [];
  for (const finding of harper) {
    const rule = rules.find((item) => overlaps(item, finding) || (item.start === item.end && item.start >= finding.start && item.start <= finding.end));
    if (!rule) { findings.push(finding); continue; }
    if (finding.origin === 'spelling' && rule.kind === 'Capitalization' && rule.text.toLowerCase() === finding.original.toLowerCase() && rule.start === 0) {
      // A misspelled first word: one finding that fixes both.
      const upper = (word) => word[0].toUpperCase() + word.slice(1);
      rule.absorbed = true;
      findings.push({ ...finding, options: finding.options.map((option) => ({ ...option, text: upper(option.text) })), labels: finding.labels.map(upper), message: `Did you mean “${upper(finding.labels[0] || finding.original)}”?` });
    }
  }
  for (const rule of rules.filter((item) => !item.absorbed)) {
    findings.push({
      origin: 'rule', source: 'rule', kind: rule.kind, start: rule.start, end: rule.end, original: sentence.slice(rule.start, rule.end), message: rule.message, confidence: rule.confidence, whole: rule.whole,
      options: [{ start: rule.start, end: rule.end, text: rule.text }], labels: [rule.text], choice: 0,
    });
  }
  findings.sort(byPosition);
  const result = { findings, foreign, ranges };
  sentenceCache.set(key, result);
  while (sentenceCache.size > SENTENCE_CACHE) sentenceCache.delete(sentenceCache.keys().next().value);
  return result;
}

// Web addresses, e-mail addresses, paths and code are shown to the models as a plain name.
const OPAQUE = /\b(?:https?|ftp):\/\/[^\s<>]+|\bwww\.[^\s<>]+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|\b[A-Za-z]:[\\/][^\s<>]+|\\\\[^\s<>]+|(?:\.{0,2}\/)[\w./-]+|`[^`\n]+`|__CLEARWRITE_LINK_\d+__/gi;

// A word the models or rules produce must be spelled right in the writer's dialect.
async function inDialect(text) {
  let result = text;
  for (const word of new Set(text.match(/\p{L}+(?:['’]\p{L}+)?/gu) || [])) {
    const problem = await isMisspelled(word);
    if (!problem || isKnownTerm(word)) continue;
    const [replacement] = problem.suggestions;
    if (!replacement || replacement.slice(0, 3).toLowerCase() !== word.slice(0, 3).toLowerCase()) return null;
    result = result.replace(word, replacement);
  }
  return result;
}

// What part of the text reads after some edits: used to see whether two corrections agree.
const reads = (sentence, edits, start, end) => {
  const inside = edits.filter((edit) => edit.start >= start && edit.end <= end);
  return applyEdits(sentence.slice(start, end), inside.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start }))).replace(/\s+/g, ' ').trim();
};

// Step 2: the models' corrections merged with step 1's findings.
async function withModel(sentence, base, edits, first) {
  if (!edits.length) return base.findings;
  const clusters = composeEdits(sentence, first, edits).filter((cluster) => cluster.second.length);
  const result = new Set(base.findings);
  const settled = new Set();
  // A rule's guess that the models make too is safe; one they contradict gives way.
  for (const finding of base.findings) {
    if (finding.origin !== 'rule' || finding.confidence === 'high') continue;
    const [option] = finding.options;
    const touching = clusters.filter((cluster) => cluster.start <= option.end + 1 && cluster.end >= option.start - 1 && !cluster.first.length);
    if (!touching.length) continue;
    // The rule rewrites a phrase of which the models see only one word as wrong ("Me and my manager").
    if (finding.whole) {
      for (const cluster of touching) if (overlaps(cluster, option)) settled.add(cluster);
      continue;
    }
    const start = Math.min(option.start, ...touching.map((cluster) => cluster.start));
    const end = Math.max(option.end, ...touching.map((cluster) => cluster.end));
    if (reads(sentence, [option], start, end) === reads(sentence, touching, start, end)) {
      result.delete(finding);
      result.add({ ...finding, source: 'model', confidence: 'high' });
      for (const cluster of touching) settled.add(cluster);
    } else if (touching.some((cluster) => overlaps(cluster, option) || cluster.start === cluster.end || option.start === option.end)) result.delete(finding);
  }
  for (const cluster of clusters) {
    if (settled.has(cluster) || cluster.first.some((edit) => edit.opaque)) continue;
    const earlier = cluster.first.map((edit) => edit.finding);
    const original = sentence.slice(cluster.start, cluster.end);
    const changed = original.trim() && cluster.text.trim() ? await inDialect(cluster.text) : cluster.text;
    if (changed === null || changed === original) continue;
    const variety = dialectVerdict({ sentence, start: cluster.start, end: cluster.end, before: original, after: changed, dialect });
    if (variety === 'drop' && !earlier.length) continue;
    const spelling = earlier.length === 1 && earlier[0].origin === 'spelling' ? earlier[0] : null;
    for (const finding of earlier) result.delete(finding);
    // Where Harper and the models disagree about grammar, the models read the whole sentence.
    for (const finding of [...result]) {
      if (finding.origin !== 'harper') continue;
      const near = finding.options.some((option) => option.start <= cluster.end + 1 && option.end >= cluster.start - 1) || (finding.start <= cluster.end && finding.end >= cluster.start);
      if (near && finding.kind !== 'Formatting') result.delete(finding);
    }
    const others = spelling ? spelling.options.map((option, index) => ({ option, label: spelling.labels[index] })).filter(({ label }) => label !== changed && cluster.start === spelling.start && cluster.end === spelling.end).slice(0, 2) : [];
    // Beside a word whose spelling is still open ("an etym") nothing is certain.
    const open = base.findings.some((finding) => finding.origin === 'spelling' && finding.choice < 0 && !earlier.includes(finding) && !/\p{L}\s+\p{L}/u.test(sentence.slice(Math.min(cluster.end, finding.end), Math.max(cluster.start, finding.start)))
      && Math.max(cluster.start, finding.start) - Math.min(cluster.end, finding.end) <= 12);
    const confident = !variety && !open && cluster.second.every((edit) => edit.confidence === 'high') && earlier.every((finding) => finding.confidence === 'high' && finding.choice >= 0);
    result.add({
      origin: 'model', source: 'model', start: cluster.start, end: cluster.end, original, choice: 0,
      ...(spelling ? { kind: 'Spelling', message: `Did you mean “${changed}”?` } : grammarFinding(original, changed, forms)),
      confidence: confident ? 'high' : 'review',
      options: [{ start: cluster.start, end: cluster.end, text: changed }, ...others.map(({ option }) => option)],
      labels: [changed, ...others.map(({ label }) => label)],
    });
  }
  return [...result].sort(byPosition);
}

async function modelStage(sentence, base, context) {
  if (base.foreign || !isModelSentence(sentence)) return base.findings;
  const first = [];
  for (const match of sentence.matchAll(OPAQUE)) first.push({ start: match.index, end: match.index + match[0].length, text: 'Atlas', opaque: true });
  for (const finding of base.findings) {
    // The models read the sentence with the spelling already right, even where the writer still
    // has to choose between spellings.
    // Harper's and the rules' guesses are left out: the models judge the sentence without them.
    if (finding.origin === 'harper' || !finding.options.length || (finding.origin === 'rule' && finding.confidence !== 'high')) continue;
    const [option] = finding.options;
    if (!first.some((edit) => overlaps(edit, option))) first.push({ ...option, finding });
  }
  first.sort(byPosition);
  const edits = await sentenceEdits(applyEdits(sentence, first), context);
  if (edits.complete === false) context.incomplete = true;
  return withModel(sentence, base, edits, first);
}

// Inserting or removing a word is shown on the word next to it ("engineer" -> "an engineer"), so
// there is always something to underline and to compare.
function widen(sentence, findings) {
  return findings.map((finding, position) => {
    const [option] = finding.options;
    if (finding.options.length !== 1 || (option.start !== option.end && option.text)) return finding;
    const inserted = option.start === option.end;
    const word = (inserted ? option.text : sentence.slice(option.start, option.end)).trim();
    if (!/\p{L}/u.test(word)) return finding;
    const free = (start, end) => findings.every((other, index) => index === position || !other.options.some((edit) => start < edit.end && end > edit.start || (edit.start === edit.end && edit.start >= start && edit.start <= end)));
    const before = sentence.slice(0, option.start).match(/[\p{L}\p{N}'’]+\s*$/u)?.[0].length || 0;
    const after = sentence.slice(option.end).match(/^\s*[\p{L}\p{N}'’]+/u)?.[0].length || 0;
    const sides = /^(?:a|an|the)$/i.test(word) ? ['after', 'before'] : ['before', 'after'];
    for (const side of sides) {
      let start = side === 'before' ? option.start - before : option.start;
      const end = side === 'after' ? option.end + after : option.end;
      if ((side === 'before' ? !before : !after) || !free(start, end)) continue;
      let text = sentence.slice(start, option.start) + option.text + sentence.slice(option.end, end);
      const lead = Math.min(sentence.slice(start, end).match(/^\s*/)[0].length, text.match(/^\s*/)[0].length);
      start += lead;
      text = text.slice(lead);
      return { ...finding, start, end, original: sentence.slice(start, end), options: [{ start, end, text }], labels: [text] };
    }
    return finding;
  });
}

// Findings of all sentences as one result, in code points of the whole text.
function assemble(text, parts, partial) {
  const offsets = points(text) === text.length ? null : (() => {
    const map = new Uint32Array(text.length + 1);
    let count = 0;
    for (let index = 0; index < text.length; index += 1) {
      map[index] = count;
      if (!/[\uD800-\uDBFF]/.test(text[index]) || !/[\uDC00-\uDFFF]/.test(text[index + 1] || '')) count += 1;
    }
    map[text.length] = count;
    return map;
  })();
  const at = (position) => (offsets ? offsets[position] : position);
  const unfinished = /\p{L}$/u.test(text) ? text.match(/[\p{L}'’]+$/u)[0] : '';
  const findings = [];
  for (const { sentence, list } of parts) {
    for (const finding of widen(sentence.text, list)) {
      // The last word may still be being typed: "defini" is not a mistake yet.
      if (unfinished && finding.kind === 'Spelling' && sentence.start + finding.end === text.length && contextSpeller?.beginsWord(unfinished)) continue;
      findings.push({
        message: finding.message,
        original: finding.original,
        suggestions: finding.labels,
        edits: finding.options.map((option) => ({ start: at(sentence.start + option.start), end: at(sentence.start + option.end), text: option.text })),
        choice: finding.choice,
        appliedLocally: finding.choice >= 0,
        kind: finding.kind,
        confidence: finding.choice >= 0 ? finding.confidence : 'review',
        ...(finding.source ? { source: finding.source } : {}),
        start: at(sentence.start + finding.start),
        end: at(sentence.start + finding.end),
      });
    }
  }
  return {
    supported: true, correctedText: composeText(text, findings), findings, ...(partial ? { partial: true, complete: false } : {}),
    reason: contextUnavailable ? 'Context data unavailable; basic offline checking was used.' : '',
  };
}

async function notEnglish(text) {
  const languagePoints = [...text];
  for (const range of protectedSpans(text)) languagePoints.fill(' ', range.start, range.end);
  const languageText = languagePoints.join('');
  if (!/[\p{Script=Latin}]/u.test(languageText)) return ENGLISH_ONLY;
  if (/[\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Han}\p{Script=Devanagari}\p{Script=Thai}]/u.test(languageText)) return ENGLISH_ONLY;
  const words = languageText.toLocaleLowerCase('en-US').match(/[a-z]+(?:['’][a-z]+)?/g) || [];
  // "thier" and "wierd" are as good a sign of English as "their".
  const clueCount = words.filter((word) => englishClues.has(word) || (commonCorrection(word) && !SPANISH_OR_FRENCH.has(word))).length;
  // Short, misspelled English is often rejected by language identification. Allow
  // a short phrase with an English anchor, but do not guess for isolated words.
  const shortEnglishPhrase = words.length >= 2 && words.length <= 8 && clueCount / words.length >= 0.2;
  if (clueCount < 2 && !shortEnglishPhrase && !(await linter.isLikelyEnglish(languageText))) return 'Language is uncertain; no local corrections were suggested.';
  return '';
}

const cancelled = new Set();
const active = new Set();

// Step 1. Returns the finished result, or what step 2 still needs.
async function quickCheck(id, text) {
  const reason = await notEnglish(text);
  if (reason) return { result: skipped(reason) };
  const parts = [];
  for (const sentence of splitSentences(text)) {
    if (cancelled.has(id)) return {};
    const base = await checkSentence(sentence.text, sentence.opens);
    parts.push({ sentence, base, list: base.findings });
  }
  return { parts, result: assemble(text, parts, useModel) };
}

async function fullCheck(id, text, parts) {
  const context = { request: id, cancelled: () => cancelled.has(id) };
  const checked = await Promise.all(parts.map(async ({ sentence, base }) => ({ sentence, list: await modelStage(sentence.text, base, context) })));
  // `complete: false`: a model was still loading or stopped; asking again later may find more.
  return { ...assemble(text, checked, false), ...(context.incomplete ? { complete: false } : {}) };
}

let ownWords = new Set();
async function configure({ dialect: chosen, words }) {
  dialect = Object.hasOwn(DIALECTS, chosen) ? chosen : 'american';
  const target = DIALECTS[dialect];
  if ((await linter.getDialect()) !== target) await linter.setDialect(target);
  // Personal dictionary: Harper's own user-word list, replaced as a whole on every change.
  await linter.clearWords();
  const list = Array.isArray(words) ? words.filter((word) => typeof word === 'string' && word.length <= 48) : [];
  if (list.length) await linter.importWords(list);
  ownWords = new Set(list.map((word) => word.toLowerCase()));
  // Changing the dialect resets Harper's rule configuration.
  await applyRuleOverrides();
  sentenceCache.clear();
  spellingCache.clear();
}

// Only step 1 and settings run in order; step 2 waits for the models without holding up anyone.
let queue = Promise.resolve();
parentPort.on('message', (message) => {
  if (message?.type === 'configure') {
    queue = queue.then(() => configure(message)).then(() => parentPort.postMessage({ type: 'configured' })).catch(() => {});
    return;
  }
  if (message?.type === 'model-status') {
    void (useModel ? warmGrammarModel() : Promise.resolve({ available: false, error: 'Turned off.' })).then((result) => parentPort.postMessage({ id: message.id, result }));
    return;
  }
  const { id, text } = message;
  if (message?.type === 'cancel') { if (active.has(id)) cancelled.add(id); return; }
  active.add(id);
  const done = (reply) => {
    active.delete(id);
    if (!cancelled.delete(id) && reply) parentPort.postMessage({ id, ...reply });
  };
  const fail = (error) => done({ error: error?.message || 'The on-device check failed.' });
  queue = queue.then(async () => {
    if (cancelled.has(id)) { done(); return; }
    const { parts, result } = await quickCheck(id, text);
    if (!parts || !useModel) { done({ result }); return; }
    if (!cancelled.has(id)) parentPort.postMessage({ type: 'partial', id, result });
    void fullCheck(id, text, parts).then((final) => done({ result: final }), fail);
  }).catch(fail);
});
