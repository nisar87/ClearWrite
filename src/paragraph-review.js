// AI correction one paragraph at a time. A paragraph that was already corrected (same text,
// same provider and model) is reused, so editing one paragraph of a long email sends only that
// paragraph instead of the whole field again: less text leaves the device, and results are
// faster and cheaper. Separators and surrounding whitespace are kept exactly.
import { hasProofreadableProse, isSafeCorrection } from './live-proofread.js';

// Greetings and sign-offs are checked on the device but never sent.
const MIN_AI_PARAGRAPH_LENGTH = 12;

const BREAK = String.raw`(?:\r\n|\r(?!\n)|\n)`;
const PARAGRAPH_BREAK = new RegExp(`(?:${BREAK}[ \\t]*){2,}`, 'g');
const LINE_BREAK = new RegExp(BREAK, 'g');

// [text, separator, text, ...]
function cut(text, pattern) {
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(cursor, match.index), match[0]);
    cursor = match.index + match[0].length;
  }
  parts.push(text.slice(cursor));
  return parts;
}

// The lines of a text, to recognise the ones that were already in a field when it was opened.
export const linesOf = (text) => new Set(cut(text || '', LINE_BREAK).map((line) => line.trim()).filter(Boolean));

// Splits at blank lines (paragraph breaks). Each piece keeps its exact text; `core` is the
// part sent for correction, with its leading/trailing whitespace preserved separately.
// With `opened` (see linesOf), a run of lines that were there before becomes a piece of its own,
// marked `opened`, so a reply typed right above a quoted message does not take the quote along.
export function splitParagraphs(text, opened) {
  const parts = [];
  cut(text, PARAGRAPH_BREAK).forEach((value, index) => {
    if (index % 2 || !opened?.size) { parts.push({ value, separator: index % 2 === 1, opened: false }); return; }
    const lines = cut(value, LINE_BREAK);
    let run = { value: lines[0], separator: false, opened: opened.has(lines[0].trim()) };
    for (let at = 1; at < lines.length; at += 2) {
      const known = opened.has(lines[at + 1].trim());
      if (known === run.opened) { run.value += lines[at] + lines[at + 1]; continue; }
      parts.push(run, { value: lines[at], separator: true, opened: false });
      run = { value: lines[at + 1], separator: false, opened: known };
    }
    parts.push(run);
  });
  let offset = 0;
  return parts.map(({ value, separator, opened: known }) => {
    const lead = separator ? '' : value.match(/^\s*/u)[0];
    const trail = separator ? '' : value.slice(lead.length).match(/\s*$/u)[0];
    const start = offset + [...lead].length;
    const core = separator ? '' : value.slice(lead.length, value.length - trail.length);
    offset += [...value].length;
    // start/end: the core's position in code points of the whole text.
    return { value, separator, opened: known, lead, trail, core, start, end: start + [...core].length };
  });
}

// Remembered for a paragraph the provider answered with a rewrite, so it is not asked again.
const REJECTED = Symbol('rejected');

export function createParagraphCache(limit = 200) {
  const entries = new Map();
  return {
    get(key) {
      if (!entries.has(key)) return undefined;
      const value = entries.get(key);
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      while (entries.size > limit) entries.delete(entries.keys().next().value);
    },
    clear() { entries.clear(); },
    get size() { return entries.size; },
  };
}

// correct(paragraph) returns the corrected paragraph (one provider request).
// shouldSend(start, end), when given, decides per paragraph whether it goes to the provider at
// all; lines in `opened` never do. What is not sent keeps its text, unless its result is remembered.
// Returns { output, sent, reused, skipped, sentCharacters, sentRanges }; sentRanges lists the
// paragraphs whose correction was used.
export async function correctByParagraph(text, { correct, cache, cacheKey = '', concurrency = 2, shouldSend, opened }) {
  const pieces = splitParagraphs(text, opened);
  const results = pieces.map((piece) => piece.value);
  const work = [];
  let reused = 0;
  let skipped = 0;
  const ranges = new Map();
  pieces.forEach((piece, index) => {
    if (piece.separator || !hasProofreadableProse(piece.core, MIN_AI_PARAGRAPH_LENGTH)) return;
    const key = `${cacheKey}\u0000${piece.core}`;
    const cached = cache?.get(key);
    if (cached !== undefined) {
      if (cached !== REJECTED) {
        results[index] = piece.lead + cached + piece.trail;
        ranges.set(index, [piece.start, piece.end]);
      }
      reused += 1;
      return;
    }
    if (piece.opened || (shouldSend && !shouldSend(piece.start, piece.end))) { skipped += 1; return; }
    work.push({ piece, index, key });
  });
  let next = 0;
  let sentCharacters = 0;
  const worker = async () => {
    while (next < work.length) {
      const { piece, index, key } = work[next++];
      sentCharacters += piece.core.length;
      const corrected = String(await correct(piece.core)).trim();
      // A paragraph answered with a rewrite or commentary keeps its original text.
      const safe = isSafeCorrection(piece.core, corrected);
      cache?.set(key, safe ? corrected : REJECTED);
      if (!safe) continue;
      results[index] = piece.lead + corrected + piece.trail;
      ranges.set(index, [piece.start, piece.end]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, worker));
  const sentRanges = [...ranges.entries()].sort(([a], [b]) => a - b).map(([, range]) => range);
  return { output: results.join(''), sent: work.length, reused, skipped, sentCharacters, sentRanges };
}
