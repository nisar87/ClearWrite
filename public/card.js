// The suggestion popup. Two modes in one window that never takes focus:
//   card: one suggestion beside an underlined word.
//   list: every suggestion for the field, opened from the corner widget.
// States are pushed while the pointer is over the window, so nothing under it may move: rows are
// updated in place, a finished row keeps its space, and the window keeps its height until the
// pointer leaves.
const api = window.clearWrite;
const $ = (id) => document.getElementById(id);

const KIND = { Spelling: 'Spelling', Learned: 'Your usual change', Grammar: 'Grammar', 'AI-check': 'Check the meaning', AI: 'Suggestion' };
const GUARD_MS = 350;

let state = null;
let inside = false;
// Rows under the pointer keep their place; `rows` is in display order.
let rows = [];
let expanded = null;
let userToggled = false;
let overRows = false;
let frozenHeight = 0;
let guardUntil = 0;
let cardKey = '';

// ---------------------------------------------------------------- helpers
const kindLabel = (kind) => KIND[kind] || (kind ? kind.replace(/([a-z])([A-Z])/g, '$1 $2') : 'Suggestion');
const kindClass = (kind) => (kind === 'Spelling' ? 'spelling' : kind === 'Learned' ? 'learned' : 'grammar');
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function setText(node, value) { if (node.textContent !== value) node.textContent = value; }
function setHidden(node, value) { if (node.hidden !== value) node.hidden = value; }

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = element('button', className, text);
  node.type = 'button';
  return node;
}

