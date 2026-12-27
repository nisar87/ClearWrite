// End-to-end test of the real app: starts ClearWrite from source with its own temporary data
// folder, types mistakes into a test-owned Chromium editor, and checks what a writer would see and
// click. Only the test editor is monitored (allowlist), checking is on-device, updates are off.
// Requires an unlocked interactive desktop; a small window takes focus for under a minute.
// Run with: npm run test:app
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = fileURLToPath(new URL('..', import.meta.url));
const electron = createRequire(import.meta.url)('electron');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let folder;
let app;
let editor;
let port;
const answers = [];

async function until(check, message, timeout = 10_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await check(); if (last) return last; } catch (error) { last = error.message; }
    await sleep(60);
  }
  throw new Error(`${message} (last: ${JSON.stringify(last)})`);
}

const ask = (message) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`The test editor did not answer: ${message.action}`)), 8000);
  answers.push((value) => { clearTimeout(timer); if (value.error) reject(new Error(value.error)); else resolve(value); });
  editor.send(message);
});

// Runs JavaScript in one of ClearWrite's own windows through the DevTools protocol.
async function inPage(page, expression) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const target = targets.find((item) => item.url.endsWith(`/${page}`));
  if (!target) return undefined;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const giveUp = setTimeout(() => socket.close(), 5000);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('DevTools connection failed')); });
  try {
    return await new Promise((resolve, reject) => {
      socket.onclose = () => reject(new Error('DevTools did not answer'));
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        const { result, exceptionDetails } = message.result;
        if (exceptionDetails) reject(new Error(exceptionDetails.exception?.description || exceptionDetails.text)); else resolve(result.value);
      };
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  } finally { clearTimeout(giveUp); socket.close(); }
}
// What ClearWrite shows right now: { widget: { status, count } | null, popup, underlines }.
const status = () => inPage('assistant.html', 'window.clearWrite.inlineStatus()');
const widgetIs = async (wanted, message, timeout) => {
  let last;
  await until(async () => { last = await status(); return last?.widget?.status === wanted && last; }, message, timeout).catch(async (error) => { const seen = /app=electron/.test(await readFile(path.join(folder, 'app/startup.log'), 'utf8'));
    throw new Error(`${error.message} ${JSON.stringify(last)}${seen ? '' : ' (the test editor never came to the front: leave the PC alone during this test)'}`); });
  return last;
};
const read = async (field) => (await ask({ action: 'read', field })).text;

before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'clearwrite-flow-'));
  const data = path.join(folder, 'app');
  await mkdir(data, { recursive: true });
  await writeFile(path.join(data, 'preferences.json'), JSON.stringify({
    privacyDefaultsVersion: 1, monitorEnabled: true, restrictToAllowedApps: true, allowedApps: ['electron'], proofreadingMode: 'offline',
    englishDialect: 'american', automaticUpdates: false, shortcut: 'CommandOrControl+Alt+Shift+F11', suggestionStyle: 'inline',
  }));
  port = await new Promise((resolve) => { const server = createServer().listen(0, '127.0.0.1', () => { const free = server.address().port; server.close(() => resolve(free)); }); });
  app = spawn(electron, ['.', '--quiet', `--remote-debugging-port=${port}`], { cwd: root, stdio: 'ignore', env: { ...process.env, CLEARWRITE_DATA_DIR: data, CLEARWRITE_DICTIONARY_DIR: data } });
  editor = spawn(electron, [path.join(root, 'scripts/app-flow-editor.cjs')], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, EDITOR_DATA_DIR: path.join(folder, 'editor') } });
  let ready = false;
  editor.on('message', (value) => { if (value.ready) ready = true; else answers.shift()?.(value); });
  await until(() => ready, 'The test editor did not open', 20_000);
  const log = () => readFile(path.join(data, 'startup.log'), 'utf8');
  await until(async () => /on-device proofreader ready/.test(await log()) && /input helper ready/.test(await log()) && /focus monitor reader ready/.test(await log()), 'ClearWrite did not finish starting', 60_000);
});

after(async () => {
  try { editor?.send({ action: 'exit' }); } catch { /* already closed */ }
  app?.kill();
  await sleep(1500);
  editor?.kill();
  if (process.env.KEEP_FLOW_DATA) console.log(`flow data kept in ${folder}`);
  else await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
});

async function startIn(field) {
  await inPage('assistant.html', 'window.clearWrite.cardClose()');
  assert.equal((await ask({ action: 'focus', field })).focused, true, 'The test editor could not take focus (is the desktop locked?)');
  await ask({ action: 'clear', field });
  await until(async () => !(await status())?.widget, 'The widget did not clear for an empty field');
  await sleep(400);
}

