$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$code = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;

public static class WinVoiceTypingHelper {
    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    private const int DWMWA_CLOAKED = 14;
    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const ushort VK_LWIN = 0x5B;
    private const ushort VK_H = 0x48;
    private const ushort VK_ESCAPE = 0x1B;

    // Pure ASCII regex patterns using \uXXXX escapes so PowerShell 5.1 parses this file identically on any code page.
    private static readonly Regex VoiceIdPattern = new Regex(@"(voice|dictat|speech|mic)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex VoiceNamePattern = new Regex(@"(\u8BED\u97F3\u8F93\u5165|\u8BED\u97F3\u952E\u5165|\u542C\u5199|\u6B63\u5728\u503E\u542C|\u9EA6\u514B\u98CE|voice\s*typing|dictation|listening|microphone)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex CloseIdPattern = new Regex(@"(close|dismiss)", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex CloseNameExactPattern = new Regex(@"^(\u5173\u95ED|close|\u5173\u95ED\u8BED\u97F3\u8F93\u5165|close\s*voice\s*typing|\u5173\u95ED\u542C\u5199|close\s*dictation)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex CloseNameLoosePattern = new Regex(@"(\u5173\u95ED|close)", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private class FoundWindow {
        public IntPtr Hwnd;
        public AutomationElement Root;
        public AutomationElement CloseButton;
    }

    private static string GetTitle(IntPtr hWnd) {
        int len = GetWindowTextLength(hWnd);
        if (len <= 0 || len > 512) return "";
        StringBuilder sb = new StringBuilder(len + 1);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    private static bool IsCloaked(IntPtr hWnd) {
        int cloaked = 0;
        int hr = DwmGetWindowAttribute(hWnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int)));
        return hr == 0 && cloaked != 0;
    }

    private static string GetProcessName(IntPtr hWnd) {
        uint pid = 0;
        GetWindowThreadProcessId(hWnd, out pid);
        if (pid == 0) return "";
        try {
            using (Process proc = Process.GetProcessById((int)pid)) {
                return proc.ProcessName ?? "";
            }
        } catch {
            return "";
        }
    }

    private static FoundWindow FindVoiceTypingWindow() {
        List<IntPtr> candidates = new List<IntPtr>();
        EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
            if (!IsWindowVisible(hWnd)) return true;
            if (IsCloaked(hWnd)) return true;
            RECT rc;
            if (!GetWindowRect(hWnd, out rc)) return true;
            int w = rc.Right - rc.Left;
            int h = rc.Bottom - rc.Top;
            if (w < 40 || h < 24) return true;
            string proc = GetProcessName(hWnd);
            bool isInputHost = proc.Equals("TextInputHost", StringComparison.OrdinalIgnoreCase) ||
                               proc.Equals("InputApp", StringComparison.OrdinalIgnoreCase);
            if (!isInputHost) {
                string title = GetTitle(hWnd);
                if (!VoiceNamePattern.IsMatch(title)) return true;
            }
            candidates.Add(hWnd);
            return true;
        }, IntPtr.Zero);