function icon(name) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('class', 'icon');
  node.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${name}`);
  node.append(use);
  return node;
}

function optionLabel(finding, option) {
  const label = finding.suggestions?.[option] ?? finding.edits?.[option]?.text ?? '';
  if (label.trim()) return label;
  return label === ' ' ? 'One space' : label ? 'Space' : 'Remove';
}

function originalLabel(finding) {
  const original = finding.original || '';
  return original && !original.trim() ? '␣'.repeat([...original].length) : original;
}

function errorText(error) {
  return String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}

async function call(name, ...args) {
  if (typeof api?.[name] !== 'function') throw new Error('This action is not available. Restart ClearWrite and try again.');
  return api[name](...args);
}
function send(name, ...args) { call(name, ...args).catch(() => { }); }

// Shortens the surrounding text to whole words, so that the change itself stays on one line
// where possible.
function trimContext(finding, room) {
  const lead = (finding.lead || '').replace(/\s+/g, ' ');
  const tail = (finding.tail || '').replace(/\s+/g, ' ');
  const left = Math.max(0, room - [...originalLabel(finding)].length - [...optionLabel(finding, 0)].length);
  const leadRoom = Math.max(Math.floor(left * 0.45), left - [...tail].length);
  const short = takeWords(lead.match(/\s*\S+\s*$|\S+\s*/g) || [], leadRoom, true);
  return { lead: short, tail: takeWords(tail.match(/\s*\S+|\s+$/g) || [], left - [...short].length, false) };
}

function takeWords(words, room, fromEnd) {
  const kept = [];
  let used = 0;
  const queue = fromEnd ? [...words].reverse() : words;
  for (const word of queue) {
    const size = [...word].length;
    if (used + size > room) break;
    used += size;
    kept.push(word);
  }
  if (!kept.length) return '';
  const cut = kept.length < words.length;
  if (fromEnd) return `${cut ? '… ' : ''}${kept.reverse().join('')}`;
  return `${kept.join('')}${cut ? '…' : ''}`;
}

// ---------------------------------------------------------------- window size
function activePopup() { return state?.mode === 'list' ? $('list') : $('card'); }

function reportHeight() {
  const popup = activePopup();
  if (popup.hidden) return;
  // The popup has a small margin on each side for its shadow.
  send('cardResize', Math.ceil(popup.getBoundingClientRect().height) + 12);
}

function setFrozen(height) {
  frozenHeight = height;
  $('list').style.height = height ? `${height}px` : '';
}

// ---------------------------------------------------------------- one suggestion
let cardBusy = false;

function renderCard() {
  const finding = state.finding;
  const key = JSON.stringify([state.index, finding, state.canApply]);
  if (key === cardKey) return;
  cardKey = key;
  setText($('card-error'), '');
  setText($('card-kind'), kindLabel(finding.kind));
  $('card-kind').className = `card-kind ${kindClass(finding.kind)}`;
  setText($('card-message'), finding.message || '');
  const context = trimContext(finding, 44);
  const change = [element('span', 'context', context.lead)];
  if (originalLabel(finding)) change.push(element('del', kindClass(finding.kind), originalLabel(finding)));
  change.push(element('span', 'context', context.tail));
  $('card-change').replaceChildren(...change);
  const copyOnly = state.canApply === false;
  $('card-options').replaceChildren(...(copyOnly ? [copyButton()] : (finding.edits || []).map((_edit, option) => {
    const node = button(option ? 'option' : 'option main', optionLabel(finding, option));
    node.setAttribute('aria-label', changeLabel(finding, option));
    node.addEventListener('click', () => cardAction(() => call('cardApply', state.finding.id, option)));
    return node;
  })));
  setHidden($('card-add'), finding.kind !== 'Spelling');
}

function copyButton() {
  const node = button('option main', 'Copy corrected text');
  node.addEventListener('click', () => cardAction(() => call('cardCopyAll')));
  return node;
}

function changeLabel(finding, option) {
  const label = optionLabel(finding, option);
  const original = originalLabel(finding);
  if (label === 'Remove') return `Remove “${original}”`;
  return original ? `Replace “${original}” with “${label}”` : `Insert “${label}”`;
}

async function cardAction(action) {
  if (cardBusy) return;
  cardBusy = true;
  $('card').classList.add('busy');
  setText($('card-error'), '');
  try { await action(); }
  catch (error) { setText($('card-error'), errorText(error)); }
  finally {
    cardBusy = false;
    $('card').classList.remove('busy');
    if (state?.mode !== 'list') reportHeight();
  }
}

// ---------------------------------------------------------------- list rows
const exactKey = (finding) => JSON.stringify([finding.kind, finding.original, finding.lead, finding.tail, finding.edits?.[0]?.text]);
const looseKey = (finding) => JSON.stringify([finding.kind, finding.original, finding.edits?.[0]?.text]);

function createRow(item) {
  const row = { item, doneAs: '', done: false, busy: false, drawn: '' };
  row.node = element('div', 'row');
  row.node.setAttribute('role', 'listitem');
  row.line = element('div', 'row-line');
  row.dot = element('span', 'dot');
  row.dot.setAttribute('aria-hidden', 'true');
  row.text = element('div', 'row-text');
  row.lead = element('span', 'context');
  row.del = element('del');
  row.apply = button('apply');
  row.tail = element('span', 'context');
  row.text.append(row.lead, row.del, row.apply, row.tail);
  row.toggle = button('icon-button chevron');
  row.toggle.append(icon('i-chevron'));
  row.dismiss = button('icon-button');
  row.dismiss.append(icon('i-close'));
  row.line.append(row.dot, row.text, row.toggle, row.dismiss);
  row.detail = element('div', 'row-detail');
  row.reason = element('p', 'reason');
  row.options = element('div', 'row-options');
  row.detail.append(row.reason, row.options);
  row.node.append(row.line, row.detail);

  row.apply.addEventListener('click', (event) => { event.stopPropagation(); applyRow(row, 0); });
  row.dismiss.addEventListener('click', (event) => {
    event.stopPropagation();
    rowAction(row, 'Dismissed', () => call('cardIgnore', row.item.finding.id));
  });
  // The whole line opens the reason; the chevron is the same action as a labelled button.
  row.line.addEventListener('click', () => toggleRow(row));
  return row;
}

function applyRow(row, option) {
  if (state.canApply === false) return;
  rowAction(row, 'Fixed', () => call('cardApply', row.item.finding.id, option));
}

function drawRow(row) {
  const { finding } = row.item;
  const copyOnly = state.canApply === false;
  const drawn = JSON.stringify([finding, copyOnly]);
  if (drawn === row.drawn) return;
  row.drawn = drawn;
  const context = trimContext(finding, 35);
  const kind = kindClass(finding.kind);
  const editable = (finding.edits || []).length > 0;
  row.dot.className = `dot ${kind}`;
  setText(row.lead, context.lead);
  row.del.className = kind;
  setText(row.del, originalLabel(finding));
  setHidden(row.del, !originalLabel(finding));
  setHidden(row.apply, !editable);
  setText(row.apply, editable ? optionLabel(finding, 0) : '');
  row.apply.setAttribute('aria-label', changeLabel(finding, 0));
  row.apply.classList.toggle('plain', copyOnly);
  row.apply.disabled = copyOnly;
  setText(row.tail, context.tail);
  const name = originalLabel(finding) || optionLabel(finding, 0);
  row.toggle.setAttribute('aria-label', `Why “${name}”?`);
  row.dismiss.setAttribute('aria-label', `Dismiss “${name}”`);

  const reason = [element('b', kind, kindLabel(finding.kind)), document.createTextNode(finding.message ? ` · ${finding.message}` : '')];
  if (finding.confidence === 'review') reason.push(element('span', 'review', 'Check this one yourself; “Fix all” leaves it alone.'));
  row.reason.replaceChildren(...reason);
  const options = copyOnly ? [] : (finding.edits || []).slice(1).map((_edit, position) => {
    const node = button('option', optionLabel(finding, position + 1));
    node.setAttribute('aria-label', changeLabel(finding, position + 1));
    node.addEventListener('click', () => applyRow(row, position + 1));
    return node;
  });
  if (options.length) options.unshift(element('span', 'or', 'Or'));
  if (finding.kind === 'Spelling') {
    const add = button('link-button', 'Add to dictionary');
    add.addEventListener('click', () => rowAction(row, 'Added to dictionary', () => call('cardAddWord', row.item.finding.original)));
    options.push(add);
  }
  row.options.replaceChildren(...options);
  setHidden(row.options, !options.length);
}

function syncExpanded() {
  for (const row of rows) {
    const open = row === expanded && !row.done;
    row.node.classList.toggle('open', open);
    row.toggle.setAttribute('aria-expanded', String(open));
    setHidden(row.detail, !open);
  }
}

function toggleRow(row) {
  if (row.done || row.busy) return;
  userToggled = true;
  expanded = expanded === row ? null : row;
  syncExpanded();
  // Opening a row can move the ones below it: ignore a second click of a double-click.
  guardUntil = performance.now() + GUARD_MS;
  if (expanded) row.node.scrollIntoView({ block: 'nearest' });
}

async function rowAction(row, doneAs, action) {
  if (row.busy || row.done || performance.now() < guardUntil) return;
  row.busy = true;
  row.doneAs = doneAs;
  row.node.classList.add('busy');
  hideError();
  try { await action(); }
  catch (error) { row.doneAs = ''; showError(error); }
  finally {
    row.busy = false;
    row.node.classList.remove('busy');
  }
}

// A finished row keeps its space while the pointer is over the list, so the next row does not
// slide under the pointer and get clicked by accident.
function finishRow(row) {
  if (row.done) return;
  const height = row.node.getBoundingClientRect().height;
  row.done = true;
  if (expanded === row) expanded = null;
  const label = element('span', 'done-label', row.doneAs || 'Done');
  label.prepend(icon('i-check'));
  row.node.className = 'row done';
  row.node.style.height = `${height}px`;
  row.node.replaceChildren(label);
}

function reconcileRows(items) {
  const waiting = rows.filter((row) => !row.done);
  const matched = new Map();
  // Fixing a neighbour changes the words around a finding, so fall back to the change itself.
  for (const keyOf of [exactKey, looseKey]) {
    for (const item of items) {
      if (matched.has(item)) continue;
      const at = waiting.findIndex((row) => keyOf(row.item.finding) === keyOf(item.finding));
      if (at >= 0) matched.set(item, waiting.splice(at, 1)[0]);
    }
  }
  const next = items.map((item) => {
    const row = matched.get(item) || createRow(item);
    row.item = item;
    drawRow(row);
    return row;
  });
  if (overRows) {
    waiting.forEach(finishRow);
    const kept = rows.filter((row) => row.done || next.includes(row));
    rows = [...kept, ...next.filter((row) => !kept.includes(row))];
  } else {
    rows = next;
  }
  if (expanded && !rows.includes(expanded)) expanded = null;
  if (!expanded && !userToggled && !overRows) expanded = rows[0] || null;
  const host = $('list-rows');
  for (const node of [...host.children]) if (!rows.some((row) => row.node === node)) node.remove();
  rows.forEach((row, position) => { if (host.children[position] !== row.node) host.insertBefore(row.node, host.children[position] || null); });
  syncExpanded();
  reserveDetail();
}

// Room for the tallest reason, so opening another row does not resize the window.
function reserveDetail() {
  const host = $('list-rows');
  host.style.minHeight = '';
  if (rows.length < 2 || rows.length > 6) return;
  let lines = 0;
  let tallest = 0;
  for (const row of rows) {
    if (row.done) { lines += row.node.getBoundingClientRect().height; continue; }
    const wasHidden = row.detail.hidden;
    row.detail.hidden = false;
    const detail = row.detail.getBoundingClientRect().height;
    row.detail.hidden = wasHidden;
    lines += row.line.getBoundingClientRect().height + 1;
    tallest = Math.max(tallest, detail);
  }
  host.style.minHeight = `${Math.min(260, Math.ceil(lines + tallest))}px`;
}

// ---------------------------------------------------------------- list
function view() {
  if (state.status === 'clear') return 'clear';
  if (state.items?.length) return 'items';
  return state.status === 'issues' ? 'other' : state.status;
}

const EMPTY = {
  clear: ['Looks good', 'No mistakes found in this text.'],
  checking: ['Checking your writing…', 'Suggestions appear here in a moment.'],
  error: ['Couldn’t check this text', 'ClearWrite tries again when you edit it.'],
  other: ['A suggestion is ready', 'Open ClearWrite to review it.'],
};

let lastView = '';

function renderList() {
  const items = state.items || [];
  const current = view();
  const showing = current === 'items';
  if (current !== lastView) {
    // Different content altogether: let the window take the size it needs.
    if (showing || !inside) setFrozen(0);
    if (lastView) guardUntil = performance.now() + GUARD_MS;
    lastView = current;
  }
  const mainTitle = showing ? plural(items.length, 'suggestion') : EMPTY[current]?.[0] || EMPTY.other[0];
  setText($('list-title'), showing ? mainTitle : 'ClearWrite');
  const progress = state.checkingMore ? 'Still looking for more…' : showing && state.status === 'checking' ? 'Checking…' : '';
  setText($('list-sub'), progress || state.appLabel || '');
  $('list-sub').classList.toggle('progress', Boolean(progress));

  const copyOnly = state.canApply === false;
  const safe = Math.max(0, Number(state.safeCount) || 0);
  const canFix = showing && (copyOnly || safe > 0);
  const fix = $('list-fix');
  if (canFix) setText(fix, copyOnly ? 'Copy corrected text' : `Fix all (${safe})`);
  // While the pointer is here the button leaves its space behind, so Undo cannot slide under it.
  setHidden(fix, !canFix && !(inside && !fix.hidden));
  fix.classList.toggle('reserved', !canFix);
  fix.disabled = !canFix;
  setHidden($('list-undo'), !state.canUndo);
  setHidden($('list-note'), !(showing && copyOnly));

  setHidden($('list-rows'), !showing);
  if (showing) reconcileRows(items);
  else { rows = []; expanded = null; overRows = false; $('list-rows').replaceChildren(); }

  setHidden($('list-empty'), showing);
  if (!showing) {
    const [title, detail] = EMPTY[current] || EMPTY.other;
    $('list-empty').className = `list-empty ${current}`;
    setText($('list-empty-title'), title);
    setText($('list-empty-detail'), state.detail || detail);
    setHidden($('list-empty-icon'), current === 'other');
    $('list-empty-icon').querySelector('use').setAttribute('href', current === 'error' ? '#i-alert' : '#i-check');
    setHidden($('list-empty-open'), !['error', 'other'].includes(current));
  }

  document.querySelectorAll('.rewrite-button').forEach((node) => { node.disabled = !state.aiReady || rewriting; });
  setHidden($('list-hint'), Boolean(state.aiReady));
  if (inside && !frozenHeight) setFrozen($('list').getBoundingClientRect().height);
}

function showError(error) {
  setText($('list-error-text'), errorText(error));
  setHidden($('list-error'), false);
}
function hideError() { setHidden($('list-error'), true); setText($('list-error-text'), ''); }

let listBusy = false;
async function listAction(node, action) {
  if (listBusy || performance.now() < guardUntil) return;
  listBusy = true;
  node.classList.add('busy');
  hideError();
  closeMenu();
  try { await action(); }
  catch (error) { showError(error); }
  finally { listBusy = false; node.classList.remove('busy'); }
}

let rewriting = false;
async function rewrite(node) {
  if (rewriting) return;
  rewriting = true;
  document.querySelectorAll('.rewrite-button').forEach((item) => { item.disabled = true; });
  await listAction(node, () => call('cardTransform', node.dataset.action));
  rewriting = false;
  document.querySelectorAll('.rewrite-button').forEach((item) => { item.disabled = !state?.aiReady; });
}

function closeMenu() {
  setHidden($('list-menu'), true);
  $('list-more').setAttribute('aria-expanded', 'false');
}

// ---------------------------------------------------------------- pointer
function enter() {
  inside = true;
  if (state?.mode === 'list' && !$('list').hidden) setFrozen($('list').getBoundingClientRect().height);
  send('cardHover', true);
}

// The pointer left: tidy finished rows and let the window fit its content again.
function settle() {
  inside = false;
  overRows = false;
  setFrozen(0);
  if (state?.mode === 'list') { renderList(); reportHeight(); }
}

document.addEventListener('mouseenter', enter);
document.addEventListener('mouseleave', () => {
  closeMenu();
  settle();
  send('cardHover', false);
});
$('list-rows').addEventListener('mouseenter', () => { overRows = true; });
$('list-rows').addEventListener('mouseleave', () => {
  overRows = false;
  if (state?.mode === 'list' && rows.some((row) => row.done)) renderList();
});
// Hiding the window can swallow the leave event; the next opening starts fresh.
function resetPopup() {
  inside = false;
  overRows = false;
  userToggled = false;
  expanded = null;
  cardKey = '';
  closeMenu();
  hideError();
  setFrozen(0);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) resetPopup(); });
// The window never has focus, so keep a click from starting a text selection or a focus ring.
document.addEventListener('mousedown', (event) => event.preventDefault());

// ---------------------------------------------------------------- wiring
$('card-close').addEventListener('click', () => send('cardClose'));
$('card-ignore').addEventListener('click', () => cardAction(() => call('cardIgnore', state.finding.id)));
$('card-add').addEventListener('click', () => cardAction(() => call('cardAddWord', state.finding.original)));
$('card-all').addEventListener('click', () => cardAction(() => call('cardOpenPanel', state.index)));

$('list-close').addEventListener('click', () => send('cardClose'));
$('list-fix').addEventListener('click', (event) => listAction(event.currentTarget, () => call(state.canApply === false ? 'cardCopyAll' : 'cardFixAll')));
$('list-undo').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardUndo')));
$('list-empty-open').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardOpenPanel')));
$('list-error-close').addEventListener('click', hideError);
$('list-hint-open').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardOpenSettings', 'ai')));
document.querySelectorAll('.rewrite-button').forEach((node) => node.addEventListener('click', () => rewrite(node)));
$('list-more').addEventListener('click', (event) => {
  event.stopPropagation();
  const open = $('list-menu').hidden;
  setHidden($('list-menu'), !open);
  $('list-more').setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (event) => { if (!event.target.closest('#list-menu')) closeMenu(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMenu(); });
$('menu-pause').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardPauseApp')));
$('menu-open').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardOpenPanel')));
$('menu-settings').addEventListener('click', (event) => listAction(event.currentTarget, () => call('cardOpenSettings')));

function render(next) {
  if (!next || (next.mode !== 'list' && !next.finding)) return;
  if (next.opened) resetPopup();
  const switched = Boolean(state) && (state.mode === 'list') !== (next.mode === 'list');
  state = next;
  const list = state.mode === 'list';
  if (switched) {
    lastView = '';
    userToggled = false;
    expanded = null;
    setFrozen(0);
    closeMenu();
    hideError();
    cardKey = '';
  }
  setHidden($('card'), list);
  setHidden($('list'), !list);
  if (list) renderList(); else renderCard();
  reportHeight();
}

api?.onCard(render);
