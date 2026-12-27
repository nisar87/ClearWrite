// The suggestion interface drawn over the writer's app: underlines, the corner widget, and one
// popup that shows either a single fix (next to its word) or the whole list (from the widget).
// None of these windows ever takes keyboard focus. This module only shows state and reports
// clicks; checking, applying and settings stay in main.js.
//
// context() describes the current field, or returns null when nothing may be shown:
//   { key, revision, findings, locators(), snapshot, rect, editing, transient, style,
//     showUnderlines, badge: { status, count } | null, list: {...} }
import path from 'node:path';
import * as placement from './inline-popups.js';
import { underlineLayout } from './finding-edits.js';
import { SPAN_READERS } from './monitor-session.js';

const BADGE_SIZE = 30;
const CARD_WIDTH = 320;
const LIST_WIDTH = 360;
const MIN_POPUP_HEIGHT = 80;
const MAX_POPUP_HEIGHT = 460;
// Underlines follow scrolling and moving windows: re-measured often while that is cheap, less
// often in editors that answer slowly.
const FAST_REFRESH_MS = 250;
const SLOW_REFRESH_MS = 900;
const SLOWEST_REFRESH_MS = 10_000;
const SLOW_MEASURE_MS = 60;
// Focus briefly reads as "no field" while apps redraw; the interface waits this long before
// hiding so it does not blink.
const GAP_GRACE_MS = 450;

const sameBounds = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

