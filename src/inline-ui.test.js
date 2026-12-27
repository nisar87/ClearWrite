import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createInlineUi } from './inline-ui.js';
import { findingId } from './review-flow.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const finding = (start, original, to) => ({ start, end: start + original.length, original, kind: 'Grammar', edits: [{ start, end: start + original.length, text: to }], choice: 0, ignored: false });

function setup(t) {
  const windows = [];
  class FakeWindow {
    constructor(options) {
      this.visible = false; this.sent = []; this.bounds = { x: 0, y: 0, width: options.width, height: options.height };
      this.webContents = { on() {}, isLoading: () => false, once() {}, send: (channel, payload) => this.sent.push(payload) };
      windows.push(this);
    }
    setAlwaysOnTop() {} setIgnoreMouseEvents() {} destroy() {} isDestroyed() { return false; }
    loadFile(file) { this.file = file.split(/[\\/]/).pop(); return Promise.resolve(); }
    isVisible() { return this.visible; } showInactive() { this.visible = true; } hide() { this.visible = false; }
    getBounds() { return this.bounds; } setBounds(bounds) { this.bounds = bounds; }
  }
  const field = { key: 'one', revision: 1, transient: false, findings: [finding(10, 'recieve', 'receive')], badge: { status: 'issues', count: 1 } };
  let measured = 0;
  const ui = createInlineUi({
    root: 'app', BrowserWindow: FakeWindow,
    screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), screenToDipRect: (_, rect) => rect },
    context: () => ({
      ...field, appName: 'editor', snapshot: { runtimeId: '1', reader: 'text', target: 5 }, rect: { x: 100, y: 100, width: 500, height: 300 },
      editing: false, style: 'inline', showUnderlines: true, identify: findingId, describe: (item) => ({ id: findingId(item), original: item.original }), list: () => ({ items: [] }),
      locators: () => field.findings.map((item, index) => ({ index, original: item.original })),
    }),
    measure: async ({ spans }) => { measured += 1; return spans.map((span) => (span.original === 'recieve' ? [[400, 200, 50, 20]] : [[100, 200, 50, 20]])); },
  });
  t.after(() => ui.dispose());
  return { ui, field, measured: () => measured, win: (file) => windows.find((entry) => entry.file === file) };
}

test('an open card stays with its finding when a newer result adds one before it', async (t) => {
  const { ui, field, win } = setup(t);
  ui.update();
  await sleep(20);
  ui.openCard(0);
  const card = win('card.html');
  assert.equal(card.sent.at(-1).opened, true, 'opening tells the page to start fresh');
  assert.equal(card.sent.at(-1).finding.original, 'recieve');
  field.findings = [finding(0, 'Their', 'There'), ...field.findings];
  ui.update();
  await sleep(20);
  assert.equal(card.sent.at(-1).finding.original, 'recieve');
  assert.equal(card.sent.at(-1).index, 1);
  field.findings = [field.findings[0]];
  ui.update();
  assert.equal(card.visible, false, 'a fix that no longer exists closes its card');
});

test('underlines keep following the text after focus briefly disappears', async (t) => {
  const { ui, field, measured } = setup(t);
  ui.update();
  await sleep(20);
  field.transient = true;
  ui.update();
  await sleep(350);
  field.transient = false;
  ui.update();
  const before = measured();
  await sleep(700);
  assert.ok(measured() - before >= 2);
});

test('the widget does not carry a count from one field to the next', (t) => {
  const { ui, field, win } = setup(t);
  field.badge = { status: 'issues', count: 3 };
  ui.update();
  Object.assign(field, { key: 'two', revision: 2, findings: [], badge: { status: 'checking', count: 0 } });
  ui.update();
  assert.equal(win('badge.html').sent.at(-1).previousCount, 0);
});
