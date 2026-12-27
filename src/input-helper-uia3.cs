// The few UI Automation types input-helper.cs uses, on top of UIA3 (Windows' current client).
// Managed UI Automation cannot see editors in windowless web views such as WhatsApp's. For those,
// input-helper.ps1 -Uia3 compiles input-helper.cs against this file instead, in a process of its
// own: the two clients cannot share one. The checks before every change are the same code.
namespace ClearWriteUia3 {
  using System;
  using System.Collections.Generic;
  using System.Runtime.InteropServices;
  using Native = Interop.UIAutomationClient;

  public enum TextPatternRangeEndpoint { Start = 0, End = 1 }
  public enum TextUnit { Character = 0, Format = 1, Word = 2, Line = 3, Paragraph = 4, Page = 5, Document = 6 }

  public class AutomationElement {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    static Native.IUIAutomation client;
    static Native.IUIAutomationElement cached;
    static IntPtr cachedWindow;
    readonly Native.IUIAutomationElement element;
    AutomationElement(Native.IUIAutomationElement value) { element = value; }

    static Native.IUIAutomation Client() {
      if (client == null) {
        client = new Native.CUIAutomation8Class();
        var timed = (Native.IUIAutomation2)client;
        timed.ConnectionTimeout = 2000;
        timed.TransactionTimeout = 2000;
      }
      return client;
    }

    static bool Usable(Native.IUIAutomationElement candidate) {
      return Convert.ToBoolean(candidate.CurrentHasKeyboardFocus) && Convert.ToBoolean(candidate.CurrentIsEnabled) && !Convert.ToBoolean(candidate.CurrentIsPassword);
    }

    // The edit control with the keyboard focus in the foreground window, found the way
    // native-editor-reader.cs finds it; null when there is none, or it is a password box.
    public static AutomationElement FocusedElement {
      get {
        var window = GetForegroundWindow();
        if (window == IntPtr.Zero) return null;
        try { if (cached != null && cachedWindow == window && Usable(cached)) return new AutomationElement(cached); } catch (Exception) { }
        cached = null;
        var automation = Client();
        var root = automation.ElementFromHandle(window);
        if (root == null) return null;
        var wanted = automation.CreateAndCondition(automation.CreatePropertyCondition(30003, 50004), automation.CreatePropertyCondition(30008, true));
        var found = root.FindFirst(Native.TreeScope.TreeScope_Descendants, wanted);
        if (found == null || !Usable(found) || GetForegroundWindow() != window) return null;
        cached = found;
        cachedWindow = window;
        return new AutomationElement(found);
      }
    }

    public int[] GetRuntimeId() { return (int[])element.GetRuntimeId(); }

    public bool TryGetCurrentPattern(int id, out object pattern) {
      var found = element.GetCurrentPattern(id);
      pattern = null;
      if (found is Native.IUIAutomationTextPattern && id == TextPattern.Pattern) pattern = new TextPattern((Native.IUIAutomationTextPattern)found);
      else if (found is Native.IUIAutomationValuePattern && id == ValuePattern.Pattern) pattern = new ValuePattern((Native.IUIAutomationValuePattern)found);
      return pattern != null;
    }
  }

  // The focused edit control is found directly, so there is no container to climb to.
  public class TreeWalker {
    public static readonly TreeWalker RawViewWalker = new TreeWalker();
    public AutomationElement GetParent(AutomationElement element) { return null; }
  }

  public class ValuePattern {
    public const int Pattern = 10002;
    readonly Native.IUIAutomationValuePattern pattern;
    internal ValuePattern(Native.IUIAutomationValuePattern value) { pattern = value; }
    public ValuePattern Current { get { return this; } }
    public bool IsReadOnly { get { return Convert.ToBoolean(pattern.CurrentIsReadOnly); } }
    public string Value { get { return pattern.CurrentValue; } }
  }

  public class TextPattern {
    public const int Pattern = 10014;
    readonly Native.IUIAutomationTextPattern pattern;
    internal TextPattern(Native.IUIAutomationTextPattern value) { pattern = value; }
    public TextPatternRange DocumentRange { get { return new TextPatternRange(pattern.DocumentRange); } }
    public TextPatternRange[] GetSelection() {
      var selection = pattern.GetSelection();
      var ranges = new TextPatternRange[selection == null ? 0 : selection.Length];
      for (int index = 0; index < ranges.Length; index++) ranges[index] = new TextPatternRange(selection.GetElement(index));
      return ranges;
    }
  }

  public class TextPatternRange {
    readonly Native.IUIAutomationTextRange range;
    internal TextPatternRange(Native.IUIAutomationTextRange value) { range = value; }
    static Native.TextPatternRangeEndpoint End(TextPatternRangeEndpoint value) { return (Native.TextPatternRangeEndpoint)(int)value; }
    public TextPatternRange Clone() { return new TextPatternRange(range.Clone()); }
    public string GetText(int limit) { return range.GetText(limit); }
    public void Select() { range.Select(); }
    public TextPatternRange FindText(string text, bool backward, bool ignoreCase) {
      var found = range.FindText(text, backward ? 1 : 0, ignoreCase ? 1 : 0);
      return found == null ? null : new TextPatternRange(found);
    }
    public int MoveEndpointByUnit(TextPatternRangeEndpoint endpoint, TextUnit unit, int count) { return range.MoveEndpointByUnit(End(endpoint), (Native.TextUnit)(int)unit, count); }
    public void MoveEndpointByRange(TextPatternRangeEndpoint endpoint, TextPatternRange target, TextPatternRangeEndpoint targetEndpoint) { range.MoveEndpointByRange(End(endpoint), target.range, End(targetEndpoint)); }
    public System.Windows.Rect[] GetBoundingRectangles() {
      var values = range.GetBoundingRectangles() ?? new double[0];
      var rectangles = new List<System.Windows.Rect>();
      for (int index = 0; index + 3 < values.Length; index += 4) {
        if (values[index + 2] > 0 && values[index + 3] > 0) rectangles.Add(new System.Windows.Rect(values[index], values[index + 1], values[index + 2], values[index + 3]));
      }
      return rectangles.ToArray();
    }
  }
}
