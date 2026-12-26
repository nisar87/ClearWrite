// Small Windows helpers for src/focus-monitor.ps1.
using System;
using System.Runtime.InteropServices;

public static class ClearWriteFocusNative {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static long ForegroundHandle() { return GetForegroundWindow().ToInt64(); }
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  public static uint ForegroundProcessId() { uint id; GetWindowThreadProcessId(GetForegroundWindow(), out id); return id; }
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  // Per-monitor DPI awareness v2: UI Automation rectangles are then physical pixels on every
  // monitor, which ClearWrite converts to Electron DIPs with screen.screenToDipRect.
  [DllImport("user32.dll")] static extern IntPtr GetThreadDpiAwarenessContext();
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr value);
  public static bool UsePhysicalPixels() {
    try {
      SetProcessDpiAwarenessContext(new IntPtr(-4));
      return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2;
    } catch (EntryPointNotFoundException) { return false; }
  }
}

// Native z-order probe for the ClearWrite panel window (diagnostics + topmost repair input).
// Reports only window-state flags, never window titles or text.
public static class ClearWritePanelNative {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr hWnd, int index);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint command);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  static bool Topmost(IntPtr hWnd) { return (GetWindowLong(hWnd, -20) & 0x8) != 0; }
  // "gone", or four flags: visible, topmost, foregroundTopmost, coveredByForeground.
  public static string State(long handle) {
    IntPtr panel = new IntPtr(handle);
    if (handle == 0 || !IsWindow(panel)) return "gone";
    bool visible = IsWindowVisible(panel) && !IsIconic(panel);
    IntPtr foreground = GetForegroundWindow();
    bool covered = false;
    if (visible && foreground != IntPtr.Zero && foreground != panel) {
      int guard = 0;
      for (IntPtr above = GetWindow(panel, 3); above != IntPtr.Zero && guard < 5000; above = GetWindow(above, 3)) {
        guard++;
        if (above != foreground) continue;
        RECT a; RECT b;
        if (GetWindowRect(panel, out a) && GetWindowRect(foreground, out b)) {
          covered = a.Left < b.Right && b.Left < a.Right && a.Top < b.Bottom && b.Top < a.Bottom;
        }
        break;
      }
    }
    bool foregroundTopmost = foreground != IntPtr.Zero && Topmost(foreground);
    return (visible ? "1" : "0") + (Topmost(panel) ? "1" : "0") + (foregroundTopmost ? "1" : "0") + (covered ? "1" : "0");
  }
}
