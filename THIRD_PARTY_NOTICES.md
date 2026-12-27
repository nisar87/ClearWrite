# Third-party notices

ClearWrite's own source code is licensed under the MIT License (see `LICENSE`). ClearWrite depends on the third-party software below, installed by npm from its original publishers. Each component remains under its own license; the full license texts are installed with each package in `node_modules/<package>/`. Keep those files and this notice when redistributing ClearWrite.

## Harper (`harper.js`)

- Version: 3.0.0 (see `package-lock.json`)
- Copyright: Automattic and Harper contributors
- License: Apache License 2.0. Full text in `node_modules/harper.js/LICENSE`, and at https://www.apache.org/licenses/LICENSE-2.0
- Source: https://github.com/automattic/harper
- Use in ClearWrite: the on-device English spelling and grammar checker used by Offline only mode and as the fallback in AI-assisted mode. Harper's built-in English dictionary is part of this package and is used unmodified. ClearWrite does not copy, extract, or redistribute dictionary data separately.

## Windows UI Automation COM Interop

- Component: Interop.UIAutomationClient 10.19041.0, by Roman/Roemer, https://github.com/Roemer/UIAutomation-Interop.
- License: MIT, retained in `assets/windows/UIAUTOMATION-LICENSE.txt`.
- The unmodified .NET Framework interop assembly (about 151 KB) is bundled at `assets/windows/Interop.UIAutomationClient.dll`. Its NuGet source, version, package hash and assembly hash are recorded in `assets/windows/manifest.json`.
- Used only by the hidden, local UIA3 reader process for hosted editors. Runtime does not download this library or transmit text to its publisher. `scripts/fetch-uia-interop.ps1` is an explicit developer-only restore tool and validates pinned hashes.

## Electron Runtime

- License: MIT. Full text in `node_modules/electron/LICENSE`
- Source: https://github.com/electron/electron
- Electron bundles Chromium and other components under their own licenses, listed in `LICENSES.chromium.html` next to `ClearWrite.exe` (`node_modules/electron/dist/LICENSES.chromium.html` in a source checkout).

## Offline spelling candidates and statistical context

- Mnemonist 0.40.7 (MIT), copyright Guillaume Plique and contributors: https://github.com/Yomguithereal/mnemonist. ClearWrite uses its SymSpell index. Full license in `node_modules/mnemonist/LICENSE.txt`; retain its dependency licenses as well.
- `assets/offline/english.json.gz` is a filtered, compressed adaptation of Wolf Garbe's SymSpell English unigram and bigram frequency dictionaries. Sources, pinned revision, checksums, and retained entry counts are in `assets/offline/manifest.json`. Source: https://github.com/wolfgarbe/SymSpell.
- SymSpell describes its word frequencies as Google Books Ngram data intersected with SCOWL vocabulary. Attribution: Google Books Ngram datasets, Google and contributing libraries; SCOWL (Spell Checker Oriented Word Lists), Kevin Atkinson and component contributors; SymSpell dictionary compilation, Wolf Garbe and contributors.
- Google Books Ngram data: Creative Commons Attribution 3.0 Unported, https://creativecommons.org/licenses/by/3.0/. License text is retained in `assets/offline/CC-BY-3.0.txt`.
- SCOWL and component notices: retained in full in `assets/offline/SCOWL-Copyright.txt`. SymSpell's MIT notice: `assets/offline/SYMSPELL-LICENSE.txt`.
- Modifications by ClearWrite: retain 30,000 frequent ASCII words of 2-24 letters, retain word pairs whose words are in that vocabulary and count is at least 50, and gzip the resulting JSON. No endorsement by the data creators is implied. Keep the model, manifest, attribution and license files together when redistributing.
- Model rebuilding explicitly downloads upstream data during development only. Runtime proofreading never downloads data or sends user text to these sources.

## On-device grammar models and runtime

Pinned revisions and the SHA-256 of every file are in `assets/models/grammar-model.json`. `scripts/fetch-grammar-model.js` downloads the models at build time; the app never downloads them and sends nothing anywhere.

- `gector-bert-en` ([proofbird/gector-bert-en](https://huggingface.co/proofbird/gector-bert-en)): Proofbird GECToR grammar model, (c) 2026 Patrick Andrew Hartnett, Apache License 2.0, based on `google-bert/bert-base-cased` (Apache License 2.0). Its `LICENSE` and `NOTICE` are kept next to the model. `assets/offline/verb-forms.json.gz` is derived from the verb form table supplied with this model (reduced to one row per verb and compressed) and is covered by the same license.
- `deepquill-gector` ([deepquillapp/gector-grammar](https://huggingface.co/deepquillapp/gector-grammar)): DeepQuill GECToR model, Apache License 2.0, based on `FacebookAI/roberta-base` (MIT). Its authors state that it was trained on Google's C4_200M synthetic corrections (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/) and public-domain fiction. Its attribution file (`README.md`) is kept next to the model.
- Modifications by ClearWrite: the weights of both models are converted to 8-bit integers by `scripts/quantize-onnx-model.js`. No endorsement by the authors is implied.
- Runtime: ONNX Runtime (`onnxruntime-node`, MIT, Microsoft Corporation). License text: `assets/licenses/MIT-COMPONENTS.txt`. Components inside it are listed in its [ThirdPartyNotices](https://github.com/microsoft/onnxruntime/blob/v1.21.0/ThirdPartyNotices.txt). The models run on the CPU; the installer leaves out DirectML.
- Use in ClearWrite: the models propose small edits per word. `src/model-filter.js` decides which may be shown and which are safe for "Fix all".

## Other npm dependencies

`electron-updater` 6.8.11 (MIT), from electron-userland/electron-builder,
provides Windows NSIS update discovery, checksum-verified downloads and explicit
installation. Its runtime dependency licenses are retained in the package; the text for `lazy-val` (MIT) is in `assets/licenses/MIT-COMPONENTS.txt`.

Other packages pulled in by Electron and Harper (for example `fflate`, `@electron/get`, `semver`, `debug`) are listed with their licenses in `package-lock.json` and keep their license files in `node_modules/`.

## Optional: Sign in with ChatGPT DevKit (`@siwc/local`)

Only used for the optional ChatGPT provider. It is not published to npm and is not installed unless you build it next to ClearWrite (see README). It is covered by its own noncommercial license, included as `SIWC-DEVKIT-LICENSE.txt`. The MIT License does not extend or replace it.

## Personal dictionary

Your personal dictionary contains only words you add. It is stored in your app-data folder (`%APPDATA%\ClearWrite\personal-dictionary.json`), not in this repository, and is never redistributed.
