using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Automation.Text;

// Long-running keyboard/clipboard helper for ClearWrite (started by input-helper.ps1).
//
// Protocol: one request per stdin line, "<id> <action> <target> <runtimeId> <expected> <replacement>",
// where the last three fields are base64 UTF-8 (or "-"). One JSON response line per request;
// text in responses is base64 UTF-8, so stdout stays ASCII.
//
// Safety rules:
// - Text is pasted only over a selection that was just copied and equals the expected text,
//   in the same window and focused element.
// - The user's clipboard is snapshotted in all formats (not just text) and restored after
//   ClearWrite's own temporary use. A restore is skipped if something else has been copied since.
// - ClearWrite's temporary clipboard content is marked so Windows clipboard history and cloud
//   clipboard do not record it.
// - The helper pumps window messages while it waits, so other apps' clipboard calls never block on it.
public static class ClearWriteInputHost {
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public UIntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public KEYBDINPUT ki; [FieldOffset(0)] public MOUSEINPUT mi; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION U; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }

  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern IntPtr SetActiveWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int command);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId);
  [DllImport("user32.dll", EntryPoint = "GetWindowThreadProcessId")] static extern uint GetWindowProcess(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int size);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint format);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr memory);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr memory);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr memory);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr memory);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(int exStyle, string className, string name, int style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG msg, IntPtr hWnd, uint min, uint max, uint remove);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG msg);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG msg);

  const uint CF_UNICODETEXT = 13;
  const uint GMEM_MOVEABLE = 0x0002;
  const long SnapshotLimit = 256L * 1024 * 1024;
  static IntPtr owner;
  static readonly BlockingCollection<string> requests = new BlockingCollection<string>();

  class Snapshot { public List<KeyValuePair<uint, byte[]>> Formats = new List<KeyValuePair<uint, byte[]>>(); public bool Empty; }
  static Snapshot pendingSnapshot;
  static uint pendingSequence;
  static DateTime pendingDue;

  // ---- Message pumping and waits --------------------------------------------------------
  static void Pump() {
    MSG msg;
    while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) { TranslateMessage(ref msg); DispatchMessage(ref msg); }
  }
  static void Wait(int ms) {
    var started = Environment.TickCount;
    do { Pump(); Thread.Sleep(10); } while (unchecked(Environment.TickCount - started) < ms);
  }
  static bool WaitForClipboard(uint before, int timeoutMs) {
    var started = Environment.TickCount;
    while (unchecked(Environment.TickCount - started) < timeoutMs) {
      if (GetClipboardSequenceNumber() != before) { Wait(30); return true; }
      Wait(15);
    }
    return GetClipboardSequenceNumber() != before;
  }

  // ---- Keyboard ---------------------------------------------------------------------------
  static INPUT Key(ushort key, uint flags) { var input = new INPUT(); input.type = 1; input.U.ki.wVk = key; input.U.ki.dwFlags = flags; return input; }
  static bool IsDown(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
  static void Chord(ushort key) {
    var started = Environment.TickCount;
    while (IsDown(0x10) || IsDown(0x11) || IsDown(0x12) || IsDown(0x5B) || IsDown(0x5C)) {
      if (unchecked(Environment.TickCount - started) > 2000) throw new InvalidOperationException("Release Ctrl, Shift, and Alt, then try again.");
      Wait(25);
    }
    var inputs = new [] { Key(0x11, 0), Key(key, 0), Key(key, 2), Key(0x11, 2) };
    var inserted = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (inserted != (uint)inputs.Length) throw new InvalidOperationException("Windows rejected simulated keyboard input (" + inserted + "/" + inputs.Length + " events; error " + Marshal.GetLastWin32Error() + ").");
  }
  static bool Activate(IntPtr target) {
    var foreground = GetForegroundWindow();
    var foregroundThread = GetWindowThreadProcessId(foreground, IntPtr.Zero);
    var targetThread = GetWindowThreadProcessId(target, IntPtr.Zero);
    var currentThread = GetCurrentThreadId();
    var attachedForeground = foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
    var attachedTarget = targetThread != currentThread && AttachThreadInput(currentThread, targetThread, true);
    try {
      if (IsIconic(target)) ShowWindow(target, 9);
      BringWindowToTop(target);
      SetActiveWindow(target);
      return SetForegroundWindow(target);
    } finally {
      if (attachedTarget) AttachThreadInput(currentThread, targetThread, false);
      if (attachedForeground) AttachThreadInput(currentThread, foregroundThread, false);
    }
  }
  static void FocusTarget(IntPtr target, string failure) {
    if (target == IntPtr.Zero || !IsWindow(target)) throw new InvalidOperationException(failure);
    if (GetForegroundWindow() != target && !Activate(target)) throw new InvalidOperationException(failure);
    Wait(120);
    if (GetForegroundWindow() != target) throw new InvalidOperationException("The original app is no longer active. Nothing was replaced.");
  }

  // ---- UI Automation ----------------------------------------------------------------------
  // Queried from compiled code: from a PowerShell expression, managed UIA reported native edit
  // controls in other apps as a Pane without ValuePattern.
  static string FocusedRuntimeId() {
    try {
      var focused = AutomationElement.FocusedElement;
      return focused == null ? "" : string.Join(".", focused.GetRuntimeId());
    } catch (Exception) { return ""; }
  }
  static string CheckFocusedField(string runtimeId, string expected) {
    var focused = AutomationElement.FocusedElement;
    if (focused == null) return "The original text field is no longer focused. Nothing was replaced.";
    if (string.Join(".", focused.GetRuntimeId()) != runtimeId) return "The focused text field changed. Nothing was replaced.";
    object pattern;
    if (!focused.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) || ((ValuePattern)pattern).Current.IsReadOnly) return "This text field cannot be safely replaced.";
    if (!string.Equals(((ValuePattern)pattern).Current.Value, expected, StringComparison.Ordinal)) return "The text changed since this suggestion was created. Nothing was replaced.";
    return "";
  }
  // The editor ClearWrite read: the focused element, or one of its first six ancestors when the
  // focus reader resolved a container around the focused field (common in browsers and Electron
  // apps). Null when focus has moved to a different editor.
  static AutomationElement FindEditor(string runtimeId) {
    if (string.IsNullOrEmpty(runtimeId)) return null;
    try {
      var element = AutomationElement.FocusedElement;
      for (int depth = 0; element != null && depth < 7; depth++) {
        if (string.Join(".", element.GetRuntimeId()) == runtimeId) return element;
        element = TreeWalker.RawViewWalker.GetParent(element);
      }
    } catch (Exception) { }
    return null;
  }

  // Classic edit controls ignore Ctrl+A, so select through TextPattern when available.
  static bool SelectAllFocused() {
    try {
      var focused = AutomationElement.FocusedElement;
      object pattern;
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return false;
      ((TextPattern)pattern).DocumentRange.Select();
      return true;
    } catch (Exception) { return false; }
  }

  // ---- Clipboard --------------------------------------------------------------------------
  static void OpenOrThrow() {
    for (int attempt = 0; attempt < 40; attempt++) {
      if (OpenClipboard(owner)) return;
      Wait(15);
    }
    throw new InvalidOperationException("Another app is using the clipboard. Try again.");
  }
  // Handle-based GDI formats cannot be copied as bytes; Windows synthesizes them from CF_DIB.
  static bool Copyable(uint format) {
    if (format == 2 || format == 3 || format == 9 || format == 14) return false;          // BITMAP, METAFILEPICT, PALETTE, ENHMETAFILE
    if (format == 0x80 || format == 0x82 || format == 0x83 || format == 0x8E) return false; // owner-display/display formats
    if (format >= 0x200 && format <= 0x3FF) return false;                                     // private and GDI object ranges
    return true;
  }
  static Snapshot TakeSnapshot() {
    var snapshot = new Snapshot();
    OpenOrThrow();
    try {
      long total = 0;
      uint format = 0;
      while ((format = EnumClipboardFormats(format)) != 0) {
        if (!Copyable(format)) continue;
        var handle = GetClipboardData(format);
        if (handle == IntPtr.Zero) continue;
        long size = (long)GlobalSize(handle).ToUInt64();
        if (size <= 0) continue;
        if (total + size > SnapshotLimit) throw new InvalidOperationException("What you copied last is too large for ClearWrite to put back afterwards, so nothing was changed. Use Copy instead.");
        var pointer = GlobalLock(handle);
        if (pointer == IntPtr.Zero) continue;
        try {
          var bytes = new byte[size];
          Marshal.Copy(pointer, bytes, 0, (int)size);
          snapshot.Formats.Add(new KeyValuePair<uint, byte[]>(format, bytes));
          total += size;
        } finally { GlobalUnlock(handle); }
      }
      snapshot.Empty = snapshot.Formats.Count == 0;
    } finally { CloseClipboard(); }
    return snapshot;
  }
  static void SetBytes(uint format, byte[] bytes) {
    var memory = GlobalAlloc(GMEM_MOVEABLE, new UIntPtr((ulong)Math.Max(bytes.Length, 1)));
    if (memory == IntPtr.Zero) return;
    var pointer = GlobalLock(memory);
    if (pointer == IntPtr.Zero) { GlobalFree(memory); return; }
    try { Marshal.Copy(bytes, 0, pointer, bytes.Length); } finally { GlobalUnlock(memory); }
    if (SetClipboardData(format, memory) == IntPtr.Zero) GlobalFree(memory);
  }
  // Marks ClearWrite-written content so clipboard history and cloud clipboard skip it.
  static void MarkPrivate() {
    SetBytes(RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"), new byte[] { 0, 0, 0, 0 });
    SetBytes(RegisterClipboardFormat("CanIncludeInClipboardHistory"), new byte[] { 0, 0, 0, 0 });
    SetBytes(RegisterClipboardFormat("CanUploadToCloudClipboard"), new byte[] { 0, 0, 0, 0 });
  }
  static void WriteText(string text) {
    OpenOrThrow();
    try {
      EmptyClipboard();
      SetBytes(CF_UNICODETEXT, Encoding.Unicode.GetBytes(text + "\0"));
      MarkPrivate();
    } finally { CloseClipboard(); }
  }
  static string ReadText() {
    OpenOrThrow();
    try {
      var handle = GetClipboardData(CF_UNICODETEXT);
      if (handle == IntPtr.Zero) return "";
      var pointer = GlobalLock(handle);
      if (pointer == IntPtr.Zero) return "";
      try { return Marshal.PtrToStringUni(pointer) ?? ""; } finally { GlobalUnlock(handle); }
    } finally { CloseClipboard(); }
  }
  static void Restore(Snapshot snapshot) {
    OpenOrThrow();
    try {
      EmptyClipboard();
      if (!snapshot.Empty) {
        foreach (var entry in snapshot.Formats) SetBytes(entry.Key, entry.Value);
        // The user's content was already recorded when they copied it; do not record it twice.
        MarkPrivate();
      }
    } finally { CloseClipboard(); }
  }
  // Restores now if nothing else has been copied since ClearWrite wrote to the clipboard.
  static void FlushPendingRestore(bool force) {
    if (pendingSnapshot == null || (!force && DateTime.UtcNow < pendingDue)) return;
    var snapshot = pendingSnapshot;
    pendingSnapshot = null;
    if (GetClipboardSequenceNumber() == pendingSequence) {
      try { Restore(snapshot); } catch (Exception) { }
    }
  }

  // ---- Actions ------------------------------------------------------------------------------
  static string Normalize(string value) { return (value ?? "").Replace("\r\n", "\n").Replace("\r", "\n"); }
  // When the selection really ended with a paragraph break (copied text ends in one), the pasted
  // text keeps it, so replacing a whole paragraph never merges it with the next one.
  static string MissingBreaks(string copied, string replacement) {
    var raw = copied ?? "";
    int end = raw.Length;
    while (end > 0 && (raw[end - 1] == '\r' || raw[end - 1] == '\n')) end--;
    var breaks = raw.Substring(end);
    if (breaks.Length == 0 || replacement.EndsWith("\n") || replacement.EndsWith("\r")) return "";
    return breaks;
  }
  static bool ExcludeTrailingBreaks(string expected) {
    try {
      var focused = AutomationElement.FocusedElement;
      object pattern;
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return false;
      var selection = ((TextPattern)pattern).GetSelection();
      if (selection.Length != 1) return false;
      var range = selection[0];
      for (int step = 0; step < 4; step++) {
        var text = range.GetText(-1) ?? "";
        if (text.Length == 0 || (text[text.Length - 1] != '\r' && text[text.Length - 1] != '\n')) break;
        if (range.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, -1) != -1) return false;
      }
      if (Normalize(range.GetText(-1)).TrimEnd('\n') != Normalize(expected).TrimEnd('\n') || Normalize(range.GetText(-1)).EndsWith("\n")) return false;
      range.Select();
      Wait(60);
      return true;
    } catch (Exception) { return false; }
  }

  // The focused editor's selected text ("" for a caret); null when it does not report one.
  static string SelectionText(string runtimeId) {
    try {
      var focused = FindEditor(runtimeId) ?? AutomationElement.FocusedElement;
      object pattern;
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return null;
      var selection = ((TextPattern)pattern).GetSelection();
      return selection != null && selection.Length == 1 ? selection[0].GetText(-1) ?? "" : null;
    } catch (Exception) { return null; }
  }

  static string SelectionTail() {
    try {
      var focused = AutomationElement.FocusedElement;
      object pattern;
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return "";
      var selection = ((TextPattern)pattern).GetSelection();
      if (selection.Length != 1) return "";
      var text = selection[0].GetText(-1) ?? "";
      int end = text.Length;
      while (end > 0 && (text[end - 1] == '\r' || text[end - 1] == '\n')) end--;
      return text.Substring(end).Length > 0 ? "x" + text.Substring(end) : "";
    } catch (Exception) { return ""; }
  }
  // Text as an app may hand it back through the clipboard: line endings, non-breaking and other
  // special spaces, zero-width characters and runs of whitespace are not significant.
  static string Loose(string value) {
    var text = Normalize(value).Replace('\u00A0', ' ').Replace('\u202F', ' ').Replace('\u2007', ' ').Replace("\u200B", "").Replace("\uFEFF", "");
    return System.Text.RegularExpressions.Regex.Replace(text, "\\s+", " ").Trim();
  }
  // Word and Outlook can add a paragraph break when copying a selection; ignore trailing breaks.
  static bool SameSelection(string copied, string expected) {
    return Normalize(copied).TrimEnd('\n') == Normalize(expected).TrimEnd('\n') || (Loose(copied).Length > 0 && Loose(copied) == Loose(expected));
  }

  // 0 = the app copied nothing, 1 = the copy matches `expected`, 2 = it copied something else.
  static int CopyMatches(string expected, out int copiedLength) {
    var before = GetClipboardSequenceNumber();
    Chord(0x43);
    copiedLength = 0;
    if (!WaitForClipboard(before, 900)) return 0;
    var copied = ReadText();
    copiedLength = copied.Length;
    return SameSelection(copied, expected) ? 1 : 2;
  }

  static string FieldValue(string runtimeId) {
    try {
      var editor = FindEditor(runtimeId) ?? AutomationElement.FocusedElement;
      object pattern;
      if (editor != null && editor.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return ((ValuePattern)pattern).Current.Value ?? "";
    } catch (Exception) { }
    return null;
  }

  // Replaces the whole verified field. The selection is made with Ctrl+A (what most apps expect)
  // or, when that copies something else or nothing, through UI Automation. A copy that matches the
  // field's text confirms the selection. When the app copies something else or nothing, its own
  // report of the selection has to match. In every case the field is read back after pasting: if it does not hold
  // exactly the corrected text, the paste is undone (Ctrl+Z) and the user is told.
  static string ReplaceField(long id, IntPtr target, string runtimeId, string expected, string replacement) {
    FocusTarget(target, "The original app could not be focused. Nothing was replaced.");
    var problem = CheckFocusedField(runtimeId, expected);
    if (problem.Length > 0) throw new InvalidOperationException(problem);
    var snapshot = TakeSnapshot();
    var original = GetClipboardSequenceNumber();
    bool pasted = false;
    string detail;
    try {
      int lengthA, lengthB = 0;
      Chord(0x41);
      Wait(80);
      int first = CopyMatches(expected, out lengthA);
      int second = first;
      if (first != 1 && SelectAllFocused()) { Wait(80); second = CopyMatches(expected, out lengthB); }
      detail = "selectAll=" + first + "/" + second + " copied=" + lengthA + "/" + lengthB + " expected=" + expected.Length;
      if (first != 1 && second != 1 && !SameSelection(SelectionText(runtimeId), expected)) {
        throw new FieldException("ClearWrite could not select exactly this field's text, so nothing was replaced. Use Copy instead.", detail);
      }
      WriteText(replacement);
      var written = GetClipboardSequenceNumber();
      if (GetForegroundWindow() != target) throw new FieldException("The original app is no longer active. Nothing was replaced.", detail);
      if (FindEditor(runtimeId) == null) throw new FieldException("The focused text field changed. Nothing was replaced.", detail);
      // A key pressed since the text was selected has replaced all of it: bring it back.
      var current = FieldValue(runtimeId);
      if (current != null && Loose(current) != Loose(expected)) {
        Chord(0x5A);
        Wait(200);
        var back = FieldValue(runtimeId);
        throw new FieldException(back != null && Loose(back) == Loose(expected)
          ? "You typed while the change was being made, so ClearWrite left your text as it was. Try again."
          : "You typed while the change was being made. If text is missing, press Ctrl+Z in the app.", detail + " typed");
      }
      Chord(0x56);
      pasted = true;
      pendingSnapshot = snapshot;
      pendingSequence = written;
      pendingDue = DateTime.UtcNow.AddMilliseconds(1200);
      // Read the field back.
      string value = null;
      var started = Environment.TickCount;
      while (unchecked(Environment.TickCount - started) < 1500) {
        Wait(60);
        value = FieldValue(runtimeId);
        if (value != null && Loose(value) == Loose(replacement)) return "{\"id\":" + id + ",\"ok\":true,\"detail\":\"" + B64(detail) + "\"}";
      }
      detail += " readBack=" + (value == null ? "none" : value.Length.ToString());
      if (value == null) return "{\"id\":" + id + ",\"ok\":true,\"detail\":\"" + B64(detail + " unverified") + "\"}";
      if (Loose(value) == Loose(expected)) throw new FieldException("The app did not accept the change. Nothing was replaced. Use Copy instead.", detail);
      // Something else happened (for example the text was inserted instead of replacing): undo it.
      Chord(0x5A);
      Wait(200);
      var restored = FieldValue(runtimeId);
      detail += " undo=" + (restored != null && Loose(restored) == Loose(expected) ? "ok" : "failed");
      throw new FieldException(restored != null && Loose(restored) == Loose(expected)
        ? "The change did not land correctly in this app, so ClearWrite undid it. Use Copy instead."
        : "The change did not land correctly in this app. Press Ctrl+Z in the app to undo it, then use Copy.", detail);
    } finally {
      if (!pasted && GetClipboardSequenceNumber() != original) { try { Restore(snapshot); } catch (Exception) { } }
    }
  }

  class FieldException : Exception {
    public readonly string Detail;
    public FieldException(string message, string detail) : base(message) { Detail = detail; }
  }

  // Console windows belong to whatever program runs in them, so they are told by their class.
  static bool IsOffLimits(IntPtr window, string excluded) {
    var name = new StringBuilder(64);
    GetClassName(window, name, name.Capacity);
    if (name.ToString() == "ConsoleWindowClass" || name.ToString() == "mintty") return excluded.Length > 0;
    uint process;
    GetWindowProcess(window, out process);
    try { return Array.IndexOf(excluded.Split('\n'), System.Diagnostics.Process.GetProcessById((int)process).ProcessName.ToLowerInvariant()) >= 0; }
    catch (Exception) { return false; }
  }

  // `excluded`: process names, one per line, in which nothing is ever copied (Ctrl+C would also stop
  // whatever is running in a terminal).
  static string Capture(long id, string excluded) {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    var target = GetForegroundWindow();
    POINT point;
    GetCursorPos(out point);
    if (IsOffLimits(target, excluded)) return "{\"id\":" + id + ",\"ok\":true,\"excluded\":true,\"target\":" + target.ToInt64() + ",\"copied\":false,\"text\":\"\",\"x\":" + point.X + ",\"y\":" + point.Y + "}";
    var snapshot = TakeSnapshot();
    var before = GetClipboardSequenceNumber();
    string text = "";
    bool copied;
    try {
      Chord(0x43);
      copied = WaitForClipboard(before, 900);
      if (copied) text = ReadText();
    } finally {
      if (GetClipboardSequenceNumber() != before) { try { Restore(snapshot); } catch (Exception) { } }
    }
    return "{\"id\":" + id + ",\"ok\":true,\"target\":" + target.ToInt64() + ",\"copied\":" + (copied ? "true" : "false") +
      ",\"text\":\"" + B64(text) + "\",\"x\":" + point.X + ",\"y\":" + point.Y + "}";
  }

  // mode "selection": the user's selection must still equal `expected`.
  // mode "field": the focused field must be `runtimeId` with value `expected`; it is selected whole.
  static string Replace(long id, string mode, IntPtr target, string runtimeId, string expected, string replacement) {
    FocusTarget(target, "The original app could not be focused. Nothing was replaced.");
    Caret caret = null;
    if (mode == "field") {
      var problem = CheckFocusedField(runtimeId, expected);
      if (problem.Length > 0) throw new InvalidOperationException(problem);
      caret = ReadCaret(runtimeId);
      if (!SelectAllFocused()) Chord(0x41);
      Wait(60);
    } else runtimeId = FocusedRuntimeId();
    // Some editors (RichEdit) leave a selected paragraph break off the clipboard; UI Automation
    // still reports it, so the pasted text can keep it.
    var selectedTail = mode == "field" ? "" : SelectionTail();
    var snapshot = TakeSnapshot();
    var before = GetClipboardSequenceNumber();
    bool pasted = false;
    bool verified = false;
    try {
      Chord(0x43);
      var copied = WaitForClipboard(before, 900);
      var copiedText = copied ? ReadText() : "";
      if (!copied || !SameSelection(copiedText, expected)) {
        throw new InvalidOperationException(mode == "field"
          ? "ClearWrite could not select exactly this field's text, so nothing was replaced. Use Copy instead."
          : "The original text is no longer selected, so nothing was replaced. Select it again and press the shortcut, or use Copy.");
      }
      // A selection that ends with a paragraph break: leave the break in place by shrinking the
      // selection to the text before it (UI Automation), so the paste can never merge paragraphs.
      // Editors without that support get the break appended to the pasted text instead.
      var keep = "";
      if (MissingBreaks(copiedText, replacement).Length > 0 || selectedTail.Length > 0) {
        if (!ExcludeTrailingBreaks(expected)) keep = MissingBreaks(copiedText.Length > 0 ? copiedText : selectedTail, replacement);
      }
      WriteText(replacement + keep);
      var written = GetClipboardSequenceNumber();
      if (GetForegroundWindow() != target) throw new InvalidOperationException("The original app is no longer active. Nothing was replaced.");
      if (runtimeId.Length > 0 && FocusedRuntimeId() != runtimeId) throw new InvalidOperationException("The focused text field changed. Nothing was replaced.");
      var shown = SelectionText(runtimeId);
      Chord(0x56);
      pasted = true;
      // The app reads the clipboard while it handles Ctrl+V; restore once it has had time.
      pendingSnapshot = snapshot;
      pendingSequence = written;
      pendingDue = DateTime.UtcNow.AddMilliseconds(1200);
      // Received mail, web pages and PDFs let text be selected and copied but not changed: there
      // the same words are still selected afterwards.
      if (!string.IsNullOrEmpty(shown) && Loose(shown) != Loose(replacement)) {
        var started = Environment.TickCount;
        string now = shown;
        while (now == shown && unchecked(Environment.TickCount - started) < 1200) { Wait(50); now = SelectionText(runtimeId); }
        if (now == shown) throw new InvalidOperationException("The app did not accept the change. Its text may be read-only. Use Copy instead.");
        verified = now != null;
      }
    } finally {
      if (!pasted && GetClipboardSequenceNumber() != before) { try { Restore(snapshot); } catch (Exception) { } }
      if (!pasted) RestoreCaret(target, runtimeId, caret);
    }
    return "{\"id\":" + id + ",\"ok\":true,\"verified\":" + (verified ? "true" : "false") + "}";
  }

  // Replaces individual spans inside a rich editor (TextPattern) without touching the rest of
  // the document. Each span is "before\u0001original\u0001after\u0001replacement"; spans are
  // separated by \u0002 and given last-to-first. A span is replaced only when before+original+after
  // occurs exactly once in the document, the narrowed range reads back as `original`, and copying
  // the selected range yields `original`. Stops at the first span that cannot be verified.
  const int CaretTailLimit = 20000;
  class Caret { public TextPatternRange Range; public string After; }

  static string TextAfter(TextPattern pattern, TextPatternRange position) {
    var rest = pattern.DocumentRange.Clone();
    rest.MoveEndpointByRange(TextPatternRangeEndpoint.Start, position, TextPatternRangeEndpoint.End);
    // Browsers may turn a space beside a changed word into a no-break space.
    return Normalize(rest.GetText(CaretTailLimit + 1)).Replace('\u00A0', ' ');
  }

  // Where the writer's caret is and the text after it; null when that cannot be read.
  static Caret ReadCaret(string runtimeId) {
    try {
      object pattern;
      var focused = FindEditor(runtimeId);
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return null;
      var selection = ((TextPattern)pattern).GetSelection();
      if (selection == null || selection.Length != 1) return null;
      var range = selection[0].Clone();
      range.MoveEndpointByRange(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.End);
      var after = TextAfter((TextPattern)pattern, range);
      return after.Length > CaretTailLimit ? null : new Caret { Range = range, After = after };
    } catch (Exception) { return null; }
  }

  // Copying before the editor has taken over the new selection copies nothing and costs a retry.
  static void WaitForSelection(TextPattern pattern, string expected) {
    Wait(40);
    for (int attempt = 0; attempt < 15; attempt++) {
      try {
        var selection = pattern.GetSelection();
        if (selection != null && selection.Length == 1 && selection[0].GetText(-1) == expected) break;
      } catch (Exception) { }
      Wait(30);
    }
    Wait(20);
  }

  // A change after the caret alters the text that is expected there afterwards. A change to the
  // word the caret is in leaves the caret at the end of that word.
  static void NoteChange(Caret caret, string tail, string original, string replacement) {
    if (caret == null || tail.Length >= caret.After.Length) return;
    int start = caret.After.Length - tail.Length - original.Length;
    caret.After = start < 0 ? tail : caret.After.Substring(0, start) + replacement + tail;
  }

  // Selects the empty range when the text after it is what the writer had, and checks that the
  // editor really put its caret there.
  static bool PlaceCaret(TextPattern pattern, TextPatternRange range, string after) {
    try {
      if ((range.GetText(1) ?? "").Length != 0 || TextAfter(pattern, range) != after) return false;
      range.Select();
      for (int attempt = 0; attempt < 10; attempt++) {
        Wait(20);
        var selection = pattern.GetSelection();
        if (selection != null && selection.Length == 1 && (selection[0].GetText(1) ?? "").Length == 0 && TextAfter(pattern, selection[0]) == after) return true;
      }
    } catch (Exception) { }
    return false;
  }

  // Puts the caret back where the writer was, so typing goes on there. Word and Outlook move the
  // saved position along with the text; elsewhere it is counted back from the end. A position is
  // used only when the text after it is exactly what is expected; otherwise the caret stays after
  // the last change.
  static void RestoreCaret(IntPtr target, string runtimeId, Caret caret) {
    if (caret == null || GetForegroundWindow() != target) return;
    try {
      object found;
      var focused = FindEditor(runtimeId);
      if (focused == null || !focused.TryGetCurrentPattern(TextPattern.Pattern, out found)) return;
      var pattern = (TextPattern)found;
      var counted = pattern.DocumentRange.Clone();
      counted.MoveEndpointByRange(TextPatternRangeEndpoint.Start, counted, TextPatternRangeEndpoint.End);
      // At the very end the saved position comes last: browsers lose the caret when it is reused.
      if (caret.After.Length == 0) { if (!PlaceCaret(pattern, counted, "")) PlaceCaret(pattern, caret.Range, ""); return; }
      if (PlaceCaret(pattern, caret.Range, caret.After)) return;
      for (int attempt = 0; attempt < 6; attempt++) {
        int off = TextAfter(pattern, counted).Length - caret.After.Length;
        if (off == 0) break;
        if (counted.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, off) == 0) return;
        counted.MoveEndpointByRange(TextPatternRangeEndpoint.End, counted, TextPatternRangeEndpoint.Start);
      }
      PlaceCaret(pattern, counted, caret.After);
    } catch (Exception) { }
  }

  const int LocateLimit = 50000;

  // The range that reads exactly `original` where before+original+after occurs once in the
  // document; null (with a reason) when that cannot be proved.
  static TextPatternRange Locate(TextPatternRange document, string before, string original, string after, out string problem) {
    problem = "";
    var needle = before + original + after;
    var found = document.FindText(needle, false, false);
    if (found != null && found.GetText(-1) == needle) {
      var rest = document.Clone();
      rest.MoveEndpointByRange(TextPatternRangeEndpoint.Start, found, TextPatternRangeEndpoint.End);
      if (rest.FindText(needle, false, false) != null) { problem = "A change could not be located unambiguously."; return null; }
      var narrowed = found.Clone();
      if ((before.Length == 0 || narrowed.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, before.Length) == before.Length)
        && (after.Length == 0 || narrowed.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, -after.Length) == -after.Length)
        && narrowed.GetText(-1) == original) return narrowed;
    }
    return LocateByPosition(document, found, before, original, after, out problem);
  }

  // Chrome, Edge and apps built on them (Teams, WhatsApp) return a range from FindText that is off
  // by one character for every paragraph above it. The place is then worked out from the
  // document's own text, and used only when everything before it and the words themselves match.
  static TextPatternRange LocateByPosition(TextPatternRange document, TextPatternRange near, string before, string original, string after, out string problem) {
    var full = document.GetText(LocateLimit + 1) ?? "";
    if (full.Length > LocateLimit) { problem = "A change could not be located exactly."; return null; }
    var needle = before + original + after;
    int at = full.IndexOf(needle, StringComparison.Ordinal);
    if (at < 0) { problem = "The text around a change is no longer the same."; return null; }
    if (full.IndexOf(needle, at + 1, StringComparison.Ordinal) >= 0) { problem = "A change could not be located unambiguously."; return null; }
    problem = "A change could not be located exactly.";
    int start = at + before.Length;
    var range = (near ?? document).Clone();
    range.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.Start);
    for (int attempt = 0; attempt < 6; attempt++) {
      int off = start - TextBefore(document, range).Length;
      if (off == 0) break;
      if (range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, off) == 0) return null;
      range.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.Start);
    }
    for (int attempt = 0; attempt < 6; attempt++) {
      int off = original.Length - (range.GetText(-1) ?? "").Length;
      if (off == 0) break;
      if (range.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, off) == 0) return null;
    }
    if (range.GetText(-1) != original || TextBefore(document, range) != full.Substring(0, start)) return null;
    problem = "";
    return range;
  }

  static string TextBefore(TextPatternRange document, TextPatternRange position) {
    var head = document.Clone();
    head.MoveEndpointByRange(TextPatternRangeEndpoint.End, position, TextPatternRangeEndpoint.Start);
    return head.GetText(-1) ?? "";
  }

  static string ReplaceSpans(long id, IntPtr target, string runtimeId, string payload) {
    FocusTarget(target, "The original app could not be focused. Nothing was replaced.");
    var spans = payload.Split('\u0002');
    int applied = 0;
    string problem = "";
    var caret = ReadCaret(runtimeId);
    // The user's clipboard is saved once and put back after the last change. If something else is
    // copied in between, that is what gets put back.
    Snapshot snapshot = null;
    uint owned = 0;
    bool selected = false;
    try {
    foreach (var raw in spans) {
      var parts = raw.Split('\u0001');
      if (parts.Length != 4 || parts[1].Length == 0) { problem = "Invalid change."; break; }
      string before = parts[0], original = parts[1], after = parts[2], replacement = parts[3];
      var focused = FindEditor(runtimeId);
      if (focused == null) { problem = "The focused text field changed."; break; }
      object pattern;
      if (!focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) { problem = "This editor does not support changing single words. Use Copy instead."; break; }
      // An editor can still be redrawing after the previous change, so its selection may lag behind.
      // Selecting and copying change nothing, so they are tried again before giving up.
      var tail = "";
      bool matched = false;
      for (int attempt = 0; attempt < 3 && !matched; attempt++) {
        if (attempt > 0) Wait(200 * attempt);
        if (GetForegroundWindow() != target || FindEditor(runtimeId) == null) { problem = "The original field is no longer active."; break; }
        var found = Locate(((TextPattern)pattern).DocumentRange, before, original, after, out problem);
        if (found == null) continue;
        tail = caret == null ? "" : TextAfter((TextPattern)pattern, found);
        found.Select();
        selected = true;
        WaitForSelection((TextPattern)pattern, original);
        if (snapshot == null || GetClipboardSequenceNumber() != owned) snapshot = TakeSnapshot();
        var copiedBefore = GetClipboardSequenceNumber();
        owned = copiedBefore;
        Chord(0x43);
        bool copied = WaitForClipboard(copiedBefore, attempt == 0 ? 450 : 900);
        owned = GetClipboardSequenceNumber();
        matched = copied && SameSelection(ReadText(), original);
        if (!matched) problem = "The selected text did not match the change.";
      }
      if (!matched) break;
      problem = "";
      var held = SelectionText(runtimeId);
      WriteText(replacement);
      owned = GetClipboardSequenceNumber();
      if (GetForegroundWindow() != target || FindEditor(runtimeId) == null) { problem = "The original field is no longer active."; break; }
      if (!string.IsNullOrEmpty(held) && SelectionText(runtimeId) != held) { problem = "You typed while the change was being made. Try again."; break; }
      Chord(0x56);
      // Wait until the editor shows the replacement (it has read the clipboard) before the
      // next span or restoring the user's clipboard; give up waiting after 1.5 s.
      var expectedNow = before + replacement + after;
      var started = Environment.TickCount;
      bool visible = false;
      while (unchecked(Environment.TickCount - started) < 1500) {
        Wait(40);
        try { if (((TextPattern)pattern).DocumentRange.FindText(expectedNow, false, false) != null) { visible = true; break; } } catch (Exception) { }
      }
      if (!visible) {
        bool unchanged = false;
        try { unchanged = ((TextPattern)pattern).DocumentRange.FindText(before + original + after, false, false) != null; } catch (Exception) { }
        if (unchanged) {
          problem = "The app did not accept the change. Use Copy instead.";
          // It may still be about to paste: the user's clipboard goes back a little later.
          pendingSnapshot = snapshot;
          pendingSequence = owned;
          pendingDue = DateTime.UtcNow.AddMilliseconds(1200);
          snapshot = null;
          break;
        }
        Wait(300);
      }
      NoteChange(caret, tail, original, replacement);
      applied++;
    }
    } finally {
      if (snapshot != null && GetClipboardSequenceNumber() == owned) { try { Restore(snapshot); } catch (Exception) { } }
    }
    if (selected) RestoreCaret(target, runtimeId, caret);
    return "{\"id\":" + id + ",\"ok\":true,\"applied\":" + applied + ",\"total\":" + spans.Length + ",\"problem\":\"" + B64(problem) + "\"}";
  }

  // Screen rectangles (physical pixels) of each span's original words in the focused editor,
  // located like ReplaceSpans (unique context, exact read-back). Read-only: no focus change, no
  // selection, no clipboard. Spans: "before\u0001original\u0001after" separated by \u0002.
  // A span that cannot be located exactly gets no rectangles.
  static string WordBounds(long id, IntPtr target, string runtimeId, string payload) {
    var result = new StringBuilder("{\"id\":" + id + ",\"ok\":true,\"bounds\":[");
    var spans = payload.Length == 0 ? new string[0] : payload.Split('\u0002');
    TextPattern text = null;
    if (GetForegroundWindow() == target) {
      try {
        var focused = FindEditor(runtimeId);
        object pattern;
        if (focused != null && focused.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) text = (TextPattern)pattern;
      } catch (Exception) { text = null; }
    }
    for (int index = 0; index < spans.Length; index++) {
      if (index > 0) result.Append(',');
      result.Append('[');
      var parts = spans[index].Split('\u0001');
      if (text != null && parts.Length == 3 && parts[1].Length > 0) {
        try {
          string unplaced;
          var found = Locate(text.DocumentRange, parts[0], parts[1], parts[2], out unplaced);
          if (found != null) {
            bool first = true;
            foreach (var rect in found.GetBoundingRectangles()) {
              if (rect.IsEmpty || rect.Width <= 0 || rect.Height <= 0) continue;
              if (!first) result.Append(',');
              first = false;
              result.Append("[" + (int)Math.Round(rect.X) + "," + (int)Math.Round(rect.Y) + "," + (int)Math.Round(rect.Width) + "," + (int)Math.Round(rect.Height) + "]");
            }
          }
        } catch (Exception) { }
      }
      result.Append(']');
    }
    return result.Append("]}").ToString();
  }

  static string B64(string value) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? "")); }
  static string Unb64(string value) { return value == "-" ? "" : Encoding.UTF8.GetString(Convert.FromBase64String(value)); }

  static string Handle(string line) {
    var parts = line.Split(' ');
    long id = 0;
    long.TryParse(parts[0], out id);
    try {
      if (parts.Length < 2) throw new InvalidOperationException("Invalid request.");
      var action = parts[1];
      // Measuring words never touches the clipboard, so it must not cut short the wait that lets a
      // slow app finish pasting.
      FlushPendingRestore(action != "word-bounds");
      long target = parts.Length > 2 ? long.Parse(parts[2]) : 0;
      if (action == "validate") {
        var size = Marshal.SizeOf(typeof(INPUT));
        if (size != (IntPtr.Size == 8 ? 40 : 28)) throw new InvalidOperationException("Unexpected native INPUT size: " + size + ".");
        return "{\"id\":" + id + ",\"ok\":true}";
      }
      if (action == "capture") return Capture(id, parts.Length > 3 ? Unb64(parts[3]) : "");
      if (action == "replace-field") {
        if (parts.Length < 6) throw new InvalidOperationException("Invalid request.");
        return ReplaceField(id, new IntPtr(target), Unb64(parts[3]), Unb64(parts[4]), Unb64(parts[5]));
      }
      if (action == "replace-selection") {
        if (parts.Length < 6) throw new InvalidOperationException("Invalid request.");
        return Replace(id, "selection", new IntPtr(target), Unb64(parts[3]), Unb64(parts[4]), Unb64(parts[5]));
      }
      if (action == "word-bounds") {
        if (parts.Length < 5) throw new InvalidOperationException("Invalid request.");
        return WordBounds(id, new IntPtr(target), Unb64(parts[3]), Unb64(parts[4]));
      }
      if (action == "replace-spans") {
        if (parts.Length < 5) throw new InvalidOperationException("Invalid request.");
        return ReplaceSpans(id, new IntPtr(target), Unb64(parts[3]), Unb64(parts[4]));
      }
      throw new InvalidOperationException("Unknown input action.");
    } catch (Exception error) {
      var detail = error is FieldException ? ((FieldException)error).Detail : "";
      return "{\"id\":" + id + ",\"ok\":false,\"error\":\"" + B64(error.Message) + "\",\"detail\":\"" + B64(detail) + "\"}";
    }
  }

  public static void Run() {
    // Physical pixels on every monitor, so word rectangles and the cursor position are exact.
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    // A message-only window owns ClearWrite's clipboard writes (SetClipboardData needs an owner).
    owner = CreateWindowEx(0, "STATIC", "ClearWrite input", 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    var reader = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) requests.Add(line);
      requests.CompleteAdding();
    });
    reader.IsBackground = true;
    reader.Start();
    Console.Out.WriteLine("{\"ready\":true}");
    Console.Out.Flush();
    while (!requests.IsCompleted) {
      Pump();
      FlushPendingRestore(false);
      string line;
      if (!requests.TryTake(out line, 20)) continue;
      if (line.Trim().Length == 0) continue;
      var response = Handle(line.Trim());
      Console.Out.WriteLine(response);
      Console.Out.Flush();
    }
    FlushPendingRestore(true);
  }
}
