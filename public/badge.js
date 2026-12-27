// The ClearWrite widget in the corner of the field being edited: number of suggestions, all
// clear, or a problem. While a check runs the last result stays and a thin ring turns around it;
// the ring appears only when the check takes a moment. Resting on it or clicking opens the list.
const api = window.clearWrite;
const badge = document.getElementById('badge');
const text = document.getElementById('badge-text');
const check = document.getElementById('badge-check');
let shown = { status: 'clear', count: 0 };

function render(state) {
  if (!state) return;
  const checking = state.status === 'checking';
  if (checking) {
    const count = state.previousCount ?? state.count;
    if (Number.isFinite(count)) shown = { status: count > 0 ? 'issues' : 'clear', count };
    else if (shown.status === 'error') shown = { status: 'clear', count: 0 };
  } else {
    shown = { status: state.status, count: state.count || 0 };
  }
  // Unchanged classes are left alone, so the ring does not restart.
  const className = `badge ${shown.status}${checking ? ' checking' : ''}`;
  if (badge.className !== className) badge.className = className;
  const label = shown.status === 'issues' ? (shown.count > 99 ? '99+' : String(shown.count)) : shown.status === 'error' ? '!' : '';
  text.textContent = label;
  text.hidden = !label;
  text.classList.toggle('wide', label.length > 1);
  check.toggleAttribute('hidden', Boolean(label));
  badge.setAttribute('aria-label', checking ? 'ClearWrite is checking your text'
    : shown.status === 'issues' ? `${shown.count} suggestion${shown.count === 1 ? '' : 's'}. Show them.`
      : shown.status === 'error' ? 'ClearWrite could not check this text. Show details.'
        : 'ClearWrite found nothing to fix.');
}

function send(name, ...args) {
  if (typeof api?.[name] === 'function') Promise.resolve(api[name](...args)).catch(() => { });
}
api?.onBadge(render);
badge.addEventListener('click', () => send('badgeClick'));
badge.addEventListener('mouseenter', () => send('badgeHover', true));
badge.addEventListener('mouseleave', () => send('badgeHover', false));
