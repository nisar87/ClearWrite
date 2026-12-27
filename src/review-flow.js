// How results reach the writer while they type (pure functions, see review-flow.test.js):
//   - fixes stay visible when other parts of the text change (carryFindings);
//   - the word being typed is not called a mistake until the writer moves on (withoutUnfinishedWord);
//   - decisions survive when a fuller result replaces an early one (keepDecisions);
//   - "Fix all" only takes changes that are safe without reading each one (safeFindings).
import { diffSpan } from './finding-edits.js';

const points = (value) => [...value];
const WORD = /[\p{L}\p{N}'’_-]/u;

// First and last code point a finding or any of its options touches.
function extent(finding) {
  const starts = [finding.start, ...(finding.edits || []).map((edit) => edit.start)];
  const ends = [finding.end, ...(finding.edits || []).map((edit) => edit.end)];
  return [Math.min(...starts), Math.max(...ends)];
}

function shifted(finding, delta) {
  if (!delta) return finding;
  return {
    ...finding,
    start: finding.start + delta,
    end: finding.end + delta,
    edits: finding.edits.map((edit) => ({ ...edit, start: edit.start + delta, end: edit.end + delta })),
  };
}

// Findings of `before` that are still exactly right for `after`: those whose words, and the
// characters touching them, did not change. Everything else waits for the next check.
//
// Grammar depends on its neighbours ("I has" -> "He has"), so a non-spelling fix within two words
// of an edit is dropped, and one elsewhere in the same sentence stays visible but is no longer
// safe for "Fix all". `sameCheck` skips that for edits that are themselves fixes from one check.
export function carryFindings(before, findings, after, { sameCheck = false } = {}) {
  if (!Array.isArray(findings) || !findings.length) return [];
  if (before === after) return findings;
  const change = diffSpan(before, after);
  const next = points(after);
  const old = points(before);
  const delta = next.length - old.length;
  const changeEnd = change.end + delta;
  // Writing on at the end keeps nearby fixes visible, so underlines do not blink while typing.
  const writingOn = change.start === old.length;
  const nearby = (finding, from, to) => {
    if (sameCheck || finding.kind === 'Spelling' || finding.kind === 'Learned') return finding;
    const between = old.slice(from, to).join('');
    if (/[.!?\n]/u.test(between)) return finding;
    if ((between.match(/[\p{L}\p{N}'’]+/gu) || []).length < 2 && !writingOn) return null;
    return { ...finding, confidence: 'review' };
  };
  return findings.flatMap((finding) => {
    if (!Array.isArray(finding.edits) || !Number.isSafeInteger(finding.start) || !Number.isSafeInteger(finding.end)) return [];
    const [start, end] = extent(finding);
    if (end <= change.start) {
      if (end === change.start && end < next.length && WORD.test(next[end]) && end > 0 && WORD.test(next[end - 1])) return [];
      return [nearby(finding, end, change.start)].filter(Boolean);
    }
    if (start >= change.end) {
      if (start === change.end && changeEnd > 0 && WORD.test(next[changeEnd - 1]) && WORD.test(next[changeEnd] ?? '')) return [];
      return [nearby(finding, change.end, start)].filter(Boolean).map((kept) => shifted(kept, delta));
    }
    return [];
  });
}

// The quick first result has only spelling and rule findings. Fixes from the check before it
// (already carried to this text) stay with it, except where the new result says something else.
export function mergeEarlier(earlier, quick) {
  const kept = earlier.filter((finding) => {
    const [start, end] = extent(finding);
    return !quick.some((other) => { const [from, to] = extent(other); return start < to && from < end; });
  });
  return [...kept, ...quick].sort((a, b) => a.start - b.start);
}

// While the writer is mid-word at the end of the text ("I think we should defini"), a finding on
// that word is premature. Returns { findings, withheld }.
export function withoutUnfinishedWord(text, findings = []) {
  const source = points(text);
  if (!source.length || !WORD.test(source[source.length - 1])) return { findings, withheld: 0 };
  let start = source.length;
  while (start > 0 && WORD.test(source[start - 1])) start -= 1;
  const kept = findings.filter((finding) => !Number.isSafeInteger(finding.end) || finding.end <= start);
  return { findings: kept, withheld: findings.length - kept.length };
}

// Names one finding within one text, whatever its position in the list.
export const findingId = (finding) => `${finding.start}:${finding.end}:${finding.original}`;
const identity = findingId;

// A later, fuller result for the same text keeps what the writer already dismissed or chose.
export function keepDecisions(previous = [], next = []) {
  const ignored = new Set(previous.filter((finding) => finding.ignored).map(identity));
  const chosen = new Map(previous.filter((finding) => finding.userChoice && finding.choice >= 0).map((finding) => [identity(finding), finding.edits[finding.choice].text]));
  if (!ignored.size && !chosen.size) return next;
  return next.map((finding) => {
    const id = identity(finding);
    if (ignored.has(id)) return { ...finding, ignored: true, choice: -1 };
    if (!chosen.has(id)) return finding;
    const option = (finding.edits || []).findIndex((edit) => edit.text === chosen.get(id));
    return option < 0 ? finding : { ...finding, choice: option, userChoice: true };
  });
}

export function isSafe(finding) {
  return !finding.ignored && Array.isArray(finding.edits) && finding.choice >= 0 && (finding.confidence === 'high' || finding.userChoice === true);
}

// Findings with only the safe ones chosen, for "Fix all".
export function safeFindings(findings = []) {
  return findings.map((finding) => (isSafe(finding) ? finding : { ...finding, choice: -1 }));
}

// Words around a finding, on one line, so a list row reads in context.
export function surroundings(text, finding, length = 30) {
  const source = points(text);
  const clean = (value) => value.replace(/\s+/gu, ' ');
  let from = Math.max(0, finding.start - length);
  let to = Math.min(source.length, finding.end + length);
  const cutLead = from > 0;
  const cutTail = to < source.length;
  while (cutLead && from < finding.start && WORD.test(source[from - 1])) from += 1;
  while (cutTail && to > finding.end && WORD.test(source[to])) to -= 1;
  return {
    lead: (cutLead ? '…' : '') + clean(source.slice(from, finding.start).join('')),
    tail: clean(source.slice(finding.end, to).join('')) + (cutTail ? '…' : ''),
  };
}
