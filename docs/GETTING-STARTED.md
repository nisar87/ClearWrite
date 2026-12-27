# ClearWrite for Windows

## Install

Use Windows 10/11, 64-bit Intel/AMD (x64). ARM64 and 32-bit builds are not provided.
Run the Setup-x64.exe download, choose a folder, and open ClearWrite
from the desktop or Start menu. No administrator account, Node.js, npm, Git,
Python, Java, browser extension, or separate dictionary download is required.

Alternatively, extract the ENTIRE Windows-x64 ZIP into a writable folder and
run ClearWrite.exe. Do not move just the EXE or run it inside the ZIP.
The ZIP needs no installation but stores settings on this Windows account,
not on the USB drive. Keep roughly 1 GB free for installation/extraction.

Windows PowerShell 5.1, .NET Framework and Windows accessibility components
normally included with Windows 10/11 are required. Organisation security
policies may block PowerShell helpers or accessibility access. Do not disable
antivirus or organisational protections to run this application.

The download is about 350 MB because the grammar models are included; checking
uses about 1 GB of memory. This beta is unsigned. Windows may show an
unknown-publisher warning. Obtain
it only from https://github.com/nisar87/ClearWrite/releases and compare the
SHA-256 checksum with SHA256SUMS.txt. Do not ignore an antivirus detection.

## Start writing

1. Offline only is the default; no account or internet is required for checking.
2. Turn on the "Checking" switch at the top of the ClearWrite window and type in an editable text field.
3. Mistakes are underlined. Click one for the fix, or use the small widget at the
   corner of the field to see every suggestion or fix the safe ones together.
4. For text you already have, select it and press Ctrl+Shift+Space. The panel takes
   the keyboard: Tab moves, Enter chooses, Esc closes it.
5. Closing the main window leaves ClearWrite in the tray. Use Quit there to exit.

English spelling and basic grammar are supported offline. Choose your English
dialect in Settings. Offline checking is not exhaustive or AI-level understanding.
Use the shortcut when an editor does not expose its text. Some editors are
copy-only, and elevated/remote/protected windows may not work automatically.

## Optional AI assistance

In Settings > AI, save your own Google Gemini API key, then choose AI-assisted on
the Home page. Google's limits and billing apply to your key. Releases do not
include ChatGPT sign-in; it needs a build from source (see the README).

## Updates

Setup-installed copies check GitHub 20 seconds after startup and every six hours.
Settings › Appearance & updates has a manual check and an automatic-check toggle. Updates are
separate from AI/offline proofreading; GitHub receives normal network metadata,
never your writing, personal dictionary or AI credentials.

Choose Download update when notified. Once downloaded and checksum-verified,
choose Restart and install and confirm. No update installs simply because you
quit. Settings, provider credentials and the personal dictionary are retained.
If a download fails or you cancel, retry later. The app is not uninstalled merely
to start downloading. Interrupting the actual installation may require manually
running Setup again. ZIP/source copies must still be updated manually.

Beta versions receive beta-channel releases; stable versions check stable
releases. Downgrades are disabled. This beta is unsigned; checksum verification
over GitHub HTTPS is not equivalent to publisher signing. Publisher certificates
are not bundled, and no GitHub token is shipped in the application.

## Privacy and removal

Monitoring and AI are off initially. Offline checking stays on the device.
AI-assisted sends eligible text to the selected provider after you pause.
Terminals and common password managers are never read. Turn checking off for other
sensitive apps in Settings > Privacy.
ClearWrite does not send messages or automatically apply suggestions.

Settings, encrypted provider credentials, logs, the personal dictionary, learned
corrections, and stats with a 90-day history of your corrections are stored in
%APPDATA%\ClearWrite. CLEARWRITE_DATA_DIR overrides
the settings/credential folder; CLEARWRITE_DICTIONARY_DIR overrides the dictionary.
Never share those folders. Each person signs in independently.

Uninstall through Windows Settings > Apps, or delete the extracted ZIP folder
after quitting. Your data is kept. To remove it too, first choose Settings > Privacy >
Delete all my data, then quit and uninstall.

This is a beta: packaged startup/offline checks do not prove every third-party
editor works.
