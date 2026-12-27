import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Client for the long-running input helper (src/input-helper.ps1 + input-helper.cs). The helper
// is started on first use (or by warmWindowsInput) and reused, so actions do not pay for a new
// PowerShell process and C# compilation each time. All clipboard work happens in the helper,
// which snapshots and restores every clipboard format.
const powershell = process.env.SystemRoot
  ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  : 'powershell.exe';
const helperPath = fileURLToPath(new URL('./input-helper.ps1', import.meta.url));
const STARTUP_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 12_000;

// Fields read through UIA3 carry this prefix on their runtime id (see NativeSnapshot in
// editor-reader.cs); only a helper built on UIA3 can find them again.
const UIA3 = 'uia3:';

// kind ('managed' or 'uia3') -> running helper. The second one starts when such a field needs it.
const helpers = new Map();
let nextId = 1;

const b64 = (value) => (value ? Buffer.from(String(value), 'utf8').toString('base64') : '-');
const unb64 = (value) => Buffer.from(String(value || ''), 'base64').toString('utf8');

function startHelper(kind) {
  const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Mta', '-ExecutionPolicy', 'Bypass', '-File', helperPath, ...(kind === 'uia3' ? ['-Uia3'] : [])], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { child, pending: new Map(), ready: undefined };
  state.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('The Windows input helper did not start.')); child.kill(); }, STARTUP_TIMEOUT_MS);
    state.resolveReady = () => { clearTimeout(timer); resolve(); };
    state.rejectReady = (error) => { clearTimeout(timer); reject(error); };
  });
  state.ready.catch(() => {});
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.ready) { state.resolveReady(); return; }
    const request = state.pending.get(message.id);
    if (!request) return;
    state.pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.ok) request.resolve(message);
    else {
      const error = new Error(unb64(message.error) || 'The Windows input action failed.');
      // Diagnostic counts only (no text): which selection method worked, lengths.
      error.detail = unb64(message.detail);
      request.reject(error);
    }
  });
  const fail = (error) => {
    if (helpers.get(kind) === state) helpers.delete(kind);
    state.rejectReady(error);
    for (const request of state.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    state.pending.clear();
  };
  child.on('error', fail);
  child.on('exit', (code) => fail(new Error(code === 0 ? 'The Windows input helper stopped.' : `The Windows input helper stopped unexpectedly.${stderr.includes('Exception') ? ' Check that Windows PowerShell and .NET Framework are available.' : ''}`)));
  child.stdin.on('error', () => {});
  return state;
}

function helperFor(kind) {
  if (!helpers.has(kind)) helpers.set(kind, startHelper(kind));
  return helpers.get(kind);
}

// `fields[0]` is the runtime id of the field the action is for, when it has one.
async function request(action, target = 0, fields = [], timeout = REQUEST_TIMEOUT_MS, kind = String(fields[0] || '').startsWith(UIA3) ? 'uia3' : 'managed') {
  const state = helperFor(kind);
  if (kind === 'uia3' && fields.length) fields = [fields[0].slice(UIA3.length), ...fields.slice(1)];
  await state.ready;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id);
      reject(new Error('The app did not respond. Check your text there before you try again.'));
      // The next request gets a new helper. This one may still finish and put the user's clipboard
      // back, so it is asked to stop and only ended if it stays stuck.
      if (helpers.get(kind) === state) helpers.delete(kind);
      state.child.stdin.end();
      setTimeout(() => { if (state.child.exitCode === null) state.child.kill(); }, 8000).unref();
    }, timeout);
    state.pending.set(id, { resolve, reject, timer });
    state.child.stdin.write(`${id} ${action} ${Number(target) || 0} ${fields.map(b64).join(' ')}\n`);
  });
}

export function warmWindowsInput() {
  return helperFor('managed').ready;
}

export function stopWindowsInput() {
  for (const state of helpers.values()) {
    try { state.child.stdin.end(); } catch { /* already closed */ }
    setTimeout(() => { if (state.child.exitCode === null) state.child.kill(); }, 3000).unref();
  }
  helpers.clear();
}

export async function validateWindowsInput(kind = 'managed') {
  return (await request('validate', 0, [], REQUEST_TIMEOUT_MS, kind)).ok === true;
}

