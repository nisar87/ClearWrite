// Test-owned editor window for scripts/test-app-flow.js: a Chromium textarea and a rich
// (contenteditable) field, driven over the parent's IPC channel. Nothing here ships with ClearWrite.
const { app, BrowserWindow } = require('electron');

app.setPath('userData', process.env.EDITOR_DATA_DIR);
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true);
  const win = new BrowserWindow({ width: 760, height: 640, title: 'ClearWrite flow test', alwaysOnTop: true });
  await win.loadURL(`data:text/html,${encodeURIComponent('<title>ClearWrite flow test</title><style>body{font:18px Segoe UI;margin:20px}textarea,div{box-sizing:border-box;width:100%;height:150px;font:inherit;border:1px solid #888;padding:8px;margin-bottom:12px}</style><textarea id="plain" aria-label="Message" spellcheck="false"></textarea><div id="rich" role="textbox" aria-multiline="true" aria-label="Document" contenteditable="true" spellcheck="false"></div><div id="document" contenteditable="true" spellcheck="false"></div>')}`);
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const answer = (value) => process.send(value);
  process.on('message', async ({ action, field = 'plain', text = '', caret = -1 }) => {
    try {
      if (action === 'focus') {
        // Windows refuses to bring a window forward while another app is in use, except on restore.
        win.minimize(); win.restore();
        win.show(); win.moveTop(); app.focus({ steal: true }); win.focus(); win.webContents.focus();
        await js(`document.getElementById('${field}').focus()`);
        answer({ focused: win.isFocused() });
      } else if (action === 'type') { await win.webContents.insertText(text); answer({ ok: true }); }
      else if (action === 'clear') { await js(`(() => { const e = document.getElementById('${field}'); e.focus(); if ('value' in e) e.value = ''; else e.textContent = ''; })()`); answer({ ok: true }); }
      else if (action === 'set') { await js(`document.getElementById('${field}').textContent = ${JSON.stringify(text)}`); answer({ ok: true }); }
      // Paragraphs and a list, with the caret at the end of the block numbered `caret`.
      else if (action === 'html') { await js(`(() => { const e = document.getElementById('${field}'); e.innerHTML = ${JSON.stringify(text)}; e.focus(); const block = [...e.querySelectorAll('p,li')].at(${Number(caret)}); getSelection().selectAllChildren(block); getSelection().collapseToEnd(); })()`); answer({ ok: true }); }
      else if (action === 'read-html') answer({ text: await js(`document.getElementById('${field}').innerHTML`) });
      else if (action === 'read') answer({ text: await js(`(() => { const e = document.getElementById('${field}'); return 'value' in e ? e.value : e.innerText; })()`) });
      else if (action === 'exit') app.quit();
    } catch (error) { answer({ error: error.message }); }
  });
  answer({ ready: true });
}).catch((error) => { process.send({ error: error.message }); app.exit(1); });
process.on('disconnect', () => app.exit(0));