        foreach (IntPtr hwnd in candidates) {
            try {
                AutomationElement root = AutomationElement.FromHandle(hwnd);
                if (root == null) continue;
                AutomationElementCollection elements = root.FindAll(TreeScope.Subtree, Condition.TrueCondition);
                if (elements == null || elements.Count == 0) continue;

                bool hasVoiceMarker = false;
                AutomationElement exactClose = null;
                AutomationElement looseClose = null;

                int limit = Math.Min(elements.Count, 120);
                for (int i = 0; i < limit; i++) {
                    AutomationElement el = elements[i];
                    string name = "";
                    string aid = "";
                    ControlType ct = null;
                    try {
                        name = el.Current.Name ?? "";
                        aid = el.Current.AutomationId ?? "";
                        ct = el.Current.ControlType;
                    } catch {
                        continue;
                    }
                    if (!hasVoiceMarker && (VoiceIdPattern.IsMatch(aid) || VoiceNamePattern.IsMatch(name))) {
                        hasVoiceMarker = true;
                    }
                    if (ct == ControlType.Button) {
                        if (exactClose == null && (CloseIdPattern.IsMatch(aid) || CloseNameExactPattern.IsMatch(name))) {
                            exactClose = el;
                        } else if (looseClose == null && CloseNameLoosePattern.IsMatch(name)) {
                            looseClose = el;
                        }
                    }
                }

                if (hasVoiceMarker) {
                    FoundWindow found = new FoundWindow();
                    found.Hwnd = hwnd;
                    found.Root = root;
                    found.CloseButton = exactClose ?? looseClose;
                    return found;
                }
            } catch {
            }
        }
        return null;
    }

    private static INPUT KeyEvent(ushort vk, uint flags) {
        INPUT input = new INPUT();
        input.type = INPUT_KEYBOARD;
        input.u.ki.wVk = vk;
        input.u.ki.wScan = 0;
        input.u.ki.dwFlags = flags;
        input.u.ki.time = 0;
        input.u.ki.dwExtraInfo = IntPtr.Zero;
        return input;
    }

    public static bool SendWinH() {
        INPUT[] inputs = new INPUT[4];
        inputs[0] = KeyEvent(VK_LWIN, KEYEVENTF_EXTENDEDKEY);
        inputs[1] = KeyEvent(VK_H, 0);
        inputs[2] = KeyEvent(VK_H, KEYEVENTF_KEYUP);
        inputs[3] = KeyEvent(VK_LWIN, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP);
        return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) == inputs.Length;
    }

    private static void SendEscape() {
        INPUT[] inputs = new INPUT[2];
        inputs[0] = KeyEvent(VK_ESCAPE, 0);
        inputs[1] = KeyEvent(VK_ESCAPE, KEYEVENTF_KEYUP);
        SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static bool IsOpen() {
        return FindVoiceTypingWindow() != null;
    }

    public static string Start() {
        if (FindVoiceTypingWindow() != null) return "already_open";
        if (!SendWinH()) return "send_failed";
        for (int i = 0; i < 8; i++) {
            Thread.Sleep(100);
            if (FindVoiceTypingWindow() != null) return "opened";
        }
        return "triggered";
    }

    public static string Stop() {
        FoundWindow found = FindVoiceTypingWindow();
        if (found == null) return "already_closed";

        if (found.CloseButton != null) {
            try {
                object patternObj;
                if (found.CloseButton.TryGetCurrentPattern(InvokePattern.Pattern, out patternObj)) {
                    ((InvokePattern)patternObj).Invoke();
                    Thread.Sleep(140);
                    if (FindVoiceTypingWindow() == null) return "closed";
                }
            } catch {
            }
        }

        try {
            object winObj;
            if (found.Root != null && found.Root.TryGetCurrentPattern(WindowPattern.Pattern, out winObj)) {
                ((WindowPattern)winObj).Close();
                Thread.Sleep(140);
                if (FindVoiceTypingWindow() == null) return "closed";
            }
        } catch {
        }

        try {
            SetForegroundWindow(found.Hwnd);
            Thread.Sleep(40);
            SendEscape();
            Thread.Sleep(140);
            if (FindVoiceTypingWindow() == null) return "closed";
        } catch {
        }

        return FindVoiceTypingWindow() == null ? "closed" : "still_open";
    }
}
'@

Add-Type -ReferencedAssemblies @('UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Core') -TypeDefinition $code
[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $cmd = $line.Trim()
    if (-not $cmd) { continue }
    if ($cmd -eq 'exit') { break }
    try {
        if ($cmd -eq 'status') {
            $open = [WinVoiceTypingHelper]::IsOpen()
            $out = @{ ok = $true; open = [bool]$open } | ConvertTo-Json -Compress
        } elseif ($cmd -eq 'start') {
            $state = [WinVoiceTypingHelper]::Start()
            $open = ($state -eq 'opened' -or $state -eq 'already_open')
            $out = @{ ok = ($state -ne 'send_failed'); open = [bool]$open; triggered = ($state -eq 'opened' -or $state -eq 'triggered'); state = $state } | ConvertTo-Json -Compress
        } elseif ($cmd -eq 'stop') {
            $state = [WinVoiceTypingHelper]::Stop()
            $open = ($state -eq 'still_open')
            $out = @{ ok = $true; open = [bool]$open; closed = ($state -eq 'closed'); state = $state } | ConvertTo-Json -Compress
        } elseif ($cmd -eq 'toggle') {
            if ([WinVoiceTypingHelper]::IsOpen()) {
                $state = [WinVoiceTypingHelper]::Stop()
                $open = ($state -eq 'still_open')
                $out = @{ ok = $true; open = [bool]$open; closed = ($state -eq 'closed'); action = 'stop'; state = $state } | ConvertTo-Json -Compress
            } else {
                $state = [WinVoiceTypingHelper]::Start()
                $open = ($state -eq 'opened' -or $state -eq 'already_open')
                $out = @{ ok = ($state -ne 'send_failed'); open = [bool]$open; triggered = ($state -eq 'opened' -or $state -eq 'triggered'); action = 'start'; state = $state } | ConvertTo-Json -Compress
            }
        } else {
            $out = @{ ok = $false; error = 'unknown_command' } | ConvertTo-Json -Compress
        }
    } catch {
        $msg = $_.Exception.Message
        $out = @{ ok = $false; error = $msg } | ConvertTo-Json -Compress
    }
    [Console]::Out.WriteLine($out)
    [Console]::Out.Flush()
}
