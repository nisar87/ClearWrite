// Draws underlines under findings in the editor. The window ignores the mouse except while the
// pointer is over an underline, so typing and clicking in the editor are never blocked.
const api = window.clearWrite;
const layer = document.getElementById('underlines');
let items = [];
let hovering = -1;
// The main process turns clicks off when it hides the overlay, so after every update the next
// pointer move reports the word again even if it is the same one.
let report = true;
let drawn = '';

function kindClass(kind) {
  if (kind === 'Spelling') return 'spelling';
  if (kind === 'Learned') return 'learned';
  return 'grammar';
}

function send(name, value) { Promise.resolve(api[name](value)).catch(() => { }); }

function markHover() {
  for (const line of layer.children) line.classList.toggle('hover', hovering >= 0 && Number(line.dataset.index) === hovering);
}

// The same lines are measured and sent about once a second: reuse the elements and touch only
// what moved.
function render(next) {
  items = Array.isArray(next?.items) ? next.items : [];
  report = true;
  const key = JSON.stringify(items);
  if (key === drawn) return;
  drawn = key;
  let position = 0;
  for (const item of items) {
    for (const [x, y, w, h] of item.rects) {
      let line = layer.children[position];
      if (!line) {
        line = document.createElement('div');
        line.className = 'underline';
        layer.append(line);
      }
      position += 1;
      const kind = kindClass(item.kind);
      if (!line.classList.contains(kind)) line.className = `underline ${kind}`;
      line.dataset.index = String(item.index);
      for (const [name, value] of [['left', x], ['top', y], ['width', w], ['height', h + 1]]) {
        if (line.style[name] !== `${value}px`) line.style[name] = `${value}px`;
      }
    }
  }
  while (layer.children.length > position) layer.lastChild.remove();
  if (hovering >= 0 && !items.some((item) => item.index === hovering)) {
    hovering = -1;
    send('underlineHover', -1);
  }
  markHover();
}

function hitTest(clientX, clientY) {
  for (const item of items) {
    for (const [x, y, w, h] of item.rects) {
      if (clientX >= x && clientX <= x + w && clientY >= y && clientY <= y + h + 1) return item.index;
    }
  }
  return -1;
}

window.addEventListener('mousemove', (event) => {
  const index = hitTest(event.clientX, event.clientY);
  if (index === hovering && !(report && index >= 0)) return;
  report = false;
  const changed = index !== hovering;
  hovering = index;
  if (changed) markHover();
  send('underlineHover', index);
});
window.addEventListener('mouseleave', () => {
  if (hovering < 0) return;
  hovering = -1;
  markHover();
  send('underlineHover', -1);
});
window.addEventListener('mousedown', (event) => {
  const index = hitTest(event.clientX, event.clientY);
  if (index >= 0) { event.preventDefault(); send('openUnderline', index); }
});

api.onUnderlines(render);
