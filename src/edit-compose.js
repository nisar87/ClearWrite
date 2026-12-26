// Combines corrections made in stages. `first` edits a text; `second` edits the result of that.
// The answer is one list of edits of the original text with the same final result. Edits that
// touch the same words are merged; everything else stays separately acceptable. Offsets are
// UTF-16. Each returned edit lists the edits it was built from in `first` and `second`.
export const byPosition = (a, b) => a.start - b.start || a.end - b.end;

export function applyEdits(text, edits) {
  let output = '';
  let cursor = 0;
  for (const edit of [...edits].sort(byPosition)) {
    output += text.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return output + text.slice(cursor);
}

export function composeEdits(text, first, second) {
  const growth = (edit) => edit.text.length - (edit.end - edit.start);
  let shift = 0;
  const items = [...first].sort(byPosition).map((edit) => {
    const start = edit.start + shift;
    shift += growth(edit);
    return { edit, start, end: start + edit.text.length, stage: 'first' };
  });
  const middle = applyEdits(text, first);
  items.push(...second.map((edit) => ({ edit, start: edit.start, end: edit.end, stage: 'second' })));
  // Stable: at equal positions the earlier stage comes first.
  items.sort(byPosition);
  const clusters = [];
  for (const item of items) {
    const last = clusters.at(-1);
    // Overlapping, or an insertion/removal at the very point where the other stage has one.
    const samePoint = last && item.start === item.end && last.members.some((member) => member.stage !== item.stage && member.start === member.end && member.start === item.start);
    if (last && (item.start < last.end || samePoint)) {
      last.end = Math.max(last.end, item.end);
      last.members.push(item);
    } else clusters.push({ start: item.start, end: item.end, members: [item] });
  }
  let offset = 0;
  return clusters.map(({ start, end, members }) => {
    const early = members.filter((item) => item.stage === 'first').map((item) => item.edit);
    const later = members.filter((item) => item.stage === 'second').map((item) => item.edit);
    const from = start - offset;
    offset += early.reduce((sum, edit) => sum + growth(edit), 0);
    return {
      start: from,
      end: end - offset,
      text: applyEdits(middle.slice(start, end), later.map((edit) => ({ ...edit, start: edit.start - start, end: edit.end - start }))),
      first: early,
      second: later,
    };
  }).filter((edit) => text.slice(edit.start, edit.end) !== edit.text);
}