for (const field of ['plain', 'rich']) {
  test(`${field} field: mistakes appear quickly, one click fixes one, Fix all fixes the rest`, async () => {
    await startIn(field);
    const started = Date.now();
    await ask({ action: 'type', text: 'I recieve teh adress every week. ' });
    await widgetIs('issues', 'The widget never showed the mistakes');
    console.log(`  ${field}: widget after ${Date.now() - started} ms`);
    await until(async () => (await status()).underlines > 0, 'Underlines never appeared', 4000).then(
      () => console.log(`  ${field}: underlines after ${Date.now() - started} ms`),
      () => console.log(`  ${field}: this editor reported no word positions`));
    await inPage('badge.html', `document.getElementById('badge').click()`);
    await until(async () => (await status()).popup === 'list', 'The list did not open');
    const listed = await until(() => inPage('card.html', `document.body.innerText.includes('address') && document.body.innerText`), 'The list does not show the fixes');
    assert.match(listed, /adress/);
    // One fix: only that word changes and the other mistakes are still counted.
    const index = await inPage('card.html', `window.clearWrite.cardApply('10:13:teh', 0).then(() => 'ok', (error) => error.message)`);
    assert.equal(index, 'ok', listed);
    await until(async () => /I recieve the adress every week\./.test(await read(field)), 'The single fix was not applied');
    await widgetIs('issues', 'The remaining mistakes disappeared after one fix');
    assert.equal(await inPage('card.html', `window.clearWrite.cardFixAll().then(() => 'ok', (error) => error.message)`), 'ok');
    await until(async () => /I receive the address every week\./.test(await read(field)), 'Fix all did not fix the rest');
    await widgetIs('clear', 'The widget did not turn green');
  });
}

// Browser engines misplace found text by one character per paragraph above it, and an editor
// without a textbox role is easily missed. The caret must stay where the writer was.
for (const [caret, place] of [[-1, 'end'], [1, 'middle']]) {
  test(`web editor with paragraphs and a list: Fix all keeps the formatting and the caret (${place})`, async () => {
    await startIn('document');
    await ask({ action: 'html', field: 'document', caret, text: '<p>First line is fine.</p><p>I <b>recieve</b> teh <i>report</i> daily.</p><ul><li>She dont agree</li><li>We has two car</li></ul><p>Last line is ok.</p>' });
    await widgetIs('issues', 'The widget never showed the mistakes');
    await until(async () => (await status()).underlines === 5, 'Not every mistake was underlined');
    await inPage('badge.html', `document.getElementById('badge').click()`);
    assert.equal(await inPage('card.html', `window.clearWrite.cardFixAll().then(() => 'ok', (error) => error.message)`), 'ok');
    await ask({ action: 'type', text: ' Typed next.' });
    const html = (await ask({ action: 'read-html', field: 'document' })).text.replaceAll('&nbsp;', ' ');
    const typed = (at) => (at === place ? ' Typed next.' : '');
    assert.equal(html, `<p>First line is fine.</p><p>I <b>receive</b> the <i>report</i> daily.${typed('middle')}</p><ul><li>She doesn't agree</li><li>We have two cars</li></ul><p>Last line is ok.${typed('end')}</p>`);
  });
}

test('a half-typed word is not called a mistake, a finished one is', async () => {
  await startIn('plain');
  await ask({ action: 'type', text: 'Please send me the documnt' });
  await sleep(900);
  assert.notEqual((await status()).widget?.status, 'issues');
  await ask({ action: 'type', text: ' today' });
  await widgetIs('issues', 'The finished word was not flagged');
});

test('earlier mistakes stay marked while typing continues', async () => {
  await startIn('plain');
  await ask({ action: 'type', text: 'Teh report is done. ' });
  await widgetIs('issues', 'The mistake was not flagged');
  const seen = [];
  for (const word of ['We ', 'can ', 'send ', 'it ', 'later ', 'today. ']) { await ask({ action: 'type', text: word }); await sleep(180); seen.push((await status()).widget); }
  assert.ok(seen.every((value) => value), `The widget blinked while typing: ${JSON.stringify(seen)}`);
});

test('text that was already in a field is checked when the field is opened', async () => {
  await startIn('plain');
  await ask({ action: 'set', field: 'rich', text: 'Please chekc the invoice today.' });
  assert.equal((await ask({ action: 'focus', field: 'rich' })).focused, true);
  await widgetIs('issues', 'The existing mistake was not flagged');
});

test('grammar mistakes only the full check can find are shown, and the check ends', async () => {
  await startIn('plain');
  // Spelling is found at once; "have received" and "your email" need the grammar models.
  await ask({ action: 'type', text: "I has recieved you're email yesterday. " });
  await widgetIs('issues', 'The widget never showed the mistakes');
  await until(async () => (await status()).widget?.count >= 3, 'The full check never added its findings', 15_000);
  await inPage('badge.html', `document.getElementById('badge').click()`);
  await until(() => inPage('card.html', `document.body.innerText.includes('your') && !document.body.innerText.includes('Still looking')`), 'The list still says it is looking for more');
});

test('nothing failed behind the scenes', async () => {
  const log = await readFile(path.join(folder, 'app/startup.log'), 'utf8');
  assert.doesNotMatch(log, /crashed|unhandled failure/);
  assert.match(log, /monitor review completed/);
});
