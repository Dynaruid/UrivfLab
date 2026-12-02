# SPDX-License-Identifier: BSD-3-Clause
param(
  [Parameter(Mandatory=$true)][int]$TestbedProcess,
  [Parameter(Mandatory=$true)][ValidateSet('showProbe', 'alternateMonitor', 'resizeCorner', 'textAccessibility', 'editorTextRange', 'inspect', 'plus', 'edit', 'tab', 'scrollEditor', 'clickSaved', 'inspectSaved', 'clickClient', 'sampleClient', 'fillEditor', 'clearEditor', 'accessibility', 'dragExplorer', 'dragOut', 'menuClick', 'menuShortcut', 'windowState', 'clickNativeButton', 'nativeWebView', 'typeKorean', 'narrator')][string]$Action,
  [int]$ClickX, [int]$ClickY, [string]$DropFile, [switch]$CancelDrop,
  [ValidateRange(1, 384)][int]$SampleWidth = 1, [ValidateRange(1, 384)][int]$SampleHeight = 1,
  [string]$WindowTitle, [ValidateSet('GKSRMF', 'SKAN')][string]$ImeKeys, [switch]$RetryIme,
  [string]$NarratorNext, [switch]$MoveDropAcrossMonitors, [switch]$FitToMonitor, [long]$ParentHandle
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class TestbedControls {
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct GuiState {
    public int Size, Flags;
    public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
    public Rect CaretRect;
  }
  [StructLayout(LayoutKind.Sequential)] private struct MouseInput {
    public int X, Y;
    public uint Data, Flags, Time;
    public UIntPtr Extra;
  }
  [StructLayout(LayoutKind.Sequential)] private struct Input {
    public uint Type;
    public MouseInput Mouse;
  }
  public delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point point);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr window, StringBuilder name, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr length, [Out] StringBuilder text);
  [DllImport("user32.dll", EntryPoint="SendMessageW", CharSet=CharSet.Unicode, ExactSpelling=true)] public static extern IntPtr SendText(IntPtr window, uint message, IntPtr unused, string text);
  [DllImport("user32.dll", EntryPoint="SendMessageW")] public static extern IntPtr SendNumber(IntPtr window, uint message, IntPtr value, IntPtr extra);
  [DllImport("user32.dll", EntryPoint="SendMessageTimeoutW", SetLastError=true)] private static extern IntPtr SendWithTimeout(IntPtr window, uint message, IntPtr value, IntPtr extra, uint flags, uint timeout, out UIntPtr result);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern uint GetSysColor(int index);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  public static bool Owns(IntPtr window, int pid) {
    uint owner;
    return GetWindowThreadProcessId(window, out owner) != 0 && owner == pid;
  }
  [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetDefaultIMEWnd(IntPtr window);
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GuiState state);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] public static extern IntPtr GetMenu(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetSubMenu(IntPtr menu, int index);
  [DllImport("user32.dll")] public static extern bool GetMenuItemRect(IntPtr window, IntPtr menu, uint item, out Rect rect);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint key, uint mode);

  public static string ClassOf(IntPtr window) {
    var name = new StringBuilder(96);
    GetClassName(window, name, name.Capacity);
    return name.ToString();
  }
  public static IntPtr FindChild(IntPtr parent, string className) {
    var result = IntPtr.Zero;
    EnumChildWindows(parent, (child, ignored) => {
      if (GetParent(child) != parent || !String.Equals(ClassOf(child), className, StringComparison.OrdinalIgnoreCase)) return true;
      result = child;
      return false;
    }, IntPtr.Zero);
    return result;
  }
  private static void SendMouse(uint flags, int x = 0, int y = 0) {
    var inputs = new[] { new Input { Mouse = new MouseInput { X = x, Y = y, Flags = flags } } };
    if (SendInput(1, inputs, Marshal.SizeOf(typeof(Input))) != 1)
      throw new Win32Exception(Marshal.GetLastWin32Error());
  }
  public static void MovePointer(int x, int y) {
    // SendInput interprets virtual-desktop coordinates with MOUSEEVENTF_VIRTUALDESK.
    int scaledX = (int)((x - GetSystemMetrics(76) + 0.5) * 65536 / GetSystemMetrics(78));
    int scaledY = (int)((y - GetSystemMetrics(77) + 0.5) * 65536 / GetSystemMetrics(79));
    SendMouse(0xc001, scaledX, scaledY);
  }
  public static void PressPointer(bool pressed) { SendMouse(pressed ? 2u : 4u); }
  public static int DragDistance() { return Math.Max(16, GetSystemMetrics(68) + 4); }
  public static bool IsBottomRightGrip(IntPtr window, Point point) {
    if (GetAncestor(WindowFromPoint(point), 2) != window) return false;
    var coordinates = new IntPtr(unchecked((point.X & 0xffff) | (point.Y << 16)));
    UIntPtr hit;
    return SendWithTimeout(window, 0x84, IntPtr.Zero, coordinates, 3, 800, out hit) != IntPtr.Zero &&
      hit.ToUInt64() == 17; // HTBOTTOMRIGHT
  }
  public static IntPtr FindAppWindow(uint pid, string title) {
    var result = IntPtr.Zero;
    EnumWindows((window, ignored) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != pid || !IsWindowVisible(window)) return true;
      var text = new StringBuilder(256);
      GetWindowText(window, text, text.Capacity);
      if (!String.Equals(text.ToString(), title, StringComparison.Ordinal)) return true;
      result = window;
      return false;
    }, IntPtr.Zero);
    return result;
  }
  public static int KeyboardLanguage(IntPtr window) {
    uint process;
    return (int)(GetKeyboardLayout(GetWindowThreadProcessId(window, out process)).ToInt64() & 0xffff);
  }
  public static bool ImeOpen(IntPtr window) {
    UIntPtr result;
    if (SendWithTimeout(window, 0x283, new IntPtr(5), IntPtr.Zero, 3, 800, out result) == IntPtr.Zero)
      throw new Win32Exception(Marshal.GetLastWin32Error());
    return result != UIntPtr.Zero;
  }
  public static void Key(byte key, bool pressed, bool extended = false) {
    var flags = (pressed ? 0u : 2u) | (extended ? 1u : 0u);
    keybd_event(key, (byte)MapVirtualKey(key, 0), flags, UIntPtr.Zero);
  }
}
'@

