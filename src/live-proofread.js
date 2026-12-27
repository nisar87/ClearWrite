export const MAX_LIVE_DRAFT_LENGTH = 6000;
export const MIN_LIVE_DRAFT_LENGTH = 6;

const URL_PATTERN = /\b(?:(?:https?|ftp):\/\/|www\.)[^\s<>"'`]+|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:\/[^\s<>"'`]*)?/giu;
const EMAIL_PATTERN = /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu;
const BROWSER_PROCESSES = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc']);
const EDITOR_CONTROL_TYPES = new Set(['ControlType.Edit', 'ControlType.Document', 'ControlType.ComboBox']);

export function prepareLiveDraft(value) {
  if (typeof value !== 'string') throw new Error('Draft text must be plain text.');
  const text = value.trim();
  if (text.length > MAX_LIVE_DRAFT_LENGTH) throw new Error(`Live drafts are limited to ${MAX_LIVE_DRAFT_LENGTH.toLocaleString()} characters.`);
  return text;
}

export function isReadyForLiveProofread(value) {
  return typeof value === 'string' && value.trim().length >= MIN_LIVE_DRAFT_LENGTH;
}

export function isUserEditSnapshot(snapshot) {
  return snapshot?.active === true && snapshot.changed === true &&
    snapshot.editable === true && snapshot.readOnly === false;
}

export function isPendingMonitorTextEdit(snapshot, pending) {
  return pending?.monitor === true && snapshot?.active === true &&
    snapshot.editable === true && snapshot.readOnly === false &&
    snapshot.key === pending.key && typeof snapshot.text === 'string' && snapshot.text !== pending.text;
}

export function isSamePendingMonitorText(snapshot, pending) {
  return pending?.monitor === true && snapshot?.active === true &&
    snapshot.editable === true && snapshot.readOnly === false &&
    snapshot.key === pending.key && snapshot.text === pending.text;
}

export function isBrowserAddressField(snapshot) {
  const processName = typeof snapshot?.processName === 'string'
    ? snapshot.processName.toLowerCase().replace(/\.exe$/i, '')
    : '';
  if (!BROWSER_PROCESSES.has(processName)) return false;
  const fieldLabel = `${snapshot.controlName || ''} ${snapshot.automationId || ''}`;
  return /address(?:\s+and\s+search)?[\s_-]*bar|omnibox|url[\s_-]*bar|web\s+address/i.test(fieldLabel);
}

// The "File name" box of a save dialog holds a name, not writing. Windows' own dialogs are
// recognised in any language by IsFileNameBox in editor-reader.cs.
export function isFileNameField(snapshot) {
  return /^file\s*name\s*:?$/i.test(String(snapshot?.controlName || '').trim());
}

// A web editor without a textbox role (Quill, for example) is a group. The reader reports one
// only when it is focused and its text is writable (CanReadTextRange in editor-reader.cs).
const isRolelessEditor = (snapshot) => snapshot.controlType === 'ControlType.Group' && snapshot.reader === 'text';

export function isEligibleMonitorField(snapshot) {
  return snapshot?.active === true && snapshot.editable === true && snapshot.readOnly === false &&
    (!snapshot.controlType || EDITOR_CONTROL_TYPES.has(snapshot.controlType) || isRolelessEditor(snapshot)) &&
    typeof snapshot.text === 'string' && snapshot.text.length <= MAX_LIVE_DRAFT_LENGTH &&
    !isBrowserAddressField(snapshot) && !isFileNameField(snapshot);
}

// "I went home.Then I slept": two sentences without a space, not a web address.
const isMissingSpace = (url) => /^\p{Ll}+\.\p{Lu}\p{Ll}+$/u.test(url);

export function hasProofreadableProse(value, minimum = MIN_LIVE_DRAFT_LENGTH) {
  if (typeof value !== 'string') return false;
  const prose = value.replace(URL_PATTERN, (url) => (isMissingSpace(url) ? url : ' ')).replace(EMAIL_PATTERN, ' ').trim();
  if (prose.length < minimum) return false;
  const words = prose.match(/[\p{L}]+(?:['’][\p{L}]+)*/gu) || [];
  return words.length >= 2 && words.filter((word) => word.length >= 2).length >= 2;
}

export function isLiveProofreadCandidate(snapshot, pending) {
  return isEligibleMonitorField(snapshot) &&
    (isUserEditSnapshot(snapshot) || isPendingMonitorTextEdit(snapshot, pending)) &&
    isReadyForLiveProofread(snapshot.text) && hasProofreadableProse(snapshot.text);
}

export function protectUrls(value) {
  let prefix = '__CLEARWRITE_LINK_';
  while (value.includes(prefix)) prefix = `_${prefix}`;
  const urls = [];
  const input = value.replace(URL_PATTERN, (url) => {
    if (isMissingSpace(url)) return url;
    const token = `${prefix}${urls.length}__`;
    urls.push({ token, url });
    return token;
  });
  return { input, original: value, urls };
}

export function restoreUrls(value, protectedDraft) {
  if (!protectedDraft.urls.length) return value;
  if (protectedDraft.urls.some(({ token }) => !value.includes(token))) return protectedDraft.original;
  return protectedDraft.urls.reduce((text, { token, url }) => text.replace(token, () => url), value);
}

export function appendContinuation(original, continuation) {
  const next = continuation.trim();
  if (!next || !original) return original + next;
  if (next.startsWith(original)) return next;
  if (/\s$/.test(original) || /^[,.;:!?)}\]]/.test(next)) return original + next;
  return `${original} ${next}`;
}

export function preserveOuterWhitespace(original, corrected) {
  const leading = original.match(/^\s*/u)?.[0] || '';
  const trailing = original.match(/\s*$/u)?.[0] || '';
  return `${leading}${corrected.trim()}${trailing}`;
}

// Keeps the field's line-ending style so applying a suggestion to a Windows edit control
// does not turn every line into a "change" (and the field's echo into a new edit).
export function matchLineEndings(original, corrected) {
  if (typeof corrected !== 'string') return corrected;
  const normalized = corrected.replace(/\r\n/g, '\n');
  if (original.includes('\r\n')) return normalized.replace(/\n/g, '\r\n');
  // Word and other rich editors report paragraphs separated by a lone carriage return.
  return original.includes('\r') && !original.includes('\n') ? normalized.replace(/\n/g, '\r') : normalized;
}

const COMMENTARY_PATTERN = /^\s*(?:here(?:'|’)?s|here is|sure[,!.]|certainly[,!.]|corrected(?: text| version)?:|the corrected)/i;

// Prefer no suggestion to an unsafe rewrite: a proofreading answer should keep most of
// the writer's words and roughly the same length, and must not be chat commentary.
export function isSafeCorrection(original, corrected) {
  if (typeof original !== 'string' || typeof corrected !== 'string') return false;
  const before = original.trim();
  const after = corrected.trim();
  if (!after) return false;
  if (before === after) return true;
  if (COMMENTARY_PATTERN.test(after) && !COMMENTARY_PATTERN.test(before)) return false;
  const slack = Math.max(24, before.length * 0.5);
  if (Math.abs(after.length - before.length) > slack) return false;
  const words = (value) => value.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const source = words(before);
  if (source.length >= 6) {
    // A word counts as kept when the suggestion contains it or a close spelling of it
    // (eror -> error, sentense -> sentence, a -> an). Exact matching alone rejected
    // legitimate corrections of short, heavily misspelled sentences as "rewrites".
    const remaining = words(after);
    let kept = 0;
    for (const word of source) {
      const tolerance = Math.max(1, Math.floor(word.length / 3));
      let index = remaining.indexOf(word);
      if (index < 0) index = remaining.findIndex((candidate) => editDistance(word, candidate, tolerance) <= tolerance);
      if (index >= 0) { kept += 1; remaining.splice(index, 1); }
    }
    if (kept / source.length < 0.5) return false;
  }
  return true;
}

// Levenshtein distance, stopping early once it exceeds `limit`.
function editDistance(a, b, limit = Infinity) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMinimum = i;
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMinimum = Math.min(rowMinimum, current[j]);
    }
    if (rowMinimum > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}
