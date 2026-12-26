"""Capture the README screenshots with sample data.

Needs Python Playwright and Chrome:  pip install playwright && python -m playwright install chrome
Run from the repository root:          python scripts/screenshots/capture.py [path-to-chrome.exe]
Writes docs/screenshots/*.png, and every state in both themes to release/screenshots-raw. The ClearWrite API is replaced by a stub, so no app is started.
"""
import asyncio, json, subprocess, sys
from pathlib import Path
from PIL import Image
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "docs" / "screenshots"
WORK = ROOT / "release" / "screenshots-raw"
STATS_JSON = json.loads(subprocess.run(["node", str(ROOT / "scripts/screenshots/sample-stats.mjs")], capture_output=True, encoding="utf-8", check=True).stdout)
STATE = {"provider":"gemini","proofreadingMode":"local","monitorEnabled":True,"monitorStatus":"Watching for writing","englishDialect":"american","englishDialects":{"american":"American English","british":"British English","australian":"Australian English"},"dictionaryWords":["ClearWrite","Nisar"],"seenApps":[{"name":"ms-teams","label":"Microsoft Teams","enabled":True},{"name":"notepad","label":"Notepad","enabled":True},{"name":"olk","label":"Outlook","enabled":True},{"name":"keepass","label":"KeePass","enabled":False}],"learnedPatterns":[{"from":"recieve","to":"receive","accepts":3,"rejects":0,"trusted":True},{"from":"teh","to":"the","accepts":2,"rejects":0,"trusted":True}],"theme":"system","monitorStatus":"Watching Notepad for writing","showUnderlines":True,"suggestionStyle":"inline","aiReviewScope":"unsure","shortcut":"Ctrl+Shift+Space","excludedApps":[],"allowedApps":[],"restrictToAllowedApps":False,"lastFocusedApp":"notepad.exe","updates":{"status":"current","supported":True,"automatic":True,"currentVersion":"0.2.0-beta.10"},"automaticUpdates":True,"startupEnabled":True,"models":[],"geminiConfigured":False,"session":{"status":"unavailable"}}
VF=[{"kind":"Spelling","message":"Possible spelling mistake.","original":"recieve","suggestions":["receive"],"edits":[{"start":2,"end":9,"text":"receive"}],"choice":0},{"kind":"Grammar","message":"Use 'was' with 'it'.","original":"were","suggestions":["was"],"edits":[{"start":39,"end":43,"text":"was"}],"choice":0}]
VIEW = {"mode":"companion","status":"suggestion","appLabel":"Notepad","statusLine":"2 possible mistakes","pinned":True,"replaceSupported":True,"text":"I recieve the file yesterday and it were to large.","canApply":True,"applyMode":"spans","suggestion":{"findings":VF,"source":"local","sourceLabel":"On-device check","text":"I receive the file yesterday and it was to large.","needsChoice":0}}
STATE["stats"] = STATS_JSON

def finding(kind, original, options, lead="", tail="", message="", confidence="high"):
    return {"kind": kind, "message": message, "original": original, "suggestions": options, "confidence": confidence, "lead": lead, "tail": tail,
            "edits": [{"start": 0, "end": len(original), "text": option} for option in options]}

FINDINGS = [
    finding("Spelling", "recieve", ["receive", "relieve"], "Hi Sam, did you ", " the file I sent yesterday?", "Did you mean “receive”?"),
    finding("Grammar", "were", ["was"], "I opened it and it ", " too large to send by email.", "Use “was” with “it”."),
    finding("Grammar", "to", ["too"], "the last version was ", " long for the client.", "“Too” means “more than enough”.", "review"),
    finding("Learned", "asap", ["as soon as possible"], "Please reply ", " so we can finish.", "You usually make this change."),
    finding("Spelling", "definately", ["definitely", "defiantly"], "We should ", " meet on Monday.", "Did you mean “definitely”?"),
    finding("Punctuation", "", [","], "Before we start", " I have one question.", "Add a comma after the opening phrase."),
    finding("Grammar", "the the", ["the"], "Send it to ", " team before noon.", "This word is repeated."),
    finding("Spelling", "seperate", ["separate"], "Use a ", " folder for each project.", "Did you mean “separate”?"),
    finding("AI-check", "less people", ["fewer people"], "This year ", " signed up than last year.", "Use “fewer” for things you can count.", "review"),
    finding("Spelling", "occured", ["occurred"], "The problem ", " twice this week.", "Did you mean “occurred”?"),
    finding("Grammar", "have", ["has"], "Each of the reports ", " a summary.", "“Each” takes a singular verb."),
    finding("Style", "really", [""], "It was a ", " long meeting.", "This word can be removed."),
]
LONG = [finding("Spelling", "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunterbeamtengesellschaft", ["Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft"], "About ", " in Vienna", "Did you mean this?"),
        finding("Grammar", "the decision that was made by the committee at the meeting", ["the committee’s decision at the meeting", "what the committee decided at the meeting"], "Everyone agreed with ", " last week.", "A shorter wording says the same thing.")]