function Invoke-TestbedClick($parent, $point) {
  $hit = [TestbedControls]::WindowFromPoint($point)
  $root = [TestbedControls]::GetAncestor($hit, 2)
  if ($root -ne $parent) {
    throw "The Testbed does not own screen point ($($point.X),$($point.Y)) on $([TestbedControls]::ClassOf($root))"
  }
  if ([TestbedControls]::GetForegroundWindow() -ne $parent) {
    [void][TestbedControls]::SetForegroundWindow($parent)
  }
  $cursor = New-Object TestbedControls+Point
  [void][TestbedControls]::GetCursorPos([ref]$cursor)
  try {
    [void][TestbedControls]::SetCursorPos($point.X, $point.Y)
    [TestbedControls]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    [TestbedControls]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    if ($Action -eq 'edit') {
      $focused = $false
      $target = New-Object TestbedControls+GuiState
      $target.Size = [Runtime.InteropServices.Marshal]::SizeOf($target)
      for ($attempt = 0; $attempt -lt 5 -and !$focused; $attempt++) {
        $focused = [TestbedControls]::GetForegroundWindow() -eq $parent -and
          [TestbedControls]::GetGUIThreadInfo(0, [ref]$target) -and $target.Focus -eq $hit
        if (!$focused) { Start-Sleep -Milliseconds 50 }
      }
      if (!$focused) { throw 'The isolated Win32 editor did not receive keyboard focus' }
      [System.Windows.Forms.SendKeys]::SendWait('W9')
    }
  } finally {
    [void][TestbedControls]::SetCursorPos($cursor.X, $cursor.Y)
  }
  $hit
}

function Send-TestbedKey([byte]$key, [bool]$extended = $false) {
  [TestbedControls]::Key($key, $true, $extended)
  [TestbedControls]::Key($key, $false, $extended)
  Start-Sleep -Milliseconds 40
}

function Invoke-NarratorChord([byte]$modifier, [byte]$additional, [byte]$key) {
  [TestbedControls]::Key($modifier, $true, $true)
  if ($additional) { [TestbedControls]::Key($additional, $true) }
  try { Send-TestbedKey $key } finally {
    if ($additional) { [TestbedControls]::Key($additional, $false) }
    [TestbedControls]::Key($modifier, $false, $true)
  }
}

function Get-NarratorSpokenPhrase([string]$expected) {
  Invoke-NarratorChord 0x2d 0 0x09
  Start-Sleep -Milliseconds 1000
  $before = [TestbedControls]::GetClipboardSequenceNumber()
  Invoke-NarratorChord 0x2d 0x11 0x58
  for ($attempt = 0; $attempt -lt 12; $attempt++) {
    if ([TestbedControls]::GetClipboardSequenceNumber() -ne $before -and
        [System.Windows.Forms.Clipboard]::GetText().Contains($expected)) { return $true }
    Start-Sleep -Milliseconds 100
  }
  return $false
}

