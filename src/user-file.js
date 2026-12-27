// Reading and saving the writer's own files (settings, dictionary, learned words, history).
// A file that cannot be understood is kept under another name, never overwritten; a file that
// cannot be opened right now blocks saving, so it is not replaced by an empty one.
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Another program (a virus scanner, a sync tool) can hold a file for a moment.
async function patiently(action, tries = 4) {
  for (let attempt = 1; ; attempt += 1) {
    try { return await action(); } catch (error) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= tries) throw error;
      await pause(100 * attempt);
    }
  }
}

let stopped = false;
// Nothing is written after this: used while the writer's data is being deleted.
export function stopSavingUserFiles() { stopped = true; }

export function createUserFile(file) {
  let blocked = false;
  let writes = Promise.resolve();
  return {
    // Returns { value, problem }: value is undefined for a new or unusable file, and problem is
    // '' | 'damaged' (set aside, saving works) | 'unreadable' (left alone, saving is refused).
    async load(parse) {
      blocked = false;
      // Left behind when the PC lost power during a save.
      const unfinished = new RegExp(`^${path.basename(file).replaceAll('.', '\\.')}\\.[0-9a-f-]{36}\\.tmp$`);
      for (const name of await readdir(path.dirname(file)).catch(() => [])) if (unfinished.test(name)) await unlink(path.join(path.dirname(file), name)).catch(() => {});
      let contents;
      try { contents = await patiently(() => readFile(file, 'utf8')); } catch (error) {
        if (error.code === 'ENOENT') return { value: undefined, problem: '' };
        blocked = true;
        return { value: undefined, problem: 'unreadable' };
      }
      try { return { value: parse(contents), problem: '' }; } catch {
        try { await patiently(() => rename(file, `${file}.damaged-${Date.now()}`)); } catch { blocked = true; return { value: undefined, problem: 'unreadable' }; }
        return { value: undefined, problem: 'damaged' };
      }
    },
    // `contents` is a function, so saves waiting in line write the newest data.
    save(contents) {
      writes = writes.catch(() => {}).then(async () => {
        if (stopped) return;
        if (blocked) throw new Error(`${path.basename(file)} could not be opened, so nothing was saved over it. Restart ClearWrite to try again.`);
        await mkdir(path.dirname(file), { recursive: true });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          const handle = await open(temporary, 'wx');
          // Flushed before the rename, so a power cut leaves the old file or the new one.
          try { await handle.writeFile(contents()); await handle.sync(); } finally { await handle.close(); }
          await patiently(() => rename(temporary, file));
        } finally { await unlink(temporary).catch(() => {}); }
      });
      return writes;
    },
  };
}

// What to tell the writer after a load, or '' when all is well.
export function loadProblem(name, problem) {
  if (problem === 'damaged') return `${name} could not be read, so ClearWrite started a new one. The old file was kept next to it.`;
  if (problem === 'unreadable') return `${name} could not be opened. It was left unchanged, and changes will not be saved until ClearWrite restarts.`;
  return '';
}