def listing(count=0, findings=None, **extra):
    items = [{"index": index, "finding": item} for index, item in enumerate((findings or FINDINGS)[:count])]
    return {"mode": "list", "appLabel": "Notepad", "status": "issues" if items else "clear", "detail": "", "items": items,
            "safeCount": sum(item["finding"]["confidence"] == "high" for item in items), "canApply": True, "canUndo": False, "aiReady": True, "checkingMore": False, **extra}

POPUPS = {
    "card": (320, {"mode": "card", "index": 0, "finding": FINDINGS[0]}),
    "card-long": (320, {"mode": "card", "index": 0, "finding": LONG[0]}),
    "list-1": (360, listing(1)),
    "list-3": (360, listing(3)),
    "list-12": (360, listing(12, checkingMore=True, aiReady=False)),
    "list-long": (360, listing(2, LONG)),
    "list-clear": (360, listing(canUndo=True)),
    "list-checking": (360, listing(status="checking")),
    "list-copy-only": (360, listing(3, canApply=False)),
    "list-error": (360, listing(status="error", detail="The checker stopped. ClearWrite tries again when you edit the text.")),
}
BADGES = {"issues": {"status": "issues", "count": 3}, "many": {"status": "issues", "count": 42}, "checking": {"status": "checking", "previousCount": 3},
          "clear": {"status": "clear"}, "error": {"status": "error"}}
UNDERLINES = {"items": [{"index": 0, "kind": "Spelling", "rects": [[10, 10, 60, 18]]}, {"index": 1, "kind": "Grammar", "rects": [[90, 10, 50, 18]]}, {"index": 2, "kind": "Learned", "rects": [[160, 10, 50, 18]]}]}

STUB = """
(() => { const S = %s, V = %s, P = %s;
const noop = () => () => {};
const calls = window.__calls = [];
window.clearWrite = new Proxy({}, { get: (_, k) => {
  if (k === 'getState') return async () => S;
  if (k === 'onState') return (cb) => { window.__state = cb; setTimeout(() => cb(S), 10); return () => {}; };
  if (k === 'onAssistant') return (cb) => { setTimeout(() => cb(V), 10); return () => {}; };
  if (k === 'onCard' || k === 'onBadge' || k === 'onUnderlines') return (cb) => { window.__push = cb; if (P) setTimeout(() => cb(P), 10); return () => {}; };
  if (typeof k === 'string' && k.startsWith('on')) return noop;
  return async (...args) => { calls.push([k, ...args]); if (window.__fail === k) throw new Error("Error invoking remote method 'x': Error: The text changed. Check it again."); return S; }; } }); })();
"""
def stub(push=None, state=None):
    return STUB % (json.dumps({**STATE, **(state or {})}), json.dumps(VIEW), json.dumps(push))

SETTINGS = "[data-page=settings]"
AI = {"proofreadingMode": "ai", "geminiConfigured": True, "models": [{"slug": "sample", "displayName": "Sample model"}], "selectedModel": "sample"}
PAGES = [
    ("index", 1280, 860, [], None), ("index-general", 1280, 860, [SETTINGS], None), ("index-writing", 1280, 860, [SETTINGS, "[data-tab=writing]"], None),
    ("index-privacy", 1280, 860, [SETTINGS, "[data-tab=privacy]"], None), ("index-privacy-advanced", 1280, 1000, [SETTINGS, "[data-tab=privacy]", ".advanced summary"], None),
    ("index-ai", 1280, 860, [SETTINGS, "[data-tab=ai]"], None), ("index-appearance", 1280, 860, [SETTINGS, "[data-tab=appearance]"], None),
    ("index-about", 1280, 1100, [SETTINGS, "[data-tab=about]"], None), ("index-narrow", 700, 860, [], None), ("index-history", 1280, 860, ["[data-page=history]"], None),
    ("index-full", 1280, 1460, [], None), ("index-aimode", 1280, 860, [], AI), ("assistant", 380, 560, [], None),
]