export function createInlineUi({ root, BrowserWindow, screen, context, measure, log = () => {} }) {
  let overlay;
  let badge;
  let popup;
  let items = [];
  let underlineKey = '';
  let measuring = false;
  let measureAgain = false;
  let disposed = false;
  let refreshTimer;
  let refreshDelay = FAST_REFRESH_MS;
  let gapTimer;
  let lastCount = 0;
  let lastBadge = '';
  let badgeKey = '';
  let lastPopup = '';
  let hovered = -1;
  let showTimer;
  let hideTimer;
  const positionsLogged = new Set();
  // What the popup shows: null, { mode: 'card', index } or { mode: 'list', pinned }.
  let open = null;
  let popupHeight = 0;
  let pointerInPopup = false;
  let pointerOnBadge = false;

  const alive = (win) => Boolean(win && !win.isDestroyed());
  const send = (win, channel, payload) => {
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => { if (alive(win)) win.webContents.send(channel, payload); });
    else win.webContents.send(channel, payload);
  };

  function createWindow(file, { width, height }) {
    const win = new BrowserWindow({
      show: false, width, height, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      focusable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, backgroundColor: '#00000000',
      webPreferences: { preload: path.join(root, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false, spellcheck: false, backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, 'pop-up-menu');
    // A crashed window stays blank for good; without it the next update opens a new one.
    win.webContents.on('render-process-gone', () => { log(`${file} stopped; it will be reopened`); if (!win.isDestroyed()) win.destroy(); });
    void win.loadFile(path.join(root, `../public/${file}`));
    return win;
  }

  const place = (win, bounds) => { if (!sameBounds(win.getBounds(), bounds)) win.setBounds(bounds); };
  const hide = (win) => { if (alive(win) && win.isVisible()) win.hide(); };

  // ----- underlines -----
  // The overlay takes clicks only while the pointer is over an underline; hiding it always
  // resets that, so it can never be left catching clicks meant for the editor.
  function clickThrough() { if (alive(overlay)) overlay.setIgnoreMouseEvents(true, { forward: true }); }
  function hideOverlay() { clickThrough(); hide(overlay); }
  function hideUnderlines() {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    underlineKey = '';
    items = [];
    hovered = -1;
    hideOverlay();
  }

  function underlineTarget() {
    if (disposed) return null;
    const current = context();
    if (!current || !current.showUnderlines || current.transient) return null;
    const { snapshot, findings } = current;
    if (!snapshot?.runtimeId || !SPAN_READERS.includes(snapshot.reader) || !findings.length) return null;
    const locators = current.locators();
    if (!locators.length) return null;
    return { snapshot, findings, locators, identify: current.identify, app: current.appName, key: `${current.revision}|${findings.map((finding) => `${finding.start}${finding.ignored ? 'i' : ''}`).join(',')}` };
  }

  async function refreshUnderlines() {
    if (measuring) { measureAgain = true; return; }
    const target = underlineTarget();
    refreshTimer = undefined;
    if (!target) { if (!context()?.transient) hideUnderlines(); return; }
    measuring = true;
    const started = performance.now();
    try {
      const bounds = await measure({ target: target.snapshot.target, runtimeId: target.snapshot.runtimeId, spans: target.locators });
      // An editor that needs a second to answer is asked at most a fifth of the time.
      const took = performance.now() - started;
      refreshDelay = took > SLOW_MEASURE_MS ? Math.min(SLOWEST_REFRESH_MS, Math.max(SLOW_REFRESH_MS, 4 * took)) : FAST_REFRESH_MS;
      // The text or its fixes may have changed while measuring.
      if (underlineTarget()?.key !== target.key) { measureAgain = true; return; }
      items = target.locators.map((locator, position) => ({
        index: locator.index,
        id: target.identify(target.findings[locator.index]),
        kind: target.findings[locator.index].kind || '',
        rects: (bounds[position] || []).map(([x, y, width, height]) => {
          const dip = screen.screenToDipRect(null, { x, y, width, height });
          return [dip.x, dip.y, dip.width, dip.height];
        }),
      }));
      const layout = underlineLayout(items);
      if (target.app && !positionsLogged.has(target.app)) {
        positionsLogged.add(target.app);
        log(`word positions ${layout ? 'available' : 'unavailable'} (app=${target.app})`);
      }
      if (!layout) { hideOverlay(); return; }
      if (!alive(overlay)) { overlay = createWindow('underlines.html', { width: 10, height: 10 }); clickThrough(); }
      place(overlay, layout.bounds);
      send(overlay, 'underlines:state', { items: layout.items });
      if (!overlay.isVisible()) { clickThrough(); overlay.showInactive(); }
    } catch {
      refreshDelay = Math.min(SLOWEST_REFRESH_MS, Math.max(SLOW_REFRESH_MS, 2 * refreshDelay));
      hideOverlay();
    } finally {
      measuring = false;
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
      const soon = measureAgain && !disposed;
      measureAgain = false;
      if (soon || underlineTarget()) refreshTimer = setTimeout(() => { void refreshUnderlines(); }, soon ? 0 : refreshDelay);
      else hideUnderlines();
    }
  }

  // ----- widget -----
  function updateBadge(current) {
    if (!current?.badge || !current.rect) { hide(badge); lastBadge = ''; return; }
    if (!alive(badge)) { badge = createWindow('badge.html', { width: BADGE_SIZE, height: BADGE_SIZE }); lastBadge = ''; }
    place(badge, placement.badgePlacement(current.rect, screen.getDisplayMatching(current.rect).workArea, BADGE_SIZE));
    if (current.key !== badgeKey) { badgeKey = current.key; lastCount = 0; }
    if (current.badge.status !== 'checking') lastCount = current.badge.count || 0;
    const payload = { ...current.badge, previousCount: lastCount };
    const signature = JSON.stringify(payload);
    if (signature !== lastBadge) { lastBadge = signature; send(badge, 'badge:state', payload); }
    if (!badge.isVisible()) badge.showInactive();
  }

  // ----- popup -----
  function popupBounds(height) {
    if (!open) return null;
    if (open.mode === 'list') {
      if (!alive(badge) || !badge.isVisible()) return null;
      const anchor = badge.getBounds();
      return placement.listPlacement(anchor, screen.getDisplayMatching(anchor).workArea, LIST_WIDTH, height);
    }
    const item = items.find((entry) => entry.id === open.id && entry.rects.length);
    if (!item) return null;
    const word = item.rects[0];
    const area = screen.getDisplayMatching({ x: Math.round(word[0]), y: Math.round(word[1]), width: Math.max(1, Math.round(word[2])), height: Math.max(1, Math.round(word[3])) }).workArea;
    return placement.cardPlacement(word, area, CARD_WIDTH, height);
  }

  function closePopup() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    open = null;
    lastPopup = '';
    pointerInPopup = false;
    hide(popup);
  }

  function popupPayload(current) {
    if (open.mode === 'list') return { mode: 'list', ...current.list() };
    const index = current.findings.findIndex((finding) => current.identify(finding) === open.id);
    const finding = current.findings[index];
    if (index >= 0) open.index = index;
    return finding && !finding.ignored ? { mode: 'card', index, finding: current.describe(finding) } : null;
  }

  function showPopup(next) {
    const current = context();
    if (!current) return;
    clearTimeout(hideTimer);
    clearTimeout(showTimer);
    if (next.mode === 'card') {
      // Only an underline drawn for the current findings may open a card.
      const item = items.find((entry) => entry.index === next.index);
      const finding = current.findings[next.index];
      if (!item || !finding || item.id !== current.identify(finding)) return;
      next = { ...next, id: item.id };
    }
    open = { ...next, key: current.key };
    popupHeight = next.mode === 'list' ? 260 : 150;
    const bounds = popupBounds(popupHeight);
    const payload = bounds && popupPayload(current);
    if (!payload) { closePopup(); return; }
    if (!alive(popup)) popup = createWindow('card.html', { width: bounds.width, height: bounds.height });
    place(popup, bounds);
    lastPopup = JSON.stringify(payload);
    send(popup, 'card:state', { ...payload, opened: true });
    if (!popup.isVisible()) popup.showInactive();
  }

  function updatePopup(current) {
    if (!open) return;
    // Typing or moving to another field puts the popup away; applying a fix does not.
    if (!current || current.key !== open.key || current.editing) { closePopup(); return; }
    const payload = popupPayload(current);
    if (!payload) { closePopup(); return; }
    const signature = JSON.stringify(payload);
    if (signature === lastPopup) return;
    lastPopup = signature;
    send(popup, 'card:state', payload);
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    if (!open || (open.mode === 'list' && open.pinned)) return;
    hideTimer = setTimeout(() => {
      if (pointerInPopup) return;
      if (open?.mode === 'list' ? !pointerOnBadge : hovered !== open?.index) closePopup();
    }, 600);
  }

  // ----- entry points -----
  function hideAll() {
    clearTimeout(gapTimer);
    gapTimer = undefined;
    closePopup();
    hideUnderlines();
    hide(badge);
    lastBadge = '';
  }

  return {
    // Called after every change of the monitored field or its results.
    update() {
      const current = context();
      if (!current) { hideAll(); return; }
      if (current.transient) {
        gapTimer ??= setTimeout(() => { gapTimer = undefined; if (!context() || context().transient) hideAll(); }, GAP_GRACE_MS);
        return;
      }
      clearTimeout(gapTimer);
      gapTimer = undefined;
      updateBadge(current.style === 'inline' ? current : null);
      updatePopup(current);
      const target = underlineTarget();
      if (!target) hideUnderlines();
      else if (target.key !== underlineKey || (!refreshTimer && !measuring)) { underlineKey = target.key; void refreshUnderlines(); }
    },
    hideAll,
    closePopup,
    openCard: (index) => showPopup({ mode: 'card', index }),
    // Hovering an underline for a moment opens its card; a click opens it at once.
    underlineHover(index) {
      hovered = Number.isSafeInteger(index) && index >= 0 ? index : -1;
      if (alive(overlay)) overlay.setIgnoreMouseEvents(!(hovered >= 0 && overlay.isVisible()), { forward: true });
      clearTimeout(showTimer);
      if (context()?.style !== 'inline') return;
      if (hovered < 0) { if (open?.mode === 'card') scheduleHide(); return; }
      if (open?.mode === 'card' && open.index === hovered) { clearTimeout(hideTimer); return; }
      if (open?.mode === 'list' && open.pinned) return;
      const wanted = hovered;
      showTimer = setTimeout(() => { if (hovered === wanted) showPopup({ mode: 'card', index: wanted }); }, 250);
    },
    badgeHover(inside) {
      pointerOnBadge = inside === true;
      clearTimeout(showTimer);
      if (!pointerOnBadge) { if (open?.mode === 'list') scheduleHide(); return; }
      if (open?.mode === 'list') { clearTimeout(hideTimer); return; }
      showTimer = setTimeout(() => { if (pointerOnBadge) showPopup({ mode: 'list', pinned: false }); }, 300);
    },
    badgeClick() {
      if (open?.mode === 'list' && open.pinned) closePopup();
      else if (open?.mode === 'list') { open.pinned = true; clearTimeout(hideTimer); }
      else showPopup({ mode: 'list', pinned: true });
    },
    popupHover(inside) {
      pointerInPopup = inside === true;
      if (pointerInPopup) clearTimeout(hideTimer); else scheduleHide();
    },
    resizePopup(height) {
      if (!open || !alive(popup) || !Number.isFinite(height)) return;
      popupHeight = Math.min(Math.max(Math.round(height), MIN_POPUP_HEIGHT), MAX_POPUP_HEIGHT);
      const bounds = popupBounds(popupHeight);
      if (bounds) place(popup, bounds);
    },
    // What is on screen now, for the end-to-end test (no text).
    status() {
      const shown = (win) => alive(win) && win.isVisible();
      return { widget: shown(badge) && lastBadge ? JSON.parse(lastBadge) : null, popup: shown(popup) ? open?.mode || null : null, underlines: shown(overlay) ? items.filter((item) => item.rects.length).length : 0 };
    },
    owns: (win) => Boolean(win) && [overlay, badge, popup].includes(win),
    dispose() {
      disposed = true;
      hideAll();
      for (const win of [overlay, badge, popup]) if (alive(win)) win.destroy();
    },
  };
}