// Copies the current selection in the foreground app and restores the user's clipboard.
// Returns { target, copied, excluded, text, x, y }: copied is false when nothing was selected.
// excludedApps: process names in which nothing is copied; `excluded` is then true.
export async function captureSelection({ excludedApps = [] } = {}) {
  const result = await request('capture', 0, excludedApps.length ? [excludedApps.join('\n')] : []);
  if (!Number.isSafeInteger(result.target)) throw new Error('Windows returned an invalid selection status.');
  return { target: result.target, copied: result.copied === true, excluded: result.excluded === true, text: unb64(result.text), x: result.x, y: result.y };
}

// Replaces the selection in `target` with `replacement`, only if the selection still equals
// `expected` (re-copied and compared just before pasting). Returns { verified }: false when the app
// gives no way to see whether the text changed.
export async function replaceSelectionInWindow({ target, expected, replacement }) {
  if (!Number.isSafeInteger(target) || target <= 0) throw new Error('The original text window is no longer available.');
  if (typeof expected !== 'string' || typeof replacement !== 'string') throw new Error('Nothing to replace.');
  const result = await request('replace-selection', target, ['', expected, replacement]);
  return { verified: result.verified === true };
}

// Replaces the whole verified field (`runtimeId`, value exactly `expected`) with `replacement`.
export async function replaceFieldInWindow({ target, runtimeId, expected, replacement }) {
  if (!Number.isSafeInteger(target) || target <= 0) throw new Error('The original text field is no longer available.');
  if (typeof expected !== 'string' || typeof runtimeId !== 'string' || !runtimeId) throw new Error('The original text field could not be verified.');
  const result = await request('replace-field', target, [runtimeId, expected, replacement]);
  return { detail: unb64(result.detail) };
}

// Replaces individual spans inside a rich editor, leaving the rest of the document untouched.
// spans: [{ before, original, after, replacement }] in document order. Returns
// { applied, total, problem }: spans after the first one that cannot be verified are skipped.
export async function replaceSpansInWindow({ target, runtimeId, spans }) {
  if (!Number.isSafeInteger(target) || target <= 0) throw new Error('The original text field is no longer available.');
  if (typeof runtimeId !== 'string' || !runtimeId) throw new Error('The original text field could not be verified.');
  if (!Array.isArray(spans) || !spans.length) throw new Error('There are no changes to apply.');
  const forbidden = /[\u0001\u0002]/;
  if (spans.some((span) => [span.before, span.original, span.after, span.replacement].some((value) => typeof value !== 'string' || forbidden.test(value)) || !span.original)) {
    throw new Error('These changes cannot be applied here. Use Copy instead.');
  }
  // Last to first, so applying one change never moves the text of the next.
  const payload = [...spans].reverse().map((span) => [span.before, span.original, span.after, span.replacement].join('\u0001')).join('\u0002');
  const result = await request('replace-spans', target, [runtimeId, payload], REQUEST_TIMEOUT_MS + spans.length * 2_000);
  return { applied: result.applied, total: result.total, problem: unb64(result.problem) };
}

// Screen rectangles (physical pixels, [x, y, width, height]) of each span's original words in the
// focused editor of `target`. spans: [{ before, original, after }]. Read-only. A span that cannot
// be located exactly returns an empty list.
export async function wordBoundsInWindow({ target, runtimeId, spans }) {
  if (!Number.isSafeInteger(target) || target <= 0 || typeof runtimeId !== 'string' || !runtimeId) return spans.map(() => []);
  const forbidden = /[\u0001\u0002]/;
  const usable = spans.map((span) => [span.before, span.original, span.after].every((value) => typeof value === 'string' && !forbidden.test(value)) && span.original);
  const payload = spans.filter((_, index) => usable[index]).map((span) => [span.before, span.original, span.after].join('\u0001')).join('\u0002');
  if (!payload) return spans.map(() => []);
  const result = await request('word-bounds', target, [runtimeId, payload]);
  const bounds = Array.isArray(result.bounds) ? result.bounds : [];
  let next = 0;
  return spans.map((_, index) => (usable[index] ? (bounds[next++] || []) : []));
}