$previousDpi = [TestbedControls]::SetThreadDpiAwarenessContext([IntPtr](-4))
try {
  $parent = if ($ParentHandle) {
    $handle = [IntPtr]::new($ParentHandle)
    if (![TestbedControls]::Owns($handle, $TestbedProcess)) { throw 'Testbed window retired' }
    $handle
  } elseif ($WindowTitle) {
    [TestbedControls]::FindAppWindow($TestbedProcess, $WindowTitle)
  } else {
    (Get-Process -Id $TestbedProcess).MainWindowHandle
  }
  if ($parent -eq [IntPtr]::Zero) { throw 'Missing test-owned Testbed window' }
  if ($Action -eq 'showProbe') {
    if ($FitToMonitor) {
      $work = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
      $rect = New-Object TestbedControls+Rect
      if (![TestbedControls]::GetWindowRect($parent, [ref]$rect)) { throw 'Missing probe window bounds' }
      $width = [Math]::Min($rect.Right - $rect.Left, $work.Width - 16)
      $height = [Math]::Min($rect.Bottom - $rect.Top, $work.Height - 16)
      $shown = [TestbedControls]::SetWindowPos($parent, [IntPtr](-1), ($work.Left + 8), ($work.Top + 8), $width, $height, 0x50)
    } else {
      $shown = [TestbedControls]::SetWindowPos($parent, [IntPtr](-1), 0, 0, 0, 0, 0x53)
    }
    [void][TestbedControls]::SetForegroundWindow($parent)
    @{ visible = $shown -and [TestbedControls]::IsWindowVisible($parent); dpi = [TestbedControls]::GetDpiForWindow($parent); parent = $parent.ToInt64() } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'alternateMonitor') {
    if (!$WindowTitle) { throw 'Monitor movement requires the test-owned secondary window' }
    $screen = [System.Windows.Forms.Screen]::FromHandle($parent)
    $other = [System.Windows.Forms.Screen]::AllScreens |
      Where-Object DeviceName -NE $screen.DeviceName | Select-Object -First 1
    $previous = [TestbedControls]::GetDpiForWindow($parent)
    if ($other) {
      $work = $other.WorkingArea
      if (![TestbedControls]::SetWindowPos($parent, [IntPtr](-1), ($work.Left + 100), ($work.Top + 90), 0, 0, 0x0051)) {
        throw 'Could not move the test-owned secondary window'
      }
      Start-Sleep -Milliseconds 160
    }
    @{ previous = $previous; current = [TestbedControls]::GetDpiForWindow($parent); moved = [bool]$other } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'resizeCorner') {
    $original = New-Object TestbedControls+Rect
    if (![TestbedControls]::GetWindowRect($parent, [ref]$original)) { throw 'The test window has no bounds' }
    if ([TestbedControls]::GetForegroundWindow() -ne $parent) {
      [void][TestbedControls]::SetForegroundWindow($parent)
      Start-Sleep -Milliseconds 100
    }
    if ([TestbedControls]::GetForegroundWindow() -ne $parent) { throw 'The test window did not get foreground input' }
    $start = New-Object TestbedControls+Point
    $grip = $false
    foreach ($offset in @(2, 4, 6, 8, 12, 16, 20)) {
      $start.X = $original.Right - $offset
      $start.Y = $original.Bottom - $offset
      if ([TestbedControls]::IsBottomRightGrip($parent, $start)) {
        $grip = $true
        break
      }
    }
    if (!$grip) { throw 'The bottom-right resize grip of the test-owned window is unavailable' }
    $cursor = New-Object TestbedControls+Point
    [void][TestbedControls]::GetCursorPos([ref]$cursor)
    $gui = New-Object TestbedControls+GuiState
    $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
    $bounds = New-Object TestbedControls+Rect
    $sizes = [System.Collections.Generic.List[string]]::new()
    $width = $original.Right - $original.Left
    $height = $original.Bottom - $original.Top
    try {
      [TestbedControls]::MovePointer($start.X, $start.Y)
      Start-Sleep -Milliseconds 40
      [TestbedControls]::PressPointer($true)
      try {
        for ($attempt = 0; $attempt -lt 6; $attempt++) {
          if ([TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -and $gui.MoveSize -eq $parent) { break }
          Start-Sleep -Milliseconds 40
        }
        if ($gui.MoveSize -ne $parent) { throw 'The test window did not enter the Win32 sizing loop' }
        foreach ($step in (1..12 + 11..0)) {
          [TestbedControls]::MovePointer(($start.X - 8 * $step), ($start.Y - 5 * $step))
          Start-Sleep -Milliseconds 48
          if (![TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -or $gui.MoveSize -ne $parent) {
            throw 'The test window lost the Win32 sizing loop during the drag'
          }
          if ([TestbedControls]::GetWindowRect($parent, [ref]$bounds)) {
            $sizes.Add("$($bounds.Right - $bounds.Left)x$($bounds.Bottom - $bounds.Top)")
          }
        }
      } finally { [TestbedControls]::PressPointer($false) }
    } finally {
      [void][TestbedControls]::SetCursorPos($cursor.X, $cursor.Y)
      if ([TestbedControls]::GetWindowRect($parent, [ref]$bounds) -and
          ($bounds.Left -ne $original.Left -or $bounds.Top -ne $original.Top -or
           $bounds.Right -ne $original.Right -or $bounds.Bottom -ne $original.Bottom)) {
        [void][TestbedControls]::SetWindowPos($parent, [IntPtr]::Zero, $original.Left, $original.Top, $width, $height, 0x0014)
      }
    }
    @{ sizes = $sizes.ToArray(); initial = "${width}x${height}"; dpi = [TestbedControls]::GetDpiForWindow($parent) } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'windowState') {
    @{
      enabled = [TestbedControls]::IsWindowEnabled($parent)
      hasMenu = [TestbedControls]::GetMenu($parent) -ne [IntPtr]::Zero
    } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'textAccessibility') {
    if ([TestbedControls]::GetForegroundWindow() -ne $parent) { throw 'The test-owned editor must have foreground focus' }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $element = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($element.Current.Name -ne 'Write something') { throw 'Expected the Demo accessibility field' }
    $textPattern = $element.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
    $valuePattern = $element.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $selection = @($textPattern.GetSelection() | ForEach-Object {
      @{ text = $_.GetText(100); rects = @($_.GetBoundingRectangles() | ForEach-Object {
        @{ left = $_.Left; top = $_.Top; width = $_.Width; height = $_.Height }
      }) }
    })
    @{ value = $valuePattern.Current.Value; selection = $selection } | ConvertTo-Json -Depth 6 -Compress
    return
  }
  if ($Action -eq 'clickNativeButton') {
    $button = [TestbedControls]::FindChild($parent, 'Button')
    if ($button -eq [IntPtr]::Zero -or ![TestbedControls]::IsWindowVisible($button)) {
      @{ clicked = $false } | ConvertTo-Json -Compress
      return
    }
    $rect = New-Object TestbedControls+Rect
    [void][TestbedControls]::GetWindowRect($button, [ref]$rect)
    $point = New-Object TestbedControls+Point
    $point.X = [int](($rect.Left + $rect.Right) / 2)
    $point.Y = [int](($rect.Top + $rect.Bottom) / 2)
    $hit = Invoke-TestbedClick $parent $point
    @{ clicked = $hit -eq $button; handle = $button.ToInt64() } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'nativeWebView') {
    $document = [TestbedControls]::FindChild($parent, 'STATIC')
    @{ visible = $document -ne [IntPtr]::Zero -and [TestbedControls]::IsWindowVisible($document) } | ConvertTo-Json -Compress
    return
  }
  if ($Action -eq 'menuClick') {
    $menu = [TestbedControls]::GetMenu($parent)
    $submenu = [TestbedControls]::GetSubMenu($menu, 0)
    $rect = New-Object TestbedControls+Rect
    if (![TestbedControls]::GetMenuItemRect($parent, $menu, 0, [ref]$rect)) {
      throw 'Missing native menu'
    }
    $point = New-Object TestbedControls+Point
    $point.X = [int](($rect.Left + $rect.Right) / 2)
    $point.Y = [int](($rect.Top + $rect.Bottom) / 2)
    $cursor = New-Object TestbedControls+Point
    [void][TestbedControls]::GetCursorPos([ref]$cursor)
    $gui = New-Object TestbedControls+GuiState
    $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
    try {
      [void][TestbedControls]::SetCursorPos($point.X, $point.Y)
      [void](Invoke-TestbedClick $parent $point)
      for ($attempt = 0; $attempt -lt 5; $attempt++) {
        if ([TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -and $gui.MenuOwner -eq $parent) { break }
        Start-Sleep -Milliseconds 75
      }
      if ($gui.MenuOwner -ne $parent -or ![TestbedControls]::GetMenuItemRect([IntPtr]::Zero, $submenu, 0, [ref]$rect)) {
        throw 'The native submenu did not open'
      }
      $point.X = [int](($rect.Left + $rect.Right) / 2)
      $point.Y = [int](($rect.Top + $rect.Bottom) / 2)
      if ([TestbedControls]::ClassOf([TestbedControls]::WindowFromPoint($point)) -ne '#32768') {
        throw 'The native menu item is not visible'
      }
      [void][TestbedControls]::SetCursorPos($point.X, $point.Y)
      [TestbedControls]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
      [TestbedControls]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 100
      @{ clicked = $true } | ConvertTo-Json -Compress
    } finally {
      if ([TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -and $gui.MenuOwner -eq $parent) {
        [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
      }
      [void][TestbedControls]::SetCursorPos($cursor.X, $cursor.Y)
    }
    return
  }
  if ($Action -in 'dragExplorer', 'dragOut', 'menuShortcut', 'typeKorean', 'narrator', 'clickClient', 'sampleClient') {
    $point = New-Object TestbedControls+Point
    $point.X = $ClickX
    $point.Y = $ClickY
    $webview = [TestbedControls]::FindChild($parent, 'WRY_WEBVIEW')
    $viewport = if ($webview -ne [IntPtr]::Zero) { $webview } else { $parent }
    if (![TestbedControls]::ClientToScreen($viewport, [ref]$point)) { throw 'Missing Testbed WebView origin' }
    if ($Action -eq 'clickClient') {
      $hit = Invoke-TestbedClick $parent $point
      @{ hitClass = [TestbedControls]::ClassOf($hit); hitHandle = $hit.ToInt64() } | ConvertTo-Json -Compress
      return
    }
    if ($Action -eq 'sampleClient') {
      $hit = [TestbedControls]::WindowFromPoint($point)
      if ([TestbedControls]::GetAncestor($hit, 2) -ne $parent) {
        $bounds = New-Object TestbedControls+Rect
        [void][TestbedControls]::GetWindowRect($parent, [ref]$bounds)
        throw "The Testbed does not own sample ($($point.X),$($point.Y)); window ($($bounds.Left),$($bounds.Top),$($bounds.Right),$($bounds.Bottom)); hit $([TestbedControls]::ClassOf($hit))"
      }
      $editor = [TestbedControls]::FindChild($parent, 'Edit')
      $windowColor = [TestbedControls]::GetSysColor(5)
      $image = [System.Drawing.Bitmap]::new($SampleWidth, $SampleHeight)
      $drawing = [System.Drawing.Graphics]::FromImage($image)
      try {
        $drawing.CopyFromScreen($point.X, $point.Y, 0, 0, $image.Size)
        if ($SampleWidth -gt 1 -or $SampleHeight -gt 1) {
          $total = 0
          $edges = 0
          $rowGreen = @()
          for ($y = 0; $y -lt $SampleHeight; $y++) {
            $row = 0
            for ($x = 0; $x -lt $SampleWidth; $x++) {
              $green = [int]$image.GetPixel($x, $y).G
              $row += $green
              if ($x -gt 0) { $edges += [Math]::Abs($green - $previous) }
              $previous = $green
            }
            $total += $row
            $rowGreen += $row / $SampleWidth
          }
          @{ meanGreen = $total / ($SampleWidth * $SampleHeight); edges = $edges; rowGreen = $rowGreen; editorHandle = $editor.ToInt64() } | ConvertTo-Json -Compress
          return
        }
        $sample = $image.GetPixel(0, 0)
        @{
          sample = @($sample.R, $sample.G, $sample.B)
          windowColor = @(($windowColor -band 255), (($windowColor -shr 8) -band 255), (($windowColor -shr 16) -band 255))
          point = @($point.X, $point.Y)
          hitClass = [TestbedControls]::ClassOf($hit)
          hitHandle = $hit.ToInt64()
          editorHandle = $editor.ToInt64()
        } | ConvertTo-Json -Compress
      } finally {
        $drawing.Dispose()
        $image.Dispose()
      }
      return
    }
    if ($Action -eq 'dragOut') {
      $screen = [System.Windows.Forms.Screen]::FromHandle($parent)
      $other = [System.Windows.Forms.Screen]::AllScreens |
        Where-Object DeviceName -NE $screen.DeviceName | Select-Object -First 1
      $bounds = if ($other) { $other.WorkingArea } else { $screen.WorkingArea }
      $form = New-Object System.Windows.Forms.Form
      $form.Text = 'Urivf outbound drag fixture'
      $form.StartPosition = 'Manual'
      $form.AllowDrop = $true
      $form.TopMost = $true
      $form.Bounds = [System.Drawing.Rectangle]::new($bounds.Right - 345, $bounds.Top + 100, 285, 180)
      $received = @{ text = $false; uri = $false; formats = @() }
      $form.add_DragEnter({ param($sender, $event) $event.Effect = [System.Windows.Forms.DragDropEffects]::Copy })
      $form.add_DragDrop({
        param($sender, $event)
        $received.formats = @($event.Data.GetFormats($false))
        $received.text = $event.Data.GetData([System.Windows.Forms.DataFormats]::UnicodeText) -eq 'Urivf outbound text'
        foreach ($format in 'UniformResourceLocatorW', 'UniformResourceLocator', 'text/uri-list') {
          if (!$event.Data.GetDataPresent($format, $false)) { continue }
          $value = $event.Data.GetData($format, $false)
          if ($value -is [IO.MemoryStream]) {
            $encoding = if ($format -eq 'UniformResourceLocatorW') { [Text.Encoding]::Unicode } else { [Text.Encoding]::UTF8 }
            $value = $encoding.GetString($value.ToArray()).Trim([char]0).Trim()
          }
          if ($value -eq 'https://example.org/urivf-drag') { $received.uri = $true }
        }
      })
      $cursor = New-Object TestbedControls+Point
      [void][TestbedControls]::GetCursorPos([ref]$cursor)
      try {
        $form.Show()
        [void][TestbedControls]::SetThreadDpiAwarenessContext([IntPtr](-4))
        if (![TestbedControls]::SetWindowPos($form.Handle, [IntPtr](-1), ($bounds.Right - 345),
            ($bounds.Top + 100), 285, 180, 0x0050)) { throw 'Could not position the owned outbound receiver' }
        [System.Windows.Forms.Application]::DoEvents()
        $rect = New-Object TestbedControls+Rect
        if (![TestbedControls]::GetWindowRect($form.Handle, [ref]$rect)) { throw 'The outbound receiver has no window bounds' }
        $destination = New-Object TestbedControls+Point
        $destination.X = [int](($rect.Left + $rect.Right) / 2)
        $destination.Y = [int](($rect.Top + $rect.Bottom) / 2)
        $found = [TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($destination), 2)
        if ($found -ne $form.Handle) {
          throw "The outbound point ($($destination.X),$($destination.Y)) hit $([TestbedControls]::ClassOf($found))"
        }
        $sourceHit = Invoke-TestbedClick $parent $point
        Start-Sleep -Milliseconds 130
        [TestbedControls]::MovePointer($point.X, $point.Y)
        [TestbedControls]::PressPointer($true)
        try {
          foreach ($step in 1..22) {
            [TestbedControls]::MovePointer(
              ($point.X + [int](($destination.X - $point.X) * $step / 22)),
              ($point.Y + [int](($destination.Y - $point.Y) * $step / 22)))
            [System.Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 30
          }
          Start-Sleep -Milliseconds 140
          [System.Windows.Forms.Application]::DoEvents()
        } finally { [TestbedControls]::PressPointer($false) }
        for ($attempt = 0; $attempt -lt 8 -and !$received.formats.Count; $attempt++) {
          Start-Sleep -Milliseconds 50
          [System.Windows.Forms.Application]::DoEvents()
        }
        $received.sourceHit = [TestbedControls]::ClassOf($sourceHit)
        $received | ConvertTo-Json -Compress
      } finally {
        $form.Close()
        $form.Dispose()
        [void][TestbedControls]::SetCursorPos($cursor.X, $cursor.Y)
      }
      return
    }
    if ($Action -eq 'narrator') {
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
      $desktopSession = (Get-Process -Id $TestbedProcess).SessionId
      if (Get-Process Narrator -ErrorAction SilentlyContinue | Where-Object SessionId -EQ $desktopSession) {
        throw 'A Narrator session is already active on this desktop'
      }
      if (![TestbedControls]::SetWindowPos($parent, [IntPtr](-1), 0, 0, 0, 0, 0x53)) {
        throw 'Could not raise the isolated Testbed for Narrator'
      }
      [void](Invoke-TestbedClick $parent $point)
      $narrator = $null
      $clipboard = [System.Windows.Forms.Clipboard]::GetDataObject()
      $sequence = [TestbedControls]::GetClipboardSequenceNumber()
      try {
        Invoke-NarratorChord 0x5b 0x11 0x0d
        for ($attempt = 0; $attempt -lt 20 -and !$narrator; $attempt++) {
          $narrator = Get-Process Narrator -ErrorAction SilentlyContinue |
            Where-Object SessionId -EQ $desktopSession | Select-Object -First 1
          if (!$narrator) { Start-Sleep -Milliseconds 150 }
        }
        if (!$narrator) { throw 'Narrator did not start from the Windows shortcut' }
        Start-Sleep -Milliseconds 1400
        [void](Invoke-TestbedClick $parent $point)
        if ([TestbedControls]::GetForegroundWindow() -ne $parent) { throw 'Narrator did not focus Testbed' }
        $result = @{
          uiaEditor = [System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name -match 'Window draft'
          editor = Get-NarratorSpokenPhrase 'Window draft'
        }
        if (!$result.editor) { $result.editor = Get-NarratorSpokenPhrase 'Window draft' }
        if ($NarratorNext) {
          Send-TestbedKey 0x09
          for ($attempt = 0; $attempt -lt 8; $attempt++) {
            $result.uiaTab = [System.Windows.Automation.AutomationElement]::FocusedElement.Current.Name
            if ($result.uiaTab -like "*$NarratorNext*") { break }
            Start-Sleep -Milliseconds 100
          }
          $result.ownedFocus = [TestbedControls]::GetForegroundWindow() -eq $parent
        }
        $result | ConvertTo-Json -Compress
      } finally {
        try {
          if ($narrator -and (Get-Process -Id $narrator.Id -ErrorAction SilentlyContinue)) {
            Invoke-NarratorChord 0x5b 0x11 0x0d
            for ($attempt = 0; $attempt -lt 18; $attempt++) {
              if (!(Get-Process -Id $narrator.Id -ErrorAction SilentlyContinue)) { break }
              Start-Sleep -Milliseconds 200
            }
            if (Get-Process -Id $narrator.Id -ErrorAction SilentlyContinue) {
              throw 'The test-owned Narrator session did not stop'
            }
          }
        } finally {
          if ($sequence -ne [TestbedControls]::GetClipboardSequenceNumber()) {
            if ($clipboard) { [System.Windows.Forms.Clipboard]::SetDataObject($clipboard, $true) }
            else { [System.Windows.Forms.Clipboard]::Clear() }
          }
        }
      }
      return
    }
    if ($Action -eq 'typeKorean') {
      if (!$ImeKeys) { throw 'Missing Testbed IME fixture' }
      if (![TestbedControls]::SetWindowPos($parent, [IntPtr](-1), 0, 0, 0, 0, 0x53)) {
        throw 'The isolated Testbed could not come to the front'
      }
      Start-Sleep -Milliseconds 90
      [void](Invoke-TestbedClick $parent $point)
      Start-Sleep -Milliseconds 180
      $gui = New-Object TestbedControls+GuiState
      $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
      if ([TestbedControls]::GetForegroundWindow() -ne $parent -or
          ![TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -or
          [TestbedControls]::GetAncestor($gui.Focus, 2) -ne $parent -or
          [TestbedControls]::KeyboardLanguage($gui.Focus) -ne 0x0412) {
        throw 'The focused Testbed editor needs the Korean keyboard layout'
      }
      $ime = [TestbedControls]::ImmGetDefaultIMEWnd($gui.Focus)
      if ($ime -eq [IntPtr]::Zero) { throw 'The focused Testbed editor has no OS IME' }
      $open = [TestbedControls]::ImeOpen($ime)
      $toggle = $RetryIme.IsPresent -eq $open
      if ($RetryIme) {
        [TestbedControls]::Key(0x11, $true)
        try { Send-TestbedKey 0x41 } finally { [TestbedControls]::Key(0x11, $false) }
        Send-TestbedKey 0x08
      }
      try {
        if ($toggle) {
          Send-TestbedKey 0x15 $true
          Start-Sleep -Milliseconds 160
        }
        Send-TestbedKey 0x47
        Send-TestbedKey 0x4b
        Send-TestbedKey 0x08
        Send-TestbedKey 0x08
        foreach ($key in $ImeKeys.ToCharArray()) { Send-TestbedKey ([byte]$key) }
        Send-TestbedKey 0x0d
        @{ typed = $true; focus = [TestbedControls]::ClassOf($gui.Focus); imeOpen = $open; toggled = $toggle } | ConvertTo-Json -Compress
      } finally {
        if ($toggle -and [TestbedControls]::GetForegroundWindow() -eq $parent) {
          Send-TestbedKey 0x15 $true
        }
      }
      return
    }
    if ($Action -eq 'menuShortcut') {
      $hit = Invoke-TestbedClick $parent $point
      if ([TestbedControls]::GetForegroundWindow() -ne $parent) { throw 'The Testbed window lacks keyboard focus' }
      $gui = New-Object TestbedControls+GuiState
      $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
      [void][TestbedControls]::GetGUIThreadInfo(0, [ref]$gui)
      [TestbedControls]::Key(0x11, $true)
      [TestbedControls]::Key(0x10, $true)
      try {
        Start-Sleep -Milliseconds 80
        [TestbedControls]::Key(0x78, $true)
        Start-Sleep -Milliseconds 160
      } finally {
        [TestbedControls]::Key(0x78, $false)
        [TestbedControls]::Key(0x10, $false)
        [TestbedControls]::Key(0x11, $false)
      }
      @{ sent = $true; hit = [TestbedControls]::ClassOf($hit); focus = [TestbedControls]::ClassOf($gui.Focus); child = [TestbedControls]::ClassOf($webview) } | ConvertTo-Json -Compress
      return
    }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
    if ($MoveDropAcrossMonitors -and (!$WindowTitle -or $CancelDrop)) {
      throw 'A cross-monitor drop requires an owned receiving window and a completed gesture'
    }
    $file = Get-Item -LiteralPath $DropFile
    $shell = New-Object -ComObject Shell.Application
    $explorer = $null
    $cursor = New-Object TestbedControls+Point
    [void][TestbedControls]::GetCursorPos([ref]$cursor)
    try {
      $existing = @($shell.Windows() | ForEach-Object { $_.HWND })
      Start-Process -FilePath 'explorer.exe' -ArgumentList ('/n,"' + $file.DirectoryName + '"')
      for ($attempt = 0; $attempt -lt 25 -and !$explorer; $attempt++) {
        foreach ($candidate in $shell.Windows()) {
          if ($candidate.HWND -notin $existing -and $candidate.LocationURL -and
              ([uri]$candidate.LocationURL).LocalPath -eq $file.DirectoryName) {
            $explorer = $candidate
            break
          }
        }
        if (!$explorer) { Start-Sleep -Milliseconds 125 }
      }
      if (!$explorer) { throw 'The temporary Explorer folder did not open' }
      $window = [IntPtr][int64]$explorer.HWND
      $screen = [System.Windows.Forms.Screen]::FromHandle($parent)
      $sourceScreen = [System.Windows.Forms.Screen]::AllScreens | Where-Object { !$_.Primary } | Select-Object -First 1
      if (!$sourceScreen) { $sourceScreen = $screen }
      $work = $sourceScreen.WorkingArea
      $left = if ($sourceScreen.DeviceName -ne $screen.DeviceName -or $point.X -ge ($work.Left + $work.Width / 2)) {
        $work.Left + 120
      } else { $work.Right - 720 }
      [void][TestbedControls]::ShowWindowAsync($window, 9)
      Start-Sleep -Milliseconds 120
      if (![TestbedControls]::SetWindowPos($window, [IntPtr](-1), $left, ($work.Top + 70), 680, 510, 0x0040)) {
        throw 'Could not arrange the temporary Explorer window'
      }
      Start-Sleep -Milliseconds 400
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($window)
      $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, $file.Name)
      $entry = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
      if (!$entry) { throw 'Explorer could not locate the drop fixture' }
      # A details row can extend across empty columns. Start over its file name or icon.
      $rect = $entry.Current.BoundingRectangle
      if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { throw 'Missing Explorer file bounds' }
      $y = [int]($rect.Top + $rect.Height / 2)
      $source = New-Object TestbedControls+Point
      $source.Y = $y
      $entryId = $entry.GetRuntimeId() -join '.'
      $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
      foreach ($offset in 24, 44, 8) {
        $source.X = [int]($rect.Left + [Math]::Min($offset, $rect.Width / 2))
        $atSource = [System.Windows.Automation.AutomationElement]::FromPoint([System.Windows.Point]::new($source.X, $y))
        while ($atSource -and ($atSource.GetRuntimeId() -join '.') -ne $entryId) {
          $atSource = $walker.GetParent($atSource)
        }
        if ($atSource) { break }
      }
      if (!$atSource) {
        $hit = [TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($source), 2)
        throw "The Explorer drag point ($($source.X),$y $([TestbedControls]::ClassOf($hit))) does not identify the drop fixture"
      }
      $x = $source.X
      $sourceHit = [TestbedControls]::WindowFromPoint($source)
      $from = [TestbedControls]::GetAncestor($sourceHit, 2)
      $to = [TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($point), 2)
      if ($from -ne $window -or $to -ne $parent) {
        throw "The Explorer item ($x,$y $([TestbedControls]::ClassOf($from))) and Testbed target ($($point.X),$($point.Y) $([TestbedControls]::ClassOf($to))) must both be visible"
      }
      [void][TestbedControls]::SetForegroundWindow($window)
      for ($attempt = 0; $attempt -lt 5; $attempt++) {
        if ([TestbedControls]::GetForegroundWindow() -eq $window) { break }
        Start-Sleep -Milliseconds 75
      }
      if ([TestbedControls]::GetForegroundWindow() -ne $window) {
        # The temporary folder contains one item. Activate through the blank list below it.
        $blank = New-Object TestbedControls+Point
        $blank.X = $x
        $blank.Y = [int]($rect.Bottom + 15)
        if ([TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($blank), 2) -ne $window) {
          throw 'The temporary Explorer file list is not visible below the drop fixture'
        }
        [TestbedControls]::MovePointer($blank.X, $blank.Y)
        Start-Sleep -Milliseconds 100
        [TestbedControls]::PressPointer($true)
        try { Start-Sleep -Milliseconds 80 } finally { [TestbedControls]::PressPointer($false) }
        Start-Sleep -Milliseconds 120
      }
      $entry.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
      $entry.SetFocus()
      if ([TestbedControls]::GetForegroundWindow() -ne $window) { throw 'The temporary Explorer window lacks keyboard focus' }
      $gui = New-Object TestbedControls+GuiState
      $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
      $reached = New-Object TestbedControls+Point
      [TestbedControls]::MovePointer($x, $y)
      [TestbedControls]::PressPointer($true)
      try {
        Start-Sleep -Milliseconds 100
        $direction = if ($point.X -lt $x) { -1 } else { 1 }
        [TestbedControls]::MovePointer(($x + $direction * [TestbedControls]::DragDistance()), $y)
        Start-Sleep -Milliseconds 140
        $capture = if ([TestbedControls]::GetGUIThreadInfo(0, [ref]$gui)) { [TestbedControls]::ClassOf($gui.Capture) }
        foreach ($step in 1..20) {
          [TestbedControls]::MovePointer(($x + [int](($point.X - $x) * $step / 20)), ($y + [int](($point.Y - $y) * $step / 20)))
          Start-Sleep -Milliseconds 28
        }
        Start-Sleep -Milliseconds 350
        $previousDpi = [TestbedControls]::GetDpiForWindow($parent)
        $currentDpi = $previousDpi
        if ($MoveDropAcrossMonitors) {
          $other = [System.Windows.Forms.Screen]::AllScreens |
            Where-Object DeviceName -NE $screen.DeviceName | Select-Object -First 1
          if (!$other) { throw 'The cross-monitor drop requires two Windows displays' }
          $destination = $other.WorkingArea
          if (![TestbedControls]::SetWindowPos($parent, [IntPtr](-1), ($destination.Left + 100), ($destination.Top + 90), 0, 0, 0x0051)) {
            throw 'Could not move the test-owned receiver during the Explorer drag'
          }
          for ($attempt = 0; $attempt -lt 8; $attempt++) {
            Start-Sleep -Milliseconds 100
            $currentDpi = [TestbedControls]::GetDpiForWindow($parent)
            if ($currentDpi -ne $previousDpi) { break }
          }
          if ($currentDpi -eq $previousDpi) { throw 'The receiver DPI did not change during the Explorer drag' }
          $destinationPoint = New-Object TestbedControls+Point
          $destinationPoint.X = [int]($ClickX * $currentDpi / $previousDpi)
          $destinationPoint.Y = [int]($ClickY * $currentDpi / $previousDpi)
          if (![TestbedControls]::ClientToScreen($viewport, [ref]$destinationPoint) -or
              [TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($destinationPoint), 2) -ne $parent) {
            throw 'The moved receiver does not own the new drop point'
          }
          foreach ($step in 1..8) {
            [TestbedControls]::MovePointer(
              ($point.X + [int](($destinationPoint.X - $point.X) * $step / 8)),
              ($point.Y + [int](($destinationPoint.Y - $point.Y) * $step / 8)))
            Start-Sleep -Milliseconds 35
          }
          $point = $destinationPoint
          Start-Sleep -Milliseconds 280
        }
        [void][TestbedControls]::GetCursorPos([ref]$reached)
        $target = [TestbedControls]::WindowFromPoint($reached)
        if ([Math]::Abs($reached.X - $point.X) -gt 1 -or [Math]::Abs($reached.Y - $point.Y) -gt 1) {
          throw "The pointer reached ($($reached.X),$($reached.Y)); expected ($($point.X),$($point.Y))"
        }
        if ($CancelDrop) {
          [TestbedControls]::Key(0x1b, $true)
          try { Start-Sleep -Milliseconds 110 } finally { [TestbedControls]::Key(0x1b, $false) }
        }
      } finally { [TestbedControls]::PressPointer($false) }
      @{ file = $file.Name; source = [TestbedControls]::ClassOf($sourceHit); capture = $capture; target = [TestbedControls]::ClassOf($target); previousDpi = $previousDpi; currentDpi = $currentDpi } | ConvertTo-Json -Compress
    } finally {
      if ($explorer) { $explorer.Quit() }
      [void][TestbedControls]::SetCursorPos($cursor.X, $cursor.Y)
    }
    return
  }
  if ($Action -in 'clickSaved', 'inspectSaved') {
    $point = New-Object TestbedControls+Point
    $point.X = $ClickX
    $point.Y = $ClickY
    $hit = if ($Action -eq 'clickSaved') {
      Invoke-TestbedClick $parent $point
    } else { [TestbedControls]::WindowFromPoint($point) }
    @{ hitClass = [TestbedControls]::ClassOf($hit); hitHandle = $hit.ToInt64() } | ConvertTo-Json -Compress
    return
  }
  $editor = [TestbedControls]::FindChild($parent, 'Edit')
  if ($Action -eq 'editorTextRange') {
    $sdkBin = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10/bin'
    $interop = Get-ChildItem -Path "$sdkBin/*/x64/UIAVerify/Interop.UIAutomationClient.dll" |
      Sort-Object FullName -Descending | Select-Object -First 1
    if (!$interop) { throw 'Missing native UI Automation client from the Windows SDK' }
    Add-Type -Path $interop.FullName
    Add-Type -ReferencedAssemblies $interop.FullName -TypeDefinition @'
using System;
using UIAutomationClient;
public class TestbedEditRange {
  private readonly IUIAutomationTextPattern text;
  private readonly IUIAutomationElement editor;
  public TestbedEditRange(IntPtr handle) {
    editor = new CUIAutomation8Class().ElementFromHandle(handle);
    text = editor.GetCurrentPattern(UIA_PatternIds.UIA_TextPatternId) as IUIAutomationTextPattern;
    if (text == null) throw new InvalidOperationException("Missing TextPattern on " + editor.CurrentProviderDescription);
    var range = text.DocumentRange.FindText("W9", 0, 0);
    if (range == null) throw new InvalidOperationException("Missing test text");
    range.Select();
  }
  public double[] Read() {
    var selection = text.GetSelection();
    if (selection.Length != 1 || selection.GetElement(0).GetText(3) != "W9")
      throw new InvalidOperationException("Win32 selection changed");
    var rects = (double[])selection.GetElement(0).GetBoundingRectangles();
    var b = editor.CurrentBoundingRectangle;
    if (rects.Length < 4 || rects[2] <= 0 || rects[3] <= 0 || rects[0] >= b.right ||
        rects[1] >= b.bottom || rects[0] + rects[2] <= b.left || rects[1] + rects[3] <= b.top)
      throw new InvalidOperationException("UIA range escaped the visible EDIT");
    return rects;
  }
}
'@
    $range = [TestbedEditRange]::new($editor)
    function Read-EditorSelection {
      $boxes = $range.Read()
      @{ x = $boxes[0]; y = $boxes[1]; dpi = [TestbedControls]::GetDpiForWindow($parent) }
    }
    $original = New-Object TestbedControls+Rect
    if (![TestbedControls]::GetWindowRect($parent, [ref]$original)) { throw 'Missing test window bounds' }
    $width = $original.Right - $original.Left
    $height = $original.Bottom - $original.Top
    $before = Read-EditorSelection
    $screen = [System.Windows.Forms.Screen]::FromHandle($parent)
    $other = [System.Windows.Forms.Screen]::AllScreens | Where-Object DeviceName -NE $screen.DeviceName | Select-Object -First 1
    $x = if ($other) { $other.WorkingArea.Left + 10 } else { $original.Left + 32 }
    $y = if ($other) { $other.WorkingArea.Top + 10 } else { $original.Top + 24 }
    try {
      if (![TestbedControls]::SetWindowPos($parent, [IntPtr]::Zero, $x, $y, ($width - 32), ($height - 20), 0x0014)) {
        throw 'Testbed resize failed'
      }
      for ($attempt = 0; $attempt -lt 12; $attempt++) {
        Start-Sleep -Milliseconds 100
        $after = Read-EditorSelection
        if ($before.x -ne $after.x -or $before.y -ne $after.y) { break }
      }
      if ($before.x -eq $after.x -and $before.y -eq $after.y) { throw 'UIA reported the old screen rectangle' }
      @{ before = $before; after = $after } | ConvertTo-Json -Depth 3 -Compress
    } finally {
      [void][TestbedControls]::SetWindowPos($parent, [IntPtr]::Zero, $original.Left, $original.Top, $width, $height, 0x0014)
    }
    return
  }
  if ($Action -in 'fillEditor', 'clearEditor') {
    if ($editor -eq [IntPtr]::Zero -or ![TestbedControls]::IsWindowVisible($editor)) { throw 'Missing Win32 editor' }
    $text = if ($Action -eq 'fillEditor') { (1..8 | ForEach-Object { 'Win32 live text 0123456789' }) -join "`r`n" } else { '' }
    [void][TestbedControls]::SendText($editor, 0x000C, [IntPtr]::Zero, $text)
    @{ editorHandle = $editor.ToInt64() } | ConvertTo-Json -Compress
    return
  }
  $foreground = [TestbedControls]::FindChild($parent, 'UrivfSkiaForeground')
  if ($Action -eq 'accessibility') {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Accessibility;
public sealed class TestbedEditorAccessibility {
  public object Role { get; private set; }
  public string Name { get; private set; }
  [DllImport("oleacc.dll")]
  private static extern int AccessibleObjectFromWindow(IntPtr window, uint kind, ref Guid iid,
      [MarshalAs(UnmanagedType.Interface)] out IAccessible control);
  public static TestbedEditorAccessibility FromWindow(IntPtr window) {
    var iid = typeof(IAccessible).GUID;
    IAccessible control;
    const uint clientObject = unchecked((uint)-4);
    const int self = 0;
    Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(window, clientObject, ref iid, out control));
    try {
      return new TestbedEditorAccessibility { Role = control.get_accRole(self), Name = control.get_accName(self) };
    }
    finally { Marshal.ReleaseComObject(control); }
  }
}
'@
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($parent)
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ClassNameProperty,
      'Edit',
      [System.Windows.Automation.PropertyConditionFlags]::IgnoreCase
    )
    $editors = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
    $result = @{ visible = 0; role = $null; name = $null; foregroundFocusable = $false }
    if ($foreground -ne [IntPtr]::Zero) {
      $surface = [System.Windows.Automation.AutomationElement]::FromHandle($foreground)
      $result.foregroundFocusable = $surface.Current.IsKeyboardFocusable
    }
    foreach ($entry in $editors) {
      $current = $entry.Current
      if (!$current.IsControlElement -or $current.IsOffscreen) { continue }
      if ($current.NativeWindowHandle -eq $editor.ToInt64() -and $editor -ne [IntPtr]::Zero) {
        $result.visible++
      }
    }
    if ($result.visible -gt 0) {
      $accessible = [TestbedEditorAccessibility]::FromWindow($editor)
      $result.role = $accessible.Role
      $result.name = $accessible.Name
    }
    $result | ConvertTo-Json -Compress
    return
  }
  $visible = $editor -ne [IntPtr]::Zero -and [TestbedControls]::IsWindowVisible($editor)
  $result = @{ handle = $editor.ToInt64(); parent = $parent.ToInt64(); visible = $visible; foregroundHandle = $foreground.ToInt64() }
  if ($visible) {
    $bounds = New-Object TestbedControls+Rect
    if (![TestbedControls]::GetWindowRect($editor, [ref]$bounds)) { throw 'The editor has no screen coordinates' }
    $scrollBar = [TestbedControls]::FindChild($parent, 'SCROLLBAR')
    $bar = New-Object TestbedControls+Rect
    $hasBar = $scrollBar -ne [IntPtr]::Zero -and [TestbedControls]::IsWindowVisible($scrollBar) -and
      [TestbedControls]::GetWindowRect($scrollBar, [ref]$bar) -and $bar.Left -eq $bounds.Right -and
      $bar.Top -eq $bounds.Top -and $bar.Bottom -eq $bounds.Bottom
    $slotRight = if ($hasBar) { $bar.Right } else { $bounds.Right }
    $scale = [TestbedControls]::GetDpiForWindow($parent) / 96
    $result.bounds = @($bounds.Left, $bounds.Top, $bounds.Right, $bounds.Bottom)
    $result.className = [TestbedControls]::ClassOf($editor)
    $point = New-Object TestbedControls+Point
    $point.X = $slotRight - [int](105 * $scale)
    $point.Y = $bounds.Top + [int](83 * $scale)
    $result.sampleUnobstructed = [TestbedControls]::GetAncestor([TestbedControls]::WindowFromPoint($point), 2) -eq $parent
    $image = New-Object System.Drawing.Bitmap(1, 1)
    $drawing = [System.Drawing.Graphics]::FromImage($image)
    try {
      $drawing.CopyFromScreen($point.X, $point.Y, 0, 0, $image.Size)
      $color = $image.GetPixel(0, 0)
      $result.sample = @($color.R, $color.G, $color.B)
      $drawing.CopyFromScreen($bounds.Left + [int](80 * $scale), $bounds.Top + [int](129 * $scale), 0, 0, $image.Size)
      $color = $image.GetPixel(0, 0)
      $result.editorBackground = @($color.R, $color.G, $color.B)
      $windowColor = [TestbedControls]::GetSysColor(5)
      $result.windowColor = @(($windowColor -band 255), (($windowColor -shr 8) -band 255), (($windowColor -shr 16) -band 255))
    } finally {
      $drawing.Dispose()
      $image.Dispose()
    }
    $gui = New-Object TestbedControls+GuiState
    $gui.Size = [Runtime.InteropServices.Marshal]::SizeOf($gui)
    $result.editorFocused = [TestbedControls]::GetGUIThreadInfo(0, [ref]$gui) -and $gui.Focus -eq $editor
    $result.editorCaret = $gui.Caret -eq $editor
    $result.plusPoint = @(($slotRight - [int](46 * $scale)), ($bounds.Top + [int](46 * $scale)))
    if ($Action -eq 'scrollEditor') {
      if (!$hasBar) { throw 'The Win32 editor scrollbar is hidden or detached' }
      $saved = New-Object System.Text.StringBuilder(4096)
      [void][TestbedControls]::SendMessage($editor, 0x000D, [IntPtr]($saved.Capacity), $saved)
      try {
        $lines = (1..80 | ForEach-Object { "Line $_" }) -join "`r`n"
        [void][TestbedControls]::SendText($editor, 0x000C, [IntPtr]::Zero, $lines)
        $firstBefore = [TestbedControls]::SendNumber($editor, 0x00CE, [IntPtr]::Zero, [IntPtr]::Zero).ToInt32()
        $point.X = [int](($bar.Left + $bar.Right) / 2)
        $point.Y = $bar.Top + [int](($bar.Bottom - $bar.Top) * 0.75)
        $hit = Invoke-TestbedClick $parent $point
        Start-Sleep -Milliseconds 150
        $firstAfter = [TestbedControls]::SendNumber($editor, 0x00CE, [IntPtr]::Zero, [IntPtr]::Zero).ToInt32()
        @{ scrollbarHit = $hit -eq $scrollBar; linesScrolled = $firstAfter - $firstBefore } | ConvertTo-Json -Compress
      } finally {
        [void][TestbedControls]::SendText($editor, 0x000C, [IntPtr]::Zero, $saved.ToString())
      }
      return
    } elseif ($Action -eq 'tab') {
      if (!$result.editorFocused) { throw 'The Win32 editor needs focus before pressing Tab' }
      [System.Windows.Forms.SendKeys]::SendWait('{TAB}')
    } elseif ($Action -ne 'inspect') {
      if ($Action -eq 'plus') {
        $point.X = $result.plusPoint[0]
        $point.Y = $bounds.Top + [int](46 * $scale)
      }
      $hit = Invoke-TestbedClick $parent $point
      $result.hitClass = [TestbedControls]::ClassOf($hit)
      $result.hitHandle = $hit.ToInt64()
    }
    $text = New-Object System.Text.StringBuilder(4096)
    [void][TestbedControls]::SendMessage($editor, 0x000D, [IntPtr]($text.Capacity), $text)
    $result.text = $text.ToString()
  } elseif ($Action -ne 'inspect') {
    throw 'The Win32 editor is hidden or has been removed'
  }
  $result | ConvertTo-Json -Compress
} finally {
  [void][TestbedControls]::SetThreadDpiAwarenessContext($previousDpi)
}