async def open_page(browser, scheme, file, width, height, script, scale=1):
    page = await browser.new_page(viewport={"width": width, "height": height}, color_scheme=scheme, device_scale_factor=scale)
    await page.add_init_script(script)
    page.on("pageerror", lambda error: print("ERR", file, error))
    page.on("console", lambda message: print("CONSOLE", file, message.text) if message.type == "error" else None)
    await page.goto((ROOT / "public" / file).as_uri())
    await page.wait_for_timeout(300)
    return page

async def capture(browser, scheme):
    backdrop = "#eceff1" if scheme == "light" else "#2a2f33"
    for name, width, height, clicks, state in PAGES:
        page = await open_page(browser, scheme, f"{name.split('-')[0]}.html", width, height, stub(state=state))
        for click in clicks:
            await page.click(click)
            await page.wait_for_timeout(150)
        await page.screenshot(path=str(WORK / f"{scheme}-{name}.png"))
        await page.close()
    for name, (width, push) in POPUPS.items():
        page = await open_page(browser, scheme, "card.html", width, 150, stub(push), 2)
        # The window takes the height the page asks for, as in the app.
        height = await page.evaluate("window.__calls.filter(([name]) => name === 'cardResize').at(-1)[1]")
        await page.set_viewport_size({"width": width, "height": height})
        await page.evaluate("color => { document.documentElement.style.background = color; }", backdrop)
        await page.wait_for_timeout(100)
        await page.screenshot(path=str(WORK / f"{scheme}-{name}.png"))
        await page.close()
    for name, push in BADGES.items():
        page = await open_page(browser, scheme, "badge.html", 30, 30, stub(push), 4)
        await page.evaluate("color => { document.documentElement.style.background = color; }", "#ffffff" if scheme == "light" else "#1e1e1e")
        await page.wait_for_timeout(900)
        await page.screenshot(path=str(WORK / f"{scheme}-badge-{name}.png"))
        await page.close()
    page = await open_page(browser, scheme, "underlines.html", 230, 40, stub(UNDERLINES), 3)
    await page.evaluate("color => { document.documentElement.style.background = color; }", "#ffffff" if scheme == "light" else "#1e1e1e")
    await page.mouse.move(30, 20)
    await page.wait_for_timeout(250)
    await page.screenshot(path=str(WORK / f"{scheme}-underlines.png"))
    await page.close()
    strip = Image.new("RGB", (120 * len(BADGES), 120))
    for position, name in enumerate(BADGES):
        strip.paste(Image.open(WORK / f"{scheme}-badge-{name}.png").convert("RGB"), (120 * position, 0))
    strip.save(WORK / f"{scheme}-badges.png")

async def main():
    async with async_playwright() as p:
        chrome = {"executable_path": sys.argv[1]} if len(sys.argv) > 1 else {"channel": "chrome"}
        browser = await p.chromium.launch(args=["--allow-file-access-from-files"], **chrome)
        await asyncio.gather(*(capture(browser, scheme) for scheme in ["light", "dark"]))
        await browser.close()

def publish():
    picks = [("light-index-full", "home-light"), ("dark-index", "home-dark"), ("dark-index-history", "history-dark"),
             ("light-index-general", "settings-general-light"), ("light-index-privacy", "settings-privacy-light"), ("dark-index-appearance", "settings-appearance-dark"), ("light-index-about", "settings-about-light"),
             ("light-assistant", "panel-light"), ("dark-assistant", "panel-dark"),
             ("light-card", "suggestion-card-light"), ("dark-card", "suggestion-card-dark"),
             ("light-list-3", "suggestion-list-light"), ("dark-list-3", "suggestion-list-dark"), ("light-badges", "widget-light"), ("dark-badges", "widget-dark")]
    OUT.mkdir(parents=True, exist_ok=True)
    for source, name in picks:
        Image.open(WORK / f"{source}.png").convert("RGB").save(OUT / f"{name}.png", optimize=True)
        print("wrote", OUT / f"{name}.png")

if __name__ == "__main__":
    WORK.mkdir(parents=True, exist_ok=True)
    asyncio.run(main())
    publish()
