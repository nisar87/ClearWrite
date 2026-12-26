import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { configureLocalProofreader, localGrammarModelStatus, proofreadLocally, stopLocalProofreader } from '../src/local-proofread.js';
import { composeText } from '../src/finding-edits.js';

const cases = JSON.parse(await readFile(new URL('../benchmark/offline-cases.json', import.meta.url)));
if (process.argv.includes('--basic')) process.env.CLEARWRITE_OFFLINE_CONTEXT = '0';
const rows = [];
const performanceSamples = {};
const writing = {};
const correct = { cases: 0, changedAtHigh: 0, changedAtReview: 0 };
let steadyRssMiB;
let startup;
try {
  // The first request measures the cold start; accuracy is measured with every model loaded.
  const coldStart = performance.now();
  let firstFindings;
  await proofreadLocally('She have sent the invoice alredy.', { onPartial: () => { firstFindings = performance.now() - coldStart; } });
  startup = { firstFindingsMs: Math.round(firstFindings ?? performance.now() - coldStart), firstCompleteMs: Math.round(performance.now() - coldStart) };
  startup.model = await localGrammarModelStatus();
  await new Promise((resolve) => setTimeout(resolve, 6000));
  for (const item of cases) {
    configureLocalProofreader({ dialect: item.dialect || 'american', words: item.words || [] });
    const start = performance.now();
    const result = await proofreadLocally(item.text);
    const fixes = Object.entries(item.fixes || {}).map(([original, expected]) => {
      const finding = result.findings.find((entry) => entry.original === original);
      const proposed = finding?.appliedLocally ? finding.suggestions[0] : null;
      return { original, expected, detected: Boolean(finding), top3: finding?.suggestions.includes(expected) || false, selected: proposed === expected, proposed };
    });
    // Grammar/punctuation cases: each target substring must be covered by a finding, and the
    // proposed text (default choices) is compared with the expected sentence.
    const spans = result.findings.map((finding) => [finding.start, finding.end]);
    const targets = (item.targets || []).map((target) => {
      const at = [...item.text.slice(0, item.text.indexOf(target))].length;
      const end = at + [...target].length;
      return { target, detected: item.text.includes(target) && spans.some(([start, stop]) => start < end && stop > at) };
    });
    const output = result.correctedText || item.text;
    rows.push({ id: item.id, split: item.split, targets, expected: item.expected,
      exact: item.expected ? output === item.expected : undefined,
      wrongChange: item.expected ? output !== item.text && output !== item.expected : undefined, ms: Math.round((performance.now() - start) * 100) / 100, supported: result.supported,
      clean: Boolean(item.clean), changedClean: Boolean(item.clean && result.supported && result.correctedText !== item.text),
      cleanFindings: item.clean ? result.findings.length : 0, fixes, output: result.correctedText || item.text,
      findings: result.findings.map((finding) => ({ original: finding.original, kind: finding.kind, suggestions: finding.suggestions, choice: finding.choice })) });
  }
  configureLocalProofreader({ dialect: 'american', words: [] });
  for (const words of [10, 50, 500]) {
    // Every sentence is new, so the per-sentence cache does not flatter the numbers.
    const nouns = 'report invoice contract budget proposal schedule summary agenda design document'.split(' ');
    const events = 'meeting workshop interview presentation training'.split(' ');
    const times = [];
    const first = [];
    const attempts = words === 10 ? 20 : 5;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const text = Array.from({ length: Math.ceil(words / 10) }, (_, index) => {
        const serial = attempt * 53 + index + words;
        return `Please review the ${nouns[serial % 10]} for client ${serial} before the ${events[serial % 5]} starts.`;
      }).join(' ');
      const started = performance.now();
      await proofreadLocally(text, { onPartial: () => first.push(performance.now() - started) });
      times.push(performance.now() - started);
    }
    const at = (list, share) => Math.round([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0);
    performanceSamples[words] = { p50Ms: at(times, 0.5), p95Ms: at(times, 0.95), firstFindingsP50Ms: at(first, 0.5), firstFindingsP95Ms: at(first, 0.95) };
  }
  // Everyday mistakes, many typical of people writing English as a second language. `dev` was used
  // to build the rules and thresholds; `heldout` was not, and its sentences must stay out of them.
  const everyday = JSON.parse(await readFile(new URL('../benchmark/writing-cases.json', import.meta.url)));
  for (const [split, { errors, clean }] of Object.entries(everyday)) {
    if (!Array.isArray(errors)) continue;
    const result = { cases: errors.length, exact: 0, missed: 0, wrongFixAll: 0, cleanCases: clean.length, cleanChanged: 0, cleanFindings: 0, misses: [] };
    for (const [, text, ...accepted] of errors) {
      const review = await proofreadLocally(text);
      const exact = accepted.includes(review.correctedText);
      if (exact) result.exact += 1;
      else if (!review.findings.length) result.missed += 1;
      if (!exact && split === 'dev') result.misses.push({ text, output: review.correctedText });
    }
    for (const text of clean) {
      const review = await proofreadLocally(text);
      if (review.supported && review.correctedText !== text) result.cleanChanged += 1;
      result.cleanFindings += review.findings.length;
      // What a one-click "Fix all" would do to a sentence that is already right.
      if (composeText(text, review.findings.filter((finding) => finding.confidence === 'high')) !== text) result.wrongFixAll += 1;
    }
    writing[split] = result;
  }
  // Correct sentences written to break the rules: nothing in them may change in one click.
  const { sentences, nonAmerican } = JSON.parse(await readFile(new URL('../benchmark/correct-sentences.json', import.meta.url)));
  for (const [dialect, texts] of [['american', Object.values(sentences).flat()], ['british', nonAmerican]]) {
    configureLocalProofreader({ dialect, words: [] });
    for (const text of texts) {
      const review = await proofreadLocally(text);
      correct.cases += 1;
      if (composeText(text, review.findings.filter((finding) => finding.confidence === 'high')) !== text) { correct.changedAtHigh += 1; console.log(`correct sentence changed: ${text}`); }
      else if (review.supported && review.correctedText !== text) correct.changedAtReview += 1;
    }
  }
} finally {
  steadyRssMiB = Math.round(process.memoryUsage().rss / 1024 / 1024);
  stopLocalProofreader();
}
const summarize = (split) => {
  const group = rows.filter((row) => row.split === split);
  const fixes = group.flatMap((row) => row.fixes);
  const times = group.map((row) => row.ms).sort((a, b) => a - b);
  return { cases: group.length, targets: fixes.length, detected: fixes.filter((fix) => fix.detected).length, top3: fixes.filter((fix) => fix.top3).length,
    selected: fixes.filter((fix) => fix.selected).length, wrongSelections: fixes.filter((fix) => fix.proposed !== null && !fix.selected).length, cleanCases: group.filter((row) => row.clean).length,
    changedClean: group.filter((row) => row.changedClean).length, cleanFindings: group.reduce((sum, row) => sum + row.cleanFindings, 0),
    p50Ms: times[Math.floor(times.length * 0.5)], p95Ms: times[Math.floor(times.length * 0.95)],
    ...(group.some((row) => row.expected) ? {
      grammarCases: group.filter((row) => row.expected).length,
      grammarTargetsDetected: `${group.flatMap((row) => row.targets).filter((target) => target.detected).length}/${group.flatMap((row) => row.targets).length}`,
      grammarExact: group.filter((row) => row.exact).length,
      grammarWrongChanges: group.filter((row) => row.wrongChange).length,
    } : {}) };
};
const report = { label: process.argv[2] || 'current', coldStartMs: startup?.firstCompleteMs, startup, peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), steadyRssMiB, performanceSamples, summary: { dev: summarize('dev'), test: summarize('test'), grammar: summarize('grammar'), holdout: summarize('holdout'), prose: summarize('prose'), writing, correct }, rows };
await mkdir(new URL('../benchmark/results/', import.meta.url), { recursive: true });
await writeFile(new URL(`../benchmark/results/${report.label.replace(/[^a-z0-9-]/gi, '-')}.json`, import.meta.url), JSON.stringify(report, null, 2) + '\n');
for (const row of rows.filter((item) => item.expected && !item.exact)) console.log(`grammar miss ${row.id}: ${JSON.stringify(row.output)} ${JSON.stringify(row.findings)}`);
for (const row of rows.filter((item) => item.split === 'prose' && (item.changedClean || item.cleanFindings))) console.log(`prose flagged ${row.id}: ${JSON.stringify(row.output)} (${row.cleanFindings} findings)`);
console.log(JSON.stringify({ coldStartMs: report.coldStartMs, startup, peakRssMiB: report.peakRssMiB, steadyRssMiB, performanceSamples, ...report.summary }, null, 2));
