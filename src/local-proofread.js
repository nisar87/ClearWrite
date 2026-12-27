import { Worker } from 'node:worker_threads';

let worker;
// Checks in a row that failed or never answered. Two mean the checker is stuck or broken, so it is
// replaced. Until it has answered once it may simply still be loading, so it gets longer.
let failures = 0;
let answered = false;
const pending = new Map();
// Increases with every request: the worker serves the newest one first.
let nextId = 1;
// Dialect and personal-dictionary words, re-sent whenever the worker (re)starts.
let config = { dialect: 'american', words: [] };

function noteFailure() {
  failures += 1;
  if (failures < (answered ? 2 : 4)) return;
  failures = 0;
  const broken = worker;
  worker = undefined;
  answered = false;
  for (const request of pending.values()) {
    clearTimeout(request.timeout);
    request.release?.();
    request.reject(new Error('The on-device proofreader was restarted. Keep typing to check again.'));
  }
  pending.clear();
  void broken?.terminate();
}

function getWorker() {
  if (worker) return worker;
  const current = new Worker(new URL('./local-proofread-worker.js', import.meta.url));
  worker = current;
  worker.unref();
  worker.postMessage({ type: 'configure', ...config });
  worker.on('message', (message) => {
    if (message.type === 'ready' || message.type === 'configured') return;
    const request = pending.get(message.id);
    if (!request) return;
    if (message.type === 'partial') {
      request.partial = message.result;
      try { request.onPartial?.(message.result); } catch { /* The caller's display problem must not end the check. */ }
      return;
    }
    pending.delete(message.id);
    request.release?.();
    clearTimeout(request.timeout);
    answered = true;
    if (message.error) { request.reject(new Error(message.error)); noteFailure(); return; }
    failures = 0;
    request.resolve(message.result);
  });
  worker.on('error', (error) => {
    if (worker !== current) return;
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(error);
    }
    pending.clear();
    worker = undefined;
  });
  worker.on('exit', (code) => {
    if (worker !== current) return;
    if (code !== 0) {
      for (const request of pending.values()) {
        clearTimeout(request.timeout);
        request.reject(new Error('The on-device proofreader stopped unexpectedly.'));
      }
      pending.clear();
    }
    worker = undefined;
  });
  return worker;
}

// Checks a text on this device. Resolves { supported, correctedText, findings, reason }.
//   onPartial(result): called once with the spelling and rule findings, before the slower grammar
//     models have finished (not called when the text is skipped).
//   `complete: false` on a result: a grammar model was still loading or too slow, so checking the
//     same text again later may find more. Do not cache it.
//   signal: abandons the check; the promise rejects with the signal's reason (an AbortError).
export function proofreadLocally(text, { onPartial, signal } = {}) {
  if (typeof text !== 'string') return Promise.reject(new Error('Text must be plain text.'));
  if (text.length > 6000) return Promise.reject(new Error('Text is too long for the on-device check.'));
  if (signal?.aborted) return Promise.reject(signal.reason);
  const id = nextId;
  nextId += 1;
  return new Promise((resolve, reject) => {
    const abort = () => {
      if (!pending.delete(id)) return;
      clearTimeout(timeout);
      worker?.postMessage({ type: 'cancel', id });
      reject(signal.reason);
    };
    const release = () => signal?.removeEventListener('abort', abort);
    const timeout = setTimeout(() => {
      const { partial } = pending.get(id) || {};
      pending.delete(id);
      release();
      worker?.postMessage({ type: 'cancel', id });
      // The grammar models are too slow today: what was found without them is still right.
      if (partial) { resolve({ ...partial, partial: undefined, complete: false }); return; }
      reject(new Error('The on-device proofreader took too long.'));
      noteFailure();
    }, 30_000);
    signal?.addEventListener('abort', abort, { once: true });
    pending.set(id, { resolve, reject, timeout, onPartial, release });
    try { getWorker().postMessage({ id, text }); }
    catch (error) {
      pending.delete(id);
      release();
      clearTimeout(timeout);
      reject(error);
    }
  });
}

// Applies the English dialect and the personal dictionary to the on-device checker.
export function configureLocalProofreader({ dialect, words } = {}) {
  config = {
    dialect: typeof dialect === 'string' ? dialect : config.dialect,
    words: Array.isArray(words) ? words.filter((word) => typeof word === 'string') : config.words,
  };
  worker?.postMessage({ type: 'configure', ...config });
}

export function stopLocalProofreader() {
  for (const request of pending.values()) {
    clearTimeout(request.timeout);
    request.reject(new Error('The on-device proofreader is shutting down.'));
  }
  pending.clear();
  void worker?.terminate();
  worker = undefined;
}

// Whether the on-device grammar model loaded in the worker ({ available, name } or { available: false, error }).
export function localGrammarModelStatus() {
  const id = nextId;
  nextId += 1;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('The on-device proofreader took too long.')); }, 60_000);
    pending.set(id, { resolve, reject, timeout });
    getWorker().postMessage({ type: 'model-status', id });
  });
}
