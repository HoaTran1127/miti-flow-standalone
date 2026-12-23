# pin_worker.ps1 -- MiTi Flow "giao tre" (deferred delivery): tien trinh thuong tru, giu cua so ghim
# va go chu vao dung cua so do. Bat bien I2 (khong go ngoai cua so ghim) do file nay giu:
# moi lenh `type` kiem lai toan bo dieu kien NGAY truoc SendInput, trong cung mot goi C#.
#
# Protocol: mot dong JSON vo (stdin) -> mot dong JSON ra (stdout), cung `id`.
#   {"id":1,"cmd":"snap"}
#   {"id":2,"cmd":"state","top":1234,"focus":5678,"rid":"a:b"}
#   {"id":3,"cmd":"type","top":..,"focus":..,"rid":"..","text":"Xin cha\oo"}   (<= 16 don vi UTF-16)
#   {"id":4,"cmd":"replacesel","focus":..,"text":".."}                         (chi lop Edit/RichEdit)
#   {"id":6,"cmd":"ax"}   -> snap + tieu de cua so + chu o dang focus (ngu canh man hinh, bo o mat khau)
#   {"id":7,"cmd":"typeall","top":..,"focus":..,"rid":"..","text":"..","key":"paste"|""}  (ca doan trong mot lenh)
#   {"id":8,"cmd":"typingretro","key":"1"|"0"}                                 (Telex sua dau khi quay lai tu cu)
#   {"id":5,"cmd":"bye"}
$ErrorActionPreference = 'Stop'
# [P2-UTF8] Khoa UTF-8 khong BOM cho console (spawn an khong co console co the nem loi -> bo qua).
try { $utf8NoBom = New-Object System.Text.UTF8Encoding($false); [Console]::InputEncoding = $utf8NoBom; [Console]::OutputEncoding = $utf8NoBom; $OutputEncoding = $utf8NoBom } catch { }

$src = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Automation;
using System.Windows.Automation.Text;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace MitPin
{
    public static class W
    {
        // ---- Win32 -------------------------------------------------------
        [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
        [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion u; }
        [StructLayout(LayoutKind.Sequential)] struct GUITHREADINFO { public uint cbSize; public uint flags; public IntPtr hwndActive; public IntPtr hwndFocus; public IntPtr hwndCapture; public IntPtr hwndMenuOwned; public IntPtr hwndMoveSize; public IntPtr hwndCaret; public RECT rcCaret; }
        [StructLayout(LayoutKind.Sequential)] struct RECT { public int left, top, right, bottom; }
        [StructLayout(LayoutKind.Sequential)] struct TOKEN_ELEVATION { public uint TokenIsElevated; }

        const uint INPUT_KEYBOARD = 1, KEYEVENTF_UNICODE = 0x4, KEYEVENTF_KEYUP = 0x2;
        const int GWL_STYLE = -16, GWL_EXSTYLE = -20, ES_PASSWORD = 0x20, WS_DISABLED = 0x8000000;
        const uint WM_GETTEXTLENGTH = 0x000E, WM_GETTEXT = 0x000D, EM_GETSEL = 0x00B0, EM_SETSEL = 0x00B1, EM_REPLACESEL = 0x00C2;
        const uint DWMWA_CLOAKED = 14;
        const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, PROCESS_QUERY_INFORMATION = 0x0400;
        const uint TOKEN_QUERY = 0x0008;
        const int TOKEN_ELEVATION_CLASS = 20;
        const uint DESKTOP_READOBJECTS = 0x0001, DESKTOP_WRITEOBJECTS = 0x0080, DESKTOP_SWITCHDESKTOP = 0x0100;

        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
        [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint idThread, out GUITHREADINFO gui);
        [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder s, int max);
        [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int max);
        [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hWnd, int idx);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wp, string lp);
        [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wp, StringBuilder lp);
        [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, uint msg, out int start, out int end);
        [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] arr, int size);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hWnd, uint attr, out int val, int size);
        [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int idx, StringBuilder pv, uint len, out uint needed);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);
        [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr tok);
        [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr tok, int cls, IntPtr buf, uint len, out uint needed);

        // ---- helpers ----------------------------------------------------
        // Lop cua o soan tha Win32 Edit/RichEdit hoac WinForms (WindowsForms10.EDIT.app.*).
        // Lop cua o soan tha: Win32 "Edit"/"RICHEDIT50W" hoac WinForms "WindowsForms10.EDIT.app.0.x".
        // Dung phep so sanh chu hoa/nho thay vi regex de tranh loi escape khi C# duoc trinh ben
        // trong PowerShell bien dich.
        static bool EditCls(string c)
        {
            if (string.IsNullOrEmpty(c)) return false;
            string u = c.ToUpperInvariant();
            return u == "EDIT" || u.StartsWith("EDIT") || u.StartsWith("RICHEDIT") || u.Contains(".EDIT.") || u.Contains(".RICHEDIT");
        }
        static string ClassName(IntPtr h) { if (h == IntPtr.Zero) return ""; var sb = new StringBuilder(256); return GetClassName(h, sb, 256) > 0 ? sb.ToString() : ""; }
        static IntPtr FocusOf(IntPtr fg) { uint dummy0; uint t = GetWindowThreadProcessId(fg, out dummy0); var g = new GUITHREADINFO(); g.cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO)); return GetGUIThreadInfo(t, out g) ? g.hwndFocus : IntPtr.Zero; }
        static string ExeOf(uint pid)
        {
            try
            {
                IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
                if (h == IntPtr.Zero) return "";
                try { var sb = new StringBuilder(1024); uint n = (uint)sb.Capacity; return QueryFullProcessImageName(h, 0, sb, ref n) ? System.IO.Path.GetFileName(sb.ToString()) : ""; }
                finally { CloseHandle(h); }
            }
            catch { return ""; }
        }
        // Elevatation cua tien trinh dich. UIPI chan SendInput nguoi khong elevatation vao cua so
        // elevatation MA KHONG bao loi, nen phai kiem truoc (cach 4 thay vi go nhat nhu nhuy gia).
        static bool IsElevated(uint pid)
        {
            IntPtr p = OpenProcess(PROCESS_QUERY_INFORMATION, false, pid);
            if (p == IntPtr.Zero) p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (p == IntPtr.Zero) return true; // khong doc duoc token -> nghi ngai, khong go
            try
            {
                IntPtr tok;
                if (!OpenProcessToken(p, TOKEN_QUERY, out tok)) return true;
                try
                {
                    uint need;
                    if (!GetTokenInformation(tok, TOKEN_ELEVATION_CLASS, IntPtr.Zero, 0, out need) || need == 0) return false;
                    IntPtr buf = Marshal.AllocHGlobal((int)need);
                    try
                    {
                        if (!GetTokenInformation(tok, TOKEN_ELEVATION_CLASS, buf, need, out need)) return false;
                        return ((TOKEN_ELEVATION)Marshal.PtrToStructure(buf, typeof(TOKEN_ELEVATION))).TokenIsElevated == 1;
                    }
                    finally { Marshal.FreeHGlobal(buf); }
                }
                finally { CloseHandle(tok); }
            }
            catch { return true; }
            finally { CloseHandle(p); }
        }
        static bool DesktopOk()
        {
            IntPtr d = OpenInputDesktop(0, false, DESKTOP_READOBJECTS | DESKTOP_WRITEOBJECTS | DESKTOP_SWITCHDESKTOP);
            if (d == IntPtr.Zero) return false;
            try
            {
                var sb = new StringBuilder(256); uint need;
                return !GetUserObjectInformation(d, 1, sb, (uint)(sb.Capacity * 2), out need) || sb.Length == 0 || sb.ToString() == "Default";
            }
            finally { CloseHandle(d); }
        }
        static bool Cloaked(IntPtr h) { int v; try { return DwmGetWindowAttribute(h, DWMWA_CLOAKED, out v, 4) == 0 && v != 0; } catch { return false; } }
        static bool ModsDown()
        {
            int[] vks = { 0x11, 0x12, 0x10, 0x5B, 0x5C };
            foreach (var vk in vks) if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true;
            return false;
        }
        // [FIX-NO-STUCK-SELECTION] Nha modifier o muc OS truoc khi gui Ctrl+V / go chu. App co the con
        // "tuong" Shift dang giu (keyup bi hook khac nuot) lam paste chen sai hoac vung chon bi mo rong.
        static void ReleaseModifiers()
        {
            ushort[] vks = { 0x10, 0xA0, 0xA1, 0x11, 0xA2, 0xA3, 0x12, 0xA4, 0xA5 };
            var ups = new List<INPUT>(vks.Length);
            foreach (ushort vk in vks)
            {
                if ((GetAsyncKeyState(vk) & 0x8000) == 0) continue;
                var input = new INPUT { type = INPUT_KEYBOARD };
                input.u.ki = new KEYBDINPUT { wVk = vk, wScan = (ushort)MapVirtualKey(vk, 0), dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = LocalTypingMarker };
                ups.Add(input);
            }
            if (ups.Count > 0) SendInput((uint)ups.Count, ups.ToArray(), Marshal.SizeOf(typeof(INPUT)));
        }
        // [FIX-NO-STUCK-SELECTION] Thu gon vung chon ve mot caret tai offset (0 neu khong biet).
        // Neu bo vung xanh con tro lai, phim go ke tiep cua nguoi dung se xoa mat ca doan.
        static void CollapseCaret(TextPattern t, int offset)
        {
            try
            {
                var doc = t.DocumentRange;
                var caret = doc.Clone();
                caret.MoveEndpointByRange(TextPatternRangeEndpoint.End, caret, TextPatternRangeEndpoint.Start);
                if (offset > 0)
                {
                    int limit = Math.Min(offset, 200000);
                    int endMoved = caret.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, limit);
                    int startMoved = caret.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, limit);
                    if (endMoved != limit || startMoved != limit)
                        caret.MoveEndpointByRange(TextPatternRangeEndpoint.Start, caret, TextPatternRangeEndpoint.End);
                }
                caret.Select();
            }
            catch { }
        }
        // Tra vung chon CU (thuong la caret truoc khi chon doan) khi mot duong chon-vung that bai.
        static void UnstickSelection(TextPattern t, TextPatternRange[] original, int caretOffset)
        {
            ReleaseModifiers();
            try
            {
                if (original != null && original.Length == 1 && original[0] != null) { original[0].Select(); return; }
            }
            catch { }
            CollapseCaret(t, caretOffset);
        }
        // UIA het gio (ung dung dich treo) -> coi nhu o mat khau: khong go vao o chua kiem duoc.
        static bool IsPasswordCls(IntPtr h) { bool late; bool pw = IsPasswordCls(h, out late); return pw || late; }
        // timedOut = phan UIA het gio; khi do ket qua chi tu lop Win32.
        static bool IsPasswordCls(IntPtr h, out bool timedOut) { return IsPasswordCls(h, out timedOut, "password"); }
        // [TELEX-SCOPE] Radial Menu (P5) kiem mat khau tren tag rieng: mot lan kiem khi copy bi treo
        // khong duoc lam bo go (tag "password" cung PID) roi vao nhanh "het gio = mat khau" -> mat Telex.
        const string ClipPasswordTag = "clippw";
        static bool IsPasswordCls(IntPtr h, out bool timedOut, string tag)
        {
            timedOut = false;
            string c = ClassName(h);
            bool editLike = EditCls(c);
            if (editLike && (GetWindowLong(h, GWL_STYLE) & ES_PASSWORD) != 0) return true;
            uint hpid = 0;
            if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out hpid);
            int ui = UiaCallIn(hpid, () => {
                try
                {
                    var el = AutomationElement.FromHandle(h);
                    return el != null && el.Current.IsPassword ? 1 : 0;
                }
                catch { return 0; }
            }, UiaCmdMs, -1, tag);
            if (ui < 0) { timedOut = true; return false; }
            return ui == 1;
        }

        // ---- UIA: RuntimeId + tinh chat phan tu dang focus ----------------
        // [P2-UIA] Moi loi goi UIA dong bo co tran cung (UiaCall): ung dung dich treo khong lam treo worker.
        // AutomationElement.FromHandle chi dung trong IsPasswordCls, da boc trong cung UiaCall "password".
        static AutomationElement Focused()
        {
            return UiaCall(() => { try { return AutomationElement.FocusedElement; } catch { return null; } }, UiaCmdMs, (AutomationElement)null, "focused");
        }
        static string RidOf(AutomationElement el) { try { if (el == null) return null; int[] id = el.GetRuntimeId(); return id == null ? null : string.Join(":", id); } catch { return null; } }
        // Gia tri hien co cua o soan tha dang focus (ValuePattern → TextPattern). Lenh "state"
        // dung no cho LAB do "chữ cuối khớp 100 %"; lenh "ax" dung no cho ngu canh man hinh
        // (duong that, che do Chinh xac). Khong bao gio doc o mat khau.
        static string ValOf(AutomationElement el)
        {
            if (el == null) return null;
            return UiaCall(() => ValOfCore(el), UiaCmdMs, (string)null, "valof");
        }
        static string ValOfCore(AutomationElement el)
        {
            try
            {
                object pat;
                string v = null;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) v = ((ValuePattern)pat).Current.Value;
                else
                {
                    object tp;
                    if (el.TryGetCurrentPattern(TextPattern.Pattern, out tp))
                    {
                        var t = (TextPattern)tp;
                        v = t.DocumentRange.GetText(4000);
                    }
                }
                if (v == null) return null;
                return v.Length > 4000 ? v.Substring(0, 4000) : v;
            }
            catch { return null; }
        }
        // Tieu de cua so dang foreground — ngu canh man hinh re nhat (ten tai lieu/ten tab).
        static string TitleOf(IntPtr h)
        {
            if (h == IntPtr.Zero) return "";
            try
            {
                int n = GetWindowTextLength(h);
                if (n <= 0) return "";
                var sb = new StringBuilder(n + 2);
                int got = GetWindowText(h, sb, sb.Capacity);
                string s = got > 0 ? sb.ToString() : "";
                return s.Length > 200 ? s.Substring(0, 200) : s;
            }
            catch { return ""; }
        }
        // "ax": mot lan Goi = snap + tieu de + chu trong o dang focus. Backend dung thay cho
        // ax_context/ocr_context (16/16 luot client gui ax 0 ocr 0).
        static Dictionary<string, object> AxRaw()
        {
            var sw = Stopwatch.StartNew();
            var r = SnapRaw();
            r["title"] = TitleOf(GetForegroundWindow());
            r["val"] = (!(bool)r["isPassword"] && !r.ContainsKey("uiaTimeout")) ? ValOf(Focused()) : null;
            r["msAx"] = sw.ElapsedMilliseconds;
            return r;
        }
        class Ui { public string rid; public string ctl; public bool isPassword; public bool editable; public bool ok; }
        // Het gio -> Ui rong (ok=false, editable=false): khong coi la o go duoc.
        static Ui Inspect(AutomationElement el)
        {
            if (el == null) return new Ui();
            return UiaCall(() => InspectCore(el), UiaCmdMs, (Ui)null, "inspect") ?? new Ui();
        }
        static Ui InspectCore(AutomationElement el)
        {
            var u = new Ui();
            u.ok = true;
            u.rid = RidOf(el);
            try { u.isPassword = el.Current.IsPassword; } catch { }
            try { u.ctl = el.Current.ControlType.ProgrammaticName; } catch { }
            try { u.editable = el.Current.IsKeyboardFocusable && !el.Current.IsOffscreen; } catch { u.editable = false; }
            object pat;
            try
            {
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat) && ((ValuePattern)pat).Current.IsReadOnly) u.editable = false;
            }
            catch { }
            try
            {
                // Phan tu UIA khong phai o soan tha va khong co ValuePattern thi khong the go.
                if (!u.editable) { }
                else if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)
                    && !EditCls(ClassName(el.Current.NativeWindowHandle == 0 ? IntPtr.Zero : new IntPtr(el.Current.NativeWindowHandle)))) u.editable = false;
            }
            catch { }
            if (u.isPassword) u.editable = false;
            return u;
        }

        // ---- JSON go ------------------------------------------------------
        static string Esc(string s)
        {
            if (s == null) return null;
            var b = new StringBuilder();
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') b.Append('\\').Append(c);
                else if (c == '\n') b.Append("\\n");
                else if (c == '\r') b.Append("\\r");
                else if (c == '\t') b.Append("\\t");
                else if (c < ' ') b.Append("\\u").Append(((int)c).ToString("x4"));
                else b.Append(c);
            }
            return b.ToString();
        }
        // [B1] Khong con danh sach kv dung chung: moi lan tra loi dung danh sach cuc bo (luong lenh nhe va luong
        // phim/dan co the ghi JSON cung luc). List giu thu tu khoa nhu truoc.
        static void Add(List<string> kv, string k, object v)
        {
            if (v == null) kv.Add("\"" + k + "\":null");
            else if (v is bool) kv.Add("\"" + k + "\":" + ((bool)v ? "true" : "false"));
            else if (v is string) kv.Add("\"" + k + "\":\"" + Esc((string)v) + "\"");
            else kv.Add("\"" + k + "\":" + Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture));
        }
        static string Done(List<string> kv, object id) { Add(kv, "id", id == null ? null : Convert.ToString(id, System.Globalization.CultureInfo.InvariantCulture)); return "{" + string.Join(",", kv) + "}"; }

        // ---- lenh --------------------------------------------------------
        static Dictionary<string, object> SnapRaw()
        {
            var r = new Dictionary<string, object>();
            var sw = Stopwatch.StartNew();
            IntPtr fg = GetForegroundWindow();
            uint pid = 0; if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
            IntPtr focus = FocusOf(fg);
            int miss0 = uiaMiss;
            var el = Focused();
            var u = uiaMiss == miss0 ? Inspect(el) : new Ui();
            string fcls = ClassName(focus);
            r["top"] = fg.ToInt64();
            r["focus"] = focus.ToInt64();
            r["pid"] = pid;
            r["exe"] = ExeOf(pid);
            r["cls"] = ClassName(fg);
            r["focusCls"] = fcls;
            r["rid"] = u.rid ?? (uiaMiss == miss0 ? RidOf(el) : null);
            r["ctl"] = u.ctl;
            // [P2-UIA] Da het gio thi khong hoi UIA them (moi lan hoi co the cho them 1 s); mat khau chi tu lop Win32.
            bool pwLate;
            bool clsPw = uiaMiss == miss0 ? IsPasswordCls(focus, out pwLate) :
                EditCls(fcls) && (GetWindowLong(focus, GWL_STYLE) & ES_PASSWORD) != 0;
            r["isPassword"] = u.isPassword || clsPw;
            r["editable"] = u.editable || EditCls(fcls);
            r["elevated"] = pid == 0 ? false : IsElevated(pid);
            r["minimized"] = fg != IntPtr.Zero && IsIconic(fg);
            r["visible"] = fg != IntPtr.Zero && IsWindowVisible(fg) && !Cloaked(fg);
            r["cloaked"] = fg != IntPtr.Zero && Cloaked(fg);
            r["desktop"] = DesktopOk();
            r["mods"] = ModsDown();
            // Toa do o dang go (pixel vat ly) de the review MiTi khong che len o.
            if (el != null && uiaMiss == miss0)
            {
                var box = UiaCall(() => {
                    try { return el.Current.IsOffscreen ? System.Windows.Rect.Empty : el.Current.BoundingRectangle; }
                    catch { return System.Windows.Rect.Empty; }
                }, UiaCmdMs, System.Windows.Rect.Empty, "box");
                if (!box.IsEmpty && box.Width > 0 && box.Height > 0)
                { r["fx"] = (int)box.Left; r["fy"] = (int)box.Top; r["fw"] = (int)box.Width; r["fh"] = (int)box.Height; }
            }
            if (uiaMiss != miss0) r["uiaTimeout"] = true;
            r["ms"] = sw.ElapsedMilliseconds;
            return r;
        }
        static Dictionary<string, object> StateRaw(long top, long focus, string rid)
        {
            var r = new Dictionary<string, object>();
            var sw = Stopwatch.StartNew();
            IntPtr wantTop = new IntPtr(top), wantFocus = new IntPtr(focus);
            IntPtr fg = GetForegroundWindow();
            IntPtr nowFocus = FocusOf(fg);
            int miss0 = uiaMiss;
            var el = Focused();
            string nowRid = uiaMiss == miss0 ? RidOf(el) : null;
            bool exists = wantTop != IntPtr.Zero && IsWindow(wantTop) && wantFocus != IntPtr.Zero && IsWindow(wantFocus);
            r["exists"] = exists;
            r["fg"] = exists && fg == wantTop;
            r["focusOk"] = exists && nowFocus == wantFocus;
            r["ridOk"] = rid == null || rid.Length == 0 || nowRid == rid || nowRid == null;
            r["minimized"] = wantTop != IntPtr.Zero && IsIconic(wantTop);
            r["visible"] = wantTop != IntPtr.Zero && IsWindowVisible(wantTop) && !Cloaked(wantTop);
            r["cloaked"] = wantTop != IntPtr.Zero && Cloaked(wantTop);
            // [P2-UIA] Sau lan het gio dau tien khong hoi UIA nua; isPassword khi do chi tu lop Win32
            // (cong voi ket qua UIA da kip ve) va lenh tra uiaTimeout:true.
            bool pwLate;
            bool pw = uiaMiss == miss0 ? IsPasswordCls(wantFocus, out pwLate) :
                EditCls(ClassName(wantFocus)) && (GetWindowLong(wantFocus, GWL_STYLE) & ES_PASSWORD) != 0;
            if (!pw && el != null && uiaMiss == miss0)
                pw = UiaCall(() => el.Current.IsPassword ? 1 : 0, UiaCmdMs, 0, "ispw") == 1;
            r["isPassword"] = pw;
            r["val"] = pw || uiaMiss != miss0 ? null : ValOf(el);
            r["valFocusOk"] = r["focusOk"];
            r["desktop"] = DesktopOk();
            r["mods"] = ModsDown();
            uint tpid = 0; if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out tpid);
            r["elevated"] = tpid == 0 ? false : IsElevated(tpid);
            if (uiaMiss != miss0) r["uiaTimeout"] = true;
            r["ms"] = sw.ElapsedMilliseconds;
            return r;
        }
        static string Fail(string id, string reason, object typed)
        {
            var kv = new List<string>(); Add(kv, "typed", typed); Add(kv, "reason", reason); return Done(kv, id);
        }
        static Dictionary<string, object> TypeRaw(long top, long focus, string rid, string text)
        {
            var st = StateRaw(top, focus, rid);
            var r = new Dictionary<string, object>();
            if (!(bool)st["exists"]) { r["typed"] = 0; r["reason"] = "gone"; return r; }
            if ((bool)st["elevated"]) { r["typed"] = 0; r["reason"] = "elevated"; return r; }
            if (!(bool)st["desktop"]) { r["typed"] = 0; r["reason"] = "locked"; return r; }
            if ((bool)st["isPassword"]) { r["typed"] = 0; r["reason"] = "password"; return r; }
            if (st.ContainsKey("uiaTimeout")) { r["typed"] = 0; r["reason"] = "uia-timeout"; return r; }
            if ((bool)st["mods"]) { r["typed"] = 0; r["reason"] = "mods-down"; return r; }
            if (!(bool)st["fg"]) { r["typed"] = 0; r["reason"] = "not-fg"; return r; }
            if (!(bool)st["focusOk"]) { r["typed"] = 0; r["reason"] = "focus-changed"; return r; }
            if (!(bool)st["ridOk"]) { r["typed"] = 0; r["reason"] = "focus-changed"; return r; }
            if (string.IsNullOrEmpty(text)) { r["typed"] = 0; r["reason"] = "ok"; return r; }
            // Khong cat doi cap surrogate: quyet so don vi UTF-16 gui trong mot SendInput.
            int n = 0, units = 0;
            while (n < text.Length && units < 16) { n++; units++; if (char.IsHighSurrogate(text[n - 1]) && n < text.Length && char.IsLowSurrogate(text[n])) { n++; units++; } }
            string piece = text.Substring(0, n);
            var arr = new INPUT[piece.Length * 2];
            for (int i = 0; i < piece.Length; i++)
            {
                arr[2 * i] = new INPUT { type = INPUT_KEYBOARD };
                arr[2 * i].u.ki = new KEYBDINPUT { wVk = 0, wScan = piece[i], dwFlags = KEYEVENTF_UNICODE };
                arr[2 * i + 1] = new INPUT { type = INPUT_KEYBOARD };
                arr[2 * i + 1].u.ki = new KEYBDINPUT { wVk = 0, wScan = piece[i], dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP };
            }
            uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
            r["typed"] = sent == (uint)arr.Length ? n : 0;
            r["reason"] = sent == (uint)arr.Length ? "ok" : "send-fail";
            r["rest"] = text.Substring(Math.Min(n, text.Length));
            return r;
        }
        // ---- [P2-TYPEALL] ca doan chu trong mot lenh + Fast Atomic Paste ---------------------------
        // {"cmd":"typeall","top","focus","rid","text","key":"paste"|""} -> {typed, reason, way, insertMs, ms, clip, rest}.
        // Kiem du StateRaw mot lan; SendInput theo lo 64 don vi (khong cat cap surrogate), giua cac lo chi
        // kiem Win32 re. Paste: tat ca hoac khong; khong bao gio tra noi dung clipboard ra stdout.
        static bool ConsoleCls(string c)
        {
            return c == "ConsoleWindowClass" || c == "CASCADIA_HOSTING_WINDOW_CLASS" || c == "mintty" ||
                c == "PuTTY" || c == "VirtualConsoleClass";
        }
        static string StateReason(Dictionary<string, object> st)
        {
            if (!(bool)st["exists"]) return "gone";
            if ((bool)st["elevated"]) return "elevated";
            if (!(bool)st["desktop"]) return "locked";
            if ((bool)st["isPassword"]) return "password";
            if (st.ContainsKey("uiaTimeout")) return "uia-timeout";
            if ((bool)st["mods"]) return "mods-down";
            if (!(bool)st["fg"]) return "not-fg";
            if (!(bool)st["focusOk"] || !(bool)st["ridOk"]) return "focus-changed";
            return null;
        }
        static string CheapReason(IntPtr top, IntPtr focus)
        {
            if (!DesktopOk()) return "locked";
            if (GetForegroundWindow() != top) return "not-fg";
            if (FocusOf(top) != focus) return "focus-changed";
            if (ModsDown()) return "mods-down";
            return null;
        }
        static INPUT[] UnicodeInputs(string piece)
        {
            var arr = new INPUT[piece.Length * 2];
            for (int i = 0; i < piece.Length; i++)
            {
                arr[2 * i].type = INPUT_KEYBOARD;
                arr[2 * i].u.ki = new KEYBDINPUT { wScan = piece[i], dwFlags = KEYEVENTF_UNICODE, dwExtraInfo = LocalTypingMarker };
                arr[2 * i + 1].type = INPUT_KEYBOARD;
                arr[2 * i + 1].u.ki = new KEYBDINPUT { wScan = piece[i], dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, dwExtraInfo = LocalTypingMarker };
            }
            return arr;
        }
        static Dictionary<string, object> TypeAllRaw(long top, long focus, string rid, string text, bool paste)
        {
            var sw = Stopwatch.StartNew();
            text = text ?? "";
            var r = new Dictionary<string, object>();
            r["typed"] = 0; r["reason"] = "ok"; r["way"] = null; r["insertMs"] = 0L; r["ms"] = 0L; r["clip"] = null; r["rest"] = text;
            var st = StateRaw(top, focus, rid);
            string bad = StateReason(st);
            if (bad != null || text.Length == 0)
            {
                if (bad != null) r["reason"] = bad;
                r["ms"] = sw.ElapsedMilliseconds;
                return r;
            }
            IntPtr wantTop = new IntPtr(top), wantFocus = new IntPtr(focus);
            var insert = Stopwatch.StartNew();
            if (paste)
            {
                string clip = null;
                long pasteMs = 0;
                string outcome = ConsoleCls(ClassName(wantTop)) || ConsoleCls(ClassName(wantFocus)) ? "skipped:console" :
                    FastPaste(wantTop, wantFocus, text, out clip, out pasteMs);
                if (outcome == "pasted")
                {
                    r["typed"] = text.Length; r["way"] = "paste"; r["clip"] = clip; r["insertMs"] = pasteMs; r["rest"] = "";
                    r["ms"] = sw.ElapsedMilliseconds;
                    return r;
                }
                if (outcome == "hung")
                {
                    // App dich khong phan hoi: chu doc chinh ta de lai tren clipboard, khong go lai; backend di
                    // cach 4 'replace-unconfirmed' (co the app dan muon).
                    r["reason"] = "target-hung"; r["clip"] = "hung:" + clip;
                    r["insertMs"] = insert.ElapsedMilliseconds; r["ms"] = sw.ElapsedMilliseconds;
                    return r;
                }
                r["clip"] = outcome; // "unconsumed" | "skipped:<ly do>"
                if (outcome == "unconsumed")
                {
                    // Ctrl+V khong duoc app lay chu: clipboard da tra lai; kiem lai trang thai roi go ca chuoi.
                    bad = StateReason(StateRaw(top, focus, rid));
                    if (bad != null) { r["reason"] = bad; r["ms"] = sw.ElapsedMilliseconds; return r; }
                }
            }
            int pos = 0;
            string reason = "ok";
            System.Threading.Interlocked.Increment(ref localReset);
            while (pos < text.Length)
            {
                string why = CheapReason(wantTop, wantFocus);
                if (why != null) { reason = why; break; }
                int n = 0, units = 0;
                while (pos + n < text.Length && units < 64)
                {
                    n++; units++;
                    if (char.IsHighSurrogate(text[pos + n - 1]) && pos + n < text.Length && char.IsLowSurrogate(text[pos + n])) { n++; units++; }
                }
                var arr = UnicodeInputs(text.Substring(pos, n));
                uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
                if (sent != (uint)arr.Length)
                {
                    // Phim xuong cua VK_PACKET da sinh ky tu: dem ca ky tu chi gui duoc nua cap.
                    pos += Math.Min(n, (int)((sent + 1) / 2));
                    reason = "send-fail";
                    break;
                }
                pos += n;
            }
            r["typed"] = pos;
            r["reason"] = reason;
            r["way"] = pos > 0 ? "sendinput" : null;
            r["insertMs"] = insert.ElapsedMilliseconds;
            r["rest"] = text.Substring(pos);
            r["ms"] = sw.ElapsedMilliseconds;
            return r;
        }

        // ---- Fast Atomic Paste -----------------------------------------------------------------
        // Clipboard ghi bang Win32 tren mot luong STA rieng co vong thong diep, chu clipboard la cua so
        // message-only (NativeWindow). CF_UNICODETEXT dat kieu delayed rendering: app dich doc -> nhan
        // WM_RENDERFORMAT -> biet chac app da lay chu truoc khi tra clipboard cu. Luon dat 3 dinh dang
        // danh dau de Windows khong ghi vao lich su Win+V / cloud clipboard (ca luc dat lan luc tra lai).
        [DllImport("user32.dll", SetLastError = true)] static extern bool OpenClipboard(IntPtr owner);
        [DllImport("user32.dll")] static extern bool CloseClipboard();
        [DllImport("user32.dll")] static extern bool EmptyClipboard();
        [DllImport("user32.dll", SetLastError = true)] static extern uint EnumClipboardFormats(uint format);
        [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
        [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint format, IntPtr mem);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClipboardFormatName(uint format, StringBuilder name, int max);
        [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll")] static extern IntPtr GetClipboardOwner();
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
        [DllImport("user32.dll", SetLastError = true)] static extern bool AddClipboardFormatListener(IntPtr h);
        [DllImport("user32.dll", SetLastError = true)] static extern bool RemoveClipboardFormatListener(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
        [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
        [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr h);
        [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr h);
        [DllImport("kernel32.dll", EntryPoint = "SetLastError")] static extern void SetLastErrorNative(uint code);
        const uint CF_UNICODETEXT = 13, GMEM_MOVEABLE = 0x0002;
        const long ClipMaxBytes = 32L * 1024 * 1024;

        sealed class ClipSaved { public uint fmt; public byte[] data; }
        sealed class ClipJob
        {
            public string text;
            public List<ClipSaved> saved = new List<ClipSaved>();
            public string skip, restore;
            public uint setSeq, renderSeq;
            public long renderTick;
            public bool lost, abandoned, done;
            public int restoreTries;
            public readonly System.Threading.ManualResetEvent rendered = new System.Threading.ManualResetEvent(false);
        }
        static IntPtr GlobalBytes(byte[] data, int size)
        {
            IntPtr g = GlobalAlloc(GMEM_MOVEABLE, new UIntPtr((uint)Math.Max(1, size)));
            if (g == IntPtr.Zero) return IntPtr.Zero;
            IntPtr p = GlobalLock(g);
            if (p == IntPtr.Zero) { GlobalFree(g); return IntPtr.Zero; }
            try
            {
                if (data != null && data.Length > 0) Marshal.Copy(data, 0, p, Math.Min(data.Length, size));
                for (int i = data == null ? 0 : data.Length; i < size; i++) Marshal.WriteByte(p, i, 0);
            }
            finally { GlobalUnlock(g); }
            return g;
        }
        static IntPtr GlobalText(string s)
        {
            var bytes = Encoding.Unicode.GetBytes(s);
            return GlobalBytes(bytes, bytes.Length + 2);
        }

        sealed class ClipHost : System.Windows.Forms.NativeWindow
        {
            const int WM_CLIPWORK = 0x8000 + 0x51, WM_RENDERFORMAT = 0x0305, WM_RENDERALLFORMATS = 0x0306, WM_DESTROYCLIPBOARD = 0x0307;
            readonly Queue<Action> work = new Queue<Action>();
            ClipJob pending;
            bool selfOp;
            uint fmtExclude, fmtHistory, fmtCloud;
            public bool Create()
            {
                var cp = new System.Windows.Forms.CreateParams();
                cp.Parent = new IntPtr(-3); // HWND_MESSAGE
                CreateHandle(cp);
                fmtExclude = RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");
                fmtHistory = RegisterClipboardFormat("CanIncludeInClipboardHistory");
                fmtCloud = RegisterClipboardFormat("CanUploadToCloudClipboard");
                return Handle != IntPtr.Zero && fmtExclude != 0 && fmtHistory != 0 && fmtCloud != 0;
            }
            // Chay viec tren luong clipboard; false = chua xong trong ms (viec van se chay sau).
            public bool Run(Action a, int ms)
            {
                var finished = new System.Threading.ManualResetEvent(false);
                lock (work) work.Enqueue(() => { try { a(); } catch { } finally { finished.Set(); } });
                PostMessage(Handle, WM_CLIPWORK, IntPtr.Zero, IntPtr.Zero);
                return finished.WaitOne(ms);
            }
            protected override void WndProc(ref System.Windows.Forms.Message m)
            {
                // Khong bao gio nem loi ra khoi WndProc (NativeWindow se hien hop thoai loi).
                try
                {
                    switch (m.Msg)
                    {
                        case WM_CLIPWORK:
                            while (true)
                            {
                                Action next = null;
                                lock (work) { if (work.Count > 0) next = work.Dequeue(); }
                                if (next == null) break;
                                next();
                            }
                            return;
                        case WM_RENDERFORMAT:
                            if (pending != null && (uint)m.WParam.ToInt64() == CF_UNICODETEXT)
                            {
                                var job = pending;
                                IntPtr g = GlobalText(job.text);
                                if (g != IntPtr.Zero && SetClipboardData(CF_UNICODETEXT, g) == IntPtr.Zero) GlobalFree(g);
                                job.renderSeq = GetClipboardSequenceNumber();
                                job.renderTick = Stopwatch.GetTimestamp();
                                job.rendered.Set();
                            }
                            m.Result = IntPtr.Zero;
                            return;
                        case WM_RENDERALLFORMATS:
                            if (pending != null && OpenClipboard(Handle))
                            {
                                try
                                {
                                    if (GetClipboardOwner() == Handle)
                                    {
                                        IntPtr g = GlobalText(pending.text);
                                        if (g != IntPtr.Zero && SetClipboardData(CF_UNICODETEXT, g) == IntPtr.Zero) GlobalFree(g);
                                    }
                                }
                                finally { CloseClipboard(); }
                            }
                            m.Result = IntPtr.Zero;
                            return;
                        case WM_DESTROYCLIPBOARD:
                            if (!selfOp && pending != null) { pending.lost = true; pending = null; }
                            m.Result = IntPtr.Zero;
                            return;
                        case 0x031D: // WM_CLIPBOARDUPDATE ([P5-RADIAL])
                            if (watching) Seen();
                            m.Result = IntPtr.Zero;
                            return;
                    }
                }
                catch { return; }
                base.WndProc(ref m);
            }
            // [P5-RADIAL] Nghe WM_CLIPBOARDUPDATE de bao backend khi nguoi dung copy chu (chay tren luong clipboard).
            bool watching;
            uint seenSeq;
            public bool Watch(bool on)
            {
                if (on == watching) return watching;
                if (on)
                {
                    seenSeq = GetClipboardSequenceNumber();
                    watching = AddClipboardFormatListener(Handle);
                }
                else
                {
                    RemoveClipboardFormatListener(Handle);
                    watching = false;
                }
                return watching;
            }
            // Khong bao gio ghi noi dung clipboard ra stderr/log; chi su kien clip-copy mang preview <= 80 ky tu.
            void Seen()
            {
                uint seq = GetClipboardSequenceNumber();
                if (seq == seenSeq) return;
                seenSeq = seq;
                bool excluded = fmtExclude != 0 && IsClipboardFormatAvailable(fmtExclude);
                uint ownerPid = 0;
                IntPtr owner = GetClipboardOwner();
                if (owner != IntPtr.Zero) GetWindowThreadProcessId(owner, out ownerPid);
                int jt = System.Threading.Volatile.Read(ref javaCopyTick);
                int sinceJava = jt == 0 ? -1 : Environment.TickCount - jt;
                bool hasText = IsClipboardFormatAvailable(CF_UNICODETEXT);
                string skip = ClipSkip(excluded, ownerPid, (uint)Process.GetCurrentProcess().Id, System.Threading.Volatile.Read(ref clipOwnPid), sinceJava, hasText);
                if (skip != null) { ClipEvent("{\"event\":\"clip-skip\",\"reason\":\"" + skip + "\"}"); return; }
                if (!OpenRetry(3)) { ClipEvent("{\"event\":\"clip-skip\",\"reason\":\"busy\"}"); return; }
                string head = null;
                long total = 0;
                try
                {
                    IntPtr hd = GetClipboardData(CF_UNICODETEXT);
                    if (hd != IntPtr.Zero)
                    {
                        long bytes = (long)GlobalSize(hd).ToUInt64();
                        IntPtr p = GlobalLock(hd);
                        if (p != IntPtr.Zero)
                        {
                            try
                            {
                                int max = (int)Math.Min(bytes / 2, 4096);
                                var sb = new StringBuilder(max);
                                bool nul = false;
                                for (int i = 0; i < max; i++)
                                {
                                    char c = (char)Marshal.ReadInt16(p, i * 2);
                                    if (c == '\0') { nul = true; break; }
                                    sb.Append(c);
                                }
                                head = sb.ToString();
                                total = nul || bytes / 2 <= 4096 ? head.Length : bytes / 2 - 1;
                            }
                            finally { GlobalUnlock(hd); }
                        }
                    }
                }
                catch { head = null; }
                finally { CloseClipboard(); }
                if (head == null) { ClipEvent("{\"event\":\"clip-skip\",\"reason\":\"no-text\"}"); return; }
                IntPtr fg = GetForegroundWindow();
                int last = System.Threading.Volatile.Read(ref ccLast), prev = System.Threading.Volatile.Read(ref ccPrev);
                int now = Environment.TickCount;
                int ccGap = last == 0 || prev == 0 ? -1 : last - prev;
                int ccAgo = last == 0 ? -1 : now - last;
                int len = ClipLen(head, total);
                string preview = ClipPreview(head, 80);
                head = null;
                System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                    try
                    {
                        bool pwLate;
                        if (IsPasswordCls(FocusOf(fg), out pwLate, ClipPasswordTag) || pwLate) { System.Threading.Volatile.Write(ref clipPwFocus, FocusOf(fg)); EmitLine("{\"event\":\"clip-skip\",\"reason\":\"password\"}"); return; }
                        var b = new StringBuilder(160);
                        b.Append("{\"event\":\"clip-copy\",\"seq\":").Append(seq.ToString(System.Globalization.CultureInfo.InvariantCulture))
                            .Append(",\"len\":").Append(len.ToString(System.Globalization.CultureInfo.InvariantCulture))
                            .Append(",\"preview\":\"").Append(Esc(preview)).Append('"')
                            .Append(",\"ccGap\":").Append(ccGap.ToString(System.Globalization.CultureInfo.InvariantCulture))
                            .Append(",\"ccAgo\":").Append(ccAgo.ToString(System.Globalization.CultureInfo.InvariantCulture)).Append('}');
                        EmitLine(b.ToString());
                    }
                    catch (System.IO.IOException) { }
                    catch (ObjectDisposedException) { }
                    catch { }
                });
            }
            static void ClipEvent(string line)
            {
                System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                    try { EmitLine(line); }
                    catch (System.IO.IOException) { }
                    catch (ObjectDisposedException) { }
                });
            }
            bool OpenRetry(int tries)
            {
                for (int i = 0; i < tries; i++)
                {
                    if (OpenClipboard(Handle)) return true;
                    System.Threading.Thread.Sleep(5);
                }
                return false;
            }
            // Clipboard bi app khac giu tam: thu 3 lan (moi lan 10 x 5 ms), cach nhau 30 ms, roi moi bo cuoc.
            bool OpenRetryBusy()
            {
                for (int i = 0; i < 3; i++)
                {
                    if (OpenRetry(10)) return true;
                    System.Threading.Thread.Sleep(30);
                }
                return false;
            }
            void Markers()
            {
                foreach (uint f in new[] { fmtExclude, fmtHistory, fmtCloud })
                {
                    IntPtr g = GlobalBytes(null, 4);
                    if (g != IntPtr.Zero && SetClipboardData(f, g) == IntPtr.Zero) GlobalFree(g);
                }
            }
            // Luu moi dinh dang du lieu HGLOBAL cua clipboard hien tai; null = luu duoc, khac = ly do khong dan.
            string Save(ClipJob job)
            {
                long total = 0;
                bool bitmap = false, dib = false, meta = false;
                uint f = 0;
                var name = new StringBuilder(128);
                var keep = new List<uint>();
                // Luot 1: chi liet ke de quyet dinh (khong GetClipboardData -> app nguon khong phai render
                // hang chuc dinh dang delayed roi van bo dan vi gap EMF/bitmap).
                while (true)
                {
                    SetLastErrorNative(0);
                    f = EnumClipboardFormats(f);
                    if (f == 0) { if (Marshal.GetLastWin32Error() != 0) return "unreadable"; break; }
                    if (f == 2) { bitmap = true; continue; }
                    if (f == 3 || f == 14) { meta = true; continue; }
                    if (f == 9 || (f >= 0x80 && f <= 0x8E) || (f >= 0x200 && f <= 0x3FF)) continue;
                    if (f == 8 || f == 17) dib = true;
                    if (f >= 0xC000)
                    {
                        // Ban ghi noi bo cua OLE (tro toi doi tuong nguon), khong phai du lieu.
                        name.Length = 0;
                        if (GetClipboardFormatName(f, name, name.Capacity) > 0)
                        {
                            string n = name.ToString();
                            if (n == "DataObject" || n == "Ole Private Data") continue;
                        }
                    }
                    keep.Add(f);
                }
                if (meta || (bitmap && !dib)) return "gdi";
                // Luot 2: doc du lieu cac dinh dang da chon.
                foreach (uint kf in keep)
                {
                    f = kf;
                    IntPtr h = GetClipboardData(f);
                    if (h == IntPtr.Zero) return "unreadable";
                    long size = (long)GlobalSize(h).ToUInt64();
                    if (size <= 0) return "unreadable";
                    total += size;
                    if (total > ClipMaxBytes) return "big";
                    IntPtr p = GlobalLock(h);
                    if (p == IntPtr.Zero) return "unreadable";
                    var data = new byte[size];
                    try { Marshal.Copy(p, data, 0, (int)size); }
                    finally { GlobalUnlock(h); }
                    job.saved.Add(new ClipSaved { fmt = f, data = data });
                }
                return null;
            }
            public void Set(ClipJob job)
            {
                lock (job) { if (job.abandoned) { job.skip = "timeout"; return; } }
                if (!OpenRetry(10)) { job.skip = "busy"; return; }
                bool placed = false;
                try
                {
                    string why = Save(job);
                    if (why != null) { job.skip = why; return; }
                    lock (job) { if (job.abandoned) { job.skip = "timeout"; return; } }
                    bool emptied;
                    selfOp = true;
                    try { emptied = EmptyClipboard(); } finally { selfOp = false; }
                    if (!emptied) { job.skip = "busy"; return; }
                    pending = job;
                    SetClipboardData(CF_UNICODETEXT, IntPtr.Zero); // delayed rendering
                    Markers();
                    placed = true;
                }
                finally { CloseClipboard(); }
                if (!placed) return;
                job.setSeq = GetClipboardSequenceNumber();
                lock (job)
                {
                    job.done = true;
                    if (job.abandoned) Restore(job);
                }
            }
            // Tra clipboard cu: chi khi clipboard van la cua minh (chu so huu + so thu tu). Cu rong -> EmptyClipboard.
            public void Restore(ClipJob job)
            {
                if (job.restore != null) return;
                if (!OpenRetryBusy()) { job.restore = "busy"; RetryLater(job); return; }
                try
                {
                    uint seq = GetClipboardSequenceNumber();
                    if (job.lost || GetClipboardOwner() != Handle || (seq != job.setSeq && seq != job.renderSeq))
                    {
                        job.restore = "changed";
                        return;
                    }
                    bool emptied;
                    selfOp = true;
                    try { emptied = EmptyClipboard(); } finally { selfOp = false; }
                    if (pending == job) pending = null;
                    if (!emptied) { job.restore = "changed"; return; }
                    if (job.saved.Count == 0) { job.restore = "empty"; return; }
                    foreach (var s in job.saved)
                    {
                        IntPtr g = GlobalBytes(s.data, s.data.Length);
                        if (g != IntPtr.Zero && SetClipboardData(s.fmt, g) == IntPtr.Zero) GlobalFree(g);
                    }
                    Markers();
                    job.restore = "restored";
                }
                finally { CloseClipboard(); }
            }
            // Khong mo duoc clipboard de tra (app khac dang giu): thu lai muon hon vai lan, khong de mat clipboard cu.
            readonly HashSet<System.Threading.Timer> retries = new HashSet<System.Threading.Timer>();
            void RetryLater(ClipJob job)
            {
                if (job.restoreTries >= 5) return;
                job.restoreTries++;
                System.Threading.Timer t = null;
                t = new System.Threading.Timer(_ => {
                    lock (retries) { retries.Remove(t); }
                    Run(() => { if (job.restore == "busy") { job.restore = null; Restore(job); } }, 1000);
                }, null, System.Threading.Timeout.Infinite, System.Threading.Timeout.Infinite);
                lock (retries) { retries.Add(t); }
                t.Change(300, System.Threading.Timeout.Infinite);
            }
            // App dich khong phan hoi sau Ctrl+V: KHONG tra clipboard cu (app xu ly Ctrl+V muon se dan nham
            // clipboard cu cua nguoi dung). Render that chu doc chinh ta (van co 3 dinh dang danh dau) de lan dan
            // muon dan dung chu, ke ca khi worker bi kill sau do. Clipboard cu bi bo trong ca hiem nay.
            public void Keep(ClipJob job)
            {
                if (job.restore != null) return;
                if (!OpenRetryBusy()) { job.restore = "busy"; return; } // van delayed: WM_RENDERFORMAT se render chu
                try
                {
                    uint seq = GetClipboardSequenceNumber();
                    if (job.lost || GetClipboardOwner() != Handle || (seq != job.setSeq && seq != job.renderSeq))
                    {
                        job.restore = "changed";
                        return;
                    }
                    IntPtr g = GlobalText(job.text);
                    if (g != IntPtr.Zero && SetClipboardData(CF_UNICODETEXT, g) == IntPtr.Zero) GlobalFree(g);
                    if (pending == job) pending = null;
                    job.saved.Clear();
                    job.restore = "kept";
                }
                finally { CloseClipboard(); }
            }
        }
        static ClipHost clipHost;
        static System.Threading.Thread clipThread;
        static bool clipFailed;
        static readonly object clipGate = new object();
        static ClipHost ClipStart()
        {
            lock (clipGate)
            {
                if (clipHost != null || clipFailed) return clipHost;
                ClipHost made = null;
                var ready = new System.Threading.ManualResetEvent(false);
                var thread = new System.Threading.Thread(() => {
                    ClipHost host = null;
                    try { host = new ClipHost(); if (!host.Create()) host = null; } catch { host = null; }
                    made = host;
                    ready.Set();
                    if (host != null)
                    {
                        try { System.Windows.Forms.Application.Run(); } catch { }
                        finally
                        {
                            try { host.Watch(false); } catch { }
                            try { host.DestroyHandle(); } catch { }
                        }
                    }
                });
                thread.IsBackground = true;
                thread.SetApartmentState(System.Threading.ApartmentState.STA);
                clipThread = thread;
                thread.Start();
                if (!ready.WaitOne(1500) || made == null) { clipFailed = true; return null; }
                clipHost = made;
                return clipHost;
            }
        }
        static string ClipRestore(ClipHost host, ClipJob job)
        {
            host.Run(() => host.Restore(job), 1000);
            return job.restore ?? "pending";
        }
        // "pasted" (app da lay chu; clip = restored|changed|empty|busy|pending), "unconsumed" (Ctrl+V da gui
        // nhung app khong lay chu trong 1 s va app con tra loi; clipboard da tra lai), "hung" (app khong lay chu va
        // khong tra loi WM_NULL: giu chu tren clipboard, clip = kept|changed|busy|pending), "skipped:<ly do>" (chua gui phim nao).
        static string FastPaste(IntPtr top, IntPtr focus, string text, out string clip, out long insertMs)
        {
            clip = null; insertMs = 0;
            long start = Stopwatch.GetTimestamp(), freq = Stopwatch.Frequency;
            var host = ClipStart();
            if (host == null) return "skipped:thread";
            var job = new ClipJob { text = text.Replace("\r\n", "\n").Replace("\n", "\r\n") };
            if (!host.Run(() => host.Set(job), 500))
            {
                lock (job) { if (!job.done) job.abandoned = true; }
                if (job.abandoned) return "skipped:timeout";
            }
            if (job.skip != null) return "skipped:" + job.skip;
            string why = CheapReason(top, focus);
            // Mot trinh theo doi clipboard da doc chu truoc Ctrl+V: khong con biet chac app co dan hay khong.
            if (why == null && (job.renderTick != 0 || job.lost)) why = "monitor";
            if (why != null) { ClipRestore(host, job); return "skipped:" + why; }
            var keys = new INPUT[4];
            ushort[] vks = { 0x11, 0x56, 0x56, 0x11 };
            for (int i = 0; i < 4; i++)
            {
                keys[i].type = INPUT_KEYBOARD;
                keys[i].u.ki = new KEYBDINPUT { wVk = vks[i], wScan = (ushort)MapVirtualKey(vks[i], 0),
                    dwFlags = i < 2 ? 0u : KEYEVENTF_KEYUP, dwExtraInfo = LocalTypingMarker };
            }
            System.Threading.Interlocked.Increment(ref localReset);
            // [FIX-PASTE-MODS] Nha Shift/Ctrl/Alt con ket truoc khi bam Ctrl+V.
            ReleaseModifiers();
            long sendTick = Stopwatch.GetTimestamp();
            uint sent = SendInput(4, keys, Marshal.SizeOf(typeof(INPUT)));
            if (sent == 0) { ClipRestore(host, job); return "skipped:send"; }
            if (sent < 4)
            {
                // Khong de Ctrl/V ket xuong: nha cac phim con lai.
                var ups = new List<INPUT>();
                for (int i = (int)sent; i < 4; i++) if (keys[i].u.ki.dwFlags == KEYEVENTF_KEYUP) ups.Add(keys[i]);
                if (ups.Count > 0) SendInput((uint)ups.Count, ups.ToArray(), Marshal.SizeOf(typeof(INPUT)));
            }
            bool got = job.rendered.WaitOne(1000);
            if (got)
            {
                insertMs = (job.renderTick - start) * 1000 / freq;
                // [FIX-CLIP-RESTORE] Tra clipboard cu SOM NHAT 180 ms sau Ctrl+V (truoc day 100/20 ms):
                // Chromium/Electron doc clipboard theo kieu delayed rendering o thread khac, tra qua som
                // lam chu dan ra rong hoac nua chung.
                long due = Math.Max(sendTick + freq * 180 / 1000, job.renderTick + freq * 80 / 1000);
                long waitMs = (due - Stopwatch.GetTimestamp()) * 1000 / freq;
                if (waitMs > 0) System.Threading.Thread.Sleep((int)Math.Min(waitMs, 200));
                clip = ClipRestore(host, job);
                return "pasted";
            }
            // 1 s im lang co hai nghia: app khong nhan Ctrl+V, hoac luong UI cua app dang ban va se xu ly Ctrl+V
            // muon. Ca sau KHONG duoc tra clipboard cu (se bi dan vao o) va khong go lai (chu bi chen hai lan).
            // Chromium/Electron: o focus thuoc luong UI cua tien trinh browser, tra loi WM_NULL ngay ca khi renderer
            // (noi chay lenh paste) dang ban -> khong dung WM_NULL lam bang chung, coi nhu app ban.
            if (ChromiumCls(ClassName(focus)) || ChromiumCls(ClassName(top)) || !TargetResponds(focus != IntPtr.Zero ? focus : top))
            {
                host.Run(() => { if (job.renderTick != 0) host.Restore(job); else host.Keep(job); }, 1000);
                clip = job.restore ?? "pending";
                if (job.renderTick != 0) { insertMs = (job.renderTick - start) * 1000 / freq; return "pasted"; }
                return "hung";
            }
            clip = ClipRestore(host, job);
            // App lay chu ngay truoc khi tra lai (cung luong clipboard nen khong the sau): van tinh la da dan.
            if (job.renderTick != 0) { insertMs = (job.renderTick - start) * 1000 / freq; return "pasted"; }
            return "unconsumed";
        }
        [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
        static extern IntPtr SendMessageTimeoutPtr(IntPtr h, uint msg, IntPtr wp, IntPtr lp, uint flags, uint timeout, out IntPtr result);
        const int TargetPingMs = 150;
        static bool ChromiumCls(string c) { return c != null && c.StartsWith("Chrome_", StringComparison.Ordinal); }
        // WM_NULL voi SMTO_ABORTIFHUNG|SMTO_BLOCK: false = luong cua o dich khong tra loi trong TargetPingMs.
        static bool TargetResponds(IntPtr h)
        {
            if (h == IntPtr.Zero || !IsWindow(h)) return true; // cua so mat: StateRaw sau do tra 'gone'
            IntPtr res;
            return SendMessageTimeoutPtr(h, 0x0000, IntPtr.Zero, IntPtr.Zero, 0x0003, (uint)TargetPingMs, out res) != IntPtr.Zero;
        }
        static Dictionary<string, object> ReplaceRaw(long focus, string text)
        {
            var r = new Dictionary<string, object>();
            IntPtr h = new IntPtr(focus);
            string cls = ClassName(h);
            if (!EditCls(cls)) { r["ok"] = false; r["reason"] = "not-edit-class"; r["delta"] = 0; return r; }
            if ((GetWindowLong(h, GWL_STYLE) & ES_PASSWORD) != 0) { r["ok"] = false; r["reason"] = "password"; r["delta"] = 0; return r; }
            if ((GetWindowLong(h, GWL_STYLE) & 0x0800) != 0) { r["ok"] = false; r["reason"] = "read-only"; r["delta"] = 0; return r; }
            int before = SendMessage(h, WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero).ToInt32();
            // Read only this Edit control, transiently. Never log its text.
            if (before < 0 || before > 2000000) { r["ok"] = false; r["reason"] = "text-size"; r["delta"] = 0; return r; }
            var original = new StringBuilder(before + 1);
            int read = SendMessage(h, WM_GETTEXT, (IntPtr)original.Capacity, original).ToInt32();
            int start, end;
            SendMessage(h, EM_GETSEL, out start, out end);
            if (read != before || start < 0 || end < start || end > before) { r["ok"] = false; r["reason"] = "read-fail"; r["delta"] = 0; return r; }
            string expected = original.ToString().Substring(0, start) + (text ?? "") + original.ToString().Substring(end);
            SendMessage(h, EM_REPLACESEL, (IntPtr)1, text ?? "");
            int after = SendMessage(h, WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero).ToInt32();
            var actual = new StringBuilder(Math.Max(1, Math.Min(2000001, after + 1)));
            int got = SendMessage(h, WM_GETTEXT, (IntPtr)actual.Capacity, actual).ToInt32();
            bool ok = got == after && after == expected.Length && actual.ToString() == expected;
            r["ok"] = ok;
            r["delta"] = after - before;
            r["reason"] = ok ? "ok" : "text-mismatch";
            r["cls"] = cls;
            return r;
        }
        static string Obj(string id, Dictionary<string, object> d)
        {
            var kv = new List<string>();
            foreach (var p in d) Add(kv, p.Key, p.Value);
            return Done(kv, id);
        }
        static string ErrLine(string id, Exception e)
        {
            var kv = new List<string>(); Add(kv, "err", e.GetType().Name + ": " + e.Message); return Done(kv, id);
        }

        // ---- [B1] lenh phim/dan co cho (WaitOne/Sleep) chay tren mot luong rieng ----------------------
        // typeall dan nhanh (FastPaste: cho app lay chu toi 1 s) va sendtotarget (dua cua so len, cho focus, Ctrl+V,
        // Enter) khong con chan vong stdin: ping/state/typingread/typingkeyboardobserve/radialarm tra loi ngay.
        // Mot luong tieu thu duy nhat -> cac viec SendInput/focus/dan van tuan tu voi nhau; cac lenh go/dan con lai
        // tren luong stdin giu cung khoa inputGate nen cung khong chen giua. Clipboard van chi qua ClipHost (STA, host.Run).
        // Xong viec luong nay tu EmitLine dung id goc (backend khop pinWaits theo id).
        sealed class InputJob { public string id, cmd, rid, text, key; public long top, focus; }
        static readonly System.Collections.Concurrent.BlockingCollection<InputJob> inputJobs =
            new System.Collections.Concurrent.BlockingCollection<InputJob>(new System.Collections.Concurrent.ConcurrentQueue<InputJob>(), 64);
        static readonly object inputGate = new object(), inputStartGate = new object();
        static System.Threading.Thread inputThread;
        static int inputBusy; // 1 khi luong phim dang dan/gui phim (Interlocked/Volatile)
        // Chi cho test (lab\acc\pin-latency.test.ps1): MITI_PIN_TEST=1 + MITI_PIN_TEST_HOLD_MS giu luong phim them N ms
        // (toi da 5000) truoc moi viec de do ping trong luc ban; backend khong bao gio dat bien nay.
        static readonly int inputTestHoldMs = InputTestHold();
        static int InputTestHold()
        {
            if (Environment.GetEnvironmentVariable("MITI_PIN_TEST") != "1") return 0;
            int ms;
            return int.TryParse(Environment.GetEnvironmentVariable("MITI_PIN_TEST_HOLD_MS"), out ms) && ms > 0 ? Math.Min(ms, 5000) : 0;
        }
        static bool InputQueued(string cmd, string key) { return cmd == "sendtotarget" || (cmd == "typeall" && key == "paste"); }
        // Lenh go/dan/phim con chay tren luong stdin: giu inputGate de khong chen vao giua viec cua luong phim.
        static bool InputGated(string cmd)
        {
            switch (cmd)
            {
                case "type": case "typeall": case "replacesel": case "reviewreplace": case "reviewreplaceauto":
                case "typingapply": case "typingapplyauto": case "inlineapply": case "typingjavakeys": case "typingtabpass":
                case "typingapplyfield":
                    return true;
                default: return false;
            }
        }
        static void InputStart()
        {
            lock (inputStartGate)
            {
                if (inputThread != null) return;
                var t = new System.Threading.Thread(InputLoop);
                t.IsBackground = true;
                t.Name = "mitpin-input";
                // Giong luong stdin cua PowerShell (STA); UIA nang van qua UiaCall tren ThreadPool.
                t.SetApartmentState(System.Threading.ApartmentState.STA);
                t.Start();
                inputThread = t;
            }
        }
        static void InputLoop()
        {
            foreach (var job in inputJobs.GetConsumingEnumerable())
            {
                string line;
                lock (inputGate)
                {
                    System.Threading.Interlocked.Exchange(ref inputBusy, 1);
                    try
                    {
                        if (inputTestHoldMs > 0) System.Threading.Thread.Sleep(inputTestHoldMs);
                        line = Obj(job.id, job.cmd == "sendtotarget" ? SendToTargetRaw(job.key, job.text, job.rid) :
                            TypeAllRaw(job.top, job.focus, job.rid, job.text, true));
                    }
                    catch (Exception e) { line = ErrLine(job.id, e); }
                    finally { System.Threading.Interlocked.Exchange(ref inputBusy, 0); }
                }
                try { EmitLine(line); }
                catch (System.IO.IOException) { }
                catch (ObjectDisposedException) { }
            }
        }
        static bool InputBusy() { return System.Threading.Volatile.Read(ref inputBusy) != 0; }
        // Khi thoat (bye/het stdin): khong nhan viec moi, cho viec dang chay (vd FastPaste dang giu clipboard cu) xong.
        public static bool InputDrain(int ms)
        {
            try { inputJobs.CompleteAdding(); } catch { }
            var t = inputThread;
            return t == null || t.Join(ms);
        }

        // Tra null khi lenh da dua sang luong phim (tra loi se EmitLine sau); vong stdin chi in chuoi khac rong.
        public static string Exec(string id, string cmd, long top, long focus, string rid, string text, string key = null)
        {
            try
            {
                if (InputQueued(cmd, key))
                {
                    InputStart();
                    if (inputJobs.TryAdd(new InputJob { id = id, cmd = cmd, top = top, focus = focus, rid = rid, text = text, key = key })) return null;
                    var full = new List<string>(); Add(full, "err", "input-queue-full"); Add(full, "cmd", cmd); return Done(full, id);
                }
                if (InputGated(cmd)) { lock (inputGate) return ExecNow(id, cmd, top, focus, rid, text, key); }
                return ExecNow(id, cmd, top, focus, rid, text, key);
            }
            catch (Exception e)
            {
                return ErrLine(id, e);
            }
        }
        static string ExecNow(string id, string cmd, long top, long focus, string rid, string text, string key)
        {
            try
            {
                switch (cmd)
                {
                    case "shimmerconfig": return Obj(id, ShimmerConfigure(text));
                    case "shimmerpreview": return Obj(id, ShimmerPreview());
                    case "shimmerstatus": { var c = System.Threading.Volatile.Read(ref shimmerPrefs); return Obj(id, new Dictionary<string, object> { { "ok", true }, { "enabled", c.on }, { "tone", c.tone }, { "seconds", c.seconds }, { "fontPx", c.fontPx }, { "active", System.Threading.Volatile.Read(ref shimmerVisible) != 0 }, { "preview", System.Threading.Volatile.Read(ref shimmerPreviewActive) != 0 }, { "frames", System.Threading.Interlocked.Read(ref shimmerFrameCount) }, { "scale", System.Threading.Volatile.Read(ref shimmerLastScale) } }); }
                    case "shimmerstart": return Obj(id, ShimmerStart(key, text));
                    case "shimmerstop": ShimmerStop(key); return Obj(id, new Dictionary<string, object> { { "ok", true } });
                    case "snap": return Obj(id, SnapRaw());
                    case "ax": return Obj(id, AxRaw());
                    case "state": return Obj(id, StateRaw(top, focus, rid));
                    case "type": return Obj(id, TypeRaw(top, focus, rid, text));
                    case "typeall": return Obj(id, TypeAllRaw(top, focus, rid, text, key == "paste"));
                    case "typingdictset": return Obj(id, TypingDictSetRaw(text));
                    case "typingdictstat": return TypingDictStatRaw(id);
                    case "typingdictshown": typingDict.AcknowledgeShown(key,Environment.TickCount);return Obj(id,new Dictionary<string,object>{{"ok",true}});
                    case "typingdictbatch": return TypingDictBatchRaw(id, key, text);
                    case "typingretro": return Obj(id, TypingRetroRaw(key));
                    case "replacesel": return Obj(id, ReplaceRaw(focus, text));
                    case "reviewcapture": case "reviewcapturenative": case "reviewreplace": case "reviewreplaceauto": case "reviewforget": case "reviewclear": case "reviewshimmer":
                        return Obj(id, ReviewRaw(cmd, key, top, focus, rid, text));
                    case "typingprofile": case "typingvi": case "typingen":
                        return Obj(id, TypingProfileRaw(cmd));
                    case "typinglocalen": case "typinglocalvi": case "typingkeyboardobserve":
                        return Obj(id, LocalKeyboardRaw(cmd));
                    case "typingtabarm": case "typingtabdisarm": case "typingtabpass":
                        return Obj(id, InlineTabRaw(cmd, key));
                    case "typingmanualscope": return Obj(id, ManualKeyScope(key, text));
                    case "typingimechord": return Obj(id, ImeChordScope(key));
                    case "micwatch": return Obj(id, MicWatchScope(key, text));
                    case "typingarmfield": case "typingapplyfield": case "typingclearfield": case "typingcheckfield": case "typingbaselinefield":
                        return Obj(id, ManualFieldRaw(cmd, key, text));
                    case "typingjavakeys": return Obj(id, JavaKeysRaw(key, text));
                    case "typingread": case "typingapply": case "typingapplyauto":
                    case "inlinearm": case "inlineread": case "inlineapply": case "inlineclear":
                        return Obj(id, InlineRaw(cmd, key, text));
                    case "edittrack": return Obj(id, EditTrackRaw(top, focus, rid, text));
                    case "editcheck": return Obj(id, EditCheckRaw(text));
                    case "clipwatch": return Obj(id, ClipWatchRaw(key, text));
                    case "radialarm": return Obj(id, RadialArmRaw(key));
                    case "sendtotarget": return Obj(id, SendToTargetRaw(key, text, rid));
                    case "ping":
                    {
                        var kv = new List<string>(); Add(kv, "pong", true);
                        Add(kv, "uiaTimeouts", System.Threading.Volatile.Read(ref uiaTimeouts));
                        Add(kv, "uiaSkips", System.Threading.Volatile.Read(ref uiaSkips));
                        Add(kv, "inputBusy", InputBusy());
                        Add(kv, "inputQueued", inputJobs.Count);
                        return Done(kv, id);
                    }
                    default: { var kv = new List<string>(); Add(kv, "err", "unknown-cmd"); Add(kv, "cmd", cmd); return Done(kv, id); }
                }
            }
            catch (Exception e)
            {
                return ErrLine(id, e);
            }
        }
        // Review anchors stay in this worker's RAM; no field text crosses the pipe.
        class ReviewAnchor { public AutomationElement el; public string rid, value, draft; public long top, focus; public uint nativePid; public DateTime at; public int pos = -1; }
        // ---- [P2-UIA] chong treo UI Automation ----------------------------------------------
        // Loi goi UIA dong bo chay tren ThreadPool voi tran cung: het gio -> tra fallback ngay (an toan,
        // khong mat chu), nho task dang treo theo tag; task cung tag chua xong -> tra fallback luon
        // (uiaSkips), khong chong them luong. Loi cua chinh loi goi van nem ra nhu truoc.
        // Dat ngay sau ReviewAnchor de review-anchor.test.ps1 bien dich cung doan nay.
        const int UiaCmdMs = 1000, UiaKeyMs = 35;
        static int uiaTimeouts, uiaSkips;
        [ThreadStatic] static int uiaMiss; // so lan het gio/bo qua tren luong goi (StateRaw/SnapRaw doc de ghi uiaTimeout)
        static readonly Dictionary<string, System.Threading.Tasks.Task> uiaHung = new Dictionary<string, System.Threading.Tasks.Task>();
        // Task treo duoc nho theo tag + PID cua app dich: mot app do khong lam cac app khac roi vao nhanh du phong.
        // Mac dinh PID = cua so foreground (UIA focused element nam o do); UiaCallIn cho PID tuong minh.
        static uint UiaScopeFg()
        {
            IntPtr fg = GetForegroundWindow();
            uint pid = 0;
            if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
            return pid;
        }
        static T UiaCall<T>(Func<T> f, int ms, T fallback, string tag)
        {
            return UiaCallIn(UiaScopeFg(), f, ms, fallback, tag);
        }
        static T UiaCallIn<T>(uint pid, Func<T> f, int ms, T fallback, string tag)
        {
            System.Threading.Tasks.Task<T> task;
            tag = tag + "@" + pid;
            lock (uiaHung)
            {
                if (uiaHung.Count > 32)
                {
                    var done = new List<string>();
                    foreach (var kv in uiaHung) if (kv.Value.IsCompleted) done.Add(kv.Key);
                    foreach (var k in done) uiaHung.Remove(k);
                }
                System.Threading.Tasks.Task hung;
                if (uiaHung.TryGetValue(tag, out hung))
                {
                    if (!hung.IsCompleted)
                    {
                        System.Threading.Interlocked.Increment(ref uiaSkips);
                        uiaMiss++;
                        return fallback;
                    }
                    uiaHung.Remove(tag);
                }
                task = System.Threading.Tasks.Task.Run(f);
            }
            try
            {
                if (task.Wait(ms)) return task.Result;
            }
            catch (AggregateException e)
            {
                System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(e.InnerException ?? e).Throw();
            }
            lock (uiaHung) uiaHung[tag] = task;
            task.ContinueWith(t => t.Exception, System.Threading.Tasks.TaskContinuationOptions.OnlyOnFaulted);
            System.Threading.Interlocked.Increment(ref uiaTimeouts);
            uiaMiss++;
            return fallback;
        }
        // Het gio -> mang rong: moi cho goi da co nhanh "khong dung 1 vung chon" san.
        static TextPatternRange[] SelOf(TextPattern t)
        {
            return UiaCall(() => t.GetSelection(), UiaCmdMs, new TextPatternRange[0], "selection");
        }
        // false = het gio: ghi co the van den muon -> cho goi coi la ghi chua chac, khong ghi lai.
        static bool SetValueSafe(ValuePattern v, string s)
        {
            return UiaCall(() => { v.SetValue(s); return true; }, UiaCmdMs, false, "setvalue");
        }
        static Dictionary<string, ReviewAnchor> reviews = new Dictionary<string, ReviewAnchor>();
        static ReviewAnchor lastEdit = null;
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
        static int SpanEditDist(string a, string b, int maxDist)
        {
            int n = a.Length, m = b.Length;
            if (Math.Abs(n - m) > maxDist) return maxDist + 1;
            var d = new int[m + 1];
            for (int j = 0; j <= m; j++) d[j] = j;
            for (int i = 1; i <= n; i++)
            {
                int prev = d[0];
                d[0] = i;
                int rowMin = d[0];
                char ca = a[i - 1];
                for (int j = 1; j <= m; j++)
                {
                    int cur = d[j];
                    int cost = ca == b[j - 1] ? 0 : 1;
                    int v = Math.Min(Math.Min(d[j] + 1, d[j - 1] + 1), prev + cost);
                    d[j] = v;
                    if (v < rowMin) rowMin = v;
                    prev = cur;
                }
                if (rowMin > maxDist) return maxDist + 1;
            }
            return d[m];
        }
        // Search-and-Replace locator: tim chinh xac doan can thay trong o (ke ca khi o da go them chu
        // truoc/sau hoac sua nhe 1-2 tu trong cau dai >= 12 ky tu). Khong khop mo ho cho tu ngan.
        static bool FindDraftSpan(string current, string draft, out int start, out int length, bool requireUnique = false, bool exactOnly = false)
        {
            start = -1; length = 0;
            if (string.IsNullOrEmpty(current) || string.IsNullOrEmpty(draft)) return false;
            // 1. Khop chinh xac (neu co nhieu lan do moi go them thi uu tien lan cuoi cung = gan nhat).
            int first = current.IndexOf(draft, StringComparison.Ordinal);
            if (first >= 0)
            {
                int last = current.LastIndexOf(draft, StringComparison.Ordinal);
                if (requireUnique && first != last) return false;
                start = last; length = draft.Length; return true;
            }
            // 2. Khop sau khi bo khoang trang/xuong dong thua hai dau (ProseMirror/TipTap hay chuan hoa).
            string trimmed = draft.Trim();
            if (trimmed.Length >= 4 && trimmed != draft)
            {
                int tpos = current.LastIndexOf(trimmed, StringComparison.Ordinal);
                if (tpos >= 0) {
                    if (requireUnique && current.IndexOf(trimmed, StringComparison.Ordinal) != tpos) return false;
                    start = tpos; length = trimmed.Length; return true;
                }
            }
            // 3. Fuzzy search theo ranh gioi tu cho cau dai (>= 12 ky tu) khi bi sua nhe <= 20% ky tu
            // (vd screenshot thay: "...de cho cai tua hon." -> "...de cho cai tien hon.").
            // exactOnly: tu thay khong duoc ghi de chu nguoi dung vua sua trong doan.
            if (exactOnly || draft.Length < 12 || current.Length > 20000) return false;
            int maxDist = Math.Max(2, draft.Length / 5);
            int minLen = Math.Max(8, draft.Length - maxDist);
            int maxLen = draft.Length + maxDist;
            var starts = new List<int>();
            var ends = new List<int>();
            for (int i = 0; i < current.Length; i++)
            {
                if (i == 0 || char.IsWhiteSpace(current[i - 1])) starts.Add(i);
                if (i == current.Length - 1 || char.IsWhiteSpace(current[i + 1])) ends.Add(i + 1);
            }
            int bestDist = maxDist + 1, bestS = -1, bestL = 0;
            bool tied = false;
            for (int si = 0; si < starts.Count; si++)
            {
                int s = starts[si];
                for (int ei = 0; ei < ends.Count; ei++)
                {
                    int e = ends[ei];
                    int len = e - s;
                    if (len < minLen) continue;
                    if (len > maxLen) break;
                    int limit = requireUnique ? Math.Min(bestDist, maxDist) : bestDist - 1;
                    int dist = SpanEditDist(current.Substring(s, len), draft, limit);
                    if (dist < bestDist)
                    {
                        bestDist = dist; bestS = s; bestL = len; tied = false;
                    }
                    else if (dist == bestDist && bestS >= 0) tied = true;
                }
            }
            if (bestS >= 0 && bestDist <= maxDist && (!requireUnique || !tied))
            {
                start = bestS; length = bestL; return true;
            }
            return false;
        }
        // [P3] Vung co the chua doan nhap trong o hien tai, suy tu ban ghim (value + vi tri luc ghim) bang tien to/hau to
        // chung: chu go them/sua o xa doan nhap khong mo rong vung. Ngoai vung nay khong bao gio thay, ke ca khi trung khop.
        public static void DraftWindow(string oldValue, int at, int len, string current, out int lo, out int hi)
        {
            int oldLen = oldValue.Length, curLen = current.Length, max = Math.Min(oldLen, curLen);
            int cp = 0;
            while (cp < max && oldValue[cp] == current[cp]) cp++;
            int cs = 0;
            while (cs < max - cp && oldValue[oldLen - 1 - cs] == current[curLen - 1 - cs]) cs++;
            int tail = oldLen - at - len; // chu sau doan nhap luc ghim
            if (cp >= at + len) { lo = at; hi = at + len; }                         // chi doi sau doan nhap
            else if (cs >= oldLen - at) { lo = curLen - (oldLen - at); hi = lo + len; } // chi doi truoc doan nhap
            else
            {
                // Sua cham vao doan nhap: vung = tu dau phan doi (hoac dau doan) toi cuoi phan doi (hoac cuoi doan).
                lo = Math.Min(at, cp);
                hi = Math.Max(curLen - cs, curLen - Math.Min(tail, cs));
                // Sua o nhieu cho (vd trong doan va go them cuoi o): chan vung bang chu ngu canh hai ben doan nhap
                // luc ghim. Ngu canh trung som hon thi vung hep lai -> khong khop -> hien the (an toan).
                int rn = Math.Min(16, tail);
                if (rn >= 3)
                {
                    int ri = current.IndexOf(oldValue.Substring(at + len, rn), Math.Max(0, Math.Min(lo, curLen)), StringComparison.Ordinal);
                    if (ri >= 0 && ri < hi) hi = ri;
                }
                int ln = Math.Min(16, at);
                if (ln >= 3 && hi > 0)
                {
                    int li = current.LastIndexOf(oldValue.Substring(at - ln, ln), Math.Min(curLen - 1, hi - 1), StringComparison.Ordinal);
                    if (li >= 0 && li + ln > lo && li + ln <= hi) lo = li + ln;
                }
            }
            lo = Math.Max(0, Math.Min(lo, curLen));
            hi = Math.Max(lo, Math.Min(hi, curLen));
            // Mo rong toi ranh gioi tu (khop mo theo tu can ca tu) + 1 ky tu khoang trang/xuong dong ProseMirror.
            while (lo > 0 && !char.IsWhiteSpace(current[lo - 1])) lo--;
            if (lo > 0) lo--;
            while (hi < curLen && !char.IsWhiteSpace(current[hi])) hi++;
            if (hi < curLen) hi++;
        }
        static bool FindDraftNear(ReviewAnchor a, string current, out int start, out int length, bool requireUnique = false, bool exactOnly = false)
        {
            start = -1; length = 0;
            if (current == null) return false;
            if (a.pos < 0 || a.value == null || a.pos + a.draft.Length > a.value.Length)
                return FindDraftSpan(current, a.draft, out start, out length, requireUnique, exactOnly);
            int lo, hi;
            DraftWindow(a.value, a.pos, a.draft.Length, current, out lo, out hi);
            int s, l;
            if (!FindDraftSpan(current.Substring(lo, hi - lo), a.draft, out s, out l, requireUnique, exactOnly)) return false;
            start = lo + s; length = l;
            return true;
        }
        static string ReviewValue(AutomationElement el)
        {
            if (el == null) return null;
            return UiaCall(() => ReviewValueCore(el), UiaCmdMs, (string)null, "reviewvalue");
        }
        static string ReviewValueCore(AutomationElement el)
        {
            if (el.Current.IsPassword || !el.Current.IsEnabled) return null;
            object p;
            string value = null;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) {
                var v = (ValuePattern)p;
                if (!v.Current.IsReadOnly) value = v.Current.Value;
                if (!string.IsNullOrEmpty(value)) return value.Length <= 200000 ? value : null;
            }
            // Electron rich-text composers (Qoder, ProseMirror, etc.) expose
            // TextPattern without a writable ValuePattern.
            if (el.TryGetCurrentPattern(TextPattern.Pattern, out p)) {
                var t = (TextPattern)p;
                if (object.Equals(t.DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute), true)) return null;
                string s = t.DocumentRange.GetText(200001);
                return s != null && s.Length <= 200000 ? s : null;
            }
            return value;
        }
        static uint ReviewNativePid(long top, long focus)
        {
            IntPtr parent = new IntPtr(top), edit = new IntPtr(focus);
            if (!IsWindow(parent) || !IsWindow(edit) || (parent != edit && !IsChild(parent, edit))) return 0;
            string cls = ClassName(edit);
            if (!EditCls(cls) || cls.IndexOf("richedit", StringComparison.OrdinalIgnoreCase) >= 0 || IsPasswordCls(edit) ||
                (GetWindowLong(edit, GWL_STYLE) & (ES_PASSWORD | WS_DISABLED | 0x0800)) != 0) return 0;
            uint pid, parentPid;
            GetWindowThreadProcessId(edit, out pid);
            GetWindowThreadProcessId(parent, out parentPid);
            return pid != 0 && pid == parentPid && !IsElevated(pid) ? pid : 0;
        }
        static string ReviewNativeValue(ReviewAnchor a)
        {
            if (a.nativePid == 0 || ReviewNativePid(a.top, a.focus) != a.nativePid) return null;
            IntPtr edit = new IntPtr(a.focus);
            int length = SendMessage(edit, WM_GETTEXTLENGTH, IntPtr.Zero, IntPtr.Zero).ToInt32();
            if (length < 0 || length > 200000) return null;
            var value = new StringBuilder(length + 1);
            int read = SendMessage(edit, WM_GETTEXT, new IntPtr(value.Capacity), value).ToInt32();
            return read == length ? value.ToString() : null;
        }
        static bool EnsureAnchorFocus(ReviewAnchor a)
        {
            var st = StateRaw(a.top, a.focus, a.rid);
            if ((bool)st["fg"] && (bool)st["focusOk"] && RidOf(Focused()) == a.rid) return true;
            try
            {
                if (a.top != 0) SetForegroundWindow(new IntPtr(a.top));
                var mf = a.el.GetType().GetMethod("SetFocus", new Type[0]);
                if (mf != null) mf.Invoke(a.el, null);
            }
            catch { }
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < 200)
            {
                System.Threading.Thread.Sleep(25);
                st = StateRaw(a.top, a.focus, a.rid);
                if ((bool)st["fg"] && RidOf(Focused()) == a.rid) return true;
            }
            return false;
        }
        // Chromium contenteditable reports a virtual trailing newline / NBSP; compare field text without them.
        static string ReviewNorm(string s)
        {
            if (s == null) return null;
            s = s.Replace("\r\n", "\n").Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n')
                .Replace('\u00a0', ' ').Replace("\u200b", "").Replace("\ufeff", "");
            return s.TrimEnd('\n', ' ');
        }
        // Auto replace never moves focus: the anchored field must already be the focused one.
        static bool AnchorFocused(ReviewAnchor a)
        {
            if (!DesktopOk() || ModsDown()) return false;
            var st = StateRaw(a.top, a.focus, a.nativePid == 0 ? a.rid : null);
            if (!(bool)st["fg"]) return false;
            // Electron/Chromium co the doi focus HWND con giua Chrome_WidgetWin_1 va Chrome_RenderWidgetHostHWND
            // trong khi van o dung element UIA (RidOf(Focused()) == a.rid).
            if (a.nativePid == 0) return RidOf(Focused()) == a.rid;
            return (bool)st["focusOk"];
        }
        static bool ReviewWrite(ReviewAnchor a, string matchedSpan, string text, string expected, string beforeVal, bool auto, bool skipValue, out string stage)
        {
            object pattern;
            stage = skipValue ? "textpattern" : "value-readonly";
            if (!skipValue && a.el.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) {
                var value = (ValuePattern)pattern;
                if (!value.Current.IsReadOnly && ReviewNorm(value.Current.Value) == ReviewNorm(beforeVal)) {
                    // Het gio: SetValue co the van ap muon -> ghi chua chac, khong thu duong TextPattern.
                    if (!SetValueSafe(value, expected)) { stage = "value-timeout"; return false; }
                    stage = "value"; return true;
                }
            }
            if (string.IsNullOrEmpty(text) || text.Length > 16000 || string.IsNullOrEmpty(matchedSpan) ||
                !a.el.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return false;
            var t = (TextPattern)pattern;
            if (auto ? !AnchorFocused(a) : !EnsureAnchorFocus(a)) { stage = "focus"; return false; }
            if (ModsDown()) { stage = "mods"; return false; }
            if (ReviewNorm(ReviewValue(a.el)) != ReviewNorm(beforeVal)) { stage = "value-changed"; return false; }
            var found = t.DocumentRange.FindText(matchedSpan, false, false);
            // Chromium (Edge/Electron 2026-11) returns FindText ranges shifted by one character
            // ("Kết thúc." -> "ết thúc.\n"). Shift both endpoints until the text is exactly the span;
            // matchedSpan is unique in the field (ReviewRaw), so an exact match is the right occurrence.
            TextPatternRange range = null;
            if (found != null) {
                foreach (int d in new[] { 0, -1, 1, -2, 2 }) {
                    var c = found.Clone();
                    if (d != 0) {
                        c.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, d);
                        c.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, d);
                    }
                    if (c.GetText(-1) == matchedSpan) { range = c; break; }
                }
            }
            if (range == null) { stage = "findtext"; return false; }
            // Select only the matched target span, never the complete rich-text document.
            // [FIX-NO-STUCK-SELECTION] Giu caret/vung chon cu de tra lai khi khong ghi duoc.
            var originalSel = SelOf(t);
            int originalCaret = CaretOffset(t);
            range.Select();
            // Chromium updates the selection asynchronously; accept a single selection with the same
            // endpoints or exactly the span text, polling briefly.
            bool selOk = false;
            var selClock = System.Diagnostics.Stopwatch.StartNew();
            while (true) {
                var selected = SelOf(t);
                selOk = selected.Length == 1 && (
                    (selected[0].CompareEndpoints(TextPatternRangeEndpoint.Start, range, TextPatternRangeEndpoint.Start) == 0 &&
                     selected[0].CompareEndpoints(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.End) == 0) ||
                    selected[0].GetText(-1) == matchedSpan);
                if (selOk || selClock.ElapsedMilliseconds >= 300) break;
                System.Threading.Thread.Sleep(25);
            }
            if (!selOk) { UnstickSelection(t, originalSel, originalCaret); stage = "select"; return false; }
            var st = StateRaw(a.top, a.focus, a.rid);
            if (!DesktopOk() || !(bool)st["fg"] ||
                (bool)st["isPassword"] || (bool)st["elevated"] || ModsDown() ||
                RidOf(Focused()) != a.rid || ReviewNorm(ReviewValue(a.el)) != ReviewNorm(beforeVal))
            {
                UnstickSelection(t, originalSel, originalCaret);
                stage = "state";
                return false;
            }
            if (!SendUnicode(text)) { UnstickSelection(t, originalSel, originalCaret); stage = "sendinput"; return false; }
            stage = "sendinput-ok"; return true;
        }
        static bool SendUnicode(string text)
        {
            if (string.IsNullOrEmpty(text)) return true;
            // Submit in 64-char chunks so Windows SendInput does not drop characters on long segments.
            for (int off = 0; off < text.Length; off += 64)
            {
                int len = Math.Min(64, text.Length - off);
                var inputs = new INPUT[len * 2];
                for (int i = 0; i < len; i++) {
                    char ch = text[off + i];
                    inputs[2*i] = new INPUT { type = INPUT_KEYBOARD };
                    inputs[2*i].u.ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE };
                    inputs[2*i+1] = new INPUT { type = INPUT_KEYBOARD };
                    inputs[2*i+1].u.ki = new KEYBDINPUT { wScan = ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP };
                }
                if (SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT))) != (uint)inputs.Length) return false;
                if (off + len < text.Length) System.Threading.Thread.Sleep(2);
            }
            return true;
        }
        static Dictionary<string, object> ReviewRaw(string cmd, string key, long top, long focus, string rid, string text)
        {
            var r = new Dictionary<string, object>(); r["ok"] = false; r["reason"] = "anchor-unavailable";
            foreach (var k in new List<string>(reviews.Keys))
                if ((DateTime.UtcNow - reviews[k].at).TotalSeconds > 1860) reviews.Remove(k);
            if (cmd == "reviewclear") { reviews.Clear(); lastEdit = null; r["ok"] = true; return r; }
            if (cmd == "reviewforget") { reviews.Remove(key); r["ok"] = true; return r; }
            if (cmd == "reviewreplaceauto" && !DesktopOk() && !string.IsNullOrEmpty(key) && reviews.ContainsKey(key)) {
                r["reason"] = "not-focused"; r["stage"] = "auto-skip"; return r;
            }
            if (!DesktopOk() || string.IsNullOrEmpty(key)) { if (cmd.StartsWith("reviewreplace")) r["stage"] = "desktop"; return r; }
            if (cmd == "reviewcapturenative") {
                var anchor = new ReviewAnchor { top = top, focus = focus, nativePid = ReviewNativePid(top, focus), draft = text, at = DateTime.UtcNow };
                anchor.value = ReviewNativeValue(anchor);
                int at = anchor.value == null || string.IsNullOrEmpty(text) ? -1 : anchor.value.IndexOf(text, StringComparison.Ordinal);
                if (at < 0) { r["reason"] = "draft-not-observed"; return r; }
                if (anchor.value.LastIndexOf(text, StringComparison.Ordinal) != at) { r["reason"] = "ambiguous-draft"; return r; }
                if (reviews.Count >= 5) return r;
                anchor.pos = at;
                reviews[key] = anchor;
                r["ok"] = true; r["reason"] = "captured-native"; return r;
            }
            if (cmd == "reviewcapture") {
                var st = StateRaw(top, focus, rid);
                if (!(bool)st["fg"] || !(bool)st["focusOk"] || (bool)st["isPassword"] || (bool)st["elevated"]) return r;
                var el = Focused();
                if (string.IsNullOrEmpty(rid) || RidOf(el) != rid) return r;
                string value = ReviewValue(el);
                int at = value == null || string.IsNullOrEmpty(text) ? -1 : value.IndexOf(text, StringComparison.Ordinal);
                int matchedLen = text != null ? text.Length : 0;
                if (at < 0 && !string.IsNullOrEmpty(value) && !string.IsNullOrEmpty(text)) {
                    int fa, fl;
                    if (FindDraftSpan(value, text, out fa, out fl)) { at = fa; matchedLen = fl; }
                }
                // SendInput completion precedes Chromium's final input event. Wait for this
                // exact draft in the same still-focused element, without sending more input.
                var captureClock = System.Diagnostics.Stopwatch.StartNew();
                while (at < 0 && !string.IsNullOrEmpty(text) && captureClock.ElapsedMilliseconds < 500) {
                    System.Threading.Thread.Sleep(25);
                    var currentState = StateRaw(top, focus, rid);
                    if (!(bool)currentState["fg"] || !(bool)currentState["focusOk"] || RidOf(Focused()) != rid) return r;
                    value = ReviewValue(el);
                    at = value == null ? -1 : value.IndexOf(text, StringComparison.Ordinal);
                    if (at < 0 && !string.IsNullOrEmpty(value)) {
                        int fa, fl;
                        if (FindDraftSpan(value, text, out fa, out fl)) { at = fa; matchedLen = fl; }
                    }
                }
                if (at < 0) { r["reason"] = "draft-not-observed"; return r; }
                string capturedDraft = value.Substring(at, matchedLen);
                if (value.IndexOf(capturedDraft, at + 1, StringComparison.Ordinal) >= 0) { r["reason"] = "ambiguous-draft"; return r; }
                if (reviews.Count >= 5) return r;
                reviews[key] = new ReviewAnchor { el = el, rid = rid, value = value, draft = capturedDraft, top = top, focus = focus, at = DateTime.UtcNow, pos = at };
                lastEdit = new ReviewAnchor { el = el, rid = rid, value = value, draft = capturedDraft, top = top, focus = focus, at = DateTime.UtcNow };
                r["ok"] = true; r["reason"] = "captured"; return r;
            }
            // [DICT-SHIMMER] Sau khi bản nháp dictation đã vào ô và Muse/Gemini còn đang sửa:
            // chụp đúng đoạn nháp vừa gõ để lớp Shimmer phủ lên, giống luồng Space×2. Chỉ đọc UIA
            // trên luồng lệnh (không nằm trong WH_KEYBOARD_LL), mật khẩu bị chặn như mọi đường khác.
            if (cmd == "reviewshimmer") {
                ReviewAnchor rs;
                if (!reviews.TryGetValue(key, out rs)) return r;
                if (!System.Threading.Volatile.Read(ref shimmerPrefs).on) return r;
                if ((bool)StateRaw(rs.top, rs.focus, rs.rid)["isPassword"]) return r;
                string live = rs.nativePid == 0 ? ReviewValue(rs.el) : ReviewNativeValue(rs);
                if (string.IsNullOrEmpty(live) || string.IsNullOrEmpty(rs.draft)) return r;
                int at = live.IndexOf(rs.draft, StringComparison.Ordinal);
                if (at < 0) { r["reason"] = "draft-missing"; return r; }
                var box = UiaCall(() => { try { return rs.el != null ? rs.el.Current.BoundingRectangle : System.Windows.Rect.Empty; }
                    catch { return System.Windows.Rect.Empty; } }, 100, System.Windows.Rect.Empty, "reviewshimmerrect");
                if (!ShimmerRectOk(box)) return r;
                var t = new InlineTarget { top = rs.top, focus = rs.focus, rid = rs.rid, value = live, segment = rs.draft, segAt = at,
                    revision = ++inlineRevision, armedAt = DateTime.UtcNow, shimmerOnly = true,
                    fx = (int)box.X, fy = (int)box.Y, fw = (int)box.Width, fh = (int)box.Height };
                t.shimmer = ShimmerCapture(t, at + rs.draft.Length);
                if (t.shimmer == null) return r;
                manualTargets[t.revision] = t;
                r["ok"] = true;
                r["token"] = t.revision;
                r["branch"] = t.shimmer.lines.Length > 0 ? "A" : "B";
                return r;
            }
            ReviewAnchor a;
            bool auto = cmd == "reviewreplaceauto";
            if ((cmd != "reviewreplace" && !auto) || !reviews.TryGetValue(key, out a)) { r["stage"] = "no-anchor"; return r; }
            // [FIX-BG-REPLACE] Khi auto ma nguoi dung da roi o: thu thay ngam khong cuop focus truoc
            // (Win32 EM_REPLACESEL hoac UIA ValuePattern.SetValue). Neu o la Chromium/Electron khong nhan
            // SetValue khi mat focus thi giu nguyen anchor va tra "not-focused" de tu thay ngay khi quay lai.
            if (auto && !AnchorFocused(a)) {
                var bgClock = System.Diagnostics.Stopwatch.StartNew();
                if (!IsWindow(new IntPtr(a.top)) || !IsWindow(new IntPtr(a.focus)) || (a.nativePid == 0 && RidOf(a.el) != a.rid)) {
                    reviews.Remove(key); r["reason"] = "field-changed"; r["stage"] = "bg-window-gone"; return r;
                }
                uint bgPid; GetWindowThreadProcessId(new IntPtr(a.top), out bgPid);
                if (IsElevated(bgPid)) { r["reason"] = "not-focused"; r["stage"] = "bg-elevated"; return r; }
                string bgCur = a.nativePid == 0 ? ReviewValue(a.el) : ReviewNativeValue(a);
                int bgPos, bgLen;
                if (bgCur == null || !FindDraftNear(a, bgCur, out bgPos, out bgLen, true, true)) {
                    if (bgCur != null && FindDraftNear(a, bgCur, out bgPos, out bgLen, true)) {
                        r["reason"] = "draft-edited"; r["stage"] = "bg-edited"; return r;
                    }
                    r["reason"] = "not-focused"; r["stage"] = "bg-unreadable"; return r;
                }
                string bgExpected = bgCur.Substring(0, bgPos) + text + bgCur.Substring(bgPos + bgLen);
                if (a.nativePid != 0) {
                    IntPtr edit = new IntPtr(a.focus);
                    int cs0, ce0; SendMessage(edit, EM_GETSEL, out cs0, out ce0);
                    int oldCaret = cs0 == ce0 ? ce0 : -1;
                    SendMessage(edit, EM_SETSEL, new IntPtr(bgPos), new IntPtr(bgPos + bgLen));
                    int ss, se; SendMessage(edit, EM_GETSEL, out ss, out se);
                    if (ss == bgPos && se == bgPos + bgLen && ReviewNativeValue(a) == bgCur) {
                        var res = ReplaceRaw(a.focus, text);
                        if ((bool)res["ok"] && ReviewNativeValue(a) == bgExpected) {
                            reviews.Remove(key);
                            if (lastEdit != null && lastEdit.rid == a.rid) { lastEdit.draft = text; lastEdit.value = bgExpected; lastEdit.at = DateTime.UtcNow; }
                            int na = ShiftCaret(oldCaret, bgPos, bgLen, text.Length);
                            if (na >= 0) SendMessage(edit, EM_SETSEL, new IntPtr(na), new IntPtr(na));
                            r["ok"] = true; r["reason"] = "replaced"; r["stage"] = "ok:bg-native"; r["ms"] = bgClock.ElapsedMilliseconds;
                            return r;
                        }
                    }
                    r["reason"] = "not-focused"; r["stage"] = "bg-native-skip"; r["ms"] = bgClock.ElapsedMilliseconds; return r;
                }
                object bgPat;
                if (a.el.TryGetCurrentPattern(ValuePattern.Pattern, out bgPat)) {
                    var vp = (ValuePattern)bgPat;
                    if (!vp.Current.IsReadOnly && ReviewNorm(vp.Current.Value) == ReviewNorm(bgCur) && SetValueSafe(vp, bgExpected)) {
                        string wantBg = ReviewNorm(bgExpected);
                        var ackBg = System.Diagnostics.Stopwatch.StartNew();
                        bool okBg = ReviewNorm(ReviewValue(a.el)) == wantBg;
                        while (!okBg && ackBg.ElapsedMilliseconds < 600) {
                            System.Threading.Thread.Sleep(25);
                            okBg = RidOf(a.el) == a.rid && ReviewNorm(ReviewValue(a.el)) == wantBg;
                        }
                        if (okBg) {
                            reviews.Remove(key);
                            if (lastEdit != null && lastEdit.rid == a.rid) { lastEdit.draft = text; lastEdit.value = bgExpected; lastEdit.at = DateTime.UtcNow; }
                            r["ok"] = true; r["reason"] = "replaced"; r["stage"] = "ok:bg-value"; r["ms"] = bgClock.ElapsedMilliseconds;
                            return r;
                        }
                    }
                }
                r["reason"] = "not-focused"; r["stage"] = "bg-needs-focus"; r["ms"] = bgClock.ElapsedMilliseconds; return r;
            }
            if (auto) {
                // Never select text while the user is mid-keystroke; keep the anchor for the button.
                if (!WaitTypingIdle(ProofreadIdleMs, 600)) { r["reason"] = "user-typing"; r["stage"] = "auto-skip-typing"; return r; }
                string live = a.nativePid == 0 ? ReviewValue(a.el) : ReviewNativeValue(a);
                int ep, elen;
                // The user edited inside the draft meanwhile: auto replace would overwrite those words.
                if (live != null && !FindDraftNear(a, live, out ep, out elen, true, true) &&
                    FindDraftNear(a, live, out ep, out elen, true)) {
                    r["reason"] = "draft-edited"; r["stage"] = "auto-skip-edited"; return r;
                }
            }
            reviews.Remove(key); // one attempt; never retry a possibly partial write
            var clock = System.Diagnostics.Stopwatch.StartNew();
            if (!IsWindow(new IntPtr(a.top)) || !IsWindow(new IntPtr(a.focus)) || (a.nativePid == 0 && RidOf(a.el) != a.rid)) { r["stage"] = "window-gone"; return r; }
            uint pid; GetWindowThreadProcessId(new IntPtr(a.top), out pid);
            if (IsElevated(pid)) { r["stage"] = "elevated"; return r; }
            string current = a.nativePid == 0 ? ReviewValue(a.el) : ReviewNativeValue(a);
            int pos, spanLen;
            if (!FindDraftNear(a, current, out pos, out spanLen, true)) { r["reason"] = "field-changed"; r["stage"] = "field-changed"; return r; }
            string matchedSpan = current.Substring(pos, spanLen);
            // TextPattern.FindText can select only by string. If the same slice occurs
            // elsewhere, the provider must not choose the first occurrence for us.
            if (current.IndexOf(matchedSpan, StringComparison.Ordinal) != pos ||
                current.LastIndexOf(matchedSpan, StringComparison.Ordinal) != pos) {
                r["reason"] = "field-changed"; r["stage"] = "span-ambiguous"; return r;
            }
            string expected = current.Substring(0, pos) + text + current.Substring(pos + spanLen);
            r["caret"] = "unknown";
            if (a.nativePid != 0) {
                IntPtr edit = new IntPtr(a.focus);
                int caretStart, caretEnd;
                SendMessage(edit, EM_GETSEL, out caretStart, out caretEnd);
                int nativeCaret = caretStart == caretEnd ? caretEnd : -1;
                SendMessage(edit, EM_SETSEL, new IntPtr(pos), new IntPtr(pos + spanLen));
                int selectedStart, selectedEnd;
                SendMessage(edit, EM_GETSEL, out selectedStart, out selectedEnd);
                if (selectedStart != pos || selectedEnd != pos + spanLen || ReviewNativeValue(a) != current) { r["stage"] = "native-select"; return r; }
                var result = ReplaceRaw(a.focus, text);
                r["ok"] = (bool)result["ok"] && ReviewNativeValue(a) == expected;
                r["reason"] = (bool)r["ok"] ? "replaced" : "write-unconfirmed";
                r["stage"] = (bool)r["ok"] ? "ok" : "native-write";
                int nativeAfter = ShiftCaret(nativeCaret, pos, spanLen, text.Length);
                if ((bool)r["ok"] && nativeAfter >= 0 && DesktopOk()) {
                    SendMessage(edit, EM_SETSEL, new IntPtr(nativeAfter), new IntPtr(nativeAfter));
                    r["caret"] = "restored";
                }
                if ((bool)r["ok"]) {
                    RECT fr;
                    var fb = GetWindowRect(new IntPtr(a.focus), out fr)
                        ? new System.Windows.Rect(fr.left, fr.top, Math.Max(1, fr.right - fr.left), Math.Max(1, fr.bottom - fr.top))
                        : System.Windows.Rect.Empty;
                    ShimmerFlash(a.top, a.focus, null, fb, expected, pos, text);
                }
                r["ms"] = clock.ElapsedMilliseconds;
                return r;
            }
            // Remember where the user's caret is so text typed after the draft keeps flowing there.
            TextPattern caretText = null;
            int caretBefore = -1;
            try {
                object cp;
                if (a.el.TryGetCurrentPattern(TextPattern.Pattern, out cp)) { caretText = (TextPattern)cp; caretBefore = CaretOffset(caretText); }
            } catch { caretText = null; }
            try {
                string stage;
                if (!ReviewWrite(a, matchedSpan, text, expected, current, auto, false, out stage)) {
                    // Nothing was typed before these stages; only a failed SendInput may be partial.
                    r["reason"] = stage == "sendinput" || stage == "value-timeout" ? "write-unconfirmed" : stage == "value-changed" ? "field-changed" : "write-not-applied";
                    r["stage"] = stage; r["ms"] = clock.ElapsedMilliseconds; return r;
                }
                // Chromium's UIA provider can acknowledge SetValue/SendInput before its renderer applies it.
                // Poll acknowledgement only; never repeat a write after an uncertain result.
                string want = ReviewNorm(expected);
                long ackMs = Math.Min(3000, 500 + 15 * (long)text.Length);
                var ackClock = System.Diagnostics.Stopwatch.StartNew();
                bool confirmed = ReviewNorm(ReviewValue(a.el)) == want;
                while (!confirmed && ackClock.ElapsedMilliseconds < ackMs) {
                    System.Threading.Thread.Sleep(25);
                    confirmed = RidOf(a.el) == a.rid && ReviewNorm(ReviewValue(a.el)) == want;
                }
                // Electron (github.exe 2026-11-22): ValuePattern nhan SetValue nhung renderer khong ap.
                // O con y nguyen (chua ghi gi) thi thu MOT lan duong TextPattern + SendInput; o da doi
                // (du chi mot phan) thi khong ghi lai.
                if (!confirmed && stage == "value" && RidOf(a.el) == a.rid && ReviewNorm(ReviewValue(a.el)) == ReviewNorm(current)) {
                    System.Threading.Thread.Sleep(300);
                    confirmed = ReviewNorm(ReviewValue(a.el)) == want;
                    if (!confirmed && RidOf(a.el) == a.rid && ReviewNorm(ReviewValue(a.el)) == ReviewNorm(current)) {
                        string stage2;
                        bool wrote2 = ReviewWrite(a, matchedSpan, text, expected, current, auto, true, out stage2);
                        if (!wrote2 && stage2 != "sendinput" && stage2 != "value-changed" && caretText != null &&
                            GetForegroundWindow().ToInt64() == a.top && RidOf(Focused()) == a.rid && !ModsDown()) {
                            // [FIX-REVIEW-FALLBACK] ValuePattern + TextPattern deu khong ghi duoc tren Chromium/Antigravity:
                            // dung Ctrl+A + FastPaste(expected) (giu nguyen phan truoc & phan go them).
                            bool fbProven, fbDelayed;
                            long liveFocus = FocusOf(new IntPtr(a.top)).ToInt64();
                            var fbTarget = new InlineTarget { top = a.top, focus = liveFocus != 0 ? liveFocus : a.focus, rid = a.rid };
                            if (FallbackSelectAllPaste(fbTarget, caretText, current, expected, out fbProven, out fbDelayed)) {
                                wrote2 = true;
                                stage2 = fbProven ? "fallback-paste" : "fallback-delayed";
                            }
                        }
                        if (!wrote2) {
                            r["reason"] = stage2 == "sendinput" ? "write-unconfirmed" : stage2 == "value-changed" ? "field-changed" : "write-not-applied";
                            r["stage"] = "value+" + stage2; r["ms"] = clock.ElapsedMilliseconds; return r;
                        }
                        ackClock.Restart();
                        confirmed = ReviewNorm(ReviewValue(a.el)) == want;
                        while (!confirmed && ackClock.ElapsedMilliseconds < ackMs) {
                            System.Threading.Thread.Sleep(25);
                            confirmed = RidOf(a.el) == a.rid && ReviewNorm(ReviewValue(a.el)) == want;
                        }
                        stage = confirmed ? stage2 : "value+sendinput";
                    }
                }
                if (confirmed && lastEdit != null && lastEdit.rid == a.rid) { lastEdit.draft = text; lastEdit.value = expected; lastEdit.at = DateTime.UtcNow; }
                int caretAfter = ShiftCaret(caretBefore, pos, spanLen, text.Length);
                if (confirmed && caretText != null && caretAfter >= 0 && DesktopOk() && RidOf(Focused()) == a.rid &&
                    RestoreCaret(caretText, expected, caretAfter)) r["caret"] = "restored";
                r["ok"] = confirmed;
                r["reason"] = confirmed ? "replaced" : ReviewNorm(ReviewValue(a.el)) == ReviewNorm(current) ? "write-not-applied" : "write-unconfirmed";
                r["stage"] = confirmed ? "ok:" + stage : "ack-timeout:" + stage;
                // [AI-SHIMMER] Da thay bang ban AI: mot nhip sang ~400 ms tren dung doan vua doi.
                if (confirmed) {
                    var box = UiaCall(() => { try { return a.el.Current.BoundingRectangle; } catch { return System.Windows.Rect.Empty; } },
                        100, System.Windows.Rect.Empty, "shimmerflashbox");
                    ShimmerFlash(a.top, a.focus, a.rid, box, expected, pos, text);
                }
            } catch (Exception e) {
                r["ok"] = false; r["reason"] = "write-unconfirmed"; r["stage"] = "exception:" + e.GetType().Name;
            }
            r["ms"] = clock.ElapsedMilliseconds;
            return r;
        }
        static bool FindEditedSpan(string current, string draft, string origVal, out int start, out int length)
        {
            if (FindDraftSpan(current, draft, out start, out length)) return true;
            start = -1; length = 0;
            if (string.IsNullOrEmpty(current) || string.IsNullOrEmpty(draft) || draft.Length < 3 || current.Length > 20000) return false;
            if (origVal != null && origVal == draft && current.Length <= Math.Max(draft.Length * 2, draft.Length + 36))
            {
                start = 0; length = current.Length; return true;
            }
            int maxDist = Math.Max(4, (draft.Length * 2) / 5);
            int minLen = Math.Max(2, draft.Length - maxDist);
            int maxLen = draft.Length + maxDist;
            var starts = new List<int>();
            var ends = new List<int>();
            for (int i = 0; i < current.Length; i++)
            {
                if (i == 0 || char.IsWhiteSpace(current[i - 1])) starts.Add(i);
                if (i == current.Length - 1 || char.IsWhiteSpace(current[i + 1])) ends.Add(i + 1);
            }
            int bestDist = maxDist + 1, bestS = -1, bestL = 0;
            for (int si = 0; si < starts.Count; si++)
            {
                int st = starts[si];
                for (int ei = 0; ei < ends.Count; ei++)
                {
                    int en = ends[ei];
                    int len = en - st;
                    if (len < minLen) continue;
                    if (len > maxLen) break;
                    int dist = SpanEditDist(current.Substring(st, len), draft, bestDist - 1);
                    if (dist < bestDist) { bestDist = dist; bestS = st; bestL = len; }
                }
            }
            if (bestS >= 0 && bestDist <= maxDist) { start = bestS; length = bestL; return true; }
            return false;
        }
        static string SegTrim(string s)
        {
            return s == null ? "" : s.Trim(' ', '\t', '\r', '\n', '\u00a0', '\u2028', '\u2029', '\u200b', '\ufeff');
        }
        // Delivered-segment replace: find the segment handed to Gemini/Muse exactly once in the live
        // field and replace only the words that changed, so text typed meanwhile stays untouched.
        // Content-free reasons: segment-missing | segment-edited | segment-ambiguous | no-change.
        static bool SegmentPlan(string current, string segment, string replacement, out int coreStart, out int oldLen,
            out string newCore, out string expected, out string reason)
        {
            coreStart = -1; oldLen = 0; newCore = null; expected = null; reason = "segment-missing";
            string seg = SegTrim(segment), rep = SegTrim(replacement);
            if (string.IsNullOrEmpty(current) || seg.Length == 0) return false;
            string nc = current.Replace('\u00a0', ' '), ns = seg.Replace('\u00a0', ' '), nr = rep.Replace('\u00a0', ' ');
            int at = nc.IndexOf(ns, StringComparison.Ordinal);
            if (at < 0) {
                int fs, fl;
                if (FindDraftSpan(nc, ns, out fs, out fl, true)) reason = "segment-edited";
                return false;
            }
            if (nc.IndexOf(ns, at + 1, StringComparison.Ordinal) >= 0) { reason = "segment-ambiguous"; return false; }
            if (nr.Length == 0 || ns == nr) { reason = "no-change"; return false; }
            int max = Math.Min(ns.Length, nr.Length), p = 0, s = 0;
            while (p < max && ns[p] == nr[p]) p++;
            while (s < max - p && ns[ns.Length - 1 - s] == nr[nr.Length - 1 - s]) s++;
            // Widen the changed core to whole words.
            while (p > 0 && !char.IsWhiteSpace(ns[p - 1])) p--;
            while (s > 0 && !char.IsWhiteSpace(ns[ns.Length - s])) s--;
            int oldCore = ns.Length - p - s, newCoreLen = nr.Length - p - s;
            if (oldCore <= 0 || newCoreLen <= 0) { p = 0; oldCore = ns.Length; newCoreLen = nr.Length; }
            coreStart = at + p; oldLen = oldCore; newCore = rep.Substring(p, newCoreLen);
            expected = current.Substring(0, coreStart) + newCore + current.Substring(coreStart + oldLen);
            reason = "planned";
            return true;
        }
        static bool WaitTypingIdle(int needMs, int maxWaitMs)
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            while (true) {
                if (TypingIdle() >= needMs) return true;
                if (clock.ElapsedMilliseconds >= maxWaitMs) return false;
                System.Threading.Thread.Sleep(25);
            }
        }
        // Caret as a character offset into DocumentRange text; -1 when unknown or not collapsed.
        static int CaretOffset(TextPattern t)
        {
            return UiaCall(() => CaretOffsetCore(t), UiaCmdMs, -1, "caret");
        }
        // Chay trong UiaCall "caret" (da co tran), nen goi GetSelection truc tiep.
        static int CaretOffsetCore(TextPattern t)
        {
            try {
                var sel = t.GetSelection();
                if (sel == null || sel.Length != 1 || sel[0] == null) return -1;
                var c = sel[0];
                if (c.CompareEndpoints(TextPatternRangeEndpoint.Start, c, TextPatternRangeEndpoint.End) != 0) return -1;
                var doc = t.DocumentRange;
                string all = doc.GetText(200001);
                if (all == null || all.Length > 200000) return -1;
                // Chromium puts an end-of-field caret on its virtual trailing line break.
                if (c.CompareEndpoints(TextPatternRangeEndpoint.Start, doc, TextPatternRangeEndpoint.End) >= 0) return all.Length;
                if (c.CompareEndpoints(TextPatternRangeEndpoint.Start, doc, TextPatternRangeEndpoint.Start) < 0) return -1;
                var left = doc.Clone();
                left.MoveEndpointByRange(TextPatternRangeEndpoint.End, c, TextPatternRangeEndpoint.Start);
                string raw = left.GetText(200001);
                return raw != null && all.StartsWith(raw, StringComparison.Ordinal) ? raw.Length : -1;
            } catch { return -1; }
        }
        // Put a collapsed caret at offset of expected; only when the field holds exactly that text. Never throws.
        static bool RestoreCaret(TextPattern t, string expected, int offset)
        {
            try {
                if (offset < 0 || expected == null) return false;
                var doc = t.DocumentRange;
                string live = doc.GetText(200001);
                if (live == null || ReviewNorm(live) != ReviewNorm(expected)) return false;
                if (offset >= live.Length || offset >= expected.Length) {
                    var end = doc.Clone();
                    end.MoveEndpointByRange(TextPatternRangeEndpoint.Start, end, TextPatternRangeEndpoint.End);
                    end.Select();
                    return true;
                }
                string left = live.Substring(0, offset);
                int chars = new System.Globalization.StringInfo(left).LengthInTextElements;
                foreach (int d in new[] { 0, -1, 1 }) {
                    if (chars + d < 0) continue;
                    var c = doc.Clone();
                    if (chars + d > 0) c.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, chars + d);
                    c.MoveEndpointByRange(TextPatternRangeEndpoint.End, c, TextPatternRangeEndpoint.Start);
                    var pre = doc.Clone();
                    pre.MoveEndpointByRange(TextPatternRangeEndpoint.End, c, TextPatternRangeEndpoint.Start);
                    if (pre.GetText(offset + 1) == left) { c.Select(); return true; }
                }
            } catch { }
            return false;
        }
        static int ShiftCaret(int off, int coreStart, int oldLen, int newLen)
        {
            if (off < 0) return -1;
            if (off <= coreStart) return off;
            if (off >= coreStart + oldLen) return off + newLen - oldLen;
            return coreStart + newLen;
        }
        [ComImport]
        [Guid("71c6e74c-0f28-11d8-a82a-00065b84435c")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IInputProfileManager
        {
            [PreserveSig] int ActivateProfile(uint type, ushort language, ref Guid clsid, ref Guid profile, IntPtr layout, uint flags);
            [PreserveSig] int DeactivateProfile(uint type, ushort language, ref Guid clsid, ref Guid profile, IntPtr layout, uint flags);
            [PreserveSig] int GetProfile(uint type, ushort language, ref Guid clsid, ref Guid profile, IntPtr layout, out InputProfile result);
            void EnumProfiles();
            void ReleaseInputProcessor();
            void RegisterProfile();
            void UnregisterProfile();
            [PreserveSig] int GetActiveProfile(ref Guid category, out InputProfile profile);
        }
        [StructLayout(LayoutKind.Sequential)]
        struct InputProfile
        {
            public uint Type;
            public ushort Language;
            public Guid ClassId, Profile, Category;
            public IntPtr Substitute;
            public uint Caps;
            public IntPtr Layout;
            public uint Flags;
        }
        static readonly Guid ProfileManager = new Guid("33c53a50-f456-4884-b049-85fd643ecfed");
        static readonly Guid TelexService = new Guid("c2cb2cf0-af47-413e-9780-8bc3a3c16068");
        static readonly Guid TelexProfile = new Guid("5fb02ec5-0a77-4684-b4fa-def8a2195628");
        static readonly Guid KeyboardCategory = new Guid("34745c63-b2f0-4784-8b67-5e12c8701a31");
        [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadKeyboardLayout(string id, uint flags);

        static ushort ForegroundLanguage()
        {
            IntPtr fg = GetForegroundWindow();
            uint pid;
            uint thread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out pid);
            return thread == 0 ? (ushort)0 : (ushort)(GetKeyboardLayout(thread).ToInt64() & 0xffff);
        }
        static Dictionary<string, object> TypingProfileRaw(string cmd)
        {
            var result = new Dictionary<string, object> { { "ok", false }, { "lang", (int)ForegroundLanguage() } };
            if (!DesktopOk()) return result;
            if (cmd == "typingprofile") { result["ok"] = true; return result; }
            var manager = (IInputProfileManager)Activator.CreateInstance(Type.GetTypeFromCLSID(ProfileManager, true));
            try
            {
                const uint ForSession = 0x20000000, SwitchLanguage = 0x00000004;
                bool vietnamese = cmd == "typingvi";
                ushort language = vietnamese ? (ushort)0x042a : (ushort)0x0409;
                var service = vietnamese ? TelexService : Guid.Empty;
                var profile = vietnamese ? TelexProfile : Guid.Empty;
                var layout = vietnamese ? IntPtr.Zero : LoadKeyboardLayout("00000409", 0);
                if (!vietnamese && layout == IntPtr.Zero) return result;
                int hr = manager.ActivateProfile(vietnamese ? 1u : 2u, language, ref service, ref profile, layout, ForSession | SwitchLanguage);
                var category = KeyboardCategory;
                InputProfile active;
                int activeResult = manager.GetActiveProfile(ref category, out active);
                result["lang"] = (int)ForegroundLanguage();
                result["activeLang"] = activeResult == 0 ? (int)active.Language : 0;
                result["status"] = hr;
                result["ok"] = hr == 0;
                return result;
            }
            finally { Marshal.ReleaseComObject(manager); }
        }


        // The hook has no text buffer. It consumes one plain Tab only while the popup for
        // the same foreground editor is armed. All other keys continue through Windows.
        // This editor works with committed Unicode, so Windows does not create an IME preedit span.
        // [IME-CHORD] Modifier-only toggle like UniKey (default Ctrl+Shift): fires once when every
        // modifier of the chord was held together and released with no other key or click in between.
        // It only observes keys; the keys still reach the application.
        public sealed class ImeChord
        {
            static readonly int[] Codes = { 160, 161, 162, 163, 164, 165, 91, 92 };
            readonly object gate = new object();
            int need, held;
            bool seen, broken, on;
            static int Group(int vk)
            {
                if (vk == 160 || vk == 161 || vk == 0x10) return 1;
                if (vk == 162 || vk == 163 || vk == 0x11) return 2;
                if (vk == 164 || vk == 165 || vk == 0x12) return 4;
                if (vk == 91 || vk == 92) return 8;
                return 0;
            }
            public bool Enabled { get { lock (gate) return on; } }
            public bool Configure(string key)
            {
                lock (gate)
                {
                    held = 0; seen = false; broken = false;
                    if (string.IsNullOrEmpty(key)) { need = 0; on = false; return true; }
                    int mask = 0, groups = 0;
                    foreach (var part in key.Split('+'))
                    {
                        int code;
                        if (!int.TryParse(part, out code) || Array.IndexOf(Codes, code) < 0) return false;
                        int g = Group(code);
                        if ((mask & g) != 0) return false;
                        mask |= g;
                        groups++;
                    }
                    if (groups < 2 || groups > 3) return false;
                    need = mask; on = true;
                    return true;
                }
            }
            public void Cancel() { lock (gate) { if (held != 0) broken = true; } }
            public bool Feed(int vk, bool down, bool up, bool injected)
            {
                lock (gate)
                {
                    if (!on || injected || (!down && !up)) return false;
                    int g = Group(vk);
                    if (down)
                    {
                        if (g == 0) { if (held != 0) broken = true; return false; }
                        if ((need & g) == 0) broken = true;
                        held |= g;
                        if ((held & need) == need) seen = true;
                        return false;
                    }
                    if (g == 0) return false;
                    held &= ~g;
                    if (held != 0) return false;
                    bool fire = seen && !broken;
                    seen = false; broken = false;
                    return fire;
                }
            }
        }
        public sealed class LocalTelex
        {
            const string Tones = "sfrxj";
            static readonly string[] Vowels = {
                "aáàảãạ", "ăắằẳẵặ", "âấầẩẫậ", "eéèẻẽẹ", "êếềểễệ", "iíìỉĩị",
                "oóòỏõọ", "ôốồổỗộ", "ơớờởỡợ", "uúùủũụ", "ưứừửữự", "yýỳỷỹỵ"
            };
            internal static readonly HashSet<string> Initials = new HashSet<string>(
                " b c ch d đ g gh gi h k kh l m n ng ngh nh p ph q qu r s t th tr v x".Split(' '));
            internal static readonly HashSet<string> Finals = new HashSet<string>(" c ch m n ng nh p t".Split(' '));
            internal static readonly HashSet<string> Nuclei = new HashSet<string>((
                "a ă â e ê i o ô ơ u ư y ai ao au ay âu ây eo êu ia iê iu oa oă oe oi ôi ơi ua uâ uê ui " +
                "uô uơ uy ưa ưi ươ ưu yê iêu oai oao oay oeo uai uây uôi ươi ươu uya uyê uyu yêu").Split(' '));
            string word = "", raw = "";
            bool literal;
            public string Word { get { return word; } }
            public void Reset() { word = raw = ""; literal = false; }
            public void Backspace()
            {
                if (word.Length > 0) word = word.Substring(0, word.Length - 1);
                raw = word;
                if (word.Length == 0) literal = false;
            }
            public void Load(LocalTelex other)
            {
                if (other == null) { Reset(); return; }
                word = other.word; raw = other.raw; literal = other.literal;
            }
            // [P2-RETRO] Telex sua dau khi quay lai tu cu: left = tu ngay ben trai con tro, key = phim vua bam.
            // true -> result = tu moi (thay left), state = bo dem sau khi go. false + state != null -> phim khong
            // doi gi (left + key), chi nap bo dem. Chi nhan am tiet tieng Viet hop le hoac hoan tac chuan Telex
            // (số + s -> sôs); left khong go qua bo go (replay khac left) thi chi khi left toan ASCII (tieeng + s).
            public static bool Retro(string left, char key, out string result, out LocalTelex state)
            {
                result = null; state = null;
                if (string.IsNullOrEmpty(left) || left.Length > 8 || "sfrxjwaeod".IndexOf(char.ToLowerInvariant(key)) < 0) return false;
                bool ascii = true;
                foreach (char c in left)
                {
                    if (!char.IsLetter(c) || (c >= '\u0300' && c <= '\u036f')) return false;
                    if (c > 127) ascii = false;
                }
                // Chi chu thuong, chu hoa het, hoac viet hoa chu dau (khong camelCase nhu iOS, macOS).
                string tail = left.Substring(1);
                if (tail != tail.ToLowerInvariant() && left != left.ToUpperInvariant()) return false;
                var t = new LocalTelex();
                foreach (char c in left) t.Push(c);
                string replay = t.word;
                string cand = t.Push(key);
                if (cand == left + key) { state = t; return false; }
                if (replay != left)
                {
                    if (!ascii) return false;
                    // Chu tho go khi chua bat bo go chi doi do nhan doi/w (tieeng), khong doi do phim dau
                    // sau nguyen am: test -> tét nghia la tu tieng Anh, khong phai Telex.
                    int vowel = left.ToLowerInvariant().IndexOfAny("aeiouy".ToCharArray());
                    if (vowel >= 0 && left.ToLowerInvariant().IndexOfAny("sfrxj".ToCharArray(), vowel) >= 0) return false;
                }
                bool undo = replay == left && !ascii && t.literal;
                if (ToneIndex(cand) < 0 && !undo) return false;
                result = cand; state = t;
                return true;
            }
            static char ToneBase(char c)
            {
                foreach (string group in Vowels)
                    if (group.IndexOf(char.ToLowerInvariant(c)) >= 0) return group[0];
                return char.ToLowerInvariant(c);
            }
            static int ExistingTone(char c)
            {
                foreach (string group in Vowels)
                {
                    int i = group.IndexOf(char.ToLowerInvariant(c));
                    if (i >= 0) return i;
                }
                return 0;
            }
            static char WithCase(char value, char example)
            {
                return char.IsUpper(example) ? char.ToUpperInvariant(value) : value;
            }
            static char Tone(char c, int tone)
            {
                char plain = ToneBase(c);
                foreach (string group in Vowels)
                    if (plain == group[0]) return WithCase(group[tone], c);
                return c;
            }
            static int ToneIndex(string text)
            {
                string plain = new String(Array.ConvertAll(text.ToCharArray(), ToneBase));
                const string vowels = "aăâeêioôơuưy";
                int first = 0;
                while (first < plain.Length && vowels.IndexOf(plain[first]) < 0) first++;
                if (first == plain.Length) return -1;
                int end = first;
                while (end < plain.Length && vowels.IndexOf(plain[end]) >= 0) end++;
                if (end - first > 1 && (plain.StartsWith("qu") || plain.StartsWith("gi"))) first++;
                if (!Initials.Contains(plain.Substring(0, first)) ||
                    !Finals.Contains(plain.Substring(end)) || !Nuclei.Contains(plain.Substring(first, end - first))) return -1;
                for (int i = end - 1; i >= first; i--)
                    if ("êôơâă".IndexOf(plain[i]) >= 0) return i;
                if (end - first == 3 || (end - first == 2 && end < plain.Length)) return first + 1;
                return first;
            }
            static string RepositionTone(char[] chars)
            {
                int tone = 0, old = -1;
                for (int i = 0; i < chars.Length; i++)
                    if (ExistingTone(chars[i]) != 0) { old = i; tone = ExistingTone(chars[i]); break; }
                int target = old < 0 ? -1 : ToneIndex(new String(chars));
                if (target >= 0 && target != old)
                {
                    chars[old] = Tone(chars[old], 0);
                    chars[target] = Tone(chars[target], tone);
                }
                return new String(chars);
            }
            static int ShapeIndex(string previous, char key)
            {
                int end = previous.Length - 1;
                const string vowels = "aăâeêioôơuưy";
                while (end >= 0 && vowels.IndexOf(ToneBase(previous[end])) < 0) end--;
                if (end < 0 || !Finals.Contains(previous.Substring(end + 1).ToLowerInvariant())) return -1;
                int first = end;
                while (first > 0 && vowels.IndexOf(ToneBase(previous[first - 1])) >= 0) first--;
                bool qu = first == 1 && end > first && char.ToLowerInvariant(previous[0]) == 'q' &&
                    ToneBase(previous[first]) == 'u';
                if (qu) first++;
                if (key == 'w' && !qu && end > first && ToneBase(previous[first]) == 'u' &&
                    ToneBase(previous[first + 1]) == 'a') return first;
                string candidates = key == 'a' ? "aâ" : key == 'e' ? "eê" : key == 'o' ? "oô" : "aăouôơư";
                for (int i = end; i >= first; i--)
                    if (candidates.IndexOf(ToneBase(previous[i])) >= 0) return i;
                return -1;
            }
            public string Push(char typed)
            {
                if (word.Length >= 32) literal = true;
                string previous = word;
                if (raw.Length < 40) raw += typed;
                if (literal)
                {
                    if (word.Length < 40) word += typed;
                    return previous + typed;
                }
                char key = char.ToLowerInvariant(typed);
                int desired = Tones.IndexOf(key) + 1;
                int index = (desired > 0 || key == 'z') ? ToneIndex(previous) : -1;
                if (index >= 0 && (key != 'z' || ExistingTone(previous[index]) != 0))
                {
                    var chars = previous.ToCharArray();
                    bool undo = desired != 0 && ExistingTone(chars[index]) == desired;
                    for (int i = 0; i < chars.Length; i++) chars[i] = Tone(chars[i], 0);
                    chars[index] = Tone(chars[index], undo ? 0 : desired);
                    word = new String(chars) + (undo ? typed.ToString() : "");
                    literal = undo;
                    return word;
                }
                if (previous.Length > 0)
                {
                    int last = key == 'd' && previous.Length == 1 ? 0 :
                        ("aeow".IndexOf(key) >= 0 ? ShapeIndex(previous, key) : -1);
                    char source = last >= 0 ? ToneBase(previous[last]) : '\0', shape = '\0', undoShape = '\0';
                    if (key == 'a') { if (source == 'a') shape = 'â'; else if (source == 'â') undoShape = 'a'; }
                    if (key == 'e') { if (source == 'e') shape = 'ê'; else if (source == 'ê') undoShape = 'e'; }
                    if (key == 'o') { if (source == 'o') shape = 'ô'; else if (source == 'ô') undoShape = 'o'; }
                    if (key == 'd' && last == 0) { if (source == 'd') shape = 'đ'; else if (source == 'đ') undoShape = 'd'; }
                    if (key == 'w')
                    {
                        if (source == 'a') shape = 'ă'; else if (source == 'o' || source == 'ô') shape = 'ơ'; else if (source == 'u') shape = 'ư';
                        else if (source == 'ă') undoShape = 'a'; else if (source == 'ơ') undoShape = 'o'; else if (source == 'ư') undoShape = 'u';
                    }
                    if (shape != '\0' || undoShape != '\0')
                    {
                        var chars = previous.ToCharArray();
                        if (key == 'w' && shape == 'ơ' && last > 0 && ToneBase(chars[last - 1]) == 'u' &&
                            !(last == 2 && char.ToLowerInvariant(chars[0]) == 'q'))
                            chars[last - 1] = Tone(WithCase('ư', chars[last - 1]), ExistingTone(chars[last - 1]));
                        chars[last] = Tone(WithCase(shape != '\0' ? shape : undoShape, chars[last]), ExistingTone(chars[last]));
                        word = RepositionTone(chars) + (undoShape == '\0' ? "" : typed.ToString());
                        literal = undoShape != '\0';
                        return word;
                    }
                }
                word = RepositionTone((previous + typed).ToCharArray());
                // Recover literal English input once a second vowel run makes a transformed word impossible.
                if (word != raw)
                {
                    int state = 0;
                    int start = word.StartsWith("qu", StringComparison.OrdinalIgnoreCase) ? 2 : 0;
                    for (int i = start; i < word.Length; i++)
                    {
                        bool vowel = "aăâeêioôơuưy".IndexOf(ToneBase(word[i])) >= 0;
                        if (vowel && state == 2) { word = raw; literal = true; break; }
                        if (vowel) state = 1;
                        else if (state == 1) state = 2;
                    }
                }
                return word;
            }
        }


        // [P2-RETRO] Co "mo doc tu cu" cua bo go (ham thuan, test duoc trong telex-retro.test.ps1).
        // Mo: click/doi focus (da xong truoc phim), phim dieu huong 0x21-0x28 / Delete (ke ca kem Ctrl),
        // Backspace lam bo dem rong. Phim modifier khong doi co; phim khac dong co. Phim chu luon dong co;
        // chi doc khi co mo, tinh nang bat, bo dem rong, khong phai JetBrains, la phim dau/bien am va da qua
        // SettleMs ke tu luc mo (app co the chua kip doi con tro sau phim dieu huong/Backspace).
        public sealed class RetroGate
        {
            public const int SettleMs = 40;
            public bool Armed;
            public int ArmedAt;
            public static bool NavKey(uint vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2E; }
            public static bool ModifierKey(uint vk) { return vk == 0x10 || vk == 0x11 || vk == 0x12 || (vk >= 0xA0 && vk <= 0xA5) || vk == 0x5B || vk == 0x5C; }
            public static bool ToneKey(char c) { return "sfrxjwaeod".IndexOf(char.ToLowerInvariant(c)) >= 0; }
            void Arm(bool on, int now, bool settled)
            {
                Armed = on;
                if (on) ArmedAt = settled ? unchecked(now - 1000) : now;
            }
            public void OnReset(int now) { Arm(true, now, true); }
            public void OnBlockedKey(uint vk, int now) { if (!ModifierKey(vk)) Arm(NavKey(vk), now, false); }
            public void OnBackspace(bool bufferEmpty, int now) { Arm(bufferEmpty, now, false); }
            public void OnOtherKey(uint vk, int now) { Arm(NavKey(vk), now, false); }
            public bool Take(char typed, bool enabled, bool bufferEmpty, bool java, int now)
            {
                bool go = Armed && enabled && bufferEmpty && !java && ToneKey(typed) && unchecked(now - ArmedAt) >= SettleMs;
                Armed = false;
                return go;
            }
        }
        // >>> TYPING_DICT_CORE
        public sealed class TypingDictSnap
        {
            public readonly int Version; public readonly bool On; public bool Learn {get;private set;}
            public readonly Dictionary<string,int> Auto, Suggest;
            public readonly string[] AutoTo, SuggestTo, Words, WordsLower;
            public readonly int[] WordsOrder;
            public static readonly TypingDictSnap Empty = new TypingDictSnap(0,false,new List<string[]>(),new List<string[]>(),new List<string>());
            TypingDictSnap(int v,bool on,List<string[]> a,List<string[]> s,List<string> w)
            {
                Version=v;On=on;Auto=new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase);Suggest=new Dictionary<string,int>(StringComparer.OrdinalIgnoreCase);
                AutoTo=new string[a.Count];SuggestTo=new string[s.Count];Words=w.ToArray();
                for(int i=0;i<a.Count;i++){Auto[a[i][0]]=i;AutoTo[i]=a[i][1];}
                for(int i=0;i<s.Count;i++){Suggest[s[i][0]]=i;SuggestTo[i]=s[i][1];}
                WordsLower=new string[Words.Length];WordsOrder=new int[Words.Length];
                for(int i=0;i<Words.Length;i++){WordsLower[i]=Words[i].ToLowerInvariant();WordsOrder[i]=i;}
                Array.Sort(WordsLower,WordsOrder,StringComparer.Ordinal);
            }
            static bool Safe(string s,bool phrase)
            {
                if(string.IsNullOrEmpty(s)||s.Length>24)return false;
                int spaces=0;foreach(char c in s){if(c==' '&&phrase){spaces++;continue;}if(!char.IsLetter(c))return false;}
                return spaces<=1;
            }
            public static TypingDictSnap Parse(string text)
            {
                if(string.IsNullOrEmpty(text)||text.Length>100000)return Empty;
                var lines=text.Replace("\r","").Split('\n');var h=lines[0].Split('\t');int v;
                if(h.Length!=3||h[0]!="v"||!int.TryParse(h[1],out v)||v<0||(h[2]!="0"&&h[2]!="1"))return Empty;
                var a=new List<string[]>();var s=new List<string[]>();var w=new List<string>();
                var ak=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var sk=new HashSet<string>(StringComparer.OrdinalIgnoreCase);var wk=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if(h[2]=="1")foreach(string line in lines){var p=line.Split('\t');
                    if(p.Length==3&&Safe(p[1],false)&&Safe(p[2],true)){
                        if(p[0]=="a"&&a.Count<500&&ak.Add(p[1]))a.Add(new[]{p[1],p[2]});
                        if(p[0]=="s"&&s.Count<500&&sk.Add(p[1]))s.Add(new[]{p[1],p[2]});
                    }
                    if(p.Length==2&&p[0]=="w"&&Safe(p[1],false)&&w.Count<600&&wk.Add(p[1]))w.Add(p[1]);
                }
                return new TypingDictSnap(v,h[2]=="1",a,s,w){Learn=h[2]=="1"&&lines.Length>1&&lines[1]=="learn"};
            }
        }
        public static class TypingDictText
        {
            static readonly string[] Vowels={"aáàảãạ","ăắằẳẵặ","âấầẩẫậ","eéèẻẽẹ","êếềểễệ","iíìỉĩị","oóòỏõọ","ôốồổỗộ","ơớờởỡợ","uúùủũụ","ưứừửữự","yýỳỷỹỵ"};
            public static bool IsInvalidVietnameseSyllable(string word)
            {
                if(string.IsNullOrEmpty(word))return false;
                string w=word.Normalize(System.Text.NormalizationForm.FormC).ToLowerInvariant();
                const string alphabet="abcdefghijklmnopqrstuvwxyzđăâêôơưáàảãạắằẳẵặấầẩẫậéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ";
                foreach(char c in w)if(alphabet.IndexOf(c)<0)return false;
                if(w.IndexOfAny(new[]{'f','j','w','z'})>=0)return true;
                var b=new System.Text.StringBuilder();int tones=0,tone=0;
                foreach(char c in w){bool found=false;foreach(string row in Vowels){int t=row.IndexOf(c);if(t<0)continue;if(t>0){tones++;tone=t;}b.Append(row[0]);found=true;break;}if(!found)b.Append(c);}
                if(tones>1)return true;string plain=b.ToString(),initial="";
                foreach(string i in LocalTelex.Initials)if(i.Length>initial.Length&&plain.StartsWith(i,StringComparison.Ordinal)){
                    string rem=plain.Substring(i.Length);if(rem.IndexOfAny("aăâeêioôơuưy".ToCharArray())>=0)initial=i;
                }
                string rest=plain.Substring(initial.Length);
                foreach(string final in LocalTelex.Finals){if(!rest.EndsWith(final,StringComparison.Ordinal))continue;
                    string nucleus=rest.Substring(0,rest.Length-final.Length);if(!LocalTelex.Nuclei.Contains(nucleus))continue;
                    if((final=="c"||final=="ch"||final=="p"||final=="t")&&tone!=0&&tone!=1&&tone!=5)return true;
                    if((initial=="k"||initial=="gh"||initial=="ngh")&&"ieêy".IndexOf(nucleus[0])<0)return true;
                    if((initial=="c"||initial=="g"||initial=="ng")&&"ieê".IndexOf(nucleus[0])>=0&&!(initial=="g"&&nucleus[0]=='i'))return true;
                    if((final=="ch"||final=="nh")&&nucleus!="a"&&nucleus!="ê"&&nucleus!="i"&&nucleus!="y"&&nucleus!="uy"&&nucleus!="oa")return true;
                    return false;
                }
                return true;
            }
            public static bool IsRawRescue(string raw,string word,bool hasTarget,bool ide)
            {
                if(ide||hasTarget||string.IsNullOrEmpty(raw)||raw.Length<3||raw.Length>24||word==raw)return false;
                foreach(char c in raw)if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')))return false;
                return IsInvalidVietnameseSyllable(word);
            }
            public static string MatchCase(string typed,string to)
            {
                if(typed.Length>=2&&typed==typed.ToUpperInvariant())return to.ToUpperInvariant();
                return typed.Length>0&&char.IsUpper(typed[0])?char.ToUpperInvariant(to[0])+to.Substring(1):to;
            }
            public static char BoundaryChar(int vk,bool shift)
            {
                if(vk==32)return ' ';if(vk==190&&!shift)return '.';if(vk==188&&!shift)return ',';
                if(vk==186)return shift?':':';';if(vk==49&&shift)return '!';if(vk==191&&shift)return '?';if(vk==48&&shift)return ')';return '\0';
            }
            public static int FindPrefixTarget(TypingDictSnap s,string word)
            {
                if(word.Length<3)return -1;string prefix=word.ToLowerInvariant();
                int n=Array.BinarySearch(s.WordsLower,prefix,StringComparer.Ordinal);if(n<0)n=~n;
                if(n>=s.WordsLower.Length||!s.WordsLower[n].StartsWith(prefix,StringComparison.Ordinal)||s.WordsLower[n].Length<word.Length+(word.Length>=4?1:2))return -1;
                if(word.Length==3 && !IsInvalidVietnameseSyllable(word) && s.WordsLower[n].Length<7)return -1;
                if(n+1<s.WordsLower.Length&&s.WordsLower[n+1].StartsWith(prefix,StringComparison.Ordinal))return -1;
                return s.WordsOrder[n];
            }
        }
        public enum DictKind { Pass, Swallow, Replace }
        public sealed class DictAction
        {
            public DictKind Kind;public string Before,After,Event;public bool ReplayEnter,ResetTelex;
        }
        public struct DictCtx
        {
            public bool InScope,Busy,Password,Ide,CtrlAlt,Shift;public string Word;public int Now;
        }
        public sealed class TypingDictEngine
        {
            sealed class Pending{public string Table,Target,Word;public int Index,Version,Until,ReadyAt,Token;public bool Visible,Requested;}
            sealed class Fix{public string From,To,Table;public char Boundary;public int Index,Version,Until;}
            Pending pending;Fix lastFix;string raw="";bool known=true,rawBypass;int version=-1;
            int resetSequence,seenReset,nextToken;
            // Only a short, contiguous edit inside one word. No surrounding text or key history.
            string editFrom;
            int editUntil;
            const int SuggestDelay=180;
            static bool Learnable(string word) {
                if(string.IsNullOrEmpty(word)||word.Length<3||word.Length>12)return false;
                foreach(char ch in word)if(!char.IsLetter(ch))return false;
                return true;
            }
            static bool NearEdit(string a,string b) {
                if(a==b||Math.Abs(a.Length-b.Length)>1||a[0]!=b[0])return false;
                int i=0;
                while(i<a.Length&&i<b.Length&&a[i]==b[i])i++;
                if(a.Length!=b.Length)
                    return a.Length>b.Length?a.Substring(i+1)==b.Substring(i):a.Substring(i)==b.Substring(i+1);
                return a.Substring(i+1)==b.Substring(i+1) ||
                    (i+1<a.Length&&a[i]==b[i+1]&&a[i+1]==b[i]&&a.Substring(i+2)==b.Substring(i+2));
            }
            DictAction FinishEdit(string from,string word,TypingDictSnap s) {
                if(from==null||!Learnable(word))return Pass();
                string to=word.ToLowerInvariant();
                if(!NearEdit(from,to)||TypingDictText.IsInvalidVietnameseSyllable(to))return Pass();
                return new DictAction{Kind=DictKind.Pass,Event="{\"event\":\"typing-dict-edit\",\"v\":"+s.Version+
                    ",\"from\":\""+from+"\",\"to\":\""+to+"\"}"};
            }
            sealed class ShownStamp{public string Token;public int Now;}
            ShownStamp shown;
            // The stdin thread only publishes an immutable acknowledgement; hook/timer owns pending.
            public void AcknowledgeShown(string token,int now){System.Threading.Interlocked.Exchange(ref shown,new ShownStamp{Token=token,Now=now});}
            public long applied,enterFixes,enterPartial,undos,accepts,rawRescues,ideRawSkips,dismissed,skippedBusy,skippedPw;
            public bool RawBypass{get{return rawBypass;}}
            public bool HasPending{get{return pending!=null;}}
            public bool HasLastFix{get{return lastFix!=null;}}
            static bool Expired(int now,int until){return unchecked(now-until)>0;}
            void CheckReset(){int n=System.Threading.Volatile.Read(ref resetSequence);if(n!=seenReset){Reset();seenReset=n;}}
            void Reset(){editFrom=null;pending=null;lastFix=null;raw="";known=false;rawBypass=false;}
            // Focus events can arrive on a different thread; invalidate without touching hook-owned state.
            public void OnPointer(){System.Threading.Interlocked.Increment(ref resetSequence);}
            public void OnFocus(){System.Threading.Interlocked.Increment(ref resetSequence);}
            public void OnReset(){Reset();}
            public void OnLetterRaw(char ch){CheckReset();if(raw.Length<24)raw+=ch;else known=false;}
            static string Ev(string name,int v,string t,int i,string k)
            {
                return "{\"event\":\"typing-dict-"+name+"\",\"v\":"+v+",\"t\":\""+t+"\",\"i\":"+i+(k==null?"":",\"k\":\""+k+"\"")+"}";
            }
            static DictAction Pass(){return new DictAction{Kind=DictKind.Pass};}
            static DictAction Replace(string from,string to,string ev,bool enter){return new DictAction{Kind=DictKind.Replace,Before=from,After=to,Event=ev,ResetTelex=true,ReplayEnter=enter};}
            void Expire(DictCtx c,TypingDictSnap s)
            {
                CheckReset();if(version!=s.Version){pending=null;editFrom=null;version=s.Version;}
                if(!s.Learn||!c.InScope||c.Ide||c.Busy||c.Password||c.CtrlAlt||Expired(c.Now,editUntil))editFrom=null;
                var ack=System.Threading.Interlocked.Exchange(ref shown,null);
                if(ack!=null&&pending!=null&&pending.Requested&&ack.Token==pending.Token.ToString(System.Globalization.CultureInfo.InvariantCulture)){
                    pending.Visible=true;pending.Until=unchecked(ack.Now+4000);
                }
                if(pending!=null&&((pending.Visible||pending.Table=="r")&&Expired(c.Now,pending.Until)||
                    pending.Requested&&!pending.Visible&&unchecked(c.Now-pending.ReadyAt)>4000))pending=null;
                if(lastFix!=null&&Expired(c.Now,lastFix.Until))lastFix=null;
            }
            public DictAction OnKey(int vk,DictCtx c,TypingDictSnap s)
            {
                CheckReset();
                if(!s.On||!c.InScope||c.Busy||c.Password){if(c.Busy)skippedBusy++;if(c.Password)skippedPw++;Reset();return Pass();}
                if(c.CtrlAlt){Reset();return Pass();}Expire(c,s);
                if(vk==8 && lastFix==null && known && s.Learn && !c.Ide && !rawBypass) {
                    if(string.IsNullOrEmpty(c.Word)||c.Word.Length<=1)editFrom=null;
                    else if(editFrom==null&&Learnable(c.Word)&&TypingDictText.IsInvalidVietnameseSyllable(c.Word)){
                        editFrom=c.Word.ToLowerInvariant();editUntil=unchecked(c.Now+4500);
                    }
                }
                if(vk==9){Reset();return Pass();} // Tab belongs to the target app.
                if(vk==39&&pending!=null&&pending.Table=="r"){
                    var p=pending;editFrom=null;pending=null;raw="";lastFix=null;rawBypass=true;rawRescues++;
                    return Replace(c.Word,p.Target,null,false);
                }
                if(vk==32&&pending!=null&&pending.Visible&&pending.Table!="r"){
                    var p=pending;editFrom=null;pending=null;raw="";
                    string to=p.Table=="s"?TypingDictText.MatchCase(c.Word,p.Target):p.Target;
                    lastFix=new Fix{From=c.Word,To=to,Boundary=' ',Table=p.Table,Index=p.Index,Version=p.Version,Until=unchecked(c.Now+3000)};
                    accepts++;return Replace(c.Word,to+" ",Ev("accept",p.Version,p.Table,p.Index,null),false);
                }
                if(vk==8){pending=null;if(lastFix!=null){var f=lastFix;lastFix=null;raw="";undos++;return Replace(f.To+f.Boundary,f.From+f.Boundary,Ev("undo",f.Version,f.Table,f.Index,null),false);}
                    if(raw.Length>0)raw=raw.Substring(0,raw.Length-1);return Pass();}
                if(vk==27){editFrom=null;var p=pending;pending=null;lastFix=null;if(p!=null&&p.Visible&&p.Table!="r"){dismissed++;return new DictAction{Kind=DictKind.Pass,Event=Ev("dismiss",p.Version,p.Table,p.Index,null)};}return Pass();}
                if(vk>=33&&vk<=40){Reset();return Pass();}
                char boundary=TypingDictText.BoundaryChar(vk,c.Shift);
                if(vk==13||boundary!='\0'){
                    pending=null;lastFix=null;bool bypass=rawBypass,wasKnown=known;string rawWord=raw;rawBypass=false;raw="";known=true;
                    string word=c.Word??"",original=editFrom;editFrom=null;int i;
                    if(!bypass&&wasKnown&&word.Length>=2&&(s.Auto.TryGetValue(word,out i)||s.Auto.TryGetValue(rawWord,out i))){
                        string to=TypingDictText.MatchCase(word,s.AutoTo[i]);if(to!=word){applied++;
                            if(vk==13){enterFixes++;return Replace(word,to,Ev("applied",s.Version,"a",i,"enter"),true);}
                            lastFix=new Fix{From=word,To=to,Boundary=boundary,Table="a",Index=i,Version=s.Version,Until=unchecked(c.Now+3000)};
                            return Replace(word,to+boundary,Ev("applied",s.Version,"a",i,"b"),false);
                        }
                    }
                    return wasKnown&&!bypass&&vk==32?FinishEdit(original,word,s):Pass();
                }
                if(vk==16||vk==160||vk==161){if(pending!=null&&!pending.Visible)pending.ReadyAt=unchecked(c.Now+SuggestDelay);return Pass();}
                if(vk>=65&&vk<=90){pending=null;lastFix=null;return Pass();}Reset();return Pass();
            }
            public DictAction AfterLetter(string word,DictCtx c,TypingDictSnap s)
            {
                Expire(c,s);if(!s.On||!c.InScope||c.Busy||c.Password||rawBypass||!known){pending=null;return Pass();}
                int i;string table=null,target=null;
                if(s.Suggest.TryGetValue(word,out i)||s.Suggest.TryGetValue(raw,out i)){table="s";target=s.SuggestTo[i];}
                else {i=TypingDictText.FindPrefixTarget(s,word);if(i>=0){table="w";target=s.Words[i];}}
                if(table==null&&TypingDictText.IsRawRescue(raw,word,false,false)){
                    if(c.Ide){ideRawSkips++;pending=null;return Pass();}table="r";target=raw;i=-1;
                }
                if(table==null){pending=null;return Pass();}
                pending=new Pending{Table=table,Target=target,Word=word,Index=i,Version=s.Version,ReadyAt=unchecked(c.Now+SuggestDelay),Until=unchecked(c.Now+2000),Token=unchecked(++nextToken)};
                return Pass();
            }
            // Called only by the hook thread's message-loop timer; no gate, waits or UIA.
            public DictAction Tick(DictCtx c,TypingDictSnap s)
            {
                Expire(c,s);
                if(!s.On||!c.InScope||c.Busy||c.Password||c.CtrlAlt){pending=null;return Pass();}
                var p=pending;
                if(p==null||p.Table=="r"||p.Requested||unchecked(c.Now-p.ReadyAt)<0)return Pass();
                if(c.Word!=p.Word){pending=null;return Pass();}
                p.Requested=true;
                return new DictAction{Kind=DictKind.Pass,Event=Ev("suggest",p.Version,p.Table,p.Index,p.Token.ToString(System.Globalization.CultureInfo.InvariantCulture))};
            }
            public string StatJson(){return "\"pending\":"+(HasPending?1:0)+",\"lastFix\":"+(HasLastFix?1:0)+",\"rawBypass\":"+(RawBypass?1:0)+
                ",\"applied\":"+applied+",\"enterFixes\":"+enterFixes+",\"enterPartial\":"+enterPartial+",\"undos\":"+undos+",\"accepts\":"+accepts+
                ",\"rawRescues\":"+rawRescues+",\"ideRawSkips\":"+ideRawSkips+",\"dismissed\":"+dismissed+",\"skippedBusy\":"+skippedBusy+",\"skippedPw\":"+skippedPw;}
        }
        // <<< TYPING_DICT_CORE
        sealed class LocalTypingTarget
        {
            public IntPtr top, focus;
            public string rid;
            public long keyAt;
            public bool java; // [JB-PROOF] JetBrains Swing window: no UIA text, clipboard path only
            public bool ide, msaaOnly;
            public int clickStamp;
        }
        sealed class ManualGesture
        {
            public LocalTypingTarget scope;
            public int code;
            public long sequence;
            public int[][] bindings;
        }
        static LocalTypingTarget manualKeyScope;
        static ManualGesture manualKeyDown, pendingManualKey;
        static long manualKeySequence;
        static int[][] manualKeys;
        static readonly int[] DoubleSpaceKeys = { -32 };
        static readonly int[] CopilotKeys = { -134 };
        static int doubleSpaceMs = 650;
        static int spaceAfterWordVk;
        static long spaceReleasedAt;
        static bool spaceHeld, spaceRepeated;
        static int lastNonSpaceVk;
        static bool spaceAfterWord;
        static bool WordKey(int vk)
        {
            return (vk >= 0x30 && vk <= 0x5A) || (vk >= 0x60 && vk <= 0x6F) || (vk >= 0xBA && vk <= 0xC0) ||
                (vk >= 0xDB && vk <= 0xDF) || vk == 0xE7;
        }
        static LocalTypingTarget spaceTapScope;
        static readonly int[] ManualModifiers = { 160, 161, 162, 163, 164, 165, 91, 92 };

        static void ResetSpaceTap()
        {
            spaceReleasedAt = 0;
            spaceHeld = spaceRepeated = false;
            spaceTapScope = null;
        }

        static bool DoubleSpace(int code, bool down, bool up)
        {
            var bindings = System.Threading.Volatile.Read(ref manualKeys);
            if (bindings == null || Array.IndexOf(bindings, DoubleSpaceKeys) < 0) return false;
            if (code != 32)
            {
                if (down)
                {
                    ResetSpaceTap();
                    if (Array.IndexOf(ManualModifiers, code) < 0 && code != 0x10 && code != 0x11 && code != 0x12) lastNonSpaceVk = code;
                }
                return false;
            }
            var target = System.Threading.Volatile.Read(ref manualKeyScope);
            if (target == null || GetForegroundWindow() != target.top || FocusOf(target.top) != target.focus || ModsDown())
            {
                ResetSpaceTap();
                return false;
            }
            long now = Stopwatch.GetTimestamp();
            long tapWindow = Stopwatch.Frequency * System.Threading.Volatile.Read(ref doubleSpaceMs) / 1000;
            var prior = spaceTapScope;
            bool same = prior != null && prior.top == target.top && prior.focus == target.focus && prior.rid == target.rid;
            if (down)
            {
                if (spaceHeld) { spaceRepeated = true; return false; }
                // [JB-PROOF] In JetBrains (code editor) the first space must follow a word, not indentation.
                if (spaceReleasedAt != 0 && same && now - spaceReleasedAt <= tapWindow && (!target.java || spaceAfterWord))
                {
                    // [TYPING-TRIGGER] Nguon kich hoat + phim dung truoc Space (32 = chi khoang trang, khac
                    // 32 = sau mot chu). Chi ma phim, khong chu cua o.
                    int afterWord = spaceAfterWordVk;
                    ResetSpaceTap();
                    SendTabEvent("typing-proofread", 0, "double-space", "word-" + afterWord);
                    manualKeyDown = new ManualGesture { scope = target, code = 32, bindings = bindings };
                    return true;
                }
                spaceAfterWord = WordKey(lastNonSpaceVk);
                spaceAfterWordVk = lastNonSpaceVk;
                lastNonSpaceVk = 32;
                spaceHeld = true;
                spaceTapScope = target;
                spaceReleasedAt = 0;
            }
            else if (up)
            {
                if (spaceHeld && !spaceRepeated && same)
                {
                    spaceHeld = false;
                    spaceReleasedAt = now;
                }
                else ResetSpaceTap();
            }
            return false;
        }

        // [STANDALONE-MIC] Non-blocking dictation hotkey observer inside WH_KEYBOARD_LL (zero inputGate, zero UIA).
        public sealed class MicHotkeyWatcher
        {
            static readonly int[] ModVks = { 160, 161, 162, 163, 164, 165, 91, 92 };
            readonly object gate = new object();
            int[][] bindings;
            int[] active;
            bool toggleMode;
            bool held;
            bool toggledOn;
            public bool Enabled { get { lock (gate) return bindings != null && bindings.Length > 0; } }
            public string Mode { get { lock (gate) return !Enabled ? "off" : (toggleMode ? "toggle" : "hold"); } }
            static bool VkMatches(int expected, int actual)
            {
                if (expected == actual) return true;
                if (expected == 0x10 && (actual == 160 || actual == 161)) return true;
                if (expected == 0x11 && (actual == 162 || actual == 163)) return true;
                if (expected == 0x12 && (actual == 164 || actual == 165)) return true;
                return false;
            }
            static bool IsBindingKeyDown(int expected, int curVk, bool curDown, Func<int, bool> isDown)
            {
                if (curDown && VkMatches(expected, curVk)) return true;
                if (expected == 0x10) return isDown(160) || isDown(161) || isDown(0x10);
                if (expected == 0x11) return isDown(162) || isDown(163) || isDown(0x11);
                if (expected == 0x12) return isDown(164) || isDown(165) || isDown(0x12);
                return isDown(expected);
            }
            static bool HasExtraModifier(int[] binding, int curVk, bool curDown, Func<int, bool> isDown)
            {
                foreach (int m in ModVks)
                {
                    bool modDown = (curDown && m == curVk) || isDown(m);
                    if (!modDown) continue;
                    bool allowed = false;
                    foreach (int b in binding)
                    {
                        if (VkMatches(b, m)) { allowed = true; break; }
                    }
                    if (!allowed) return true;
                }
                return false;
            }
            public bool Configure(string key, string mode)
            {
                lock (gate)
                {
                    held = false; active = null; toggledOn = false;
                    string m = (mode ?? "").Trim().ToLowerInvariant();
                    if (string.IsNullOrEmpty(key) || m == "0" || m == "off")
                    {
                        bindings = null; toggleMode = false;
                        return true;
                    }
                    if (m != "" && m != "hold" && m != "toggle") return false;
                    var list = new List<int[]>();
                    foreach (var part in key.Split(';'))
                    {
                        var trimmed = part.Trim();
                        if (trimmed.Length == 0) continue;
                        var vals = trimmed.Split('+');
                        if (vals.Length > 4) return false;
                        var arr = new int[vals.Length];
                        for (int i = 0; i < vals.Length; i++)
                        {
                            if (!int.TryParse(vals[i].Trim(), out arr[i]) || arr[i] < 1) return false;
                        }
                        list.Add(arr);
                    }
                    if (list.Count == 0 || list.Count > 4) return false;
                    bindings = list.ToArray();
                    toggleMode = m == "toggle";
                    return true;
                }
            }
            public string Feed(int vk, bool down, bool up, bool injected, Func<int, bool> isDown)
            {
                lock (gate)
                {
                    if (bindings == null || bindings.Length == 0 || injected || (!down && !up)) return null;
                    if (held)
                    {
                        if (up && active != null)
                        {
                            foreach (int k in active)
                            {
                                if (VkMatches(k, vk))
                                {
                                    held = false; active = null;
                                    return toggleMode ? null : "mic-up";
                                }
                            }
                        }
                        return null;
                    }
                    if (!down) return null;
                    foreach (var b in bindings)
                    {
                        bool hit = false, allDown = true;
                        foreach (int k in b)
                        {
                            if (VkMatches(k, vk)) hit = true;
                            if (!IsBindingKeyDown(k, vk, true, isDown)) { allDown = false; break; }
                        }
                        if (!hit || !allDown) continue;
                        if (HasExtraModifier(b, vk, true, isDown)) continue;
                        held = true; active = b;
                        if (toggleMode)
                        {
                            toggledOn = !toggledOn;
                            return toggledOn ? "mic-down" : "mic-up";
                        }
                        return "mic-down";
                    }
                    return null;
                }
            }
            // [FIX-MOUSE] Cac VK chut dang nam trong binding (0x04 giua, 0x05 Back, 0x06 Forward).
            // Vong poll ben duoi dung danh sach nay de chi doc GetAsyncKeyState khi THAT SU co
            // binding chut - khong co thi khong ton them mot lan doc nao.
            public int[] MouseWatchVks()
            {
                lock (gate)
                {
                    if (bindings == null || bindings.Length == 0) return new int[0];
                    var list = new List<int>();
                    foreach (var b in bindings)
                        foreach (int k in b)
                            if (k >= 0x04 && k <= 0x06 && !list.Contains(k)) list.Add(k);
                    return list.ToArray();
                }
            }
            // [FIX-MOUSE-A] VK nut chuot tu message WH_MOUSE_LL (0 = khong phai giua/4/5).
            // [FIX-MOUSE-B] 0x207/0x208 = WM_MBUTTON (giua) -> 0x04. 0x204/0x205 = WM_RBUTTON (chuot phai),
            // KHONG phai nut giua -> 0. 0x20B/0x20C = XBUTTON, cao word cua mouseData: 1 -> 0x05, 2 -> 0x06.
            public static int MouseButtonVk(int msg, uint mouseData)
            {
                if (msg == 0x207 || msg == 0x208) return 0x04;
                if (msg == 0x20B || msg == 0x20C)
                {
                    uint x = (mouseData >> 16) & 0xFFFF;
                    return x == 1 ? 0x05 : x == 2 ? 0x06 : 0;
                }
                return 0;
            }
            // [FIX-MOUSE-A] Luot down cua nut chuot nay CO kich hoat binding khong (cung phep khop voi Feed,
            // nhung chi doc trang thai, khong doi held/active). Dung de nuot dung click da gan lam mic.
            public bool MousePressMatches(int vk, Func<int, bool> isDown)
            {
                lock (gate)
                {
                    if (bindings == null || bindings.Length == 0 || vk < 0x04 || vk > 0x06) return false;
                    foreach (var b in bindings)
                    {
                        bool hit = false, allDown = true;
                        foreach (int k in b)
                        {
                            if (VkMatches(k, vk)) hit = true;
                            if (!IsBindingKeyDown(k, vk, true, isDown)) { allDown = false; break; }
                        }
                        if (!hit || !allDown) continue;
                        if (HasExtraModifier(b, vk, true, isDown)) continue;
                        return true;
                    }
                    return false;
                }
            }
            // [FIX-MOUSE-A] Nut chuot dang la phim cua luot giu hien tai (de nuot luon luot UP tuong ung,
            // ke ca khi modifier da nha truoc - khong de click lot vao app giua chung).
            public bool MouseBoundActive(int vk)
            {
                lock (gate)
                {
                    if (bindings == null || bindings.Length == 0 || active == null) return false;
                    foreach (int k in active)
                        if (VkMatches(k, vk)) return true;
                    return false;
                }
            }
        }
        static readonly MicHotkeyWatcher micWatcher = new MicHotkeyWatcher();
        static volatile bool micWatchOn;

        // [FIX-MOUSE] Poll truc tiep nut chut bang GetAsyncKeyState tren luong hook (cung luong voi
        // dictTimer 15 ms), KHONG dung WH_KEYBOARD_LL va KHONG dung them hook chut nao.
        // Ly do phai poll: `OnTabKey` chi duoc goi khi co su kien BAN PHIM, nen to hop chi gom nut
        // chut (vd "5" = Mouse 4) se khong bao gio kich hoat neu chi dua vao hook ban phim.
        // Chi doc trang thai nut, khong lock inputGate, khong goi UIA.
        static readonly int[] micMousePrev = new int[3];
        // [FIX-MOUSE-A] Da nuot luot DOWN cua slot nay thi phai nuot tiep luot UP (ghep cap, khong ket nut).
        static readonly bool[] micMouseSwallowed = new bool[3];
        // [FIX-MOUSE-HOOK] Trang thai nut chuot do WH_MOUSE_LL truc tiep theo doi (GetAsyncKeyState khong thay
        // nut da bi hook nuot bang return 1).
        static readonly bool[] micMouseHookDown = new bool[3];
        static bool IsMicKeyDown(int v)
        {
            if (v >= 0x04 && v <= 0x06) return micMouseHookDown[v - 0x04] || (GetAsyncKeyState(v) & 0x8000) != 0;
            return (GetAsyncKeyState(v) & 0x8000) != 0;
        }
        static void MicMousePoll()
        {
            var vks = micWatchOn ? micWatcher.MouseWatchVks() : null;
            for (int slot = 0; slot < 3; slot++)
            {
                int vk = 0x04 + slot;
                // Nut dang duoc WH_MOUSE_LL nuot va tu dong feed: khong de GetAsyncKeyState (tra 0) nha nham.
                if (micMouseSwallowed[slot]) continue;
                bool down = (GetAsyncKeyState(vk) & 0x8000) != 0;
                bool watched = vks != null && Array.IndexOf(vks, vk) >= 0;
                if (!watched)
                {
                    // Khong theo doi: dong bo trang thai de lan sau gan lai khong ban su kien ma.
                    micMousePrev[slot] = down ? 1 : 0;
                    continue;
                }
                bool was = micMousePrev[slot] != 0;
                if (down == was) continue;
                micMousePrev[slot] = down ? 1 : 0;
                string mev = micWatcher.Feed(vk, down, !down, false, IsMicKeyDown);
                if (mev != null) SendMicEvent(mev);
            }
        }

        static Dictionary<string, object> MicWatchScope(string key, string mode)
        {
            key = key ?? "";
            mode = mode ?? "";
            bool enable = key != "" && mode != "0" && mode != "off";
            if (enable)
            {
                StartTabHook();
                tabReady.WaitOne(350);
            }
            bool configured = micWatcher.Configure(key, mode);
            micWatchOn = configured && micWatcher.Enabled;
            // [FIX-MOUSE-A] Doi binding thi xoa trang thai nuot click cu (khong ket nut chuot).
            micMouseSwallowed[0] = micMouseSwallowed[1] = micMouseSwallowed[2] = false;
            micMouseHookDown[0] = micMouseHookDown[1] = micMouseHookDown[2] = false;
            micMousePrev[0] = micMousePrev[1] = micMousePrev[2] = 0;
            // [FIX-MOUSE] Bao ro cac VK chut dang duoc poll de tang main (va test) xac nhan rang buoc
            // chuot da xuong toi worker that su, khong chi nam trong file cai dat.
            int[] mouseVks = micWatcher.MouseWatchVks();
            return new Dictionary<string, object>
            {
                { "ok", configured && (!enable || localHooksReady) },
                { "on", micWatchOn },
                { "mode", micWatcher.Mode },
                { "hooks", localHooksReady },
                { "mouse", string.Join("+", mouseVks) }
            };
        }

        static readonly ImeChord imeChord = new ImeChord();
        static volatile bool imeChordOn;
        static Dictionary<string, object> ImeChordScope(string key)
        {
            key = key ?? "";
            if (key != "")
            {
                StartTabHook();
                tabReady.WaitOne(350);
            }
            bool configured = imeChord.Configure(key);
            imeChordOn = configured && imeChord.Enabled;
            return new Dictionary<string, object> { { "ok", configured && (key == "" || localHooksReady) } };
        }        static Dictionary<string, object> ManualKeyScope(string key, string interval)
        {
            int[][] bindings = null;
            if (!string.IsNullOrEmpty(key))
            {
                var shortcuts = key.Split(';');
                if (shortcuts.Length > 4) return new Dictionary<string, object> { { "ok", false } };
                bindings = new int[shortcuts.Length][];
                for (int index = 0; index < shortcuts.Length; index++)
                {
                    var shortcut = shortcuts[index];
                    if (shortcut == "32+32") bindings[index] = DoubleSpaceKeys;
                    else if (shortcut == "134+160+91") bindings[index] = CopilotKeys;
                    else
                    {
                        var values = shortcut.Split('+');
                        if (values.Length > 3) return new Dictionary<string, object> { { "ok", false } };
                        var codes = new int[values.Length];
                        for (int i = 0; i < values.Length; i++)
                            if (!int.TryParse(values[i], out codes[i]) || codes[i] < 1)
                                return new Dictionary<string, object> { { "ok", false } };
                        bindings[index] = codes;
                    }
                }
                StartTabHook();
                tabReady.WaitOne(350);
            }
            ResetSpaceTap();
            int ms;
            if (!int.TryParse(interval, out ms) || ms < 150 || ms > 1200) ms = 650;
            System.Threading.Volatile.Write(ref doubleSpaceMs, ms);
            System.Threading.Volatile.Write(ref manualKeys, bindings);
            RefreshLocalScope();
            return new Dictionary<string, object> { { "ok", bindings == null || localHooksReady } };
        }

        static bool ManualKeyMatches(int[] keys, int code)
        {
            if (keys == CopilotKeys)
                return code == 134 && (GetAsyncKeyState(0x10) & 0x8000) != 0 &&
                    ((GetAsyncKeyState(91) | GetAsyncKeyState(92)) & 0x8000) != 0 &&
                    ((GetAsyncKeyState(0x11) | GetAsyncKeyState(0x12)) & 0x8000) == 0;
            if (Array.IndexOf(keys, code) < 0) return false;
            foreach (int key in keys)
                if (key != code && (key >= 4098 || (GetAsyncKeyState(key) & 0x8000) == 0)) return false;
            foreach (int modifier in ManualModifiers)
                if (modifier != code && (GetAsyncKeyState(modifier) & 0x8000) != 0 && Array.IndexOf(keys, modifier) < 0)
                    return false;
            return true;
        }

        static bool HandleManualKey(int code, bool down, bool up)
        {
            var previous = manualKeyDown;
            if (previous != null && previous.code == code)
            {
                if (up)
                {
                    manualKeyDown = null;
                    var scope = previous.scope;
                    if (System.Threading.Volatile.Read(ref manualKeys) == previous.bindings &&
                        GetForegroundWindow() == scope.top && FocusOf(scope.top) == scope.focus)
                    {
                        previous.sequence = System.Threading.Interlocked.Increment(ref manualKeySequence);
                        System.Threading.Volatile.Write(ref pendingManualKey, previous);
                        SendTabEvent("typing-proofread", previous.sequence, "copilot", "ok");
                    }
                    else SendTabEvent("typing-proofread", 0, "copilot", "focus-lost");
                }
                return true;
            }
            var bindings = System.Threading.Volatile.Read(ref manualKeys);
            var target = System.Threading.Volatile.Read(ref manualKeyScope);
            if (!down || previous != null || bindings == null || target == null ||
                GetForegroundWindow() != target.top || FocusOf(target.top) != target.focus)
                return false;
            foreach (var keys in bindings)
            {
                if (!ManualKeyMatches(keys, code)) continue;
                manualKeyDown = new ManualGesture { scope = target, code = code, bindings = bindings };
                return true;
            }
            return false;
        }

        static long lastTypingPulse;
        const int ProofreadIdleMs = 280;
        static volatile bool localTypingEnabled, localHooksReady;
        static bool localLayoutPending;
        static long localLayoutRetry;
        static LocalTypingTarget localTypingTarget;
        static readonly LocalTelex localTelex = new LocalTelex();
        static int localReset, seenLocalReset;
        static IntPtr focusEventWindow;
        static int focusEventObject, focusEventChild;
        static readonly IntPtr LocalTypingMarker = new IntPtr(0x4d69544c);
        static readonly LowLevelKeyProc LocalPointerHook = OnLocalPointer;
        delegate void FocusEventProc(IntPtr hook, uint e, IntPtr window, int obj, int child, uint tid, uint time);
        static readonly FocusEventProc LocalFocusHook = OnLocalFocus;
        [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, FocusEventProc callback, uint process, uint thread, uint flags);
        [DllImport("user32.dll")] static extern bool UnhookWinEvent(IntPtr handle);
        [DllImport("user32.dll")] static extern short GetKeyState(int vk);
        [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint size, time; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);

        static int TypingIdle()
        {
            var input = new LastInput { size = (uint)Marshal.SizeOf(typeof(LastInput)) };
            return GetLastInputInfo(ref input) ? (int)Math.Min(10000u, unchecked((uint)Environment.TickCount - input.time)) : 0;
        }
        static bool TypingLanguage()
        {
            ushort lang = ForegroundLanguage();
            return lang == 0x042a || (lang == 0x0409 && localTypingEnabled);
        }
        static void OnLocalFocus(IntPtr hook, uint e, IntPtr window, int obj, int child, uint tid, uint time)
        {
            if ((!localTypingEnabled && System.Threading.Volatile.Read(ref manualKeys) == null) || window == IntPtr.Zero) return;
            IntPtr foreground = GetForegroundWindow();
            if (window != foreground && !IsChild(foreground, window)) return;
            var currentScope = System.Threading.Volatile.Read(ref localTypingTarget);
            if (focusEventWindow == window && focusEventObject == obj && focusEventChild == child &&
                (currentScope == null || !currentScope.msaaOnly)) return;
            typingDict.OnFocus();
            System.Threading.Volatile.Write(ref clipPwFocus, IntPtr.Zero);
            focusEventWindow = window;
            focusEventObject = obj;
            focusEventChild = child;
            {
                System.Threading.Volatile.Write(ref localTypingTarget, null);
                System.Threading.Volatile.Write(ref manualKeyScope, null);
                ResetSpaceTap();
                System.Threading.Interlocked.Increment(ref localReset);
                SendTabEvent("typing-focus", 0);
            }
        }
        [StructLayout(LayoutKind.Sequential)]
        struct MouseHookData { public int x, y; public uint mouseData, flags, time; public IntPtr extra; }
        static IntPtr OnLocalPointer(int code, IntPtr message, IntPtr data)
        {
            int msg = message.ToInt32();
            // [FIX-MOUSE-A] Hai luat moi, dung TRUOC moi xu ly khac:
            //  1) Su kien chuot INJECTED (LLMHF_INJECTED, bit 0): do chinh MiTi bom ra (ChatClick cua Radial)
            //     hoac nguon khac -> di thang, khong duoc coi la chuot that (truoc day bi xu ly lai: reset Telex,
            //     manual-key, radial-pointer), tranh vong lap va nhay con tro.
            //  2) Nut chuot da gan lam phim mic (0x04 giua / 0x05 Back / 0x06 Forward): nuot dung luot DOWN/UP
            //     cua no (tra ve 1) de click khong lot vao app (cuon giua, Back/Forward = "chuot nhay"), mic van
            //     duoc kich hoat boi vong poll 15 ms; khong bom chuot, khong doi vi tri con tro.
            if (code >= 0 && (msg == 0x201 || msg == 0x202 || msg == 0x204 || msg == 0x205 || msg == 0x207 || msg == 0x208 || msg == 0x20B || msg == 0x20C))
            {
                var hk = (MouseHookData)Marshal.PtrToStructure(data, typeof(MouseHookData));
                if ((hk.flags & 1) != 0) return CallNextHookEx(IntPtr.Zero, code, message, data);
                if (micWatchOn)
                {
                    int mvk = MicHotkeyWatcher.MouseButtonVk(msg, hk.mouseData);
                    if (mvk >= 0x04 && mvk <= 0x06)
                    {
                        int slot = mvk - 0x04;
                        bool downMsg = msg == 0x207 || msg == 0x20B;
                        bool upMsg = msg == 0x208 || msg == 0x20C;
                        if (downMsg)
                        {
                            micMouseHookDown[slot] = true;
                            if (micWatcher.MousePressMatches(mvk, IsMicKeyDown))
                            {
                                micMouseSwallowed[slot] = true;
                                micMousePrev[slot] = 1;
                                string mev = micWatcher.Feed(mvk, true, false, false, IsMicKeyDown);
                                if (mev != null) SendMicEvent(mev);
                                return new IntPtr(1);
                            }
                        }
                        if (upMsg)
                        {
                            micMouseHookDown[slot] = false;
                            if (micMouseSwallowed[slot] || micWatcher.MouseBoundActive(mvk))
                            {
                                micMouseSwallowed[slot] = false;
                                micMousePrev[slot] = 0;
                                string mev = micWatcher.Feed(mvk, false, true, false, IsMicKeyDown);
                                if (mev != null) SendMicEvent(mev);
                                return new IntPtr(1);
                            }
                        }
                    }
                }
            }
            if (code >= 0 && (msg == 0x201 || msg == 0x204 || msg == 0x207) && RadialArmed())
            {
                // [P5-RADIAL] Nhan chuot that khi menu dang hien: bao backend (khong nuot click).
                var click = (MouseHookData)Marshal.PtrToStructure(data, typeof(MouseHookData));
                if ((click.flags & 1) == 0) SendTabEvent("radial-pointer", 0);
            }
            if (code >= 0 && (msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20B))
            {
                typingDict.OnPointer();
                System.Threading.Interlocked.Increment(ref localClickSeq); // [B4] click -> do lai o Telex lan sau
                ResetSpaceTap();
                if (imeChordOn) imeChord.Cancel();
            }
            if (code >= 0 && (msg == 0x207 || msg == 0x208 || msg == 0x20B || msg == 0x20C))
            {
                // [FIX-MOUSE-B] Gui dung VK (0x04/0x05/0x06) xuong binding cua Space×2/Copilot, khong dung
                // ma gia 4098 nua — recorder va backend luu thang 4/5/6.
                var pointer = (MouseHookData)Marshal.PtrToStructure(data, typeof(MouseHookData));
                int button = MicHotkeyWatcher.MouseButtonVk(msg, pointer.mouseData);
                if (button >= 0x04 && button <= 0x06 &&
                    HandleManualKey(button, msg == 0x207 || msg == 0x20B, msg == 0x208 || msg == 0x20C))
                    return new IntPtr(1);
            }
            if (code >= 0 && localTypingEnabled && (msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20B))
                System.Threading.Interlocked.Increment(ref localReset);
            return CallNextHookEx(IntPtr.Zero, code, message, data);
        }
        // WorkBuddy exposes the focused Chromium editor via MSAA even when UIA
        // reports only its host window. Never request accValue or selection.
        [DllImport("oleacc.dll")]
        static extern int AccessibleObjectFromWindow(IntPtr hwnd, uint id, ref Guid iid,
            [MarshalAs(UnmanagedType.Interface)] out object result);
        static object MsaaProperty(object item, string name, params object[] args)
        {
            return item.GetType().InvokeMember(name, System.Reflection.BindingFlags.GetProperty, null, item, args);
        }
        static bool WorkBuddyFieldOk(int role, int state, string name, string help)
        {
            const int focused = 4, focusable = 0x100000;
            const int blocked = 1 | 0x40 | 0x8000 | 0x10000 | 0x20000000; // unavailable, readonly, invisible, offscreen, protected
            return role == 42 && (state & (focused | focusable | blocked)) == (focused | focusable)
                && !UnsafeFieldText(name, help);
        }
        static IntPtr WorkBuddyEditor(IntPtr top, uint pid)
        {
            Guid iid = new Guid("618736E0-3C3D-11CF-810C-00AA00389B71");
            IntPtr child = GetWindow(top, 5); // GW_CHILD
            for (int i = 0; i < 32 && child != IntPtr.Zero; i++, child = GetWindow(child, 2))
            {
                uint owner;
                GetWindowThreadProcessId(child, out owner);
                if (owner != pid || !IsWindowVisible(child) || ClassName(child) != "Chrome_RenderWidgetHostHWND") continue;
                object root;
                if (AccessibleObjectFromWindow(child, 0xfffffffc, ref iid, out root) != 0 || root == null) continue;
                object field = MsaaProperty(root, "accFocus");
                if (field == null || !Marshal.IsComObject(field)) continue;
                int role = (int)MsaaProperty(field, "accRole", 0);
                int state = (int)MsaaProperty(field, "accState", 0);
                if (!WorkBuddyFieldOk(role, state, null, null)) continue;
                string name = (string)MsaaProperty(field, "accName", 0);
                string help = (string)MsaaProperty(field, "accHelp", 0);
                if (WorkBuddyFieldOk(role, state, name, help)) return child;
            }
            return IntPtr.Zero;
        }
        static bool PlainLocalScope(LocalTypingTarget target)
        {
            return target != null && (!target.msaaOnly || target.clickStamp == System.Threading.Volatile.Read(ref localClickSeq)) && ForegroundLanguage() == 0x0409 &&
                GetForegroundWindow() == target.top && FocusOf(target.top) == target.focus;
        }
        // [TELEX-SCOPE] Ly do lan dung o Telex gan nhat (chan doan; khong chua ten app/tieu de/noi dung).
        static volatile string localScopeWhy = "none";
        // >>> LOCAL_SCOPE_RULE
        // UIA het gio/bi bo qua (khong ket luan) ma van cung cua so + cung focus voi o da kiem -> giu o.
        // Khong giu khi: ban phim EN, chua co o cu (vua doi focus), chac chan mat khau, app quyen cao.
        static bool KeepScopeOnUiaMiss(bool local, bool sameTarget, bool uiaInconclusive, bool passwordSure, bool elevated)
        {
            return local && sameTarget && uiaInconclusive && !passwordSure && !elevated;
        }
        // [B4] Bo qua Focused() + UiaCall("scope") chi khi: o cu cung cua so + cung focus, lan truoc khong phai
        // "kept-uia", khong co click nao tu lan do UIA thanh cong gan nhat, va lan do cach chua toi 1500 ms.
        const int ScopeReuseMs = 1500;
        static bool SkipScopeRemeasure(bool local, bool sameTarget, string lastWhy, int clickSeq, int lastClickSeq, int sinceMs)
        {
            return local && sameTarget && lastWhy != "kept-uia" && clickSeq == lastClickSeq && sinceMs >= 0 && sinceMs < ScopeReuseMs;
        }
        // [TELEX-ZALO] Loai phan tu UIA co the la o go: Edit, Document, hoac Group nhan focus ban phim
        // (contenteditable khong role trong Chromium/Electron: Kiro ProseMirror, Zalo Web "rich-input").
        // Truoc day Group chi nhan class ProseMirror+chat-input-content cua Kiro -> o Zalo ra "not-field".
        static bool TypingKindOk(string kind, bool focusableGroup)
        {
            return kind == "ControlType.Edit" || kind == "ControlType.Document" ||
                (kind == "ControlType.Group" && focusableGroup);
        }
        // Co ValuePattern -> theo IsReadOnly; khong co -> TextPattern IsReadOnly phai dung bang false
        // (null = khong co pattern, NotSupported/mixed = khong nhan).
        static bool TypingPatternsWritable(bool? valueReadOnly, object textReadOnly)
        {
            if (valueReadOnly.HasValue) return !valueReadOnly.Value;
            return object.Equals(textReadOnly, false);
        }
        // [SCOPE-GENERAL] ComboBox (contenteditable role=combobox: o chat co @mention/lenh) chi nhan theo TextPattern
        // IsReadOnly == false (Value rw khong du: nut chon kieu combobox co Value rw ma khong co Text).
        // Document: co TextPattern thi Text quyet dinh (Value cua trang Chromium la URL); khong co Text thi nhu cu.
        static bool TypingFieldOk(string kind, bool focusable, bool? valueReadOnly, object textReadOnly)
        {
            if (kind == "ControlType.ComboBox") return focusable && object.Equals(textReadOnly, false);
            if (kind == "ControlType.Document" && textReadOnly != null) return object.Equals(textReadOnly, false);
            return TypingKindOk(kind, kind == "ControlType.Group" && focusable) && TypingPatternsWritable(valueReadOnly, textReadOnly);
        }
        // Ly do (chan doan, khong chua ten/noi dung): ok | not-field | no-pattern | read-only.
        static string TypingFieldWhy(string kind, bool focusable, bool? valueReadOnly, object textReadOnly)
        {
            if (TypingFieldOk(kind, focusable, valueReadOnly, textReadOnly)) return "ok";
            bool group = kind == "ControlType.Group" || kind == "ControlType.ComboBox";
            if (!(group || kind == "ControlType.Edit" || kind == "ControlType.Document") || (group && !focusable)) return "not-field";
            if (textReadOnly == null && (valueReadOnly == null || kind == "ControlType.ComboBox")) return "no-pattern";
            return "read-only";
        }
        // [SCOPE-GENERAL] Mat khau/OTP/thanh dia chi theo Name HOAC HelpText (placeholder <input> nam o HelpText).
        static bool UnsafeFieldText(string name, string help)
        {
            const string words = @"(?i)\b(password|passcode|passphrase|otp|one-time|verification code|security code|credential|api key|" +
                @"address bar|address and search bar|mật khẩu|mã xác thực|mã xác minh|mã otp|khóa api|thanh địa chỉ)\b";
            return System.Text.RegularExpressions.Regex.IsMatch(name ?? "", words) ||
                System.Text.RegularExpressions.Regex.IsMatch(help ?? "", words);
        }
        // <<< LOCAL_SCOPE_RULE
        // >>> IDE_CONTEXT_RULE
        static readonly System.Text.RegularExpressions.Regex IdeExeRe = new System.Text.RegularExpressions.Regex(
            @"(?i)^(code|code - insiders|vscodium|kiro|antigravity|cursor|windsurf|windowsterminal|wt|cmd|powershell|pwsh|conhost|openconsole|mintty|wezterm|alacritty|idea|pycharm|webstorm|phpstorm|goland|clion|rider|rubymine|datagrip|dataspell|rustrover|aqua|writerside|studio)(64)?\.exe$");
        static bool IdeContextRule(string exe,string topCls,string focusCls,string elCls)
        {
            if(IdeExeRe.IsMatch(exe??""))return true;
            if(topCls=="SunAwtFrame"||topCls=="SunAwtDialog"||focusCls=="SunAwtFrame"||focusCls=="SunAwtDialog"||topCls=="CASCADIA_HOSTING_WINDOW_CLASS"||topCls=="ConsoleWindowClass")return true;
            string c=elCls??"";return c.IndexOf("xterm-helper-textarea",StringComparison.OrdinalIgnoreCase)>=0||c.IndexOf("inputarea",StringComparison.OrdinalIgnoreCase)>=0||c.IndexOf("native-edit-context",StringComparison.OrdinalIgnoreCase)>=0;
        }
        // <<< IDE_CONTEXT_RULE
        static int localClickSeq, lastScopeClickSeq, lastScopeAtTick;
        static void RefreshLocalScope()
        {
            if (localTypingEnabled && localLayoutPending && DesktopOk())
            {
                ushort active = ForegroundLanguage();
                if (active == 0x0409) localLayoutPending = false;
                else if (active == 0x042a && TypingIdle() >= 480 && Stopwatch.GetTimestamp() >= localLayoutRetry)
                {
                    localLayoutRetry = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 3;
                    TypingProfileRaw("typingen");
                }
            }
            bool local = localTypingEnabled && ForegroundLanguage() == 0x0409;
            if ((!local && System.Threading.Volatile.Read(ref manualKeys) == null) || !DesktopOk())
            {
                localScopeWhy = !DesktopOk() ? "desktop" : "en";
                System.Threading.Volatile.Write(ref localTypingTarget, null);
                System.Threading.Volatile.Write(ref manualKeyScope, null);
                return;
            }
            // [B1] Luong phim dang dua cua so len/gui Ctrl+V: foreground/focus tam thoi, khong do (giu o hien tai).
            if (InputBusy()) return;
            IntPtr foreground = GetForegroundWindow(), focus = FocusOf(foreground);
            var old0 = System.Threading.Volatile.Read(ref localTypingTarget);
            int clickSeq0 = System.Threading.Volatile.Read(ref localClickSeq);
            if (SkipScopeRemeasure(local, old0 != null && !old0.msaaOnly && old0.top == foreground && old0.focus == focus, localScopeWhy,
                clickSeq0, System.Threading.Volatile.Read(ref lastScopeClickSeq),
                unchecked(Environment.TickCount - System.Threading.Volatile.Read(ref lastScopeAtTick))))
                return;
            uint pid;
            GetWindowThreadProcessId(foreground, out pid);
            int miss0 = uiaMiss;
            var el = Focused();
            LocalTypingTarget next = null;
            string exe = pid != 0 ? ExeOf(pid) : "";
            bool elevated = pid != 0 && IsElevated(pid), pwSure = false, pwLate = false;
            string why = "no-field";
            if (pid != 0 && focus != IntPtr.Zero && el != null && elevated) why = "elevated";
            else if (pid != 0 && focus != IntPtr.Zero && el != null &&
                !(pwSure = IsPasswordCls(focus, out pwLate)) && !pwLate)
            {
                // [P2-UIA] Danh gia UIA co tran cung; het gio -> khong co o dich (phim di nhu thuong).
                // [SCOPE-GENERAL] Ly do chi tiet (khong ten app/noi dung) de chan doan o bi loai.
                string fieldWhy = "not-field";
                next = UiaCall(() => {
                    bool readable = false;
                    string w;
                    if (UnsafeTypingField(el, exe)) { fieldWhy = "unsafe"; return null; }
                    // WorkBuddy's host can report no UIA focus. Require independent
                    // MSAA field focus and the same foreground HWND before accepting.
                    if (local && string.Equals(exe, "WorkBuddyAI-app.exe", StringComparison.OrdinalIgnoreCase)
                        && el.Current.ProcessId == pid && (el.Current.ControlType == ControlType.Window
                            || el.Current.ControlType == ControlType.Document || el.Current.ControlType == ControlType.Pane)
                        && el.Current.IsEnabled && !el.Current.IsOffscreen && ClassName(foreground) == "Chrome_WidgetWin_1")
                    {
                        fieldWhy = "workbuddy-no-editor";
                        IntPtr host = WorkBuddyEditor(foreground, pid);
                        if (host == IntPtr.Zero || foreground != GetForegroundWindow() || FocusOf(foreground) != focus ||
                            clickSeq0 != System.Threading.Volatile.Read(ref localClickSeq)) return null;
                        return new LocalTypingTarget { top = foreground, focus = focus, rid = "msaa:" + host,
                            msaaOnly = true, clickStamp = clickSeq0 };
                    }
                    if (!el.Current.HasKeyboardFocus) { fieldWhy = "no-focus"; return null; }
                    if (!el.Current.IsEnabled) { fieldWhy = "disabled"; return null; }
                    if (el.Current.IsOffscreen) { fieldWhy = "offscreen"; return null; }
                    if (!((readable = WritableTypingField(el, focus, out w)) || JetBrainsSwingWindow(el, focus, exe)))
                    { fieldWhy = w ?? "not-field"; return null; }
                    string rid = RidOf(el);
                    if (string.IsNullOrEmpty(rid)) { fieldWhy = "no-rid"; return null; }
                    return new LocalTypingTarget { top = foreground, focus = focus, rid = rid, java = !readable, ide = IdeContextRule(exe, ClassName(foreground), ClassName(focus), el.Current.ClassName) };
                }, UiaCmdMs, (LocalTypingTarget)null, "scope");
                why = next == null ? fieldWhy : next.msaaOnly ? "workbuddy-telex" : "ok";
            }
            else if (pwSure) why = "password";
            bool inconclusive = uiaMiss != miss0;
            if (!inconclusive)
            {
                // [B4] Lan do UIA ket luan duoc: moc cho lan bo qua ke tiep.
                System.Threading.Volatile.Write(ref lastScopeClickSeq, clickSeq0);
                System.Threading.Volatile.Write(ref lastScopeAtTick, Environment.TickCount);
            }
            if (next == null && inconclusive && why != "elevated" && why != "password") why = "uia-timeout";
            var old = System.Threading.Volatile.Read(ref localTypingTarget);
            // [TELEX-SCOPE] UIA het gio/bi bo qua khong ket luan duoc gi: giu o da kiem (OnLocalFocus luon xoa
            // o cu khi doi focus, nen o cu con day = chua doi focus ke tu lan kiem truoc).
            if (next == null && KeepScopeOnUiaMiss(local, old != null && !old.msaaOnly && old.top == foreground && old.focus == focus,
                inconclusive, pwSure, elevated))
            {
                localScopeWhy = "kept-uia";
                return;
            }
            localScopeWhy = local ? why : "en";
            // [JB-TELEX] JetBrains windows get Telex; [JB-PROOF] Space×2/Copilot there use the clipboard path.
            System.Threading.Volatile.Write(ref manualKeyScope, System.Threading.Volatile.Read(ref manualKeys) != null &&
                next != null && !next.msaaOnly && !string.Equals(exe, "MiTi Flow.exe", StringComparison.OrdinalIgnoreCase) ? next : null);
            if (!local) next = null;
            if (old != null && next != null && old.top == next.top && old.focus == next.focus && old.rid == next.rid && old.clickStamp == next.clickStamp) return;
            System.Threading.Interlocked.Increment(ref localReset);
            System.Threading.Volatile.Write(ref localTypingTarget, next);
        }
        static bool WritableTypingField(AutomationElement el, IntPtr focus)
        {
            string why;
            return WritableTypingField(el, focus, out why);
        }
        static bool WritableTypingField(AutomationElement el, IntPtr focus, out string why)
        {
            if (EditCls(ClassName(focus)))
            {
                bool rw = (GetWindowLong(focus, GWL_STYLE) & 0x0800) == 0;
                why = rw ? "ok" : "read-only";
                return rw;
            }
            string kind = el.Current.ControlType.ProgrammaticName;
            // [TELEX-ZALO] contenteditable khong co role la UIA Group; [SCOPE-GENERAL] role=combobox la ComboBox.
            if (kind != "ControlType.Edit" && kind != "ControlType.Document" && kind != "ControlType.Group" && kind != "ControlType.ComboBox")
            {
                why = "not-field";
                return false;
            }
            bool focusable = el.Current.IsKeyboardFocusable;
            bool? valueRo = null;
            object textRo = null, pattern;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) valueRo = ((ValuePattern)pattern).Current.IsReadOnly;
            if ((valueRo == null || kind == "ControlType.Document" || kind == "ControlType.ComboBox") &&
                el.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
                textRo = ((TextPattern)pattern).DocumentRange.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
            why = TypingFieldWhy(kind, focusable, valueRo, textRo);
            return why == "ok";
        }
        // [JB-TELEX] Swing editors in JetBrains IDEs expose only the top-level AWT window to UIA,
        // so WritableTypingField never sees a text field there. Allow the local Telex keyboard in
        // those windows (main frames and non-login dialogs). Ctrl/Alt/Win chords stay untouched.
        static bool JetBrainsSwingWindow(AutomationElement el, IntPtr focus, string exe)
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(exe ?? "",
                @"(?i)^(idea|pycharm|webstorm|phpstorm|goland|clion|rider|rubymine|datagrip|dataspell|rustrover|aqua|writerside|studio)(64)?\.exe$"))
                return false;
            string cls = ClassName(focus);
            if (cls != "SunAwtFrame" && cls != "SunAwtDialog") return false;
            if (el.Current.ControlType != ControlType.Window && el.Current.ControlType != ControlType.Pane) return false;
            return cls == "SunAwtFrame" || !System.Text.RegularExpressions.Regex.IsMatch(el.Current.Name ?? "",
                @"(?i)(log ?in|sign ?in|token|passphrase|ssh|đăng nhập|xác thực|authenticat)");
        }
        static bool UnsafeTypingField(AutomationElement el, string exe)
        {
            return el.Current.IsPassword ||
                System.Text.RegularExpressions.Regex.IsMatch(exe, @"(?i)^(keepass|keepassxc|1password|bitwarden|credentialui|logonui|mstsc)\.exe$") ||
                UnsafeFieldText(el.Current.Name, el.Current.HelpText);
        }
        // [TELEX-SCOPE] Chan doan cho backend: ly do dung o, hook da cai, bao lau tu phim vat ly cuoi (hook con song).
        static Dictionary<string, object> ScopeNote(Dictionary<string, object> answer)
        {
            answer["scope"] = localScopeWhy;
            answer["hooks"] = localHooksReady;
            answer["inputBusy"] = InputBusy(); // [B1] dang gui phim/dan: o Telex chua do lai
            answer["keyAgoMs"] = realKeyTick == 0 ? -1 : unchecked(Environment.TickCount - realKeyTick);
            return answer;
        }
        // [MUSE-STALL-FIX] Do lai o Telex o luong nen: lenh stdin tra ngay, khong giu hook/vong lenh.
        // MOT lan treo duy nhat (cung nhu UiaCall theo tag): lan sau chua xong thi bo qua, khong chong luong.
        static int scopeRefreshBusy;
        static void ScopeRefreshAsync()
        {
            if (System.Threading.Interlocked.CompareExchange(ref scopeRefreshBusy, 1, 0) != 0) return;
            System.Threading.Tasks.Task.Run(() =>
            {
                try { RefreshLocalScope(); }
                catch { }
                finally { System.Threading.Volatile.Write(ref scopeRefreshBusy, 0); }
            });
        }
        static Dictionary<string, object> LocalKeyboardRaw(string command)
        {
            var answer = new Dictionary<string, object> { { "ok", false }, { "lang", (int)ForegroundLanguage() } };
            if (command == "typinglocalen")
            {
                localTypingEnabled = false;
                localLayoutPending = false;
                RefreshLocalScope();
                System.Threading.Interlocked.Increment(ref localReset);
                return ScopeNote(ForegroundLanguage() == 0x042a ? TypingProfileRaw("typingen") :
                    new Dictionary<string, object> { { "ok", true }, { "lang", (int)ForegroundLanguage() } });
            }
            if (command == "typinglocalvi")
            {
                StartTabHook();
                if (!tabReady.WaitOne(400) || !localHooksReady) return ScopeNote(answer);
                localTypingEnabled = true;
                localLayoutPending = ForegroundLanguage() != 0x0409;
                localLayoutRetry = 0;
            }
            // [MUSE-STALL-FIX] Chi "typingkeyboardobserve" (backend poll ~250 ms-2 s, tran lenh 1500 ms) khong do
            // UIA tai cho: Focused()+scope toi 2x1000 ms -> `pin cmd timeout typingkeyboardobserve 1500 ms` +
            // `typing scope uia-timeout` lap lai. Do lai o nen (ScopeRefreshAsync, chi mot lan treo), lenh tra ngay.
            if (command == "typingkeyboardobserve") ScopeRefreshAsync();
            else RefreshLocalScope();
            answer["ok"] = localTypingEnabled;
            answer["lang"] = (int)ForegroundLanguage();
            return ScopeNote(answer);
        }
        // ---- [P2-RETRO] Telex sua dau khi quay lai tu cu ----------------------------------------
        // Bo dem rong va da "mo" (click/doi focus, phim dieu huong 0x21-0x28, Delete, Backspace lam bo dem
        // rong) + phim dau/bien am -> doc tu ben trai con tro (tran UiaKeyMs) va thay bang tu da them dau.
        // Space/Enter/Tab/dau cau/so dong co. Mac dinh tat cho toi khi backend gui typingretro 1.
        static volatile bool localTelexRetro;
        static readonly RetroGate retroGate = new RetroGate();
        const uint SMTO_BLOCK = 0x0001, SMTO_ABORTIFHUNG = 0x0002;
        [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, out int wp, out int lp, uint flags, uint timeout, out IntPtr result);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr wp, StringBuilder lp, uint flags, uint timeout, out IntPtr result);
        static Dictionary<string, object> TypingRetroRaw(string key)
        {
            localTelexRetro = key == "1";
            return new Dictionary<string, object> { { "ok", true }, { "on", localTelexRetro } };
        }
        // >>> RETRO_VERIFY
        // [RETRO-GENERAL] Chi sua tu cu khi chu truoc con tro la chu that. Placeholder CSS (::before) bi Chromium xuat thanh chu
        // trong TextPattern/Value va con tro bao SAU no (o trong) -> doc nham -> "õm"/bo dem nhiem. Name/HelpText chi dung de PHU QUYET.
        // caret/last = {x,y,w,h} (con tro thu gon; ky tu ngay trai con tro, hinh rong nhat), null = khong co.
        // value = null khi khong co ValuePattern; doc = chu ca o (<= 200 ky tu) hoac null khi dai hon/khong doc.
        static string RetroNorm(string s)
        {
            if (s == null) return "";
            var b = new System.Text.StringBuilder(s.Length);
            foreach (char c in s)
                if (!char.IsWhiteSpace(c) && c != '\uFFFC' && c != '\u200B' && c != '\u200C' && c != '\u200D' && c != '\uFEFF' && c != '\u2060') b.Append(c);
            return b.ToString();
        }
        static string RetroVeto(bool web, double[] caret, double[] last, string value, string doc, string name, string help)
        {
            if (value != null && doc != null && RetroNorm(value).Length == 0) return "value-empty";
            string d = RetroNorm(doc);
            if (d.Length > 0)
            {
                string n = RetroNorm(name), h = RetroNorm(help);
                if (n.Length > 0 && n.IndexOf(d, StringComparison.OrdinalIgnoreCase) >= 0) return "name";
                if (h.Length > 0 && h.IndexOf(d, StringComparison.OrdinalIgnoreCase) >= 0) return "help";
            }
            if (caret == null || last == null || caret.Length < 4 || last.Length < 4) return web ? "no-geometry" : null;
            double minH = Math.Min(caret[3], last[3]);
            double overlap = Math.Min(caret[1] + caret[3], last[1] + last[3]) - Math.Max(caret[1], last[1]);
            if (minH <= 0 || overlap < minH * 0.5) return "geometry";
            if (Math.Abs(last[0] + last[2] - caret[0]) > Math.Max(4.0, last[3] * 0.5)) return "geometry";
            return null;
        }
        // [RETRO-GENERAL live] Noi dung web (Chromium/Electron/WebView2): chi o van ban goc (<input>/<textarea>: co ValuePattern,
        // khong co con UIA, placeholder nam o HelpText) moi xac minh duoc chu that. contenteditable (Group/ComboBox/Edit role=textbox)
        // xuat placeholder CSS thanh chu, con tro bao ngay sau no, Value (neu co) = cung chu do -> khong xac minh duoc -> bo Retro.
        static string RetroWebVeto(bool web, bool hasValue, bool hasChildren)
        {
            return web && (!hasValue || hasChildren) ? "web-rich" : null;
        }
        // <<< RETRO_VERIFY
        // Tu ngay ben trai con tro: 1-8 chu, ben phai khong phai chu/so; null = khong doc duoc/khong an toan.
        static string RetroWord(string left, string right, bool atStart)
        {
            if (left == null) return null;
            if (!string.IsNullOrEmpty(right))
            {
                char r = right[0];
                if (char.IsLetterOrDigit(r) || r == '_' || (r >= '\u0300' && r <= '\u036f')) return null;
            }
            int i = left.Length;
            while (i > 0 && char.IsLetter(left[i - 1])) i--;
            int n = left.Length - i;
            if (n < 1 || n > 8 || (i == 0 && !atStart)) return null;
            if (i > 0)
            {
                char b = left[i - 1];
                if (char.IsDigit(b) || b == '_' || (b >= '\u0300' && b <= '\u036f')) return null;
            }
            return left.Substring(i);
        }
        // Chay trong UiaCall "retro": TextPattern, vung chon dung 1 va da thu gon; 9 ky tu ben trai (khong
        // vuot dau tai lieu) + 1 ky tu ben phai. Khong dung ValuePattern (khong biet vi tri con tro).
        static double[] RetroBox(System.Windows.Rect[] rs, bool widest)
        {
            if (rs == null || rs.Length == 0) return null;
            var r = rs[0];
            if (widest)
            {
                foreach (var x in rs) if (x.Width > r.Width) r = x;
                if (r.Width <= 1) return null;
            }
            return new[] { r.X, r.Y, r.Width, r.Height };
        }
        static string[] RetroUia(string rid)
        {
            try
            {
                var el = AutomationElement.FocusedElement;
                if (el == null || RidOf(el) != rid) return null;
                object p;
                if (!el.TryGetCurrentPattern(TextPattern.Pattern, out p)) return null;
                var tp = (TextPattern)p;
                // Khoi phuc sua dau lui Telex tren contenteditable (van giu RetroVeto chong placeholder ben duoi).
                var sel = tp.GetSelection();
                if (sel == null || sel.Length != 1 || sel[0] == null) return null;
                var caret = sel[0];
                if (caret.CompareEndpoints(TextPatternRangeEndpoint.Start, caret, TextPatternRangeEndpoint.End) != 0) return null;
                var doc = tp.DocumentRange;
                var left = caret.Clone();
                left.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -9);
                bool atStart = false;
                if (left.CompareEndpoints(TextPatternRangeEndpoint.Start, doc, TextPatternRangeEndpoint.Start) <= 0)
                {
                    left.MoveEndpointByRange(TextPatternRangeEndpoint.Start, doc, TextPatternRangeEndpoint.Start);
                    atStart = true;
                }
                var right = caret.Clone();
                right.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1);
                string l = left.GetText(40), rt = right.GetText(2);
                if (l == null || l.Length >= 40) return null;
                // [RETRO-GENERAL] Phu quyet khi khong xac minh duoc chu that (placeholder, o trong, hinh hoc lech).
                string docText = doc.GetText(201);
                if (docText != null && docText.Length > 200) docText = null;
                string value = null;
                if (docText != null && el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) value = ((ValuePattern)p).Current.Value;
                var one = caret.Clone();
                one.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1);
                var cur = el.Current;
                if (RetroVeto(cur.FrameworkId == "Chrome", RetroBox(caret.GetBoundingRectangles(), false),
                    RetroBox(one.GetBoundingRectangles(), true), value, docText, cur.Name, cur.HelpText) != null) return null;
                return new[] { l, rt ?? "", atStart ? "1" : "0" };
            }
            catch { return null; }
        }
        static string RetroLeft(LocalTypingTarget target)
        {
            IntPtr focus = target.focus;
            string cls = ClassName(focus);
            // Lop Edit thuan: EM_GETSEL va WM_GETTEXT cung dem CRLF. RichEdit dem khac nhau -> di UIA.
            if (EditCls(cls) && cls.IndexOf("richedit", StringComparison.OrdinalIgnoreCase) < 0)
            {
                var clock = Stopwatch.StartNew();
                int start, end;
                IntPtr res;
                if (SendMessageTimeout(focus, EM_GETSEL, out start, out end, SMTO_ABORTIFHUNG | SMTO_BLOCK, (uint)UiaKeyMs, out res) == IntPtr.Zero) return null;
                if (start != end || end < 0 || end > 1000000) return null;
                int budget = UiaKeyMs - (int)clock.ElapsedMilliseconds;
                if (budget <= 0) return null;
                var sb = new StringBuilder(end + 2);
                if (SendMessageTimeout(focus, WM_GETTEXT, new IntPtr(sb.Capacity), sb, SMTO_ABORTIFHUNG | SMTO_BLOCK, (uint)budget, out res) == IntPtr.Zero) return null;
                string s = sb.ToString();
                if (s.Length < end) return null;
                int from = Math.Max(0, end - 9);
                return RetroWord(s.Substring(from, end - from), s.Length > end ? s.Substring(end, 1) : "", from == 0);
            }
            string rid = target.rid;
            var got = UiaCall(() => RetroUia(rid), UiaKeyMs, (string[])null, "retro");
            return got == null ? null : RetroWord(got[0], got[1], got[2] == "1");
        }
        // 1 = da thay va nuot phim, 0 = phim di nhu cu (bo dem da nap left + phim), -1 = khong ap dung.
        static int RetroApply(LocalTypingTarget target, char typed)
        {
            string left = RetroLeft(target);
            if (left == null) return -1;
            string fixedWord;
            LocalTelex state;
            if (!LocalTelex.Retro(left, typed, out fixedWord, out state))
            {
                if (state == null) return -1;
                localTelex.Load(state);
                return 0;
            }
            if (seenLocalReset != System.Threading.Volatile.Read(ref localReset) ||
                !PlainLocalScope(System.Threading.Volatile.Read(ref localTypingTarget))) return -1;
            var batch = TelexBatch(left, fixedWord);
            if (batch.Length == 0) return -1;
            uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf(typeof(INPUT)));
            if (sent == 0) return -1;
            if (sent != batch.Length) { localTelex.Reset(); return 1; }
            localTelex.Load(state);
            return 1;
        }
        // Backspace dung so ky tu khac nhau + Unicode phan moi (dung chung cho go Telex thuong va sua tu cu).
        static INPUT[] TelexBatch(string before, string after)
        {
            int shared = 0;
            while (shared < Math.Min(before.Length, after.Length) && before[shared] == after[shared]) shared++;
            int backspaces = before.Length - shared;
            var batch = new INPUT[(backspaces + after.Length - shared) * 2];
            for (int i = 0; i < batch.Length / 2; i++)
            {
                bool remove = i < backspaces;
                for (int edge = 0; edge < 2; edge++)
                {
                    int at = i * 2 + edge;
                    batch[at].type = INPUT_KEYBOARD;
                    batch[at].u.ki = new KEYBDINPUT {
                        wVk = remove ? (ushort)8 : (ushort)0,
                        wScan = remove ? (ushort)0 : (ushort)after[shared + i - backspaces],
                        dwFlags = (remove ? 0u : KEYEVENTF_UNICODE) | (edge == 0 ? 0u : KEYEVENTF_KEYUP),
                        dwExtraInfo = LocalTypingMarker
                    };
                }
            }
            return batch;
        }
        // >>> TYPING_DICT_HOOK
        static TypingDictSnap typingDictSnap = TypingDictSnap.Empty;
        static readonly TypingDictEngine typingDict = new TypingDictEngine();
        static IntPtr clipPwFocus;
        static int dictAcceptHeld;
        static bool dictEnterUpSwallow,dictEnterExtended;
        const uint KEYEVENTF_EXTENDEDKEY = 1;
        static INPUT[] DictAppendEnter(INPUT[] batch,bool extended)
        {
            var all=new INPUT[batch.Length+2];Array.Copy(batch,all,batch.Length);
            for(int i=0;i<2;i++){
                all[batch.Length+i].type=INPUT_KEYBOARD;
                all[batch.Length+i].u.ki=new KEYBDINPUT{wVk=13,wScan=(ushort)MapVirtualKey(13,0),dwFlags=(extended?KEYEVENTF_EXTENDEDKEY:0u)|(i==0?0u:KEYEVENTF_KEYUP),dwExtraInfo=LocalTypingMarker};
            }return all;
        }
        static DictCtx DictContext(LocalTypingTarget target,bool inScope)
        {
            return new DictCtx{InScope=inScope && (target == null || !target.msaaOnly),Busy=InputBusy(),Password=target!=null&&target.focus==System.Threading.Volatile.Read(ref clipPwFocus),
                Ide=target!=null&&target.ide,Shift=(GetAsyncKeyState(0x10)&0x8000)!=0,Word=localTelex.Word,Now=Environment.TickCount};
        }
        static void SendDictEvent(string ev)
        {
            System.Threading.ThreadPool.QueueUserWorkItem(_=>{try{EmitLine(ev);}catch(System.IO.IOException){}catch(ObjectDisposedException){}});
        }
        static bool DictRun(DictAction a)
        {
            if(a==null)return false;
            if(a.Kind==DictKind.Pass){if(a.Event!=null)SendDictEvent(a.Event);return false;}
            if(a.Kind==DictKind.Replace){
                var batch=TelexBatch(a.Before,a.After);if(a.ReplayEnter)batch=DictAppendEnter(batch,dictEnterExtended);
                if(batch.Length>0){uint sent=SendInput((uint)batch.Length,batch,Marshal.SizeOf(typeof(INPUT)));
                    if(sent!=batch.Length){if(a.ReplayEnter&&sent>0)typingDict.enterPartial++;localTelex.Reset();typingDict.OnReset();return sent!=0;}
                }
            }
            if(a.ResetTelex)localTelex.Reset();if(a.Event!=null)SendDictEvent(a.Event);return true;
        }
        static Dictionary<string,object> TypingDictSetRaw(string text)
        {
            var s=TypingDictSnap.Parse(text);System.Threading.Volatile.Write(ref typingDictSnap,s);
            return new Dictionary<string,object>{{"ok",true},{"v",s.Version},{"on",s.On},{"auto",s.AutoTo.Length},{"suggest",s.SuggestTo.Length},{"words",s.Words.Length}};
        }
        static string TypingDictStatRaw(string id)
        {
            var s=System.Threading.Volatile.Read(ref typingDictSnap);var t=System.Threading.Volatile.Read(ref localTypingTarget);
            return "{\"id\":\""+Esc(id)+"\",\"ok\":true,\"v\":"+s.Version+",\"on\":"+(s.On?"true":"false")+",\"ide\":"+(t!=null&&t.ide?1:0)+
                ",\"auto\":"+s.AutoTo.Length+",\"suggest\":"+s.SuggestTo.Length+",\"words\":"+s.Words.Length+","+typingDict.StatJson()+"}";
        }
        static string TypingDictBatchRaw(string id,string key,string text)
        {
            if(Environment.GetEnvironmentVariable("MITI_ENABLE_ACC_LAB")!="1")return Obj(id,new Dictionary<string,object>{{"ok",false},{"error","disabled"}});
            var p=(text??"").Split('\t');if(p.Length!=2||p[0].Length>24||p[1].Length>24)return Obj(id,new Dictionary<string,object>{{"ok",false}});
            var batch=TelexBatch(p[0],p[1]);if(key=="1")batch=DictAppendEnter(batch,false);
            var items=new List<string>();foreach(var x in batch){var k=x.u.ki;items.Add(Obj(null,new Dictionary<string,object>{{"vk",k.wVk},{"scan",k.wScan},{"up",(k.dwFlags&KEYEVENTF_KEYUP)!=0},{"unicode",(k.dwFlags&KEYEVENTF_UNICODE)!=0},{"ext",(k.dwFlags&KEYEVENTF_EXTENDEDKEY)!=0},{"marker",k.dwExtraInfo==LocalTypingMarker}}));}
            return "{\"id\":\""+Esc(id)+"\",\"ok\":true,\"items\":["+string.Join(",",items)+"]}";
        }
        // <<< TYPING_DICT_HOOK
        static bool RunLocalKey(HookKey key, int message)
        {
            int reset = System.Threading.Volatile.Read(ref localReset);
            if (seenLocalReset != reset) { localTelex.Reset(); typingDict.OnReset(); seenLocalReset = reset; retroGate.OnReset(Environment.TickCount); } // click/focus: da xay ra truoc phim nay
            var target = System.Threading.Volatile.Read(ref localTypingTarget);
            if (message != 0x100 || !PlainLocalScope(target) ||
                (GetAsyncKeyState(0x11) & 0x8000) != 0 || (GetAsyncKeyState(0x12) & 0x8000) != 0 ||
                (GetAsyncKeyState(0x5B) & 0x8000) != 0 || (GetAsyncKeyState(0x5C) & 0x8000) != 0)
            {
                if (message == 0x100 || message == 0x104)
                {
                    localTelex.Reset(); typingDict.OnReset();
                    retroGate.OnBlockedKey(key.vk, Environment.TickCount); // Ctrl+mui ten van la dieu huong
                }
                return false;
            }
            if ((key.flags & 0x10) == 0 && ((key.vk >= 65 && key.vk <= 90) || key.vk == 32))
            {
                long now = Stopwatch.GetTimestamp();
                System.Threading.Interlocked.Exchange(ref target.keyAt, now);
                if (now - lastTypingPulse >= Stopwatch.Frequency * 85 / 1000)
                {
                    lastTypingPulse = now;
                    SendTabEvent("typing-key", 0);
                }
            }
            var dictSnap = System.Threading.Volatile.Read(ref typingDictSnap);
            dictEnterExtended = (key.flags & 1) != 0;
            if (!target.msaaOnly && DictRun(typingDict.OnKey((int)key.vk, DictContext(target,true), dictSnap))) {
                if(key.vk==32||key.vk==39)dictAcceptHeld=(int)key.vk;
                if(key.vk==32){ResetSpaceTap();spaceAfterWord=false;lastNonSpaceVk=0;}
                if(key.vk==13)dictEnterUpSwallow=true;return true;
            }
            if (key.vk == 8) { localTelex.Backspace(); retroGate.OnBackspace(localTelex.Word.Length == 0, Environment.TickCount); return false; }
            if (key.vk == 0x10 || key.vk == 0xA0 || key.vk == 0xA1) return false;
            if (key.vk < 65 || key.vk > 90) { localTelex.Reset(); retroGate.OnOtherKey(key.vk, Environment.TickCount); return false; }
            bool upper = ((GetAsyncKeyState(0x10) & 0x8000) != 0) ^ ((GetKeyState(0x14) & 1) != 0);
            char typed = (char)(key.vk + (upper ? 0 : 32));
            if (!target.msaaOnly && typingDict.RawBypass) { localTelex.Reset(); return false; }
            if (!target.msaaOnly) typingDict.OnLetterRaw(typed);
            // Phim den ngay sau khi mo co (< 40 ms) co the toi truoc khi app kip doi con tro: khong doc.
            if (!target.msaaOnly && retroGate.Take(typed, localTelexRetro, localTelex.Word.Length == 0, target.java, Environment.TickCount))
            {
                int handled = RetroApply(target, typed);
                if (handled == 1) return true;
                if (handled == 0) return false;
            }
            string before = localTelex.Word, after = localTelex.Push(typed);
            if (after == before + typed)
            {
                if (!target.msaaOnly) DictRun(typingDict.AfterLetter(after, DictContext(target,true), dictSnap));
                return false;
            }
            if (seenLocalReset != System.Threading.Volatile.Read(ref localReset) ||
                !PlainLocalScope(System.Threading.Volatile.Read(ref localTypingTarget)))
            {
                localTelex.Reset();
                return false;
            }
            var batch = TelexBatch(before, after);
            if (batch.Length == 0) return true;
            uint sent = SendInput((uint)batch.Length, batch, Marshal.SizeOf(typeof(INPUT)));
            if (sent != batch.Length) { localTelex.Reset(); typingDict.OnReset(); }
            else if (!target.msaaOnly) DictRun(typingDict.AfterLetter(after, DictContext(target,true), dictSnap));
            return sent != 0;
        }


        sealed class TabTarget
        {
            public long revision, deadline;
            public IntPtr top, focus;
        }
        static TabTarget armedTab, replayTab;
        static TabTarget pressedTab;
        static readonly IntPtr TabReplayMarker = new IntPtr(0x4d695462);
        static readonly System.Threading.ManualResetEvent tabReady = new System.Threading.ManualResetEvent(false);
        static System.Threading.Thread tabThread;
        static volatile bool tabHookInstalled;
        static readonly LowLevelKeyProc TabHook = OnTabKey;
        static readonly System.IO.TextWriter pinOutput = System.IO.TextWriter.Synchronized(
            new System.IO.StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });

        public static void EmitLine(string line) { pinOutput.WriteLine(line); }

        [StructLayout(LayoutKind.Sequential)]
        struct HookKey { public uint vk, scan, flags, time; public IntPtr info; }
        delegate IntPtr LowLevelKeyProc(int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll", SetLastError = true)]
        static extern IntPtr SetWindowsHookEx(int id, LowLevelKeyProc callback, IntPtr module, uint thread);
        [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
        [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

        static bool TabScope(TabTarget target)
        {
            return target != null && GetForegroundWindow() == target.top && FocusOf(target.top) == target.focus &&
                TypingLanguage() && !ModsDown();
        }

        static void SendTabEvent(string name, long revision)
        {
            SendTabEvent(name, revision, null, null);
        }

        // [TYPING-TRIGGER] Ban mo rong: kem nguon kich hoat + ly do (khong ten app/noi dung o) de backend
        // ghi `typing manual trigger ...` moi lan bam phim, ke ca luc scope chua kip do (uia-timeout).
        static void SendTabEvent(string name, long revision, string shortcut, string reason)
        {
            string extra = shortcut == null ? "" : ",\"shortcut\":\"" + shortcut + "\",\"reason\":\"" + (reason ?? "") + "\"";
            System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                try { EmitLine("{\"event\":\"" + name + "\",\"revision\":" + revision + extra + "}"); }
                catch (System.IO.IOException) { }
                catch (ObjectDisposedException) { }
            });
        }

        static readonly DateTime UnixEpoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        static void SendMicEvent(string name)
        {
            long ts = (long)(DateTime.UtcNow - UnixEpoch).TotalMilliseconds;
            System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                try { EmitLine("{\"event\":\"" + name + "\",\"ts\":" + ts.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}"); }
                catch (System.IO.IOException) { }
                catch (ObjectDisposedException) { }
            });
        }

        static IntPtr OnTabKey(int code, IntPtr message, IntPtr data)
        {
            if (code >= 0 && micWatchOn)
            {
                int mmsg = message.ToInt32();
                bool mdown = mmsg == 0x100 || mmsg == 0x104;
                bool mup = mmsg == 0x101 || mmsg == 0x105;
                if (mdown || mup)
                {
                    var mk = (HookKey)Marshal.PtrToStructure(data, typeof(HookKey));
                    bool minj = (mk.flags & 0x10) != 0 || mk.info == TabReplayMarker || mk.info == LocalTypingMarker;
                    string mev = micWatcher.Feed((int)mk.vk, mdown, mup, minj, vk => (GetAsyncKeyState(vk) & 0x8000) != 0);
                    if (mev != null) SendMicEvent(mev);
                }
            }
            var arm = System.Threading.Volatile.Read(ref armedTab);
            if (code >= 0 && (message.ToInt32() == 0x100 || message.ToInt32() == 0x104))
            {
                // [JB-SAFE] Remember the last physical key so a JetBrains paste never runs over fresh typing.
                var k0 = (HookKey)Marshal.PtrToStructure(data, typeof(HookKey));
                if ((k0.flags & 0x10) == 0 && k0.info != TabReplayMarker && k0.info != LocalTypingMarker)
                {
                    System.Threading.Volatile.Write(ref realKeyTick, Environment.TickCount);
                    // [P5-RADIAL] Ctrl+C that (bo lap phim khi giu C) cho double_copy; Esc dong menu khi dang hien.
                    if (k0.vk == 0x43)
                    {
                        bool repeat = ccDown;
                        ccDown = true;
                        if (clipWatchOn && !repeat && (GetAsyncKeyState(0x11) & 0x8000) != 0 && (GetAsyncKeyState(0x12) & 0x8000) == 0)
                        {
                            System.Threading.Volatile.Write(ref ccPrev, System.Threading.Volatile.Read(ref ccLast));
                            System.Threading.Volatile.Write(ref ccLast, Environment.TickCount);
                        }
                    }
                    if (k0.vk == 0x1B && RadialArmed())
                    {
                        System.Threading.Volatile.Write(ref radialArmUntil, 0);
                        radialEscDown = true;
                        SendTabEvent("radial-esc", 0);
                        return new IntPtr(1);
                    }
                }
            }
            if (code >= 0 && (message.ToInt32() == 0x101 || message.ToInt32() == 0x105))
            {
                var k1 = (HookKey)Marshal.PtrToStructure(data, typeof(HookKey));
                if ((k1.flags & 0x10) == 0 && k1.info != TabReplayMarker && k1.info != LocalTypingMarker)
                {
                    if (k1.vk == 0x43) ccDown = false;
                    if (k1.vk == 0x1B && radialEscDown) { radialEscDown = false; return new IntPtr(1); }
                }
            }
            if (code >= 0 && (arm != null || pressedTab != null || localTypingEnabled || System.Threading.Volatile.Read(ref manualKeys) != null || manualKeyDown != null || imeChordOn))
            {
                int msg = message.ToInt32();
                var key = (HookKey)Marshal.PtrToStructure(data, typeof(HookKey));
                if (imeChordOn && imeChord.Feed((int)key.vk, msg == 0x100 || msg == 0x104, msg == 0x101 || msg == 0x105,
                        (key.flags & 0x10) != 0 || key.info == TabReplayMarker || key.info == LocalTypingMarker))
                    SendTabEvent("typing-ime-toggle", 0);
                if (key.info != TabReplayMarker && key.info != LocalTypingMarker)
                {
                    const int Tab = 9, KeyDown = 0x100, KeyUp = 0x101, SysKeyDown = 0x104, SysKeyUp = 0x105;
                    bool down = msg == KeyDown || msg == SysKeyDown;
                    bool up = msg == KeyUp || msg == SysKeyUp;
                    if(dictAcceptHeld==(int)key.vk){if(up)dictAcceptHeld=0;return new IntPtr(1);}
                    // Space acceptance must run BEFORE the double-Space gesture sees the key.
                    bool dictSpaceRan=localTypingEnabled&&key.vk==32&&down;
                    if(dictSpaceRan&&RunLocalKey(key,msg))return new IntPtr(1);
                    if (HandleManualKey((int)key.vk, down, up) || DoubleSpace((int)key.vk, down, up))
                        return new IntPtr(1);
                    if (key.vk == Tab && pressedTab != null)
                    {
                        if (msg == KeyUp || msg == SysKeyUp)
                        {
                            var pressed = pressedTab;
                            pressedTab = null;
                            pressed.deadline = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 2;
                            System.Threading.Volatile.Write(ref replayTab, pressed);
                            SendTabEvent("typing-tab", pressed.revision);
                        }
                        return new IntPtr(1);
                    }
                    bool modifier = key.vk == 0x10 || key.vk == 0x11 || key.vk == 0x12 ||
                        (key.vk >= 0xA0 && key.vk <= 0xA5) || key.vk == 0x5B || key.vk == 0x5C;
                    if (arm != null && !modifier && (msg == KeyDown || msg == SysKeyDown) &&
                        System.Threading.Interlocked.CompareExchange(ref armedTab, null, arm) == arm)
                    {
                        if (key.vk == Tab && msg == KeyDown && Stopwatch.GetTimestamp() <= arm.deadline && TabScope(arm))
                        {
                            pressedTab = arm;
                            return new IntPtr(1);
                        }
                        SendTabEvent("typing-tab-dismissed", arm.revision);
                    }
                    if(key.vk==13 && dictEnterUpSwallow && up) {dictEnterUpSwallow=false;return new IntPtr(1);}
                    if(key.vk==13 && down)dictEnterUpSwallow=false;
                    if (localTypingEnabled && !dictSpaceRan && RunLocalKey(key, msg)) return new IntPtr(1);
                }
            }
            return CallNextHookEx(IntPtr.Zero, code, message, data);
        }

        // End each message pump on its own STA before PowerShell unloads the
        // managed callbacks. Keep the clipboard host alive until input drains.
        static volatile bool workerStopping;
        public static bool ShutdownWorker(int budgetMs)
        {
            var clock = Stopwatch.StartNew();
            Func<int> remaining = () => Math.Max(0, budgetMs - (int)clock.ElapsedMilliseconds);
            workerStopping = true;
            var hooks = tabThread;
            var shimmer = shimmerThread;
            if (shimmer != null && shimmerReady.WaitOne(Math.Min(200, remaining())))
            {
                try { shimmerForm.BeginInvoke((Action)System.Windows.Forms.Application.ExitThread); } catch { }
            }
            bool stopped = hooks == null || hooks.Join(Math.Min(500, remaining()));
            bool drained = InputDrain(remaining());
            var host = clipHost;
            if (drained && host != null)
            {
                try { host.Run(System.Windows.Forms.Application.ExitThread, Math.Min(200, remaining())); } catch { }
                if (clipThread != null) stopped &= clipThread.Join(remaining());
            }
            if (shimmer != null) stopped &= shimmer.Join(remaining());
            return stopped && drained;
        }
        static void StartTabHook()
        {
            if (workerStopping || tabThread != null) return;
            tabThread = new System.Threading.Thread(() => {
                var hook = SetWindowsHookEx(13, TabHook, GetModuleHandle(null), 0);
                tabHookInstalled = hook != IntPtr.Zero;
                IntPtr pointer = tabHookInstalled ? SetWindowsHookEx(14, LocalPointerHook, GetModuleHandle(null), 0) : IntPtr.Zero;
                IntPtr focus = tabHookInstalled ? SetWinEventHook(0x8005, 0x8005, IntPtr.Zero, LocalFocusHook, 0, 0, 0) : IntPtr.Zero;
                localHooksReady = tabHookInstalled && pointer != IntPtr.Zero && focus != IntPtr.Zero;
                tabReady.Set();
                if (!tabHookInstalled) return;
                var dictTimer=new System.Windows.Forms.Timer{Interval=15};
                dictTimer.Tick+=(sender,args)=>{
                    var target=System.Threading.Volatile.Read(ref localTypingTarget);
                    var ctx=DictContext(target,localTypingEnabled&&PlainLocalScope(target));
                    ctx.CtrlAlt=(GetAsyncKeyState(0x11)&0x8000)!=0||(GetAsyncKeyState(0x12)&0x8000)!=0||
                        (GetAsyncKeyState(0x5B)&0x8000)!=0||(GetAsyncKeyState(0x5C)&0x8000)!=0;
                    DictRun(typingDict.Tick(ctx,System.Threading.Volatile.Read(ref typingDictSnap)));
                };
                dictTimer.Start();
                // [FIX-MOUSE] Nhip 15 ms de khong tre khi giu/tha nut chut lam PTT.
                var mouseTimer = new System.Windows.Forms.Timer { Interval = 15 };
                mouseTimer.Tick += (sender, args) => {
                    if (workerStopping) { System.Windows.Forms.Application.ExitThread(); return; }
                    try { MicMousePoll(); } catch { }
                };
                mouseTimer.Start();
                try { if (!workerStopping) System.Windows.Forms.Application.Run(); }
                finally
                {
                    localHooksReady = false;
                    tabHookInstalled = false;
                    if (focus != IntPtr.Zero) UnhookWinEvent(focus);
                    if (pointer != IntPtr.Zero) UnhookWindowsHookEx(pointer);
                    UnhookWindowsHookEx(hook);
                    mouseTimer.Stop(); mouseTimer.Dispose();
                    dictTimer.Stop();dictTimer.Dispose();
                }
            });
            tabThread.IsBackground = true;
            tabThread.SetApartmentState(System.Threading.ApartmentState.STA);
            tabThread.Start();
        }

        static Dictionary<string, object> InlineTabRaw(string cmd, string key)
        {
            var result = new Dictionary<string, object> { { "ok", false } };
            if (cmd == "typingtabdisarm")
            {
                System.Threading.Volatile.Write(ref armedTab, null);
                result["ok"] = true;
                return result;
            }
            if (cmd == "typingtabpass")
            {
                var previous = System.Threading.Volatile.Read(ref replayTab);
                if (previous == null || key != previous.revision.ToString() ||
                    System.Threading.Interlocked.CompareExchange(ref replayTab, null, previous) != previous ||
                    previous.deadline < Stopwatch.GetTimestamp() || !DesktopOk() || !TabScope(previous)) return result;
                var inputs = new INPUT[2];
                for (int i = 0; i < inputs.Length; i++)
                {
                    inputs[i].type = INPUT_KEYBOARD;
                    inputs[i].u.ki = new KEYBDINPUT { wVk = 9, dwFlags = i == 0 ? 0u : KEYEVENTF_KEYUP, dwExtraInfo = TabReplayMarker };
                }
                result["ok"] = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT))) == 2;
                return result;
            }
            var target = inlineTarget;
            if (target == null || key != target.revision.ToString()) return result;
            var next = new TabTarget { revision = target.revision, top = new IntPtr(target.top), focus = new IntPtr(target.focus),
                deadline = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 15 };
            if (!DesktopOk() || !TabScope(next)) return result;
            StartTabHook();
            if (!tabReady.WaitOne(350) || !tabHookInstalled || !TabScope(next)) return result;
            System.Threading.Volatile.Write(ref armedTab, next);
            result["ok"] = true;
            return result;
        }


        // The armed editor is bound to one focused field. Keep the document and caret in the
        // worker; only return the current paragraph prefix and its revision to Electron.
        class InlineTarget
        {
            public long top, focus, revision, editVersion, field;
            public string rid, value, prefix;
            public int nativeCaret, x, y, paragraphStart = -1, fx, fy, fw, fh;
            public bool caretKnown, atParagraphEnd;
            public TextPatternRange caret, range;
            // Space x2 queue: the exact text handed to Gemini/Muse for this request.
            public string segment;
            public bool isSegment;
            public DateTime armedAt;
            // [MUSE-LATENCY-SEGMENT] where the segment sat when armed + the 16 chars before it (tells repeats apart).
            public int segAt = -1;
            public string segCtx;
            public ShimmerShot shimmer;
            // [DICT-SHIMMER] Chỉ phục vụ lớp Shimmer của luồng dictation (không phải anchor sửa
            // Space×2); ShimmerStop được phép xoá khỏi manualTargets ngay khi hết hiệu ứng.
            public bool shimmerOnly;
        }
        static InlineTarget inlineTarget;
        static long inlineRevision, inlineField;
        const int InlineLimit = 4001, InlineReplacementLimit = 200000;
        [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref POINT point);

        static InlineTarget ReadInline(InlineTarget binding, bool fullField = false)
        {
            return UiaCall(() => ReadInlineCore(binding, fullField), UiaCmdMs, (InlineTarget)null, "readinline");
        }
        // Chay trong UiaCall "readinline" (da co tran), nen goi GetSelection truc tiep.
        static InlineTarget ReadInlineCore(InlineTarget binding, bool fullField)
        {
            if (!DesktopOk()) return null;
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero || (binding != null && fg.ToInt64() != binding.top)) return null;
            IntPtr focus = FocusOf(fg);
            if (focus == IntPtr.Zero || (binding != null && focus.ToInt64() != binding.focus)) return null;
            uint pid;
            GetWindowThreadProcessId(fg, out pid);
            if (pid == 0 || IsElevated(pid) || IsPasswordCls(focus)) return null;
            string exe = ExeOf(pid);
            if (string.Equals(exe, "MiTi Flow.exe", StringComparison.OrdinalIgnoreCase)) return null;
            var el = Focused();
            string rid = RidOf(el);
            if (el == null || string.IsNullOrEmpty(rid) || !el.Current.HasKeyboardFocus ||
                !el.Current.IsEnabled || el.Current.IsPassword || el.Current.IsOffscreen ||
                (binding != null && binding.rid != rid)) return null;
            if (UnsafeTypingField(el, exe) || (fullField && !WritableTypingField(el, focus))) return null;
            var next = new InlineTarget { top = fg.ToInt64(), focus = focus.ToInt64(), rid = rid, nativeCaret = -1 };
            System.Windows.Rect box = el.Current.BoundingRectangle;
            var gui = new GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO)) };
            if (ReviewNativePid(next.top, next.focus) != 0)
            {
                next.value = ReviewNativeValue(new ReviewAnchor { top = next.top, focus = next.focus, nativePid = pid });
                if (next.value == null) return null;
                if (fullField) return FieldStillFocused(next) ? FieldBox(next, box) : null;
                int start, end;
                SendMessage(focus, EM_GETSEL, out start, out end);
                if (end < 0 || end > next.value.Length) return null;
                if (start == end)
                {
                    next.nativeCaret = end;
                    string left = next.value.Substring(Math.Max(0, end - InlineLimit), Math.Min(end, InlineLimit));
                    next.prefix = CurrentLine(left);
                    if (next.prefix != null) next.paragraphStart = end - next.prefix.Length;
                    next.atParagraphEnd = end == next.value.Length || IsParagraphBreak(next.value[end]);
                }
                if (GetGUIThreadInfo(0, out gui) && gui.hwndCaret != IntPtr.Zero)
                {
                    var point = new POINT { x = gui.rcCaret.left, y = gui.rcCaret.bottom };
                    if (ClientToScreen(gui.hwndCaret, ref point))
                    {
                        box = new System.Windows.Rect(point.x, point.y, 1, 1);
                        next.caretKnown = true;
                    }
                }
            }
            else
            {
                object p;
                if (!el.TryGetCurrentPattern(TextPattern.Pattern, out p)) return null;
                var pattern = (TextPattern)p;
                var document = pattern.DocumentRange;
                object writable = document.GetAttributeValue(TextPattern.IsReadOnlyAttribute);
                if (!object.Equals(writable, false) && !Inspect(el).editable) return null;
                if (object.Equals(writable, true)) return null;
                next.value = document.GetText(fullField ? ManualFieldLimit + 1 : 200001);
                if (next.value == null || next.value.Length > 200000) return null;
                if (fullField) return FieldStillFocused(next) ? FieldBox(next, box) : null;
                var selection = pattern.GetSelection();
                if (selection.Length == 1 && selection[0].CompareEndpoints(TextPatternRangeEndpoint.Start,
                        selection[0], TextPatternRangeEndpoint.End) == 0)
                {
                    next.caret = selection[0].Clone();
                    if (!RangeInsideDocument(next.caret, document))
                    {
                        // Chromium can place an end-of-field caret on the trailing virtual line break.
                        if (next.caret.CompareEndpoints(TextPatternRangeEndpoint.Start, document, TextPatternRangeEndpoint.End) < 0)
                            return null;
                        if (!VirtualTypingEnd(next.caret, document)) return null;
                        next.caret = document.Clone();
                        next.caret.MoveEndpointByRange(TextPatternRangeEndpoint.Start, document, TextPatternRangeEndpoint.End);
                    }
                    var following = document.Clone();
                    following.MoveEndpointByRange(TextPatternRangeEndpoint.Start, next.caret, TextPatternRangeEndpoint.End);
                    string right = following.GetText(2);
                    next.atParagraphEnd = right.Length == 0 || IsParagraphBreak(right[0]);

                    // In Chromium, moving a caret backwards by characters can enter the surrounding
                    // accessibility tree. Build the prefix from the editable document's own start.
                    var prefixRange = document.Clone();
                    prefixRange.MoveEndpointByRange(TextPatternRangeEndpoint.End, next.caret, TextPatternRangeEndpoint.End);
                    if (!RangeInsideDocument(prefixRange, document)) return null;
                    string raw = prefixRange.GetText(200001);
                    if (raw == null || !next.value.StartsWith(raw, StringComparison.Ordinal)) return null;
                    string line = CurrentLine(raw);
                    next.prefix = line;
                    if (line != null)
                    {
                        next.paragraphStart = raw.Length - line.Length;
                        var paragraph = next.paragraphStart == 0 ? prefixRange : next.caret.Clone();
                        if (next.paragraphStart != 0 && line.Length > 0)
                        {
                            int characters = new System.Globalization.StringInfo(line).LengthInTextElements;
                            paragraph.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -characters);
                        }
                        if (!RangeInsideDocument(paragraph, document) ||
                            paragraph.CompareEndpoints(TextPatternRangeEndpoint.End, next.caret, TextPatternRangeEndpoint.End) != 0 ||
                            paragraph.GetText(InlineLimit + 1) != line) return null;
                        next.range = paragraph;
                    }
                    var rects = next.caret.GetBoundingRectangles();
                    if (rects.Length > 0 && !rects[0].IsEmpty)
                    {
                        box = rects[0];
                        next.caretKnown = true;
                    }
                    // Several browser editors return no rectangle for a zero-length range.
                    else
                    {
                        var neighbor = next.caret.Clone();
                        bool fromLeft = neighbor.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1) < 0;
                        if (!fromLeft) neighbor.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1);
                        var bounds = RangeInsideDocument(neighbor, document)
                            ? neighbor.GetBoundingRectangles() : new System.Windows.Rect[0];
                        if (bounds.Length > 0 && !bounds[0].IsEmpty)
                        {
                            var anchor = fromLeft ? bounds[bounds.Length - 1] : bounds[0];
                            box = new System.Windows.Rect(fromLeft ? anchor.Right : anchor.Left, anchor.Top, 1, anchor.Height);
                            next.caretKnown = true;
                        }
                    }
                }
            }
            if (GetForegroundWindow() != fg || FocusOf(fg) != focus || RidOf(Focused()) != rid) return null;
            if (!box.IsEmpty) { next.x = (int)box.Left; next.y = (int)box.Bottom; }
            return next;
        }

        static InlineTarget FieldBox(InlineTarget target, System.Windows.Rect box)
        {
            if (!box.IsEmpty) { target.fx = (int)box.Left; target.fy = (int)box.Top; target.fw = (int)box.Width; target.fh = (int)box.Height; }
            return target;
        }

        static bool RangeInsideDocument(TextPatternRange range, TextPatternRange document)
        {
            return range.CompareEndpoints(TextPatternRangeEndpoint.Start, document, TextPatternRangeEndpoint.Start) >= 0 &&
                range.CompareEndpoints(TextPatternRangeEndpoint.End, document, TextPatternRangeEndpoint.End) <= 0;
        }

        static bool VirtualTypingEnd(TextPatternRange range, TextPatternRange document)
        {
            var gap = document.Clone();
            gap.MoveEndpointByRange(TextPatternRangeEndpoint.Start, document, TextPatternRangeEndpoint.End);
            gap.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.End);
            string boundary = gap.GetText(3);
            return boundary != null && boundary.Length <= 2 &&
                boundary.TrimEnd('\r', '\n', '\u2028', '\u2029').Length == 0;
        }

        static bool TypingSelectionMatches(TextPatternRange selected, TextPatternRange expected,
            TextPatternRange document, string text)
        {
            if (selected.CompareEndpoints(TextPatternRangeEndpoint.Start, expected, TextPatternRangeEndpoint.Start) != 0)
                return false;
            if (selected.CompareEndpoints(TextPatternRangeEndpoint.End, expected, TextPatternRangeEndpoint.End) != 0)
            {
                if (expected.CompareEndpoints(TextPatternRangeEndpoint.End, document, TextPatternRangeEndpoint.End) != 0 ||
                    selected.CompareEndpoints(TextPatternRangeEndpoint.End, document, TextPatternRangeEndpoint.End) < 0 ||
                    !VirtualTypingEnd(selected, document)) return false;
                selected = selected.Clone();
                selected.MoveEndpointByRange(TextPatternRangeEndpoint.End, document, TextPatternRangeEndpoint.End);
            }
            return RangeInsideDocument(selected, document) && selected.GetText(InlineLimit + 1) == text;
        }

        static bool IsParagraphBreak(char c) { return c == '\r' || c == '\n' || c == '\u2028' || c == '\u2029'; }

        static string CurrentLine(string raw)
        {
            int newline = raw.LastIndexOfAny(new char[] { '\r', '\n', '\u2028', '\u2029' });
            string line = raw.Substring(newline + 1);
            return line.Length < InlineLimit ? line : null;
        }

        static bool SameCaret(InlineTarget first, InlineTarget second)
        {
            if (first.nativeCaret >= 0 || second.nativeCaret >= 0) return first.nativeCaret == second.nativeCaret;
            if (first.caret == null || second.caret == null) return first.caret == null && second.caret == null;
            return first.caret.CompareEndpoints(TextPatternRangeEndpoint.Start, second.caret, TextPatternRangeEndpoint.Start) == 0;
        }

        static void RestoreTypingCaret(InlineTarget next, TextPatternRange selection, int length)
        {
            IntPtr fg = new IntPtr(next.top), focus = new IntPtr(next.focus);
            if (GetForegroundWindow() != fg || FocusOf(fg) != focus || RidOf(Focused()) != next.rid) return;
            if (next.nativeCaret >= 0)
            {
                int start, end;
                SendMessage(focus, EM_GETSEL, out start, out end);
                if (start == next.nativeCaret - length && end == next.nativeCaret &&
                    ReviewNativeValue(new ReviewAnchor { top = next.top, focus = next.focus,
                        nativePid = ReviewNativePid(next.top, next.focus) }) == next.value)
                    SendMessage(focus, EM_SETSEL, new IntPtr(next.nativeCaret), new IntPtr(next.nativeCaret));
                return;
            }
            object obj;
            var el = Focused();
            if (el == null || !el.TryGetCurrentPattern(TextPattern.Pattern, out obj)) return;
            var pattern = (TextPattern)obj;
            var current = SelOf(pattern);
            var document = pattern.DocumentRange;
            if (current.Length == 1 && document.GetText(200001) == next.value &&
                TypingSelectionMatches(current[0], selection, document, next.prefix.Substring(next.prefix.Length - length)))
                next.caret.Select();
        }

        // Space x2 requests waiting for Gemini/Muse, keyed by revision (oldest first in the backend queue).
        static Dictionary<long, InlineTarget> manualTargets = new Dictionary<long, InlineTarget>();
        const int ManualQueueLimit = 4;

        // >>> MANUAL_SEGMENT
        // [MUSE-LATENCY-SEGMENT] Space x2 only sends the new segment around the caret (<= 600 chars) plus
        // <= 2 sentences (<= 240 chars) of read-only context; never a whole long field. Pure string helpers:
        // manual-segment.test.ps1 compiles this block (with SegTrim/SegmentPlan/FindDraftSpan) on its own.
        class ManualBaseline { public long top, focus; public string rid, ctx; public int end; public DateTime at; }
        const int ManualSegmentMax = 1800, ManualContextMax = 240, ManualBaseCtxLen = 16, ManualFieldLimit = 200000;
        const int ManualBaselineMinutes = 30, ManualCaretMs = 300;
        static bool MsBreak(char c) { return c == '\r' || c == '\n' || c == '\u2028' || c == '\u2029'; }
        static bool MsSpace(char c) { return c == ' ' || c == '\t' || c == '\u00a0' || c == '\u200b' || c == '\ufeff' || MsBreak(c); }
        static bool MsEnd(char c) { return c == '.' || c == '!' || c == '?' || c == '\u2026'; }
        static bool MsClose(char c) { return c == '"' || c == '\'' || c == ')' || c == ']' || c == '\u201d' || c == '\u2019' || c == '\u00bb'; }
        // Length-preserving normalisation: offsets stay valid in the original string.
        static string MsNorm(string s)
        {
            var a = s.ToCharArray();
            for (int i = 0; i < a.Length; i++) { if (a[i] == '\u00a0') a[i] = ' '; else if (MsBreak(a[i])) a[i] = '\n'; }
            return new string(a);
        }
        // Position i (a non-space char) starts a sentence: field start, after a line break, or after . ! ? … + space.
        static bool MsSentenceStart(string v, int i)
        {
            if (i <= 0) return true;
            if (MsBreak(v[i - 1])) return true;
            if (!MsSpace(v[i - 1])) return false;
            int k = i - 1;
            while (k >= 0 && MsSpace(v[k]) && !MsBreak(v[k])) k--;
            if (k < 0 || MsBreak(v[k])) return true;
            while (k >= 0 && MsClose(v[k])) k--;
            return k >= 0 && MsEnd(v[k]);
        }
        // End of the sentence the caret is in (stays on its line); the caret itself when it follows a finished sentence.
        static int MsSentenceEnd(string v, int c)
        {
            int n = v.Length;
            if (c >= n) return n;
            int k = c;
            while (k < n && MsSpace(v[k]) && !MsBreak(v[k])) k++;
            if (k >= n || MsBreak(v[k])) return c;
            if (k > 0 && MsSentenceStart(v, k)) return c;
            for (int i = c; i < n; i++)
            {
                if (MsBreak(v[i])) return i;
                if (MsEnd(v[i]))
                {
                    int j = i + 1;
                    while (j < n && (MsEnd(v[j]) || MsClose(v[j]))) j++;
                    if (j >= n || MsSpace(v[j])) return j;
                }
            }
            return n;
        }
        // Longer than max: drop the oldest text, starting at a sentence start (else a word start).
        static int MsCapStart(string v, int s, int e, int max)
        {
            if (e - s <= max) return s;
            int from = e - max;
            for (int i = from; i < e; i++) if (!MsSpace(v[i]) && MsSentenceStart(v, i)) return i;
            for (int i = from; i < e; i++) if (!MsSpace(v[i]) && MsSpace(v[i - 1])) return i;
            return from;
        }
        // Up to 2 sentences (<= 240 chars) right before the segment, on one line. Context only, never replaced.
        static string ManualContext(string value, int segStart)
        {
            if (string.IsNullOrEmpty(value) || segStart <= 0) return "";
            segStart = Math.Min(segStart, value.Length);
            string v = MsNorm(value);
            int from = Math.Max(0, segStart - ManualContextMax);
            var starts = new List<int>();
            for (int i = from; i < segStart; i++) if (!MsSpace(v[i]) && MsSentenceStart(v, i)) starts.Add(i);
            int pick = -1;
            if (starts.Count >= 2) pick = starts[starts.Count - 2];
            else if (starts.Count == 1) pick = starts[0];
            else for (int i = from; i < segStart; i++) if (!MsSpace(v[i]) && (i == 0 || MsSpace(v[i - 1]))) { pick = i; break; }
            if (pick < 0) return "";
            return v.Substring(pick, segStart - pick).Replace('\n', ' ').Trim(' ', '\t', '\u200b', '\ufeff');
        }
        static string ManualBaseCtx(string value, int end)
        {
            if (value == null) return "";
            end = Math.Max(0, Math.Min(end, value.Length));
            int s = Math.Max(0, end - ManualBaseCtxLen);
            return value.Substring(s, end - s).Replace('\u00a0', ' ');
        }
        // Where the last processed segment ended in the live field; -1 when the mark no longer fits.
        static int ManualBaselineFind(string value, int end, string ctx)
        {
            if (value == null || string.IsNullOrEmpty(ctx)) return -1;
            string v = value.Replace('\u00a0', ' ');
            if (end >= ctx.Length && end <= v.Length && string.CompareOrdinal(v, end - ctx.Length, ctx, 0, ctx.Length) == 0) return end;
            if (ctx.Length < 8) return -1;
            int i = v.IndexOf(ctx, StringComparison.Ordinal);
            if (i < 0 || v.IndexOf(ctx, i + 1, StringComparison.Ordinal) >= 0) return -1;
            return i + ctx.Length;
        }
        // Returns caret | baseline | tail-fallback, or empty | nothing-new. caret < 0 = unknown (never the whole long
        // field: tail after the baseline, else the last <= 600 chars cut at a sentence/line start).
        static string ManualSegmentBounds(string value, int caret, int baseEnd, out int segStart, out int segLen, out string before)
        {
            segStart = 0; segLen = 0; before = "";
            if (string.IsNullOrEmpty(value)) return "empty";
            string v = MsNorm(value);
            int n = v.Length, end = n;
            while (end > 0 && MsSpace(v[end - 1])) end--;
            if (end == 0) return "empty";
            bool caretOk = caret >= 0 && caret <= n, baseOk = baseEnd >= 0 && baseEnd <= n;
            string kind; int s, e;
            if (end <= ManualSegmentMax && !baseOk) { s = 0; e = end; kind = caretOk ? "caret" : "tail-fallback"; }
            else if (!caretOk) { s = baseOk ? Math.Min(baseEnd, end) : 0; e = end; kind = "tail-fallback"; }
            else if (baseOk && caret >= baseEnd)
            {
                // [FIX-SEGMENT-RANGE] Lay tron phan moi nhap tu moc cu den het doan van chua con tro (khong cat cut ben phai).
                int le = caret;
                while (le < end && !MsBreak(v[le])) le++;
                s = baseEnd; e = Math.Max(le, Math.Max(MsSentenceEnd(v, caret), caret)); kind = "baseline";
            }
            else
            {
                // [FIX-SEGMENT-RANGE] Lay ca doan van quanh con tro (tu dau dong den het dong/doan), khong cat cut ben phai con tro.
                int ls = caret;
                while (ls > 0 && !MsBreak(v[ls - 1])) ls--;
                int le = caret;
                while (le < end && !MsBreak(v[le])) le++;
                s = ls; e = Math.Max(le, MsSentenceEnd(v, caret)); kind = "caret";
                int ts = s, te = e;
                while (ts < te && MsSpace(v[ts])) ts++;
                while (te > ts && MsSpace(v[te - 1])) te--;
                if (ts >= te)
                {
                    // Caret on a blank line (e.g. after Enter): use the last non-empty line above it.
                    int c2 = ls;
                    while (c2 > 0 && MsSpace(v[c2 - 1])) c2--;
                    int ls2 = c2;
                    while (ls2 > 0 && !MsBreak(v[ls2 - 1])) ls2--;
                    s = ls2; e = c2;
                }
            }
            while (s < e && MsSpace(v[s])) s++;
            while (e > s && MsSpace(v[e - 1])) e--;
            if (s >= e) return baseOk ? "nothing-new" : "empty";
            s = MsCapStart(v, s, e, ManualSegmentMax);
            while (s < e && MsSpace(v[s])) s++;
            if (s >= e) return baseOk ? "nothing-new" : "empty";
            segStart = s; segLen = e - s;
            before = ManualContext(value, s);
            return kind;
        }
        // SegmentPlan, plus: a segment that occurs more than once is told apart by the 16 chars before it
        // (or its position when it started the field). foundAt = segment start in current (NBSP-normalised).
        static bool ManualPlan(string current, string segment, int segAt, string segCtx, string replacement,
            out int coreStart, out int oldLen, out string newCore, out string expected, out string reason, out int foundAt)
        {
            foundAt = -1;
            bool ok = SegmentPlan(current, segment, replacement, out coreStart, out oldLen, out newCore, out expected, out reason);
            string nc = current == null ? "" : current.Replace('\u00a0', ' '), ns = SegTrim(segment).Replace('\u00a0', ' ');
            if (ok || reason == "no-change") { foundAt = ns.Length == 0 ? -1 : nc.IndexOf(ns, StringComparison.Ordinal); return ok; }
            if (reason != "segment-ambiguous" || segAt < 0 || ns.Length == 0) return false;
            string ctx = segCtx ?? "";
            int pick = -1, hits = 0;
            for (int i = nc.IndexOf(ns, StringComparison.Ordinal); i >= 0; i = nc.IndexOf(ns, i + 1, StringComparison.Ordinal))
            {
                bool match = ctx.Length == 0 ? i == segAt
                    : i >= ctx.Length && string.CompareOrdinal(nc, i - ctx.Length, ctx, 0, ctx.Length) == 0;
                if (match) { pick = i; hits++; }
            }
            if (hits != 1) return false;
            int cs, ol; string ncore, exp, why;
            if (!SegmentPlan(current.Substring(pick, ns.Length), segment, replacement, out cs, out ol, out ncore, out exp, out why))
            {
                if (why == "no-change") { reason = "no-change"; foundAt = pick; }
                return false;
            }
            coreStart = pick + cs; oldLen = ol; newCore = ncore;
            expected = current.Substring(0, coreStart) + newCore + current.Substring(coreStart + oldLen);
            reason = "planned"; foundAt = pick;
            return true;
        }
        // [MUSE-STALL-FIX] Phan loai chu doc lai sau khi da go/dan (thuan chuoi, test duoc). Chi hai nhan
        // dau "exact"/"loose" moi duoc coi la DA THAY. "unchanged" = o van y nguyen ban truoc khi ghi
        // (paste chua toi — co the App xu ly muon) va "changed" = chu khac han (DAN SAI, phai tu choi).
        // DraftLoose chi noi long khoang trang/xuong dong; khong bao gio noi rang mot chu khac la "da thay".
        static string ManualKey(string text)
        {
            if (text == null) return "";
            return text.Replace("\r\n", "\n").Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n')
                .Replace('\u00a0', ' ').Replace("\u200b", "").Replace("\ufeff", "").TrimEnd('\n', ' ');
        }
        static string ManualLoose(string text)
        {
            // Bo moi khac biet khoang trang/xuong dong (ke ca ' ' <-> '\n' giua tu): chi so cac TU theo
            // dung thu tu. Mot ky tu khac that (chr) van lam chuoi khac -> "changed", khong bao gio nhan nham.
            if (text == null) return "";
            var parts = new List<string>();
            var cur = new System.Text.StringBuilder();
            foreach (char ch in ManualKey(text))
            {
                if (char.IsWhiteSpace(ch)) { if (cur.Length > 0) { parts.Add(cur.ToString()); cur.Length = 0; } }
                else cur.Append(ch);
            }
            if (cur.Length > 0) parts.Add(cur.ToString());
            return string.Join(" ", parts);
        }
        static string VerifyKind(string actual, string expected, string before)
        {
            if (actual == null || expected == null) return "unknown";
            string a = ManualKey(actual), e = ManualKey(expected);
            if (a == e) return "exact";
            if (before != null && a == ManualKey(before)) return "unchanged";
            if (ManualLoose(actual) == ManualLoose(expected)) return "loose";
            return "changed";
        }
        // <<< MANUAL_SEGMENT
        // Baselines per field (committed only when the backend reports applied / no-change / same) and the
        // candidate of each pending request (dropped with typingclearfield).
        static List<ManualBaseline> manualBaselines = new List<ManualBaseline>();
        static Dictionary<long, ManualBaseline> manualBaseCand = new Dictionary<long, ManualBaseline>();
        static ManualBaseline ManualBaselineOf(InlineTarget t)
        {
            manualBaselines.RemoveAll(b => (DateTime.UtcNow - b.at).TotalMinutes > ManualBaselineMinutes);
            foreach (var b in manualBaselines) if (b.top == t.top && b.focus == t.focus && b.rid == t.rid) return b;
            return null;
        }
        static void ManualBaselineCommit(long key)
        {
            ManualBaseline c;
            if (!manualBaseCand.TryGetValue(key, out c)) return;
            manualBaseCand.Remove(key);
            manualBaselines.RemoveAll(b => b.top == c.top && b.focus == c.focus && b.rid == c.rid);
            c.at = DateTime.UtcNow;
            manualBaselines.Add(c);
            while (manualBaselines.Count > 8) manualBaselines.RemoveAt(0);
        }
        // Caret offset in the field, bounded (300 ms, own UIA tag): never stalls Telex. -1 = unknown.
        static int ManualCaret(InlineTarget t)
        {
            if (ReviewNativePid(t.top, t.focus) != 0)
            {
                int a, b;
                SendMessage(new IntPtr(t.focus), EM_GETSEL, out a, out b);
                return a == b && b >= 0 && b <= t.value.Length ? b : -1;
            }
            return UiaCall(() => {
                try
                {
                    var el = AutomationElement.FocusedElement;
                    object p;
                    if (el == null || RidOf(el) != t.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out p)) return -1;
                    int c = CaretOffsetCore((TextPattern)p);
                    return c >= 0 && c <= t.value.Length ? c : -1;
                }
                catch { return -1; }
            }, ManualCaretMs, -1, "manualcaret");
        }

        static string FieldLines(string text)
        {
            return text.Replace("\r\n", "\n").Replace('\r', '\n').Replace('\u2028', '\n').Replace('\u2029', '\n');
        }

        static string DraftKey(string text)
        {
            return FieldLines(text).Replace('\u00a0', ' ').Replace("\u200b", "").Replace("\ufeff", "").TrimEnd('\n', ' ');
        }
        // (So sanh "da thay" rong hon DraftKey nam trong khoi MANUAL_SEGMENT: ManualKey/ManualLoose/VerifyKind.)

        // Content-free description of where two drafts diverge, for the backend log.
        static string DraftDiff(string before, string after)
        {
            int i = 0, n = Math.Min(before.Length, after.Length);
            while (i < n && before[i] == after[i]) i++;
            Func<string, string> kind = s => i >= s.Length ? "end" : s[i] == ' ' ? "sp" : s[i] == '\u00a0' ? "nbsp" :
                IsParagraphBreak(s[i]) ? "nl" : char.IsWhiteSpace(s[i]) ? "ws" : s[i] < ' ' || s[i] == '\u200b' || s[i] == '\ufeff' ? "ctl" : "chr";
            return before.Length + "/" + after.Length + "@" + i + ":" + kind(before) + "/" + kind(after);
        }

        static bool FieldStillFocused(InlineTarget target)
        {
            var fg = new IntPtr(target.top);
            var el = Focused();
            return DesktopOk() && GetForegroundWindow() == fg && FocusOf(fg).ToInt64() == target.focus &&
                el != null && el.Current.HasKeyboardFocus && el.Current.IsEnabled && !el.Current.IsOffscreen &&
                !el.Current.IsPassword && RidOf(el) == target.rid;
        }

        static bool ManualRangeMatches(TextPatternRange range, TextPatternRange document, string value, int start, string line)
        {
            if (range == null || !RangeInsideDocument(range, document)) return false;
            string got = range.GetText(line.Length + 1);
            if (got == null || got.Replace('\u00a0', ' ') != line.Replace('\u00a0', ' ')) return false;
            var prefix = document.Clone();
            prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End, range, TextPatternRangeEndpoint.Start);
            string pre = prefix.GetText(start + 1);
            return pre != null && pre.Replace('\u00a0', ' ') == value.Substring(0, start).Replace('\u00a0', ' ');
        }

        static TextPatternRange ManualLineRange(TextPatternRange document, string value, int start, string line)
        {
            var range = document.Clone();
            int after = start + line.Length;
            if (start > 0)
                range.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character,
                    new System.Globalization.StringInfo(value.Substring(0, start)).LengthInTextElements);
            if (after < value.Length)
                range.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character,
                    -new System.Globalization.StringInfo(value.Substring(after)).LengthInTextElements);
            if (ManualRangeMatches(range, document, value, start, line)) return range;
            if (value.IndexOf(line, StringComparison.Ordinal) != start ||
                value.LastIndexOf(line, StringComparison.Ordinal) != start) return null;
            range = document.FindText(line, false, false);
            return ManualRangeMatches(range, document, value, start, line) ? range : null;
        }

        // [FIX-LINE-SELECTION] Khi UIA range.Select() bi Chromium/Electron tu choi (line-selection),
        // dung Ctrl+A + FastPaste(expected) (expected da ghep phan truoc + ban sua + phan go them).
        // Chi chay khi o van y nguyen currentValue va khong phai console.
        static bool FallbackSelectAllPaste(InlineTarget anchor, TextPattern textPattern, string currentValue, string expected,
            out bool pasteProven, out bool delayed)
        {
            pasteProven = false; delayed = false;
            if (expected == null || expected.Length == 0 || expected.Length > 20000) return false;
            var top = new IntPtr(anchor.top);
            var focus = new IntPtr(anchor.focus);
            if (ConsoleCls(ClassName(top)) || ConsoleCls(ClassName(focus))) return false;
            if (!FieldStillFocused(anchor) || ModsDown()) return false;
            if (textPattern.DocumentRange.GetText(ManualFieldLimit + 1) != currentValue) return false;
            ReleaseModifiers();
            var selAll = new INPUT[4];
            selAll[0].type = INPUT_KEYBOARD; selAll[0].u.ki.wVk = 0x11; selAll[0].u.ki.dwExtraInfo = LocalTypingMarker;
            selAll[1].type = INPUT_KEYBOARD; selAll[1].u.ki.wVk = 0x41; selAll[1].u.ki.dwExtraInfo = LocalTypingMarker;
            selAll[2].type = INPUT_KEYBOARD; selAll[2].u.ki.wVk = 0x41; selAll[2].u.ki.dwFlags = KEYEVENTF_KEYUP; selAll[2].u.ki.dwExtraInfo = LocalTypingMarker;
            selAll[3].type = INPUT_KEYBOARD; selAll[3].u.ki.wVk = 0x11; selAll[3].u.ki.dwFlags = KEYEVENTF_KEYUP; selAll[3].u.ki.dwExtraInfo = LocalTypingMarker;
            System.Threading.Interlocked.Increment(ref localReset);
            if (SendInput(4, selAll, Marshal.SizeOf(typeof(INPUT))) != 4) return false;
            System.Threading.Thread.Sleep(55);
            if (!FieldStillFocused(anchor) || ModsDown()) return false;
            string clipInfo; long pasteMs;
            string pr = FastPaste(top, focus, expected, out clipInfo, out pasteMs);
            if (pr == "pasted") { pasteProven = true; return true; }
            if (pr == "unconsumed" || pr == "hung") { delayed = true; return true; }
            return false;
        }

        static bool ReplaceManualLines(InlineTarget anchor, TextPattern pattern, string replacement, out string reason)
        {
            reason = "line-range";
            const string separators = @"(
|[
  ])";
            var before = System.Text.RegularExpressions.Regex.Split(anchor.value, separators);
            var after = System.Text.RegularExpressions.Regex.Split(replacement, separators);
            if (before.Length != after.Length) return false;
            var originalDoc = pattern.DocumentRange;
            var initialSelection = SelOf(pattern);
            bool restoreEnd = initialSelection.Length == 1 &&
                initialSelection[0].CompareEndpoints(TextPatternRangeEndpoint.Start, initialSelection[0], TextPatternRangeEndpoint.End) == 0 &&
                initialSelection[0].CompareEndpoints(TextPatternRangeEndpoint.End, originalDoc, TextPatternRangeEndpoint.End) >= 0 &&
                VirtualTypingEnd(initialSelection[0], originalDoc);
            var starts = new int[before.Length];
            var changed = new List<int>();
            int offset = 0;
            for (int i = 0; i < before.Length; i++)
            {
                starts[i] = offset;
                if (before[i] != after[i])
                {
                    if (i % 2 != 0 || before[i].Length == 0 || after[i].Length == 0 ||
                        ManualLineRange(originalDoc, anchor.value, offset, before[i]) == null) return false;
                    changed.Add(i);
                }
                offset += before[i].Length;
            }
            string current = anchor.value;
            for (int i = changed.Count - 1; i >= 0; i--)
            {
                reason = "line-draft-changed";
                if (!FieldStillFocused(anchor) || ModsDown()) return false;
                int line = changed[i], start = starts[line];
                var document = pattern.DocumentRange;
                if (document.GetText(ManualFieldLimit + 1) != current) return false;
                var range = ManualLineRange(document, current, start, before[line]);
                if (range == null) { reason = "line-range"; return false; }
                reason = "line-selection";
                var original = SelOf(pattern);
                // [FIX-NO-STUCK-SELECTION] Caret cu cua tung dong de thu gon khi chon/go that bai.
                int originalCaret = CaretOffset(pattern);
                range.Select();
                bool selected = false;
                for (int attempt = 0; attempt < 10; attempt++)
                {
                    if (!FieldStillFocused(anchor) || ModsDown()) { UnstickSelection(pattern, original, originalCaret); return false; }
                    var fresh = pattern.DocumentRange;
                    if (fresh.GetText(ManualFieldLimit + 1) != current) { UnstickSelection(pattern, original, originalCaret); return false; }
                    var selection = SelOf(pattern);
                    if (selection.Length == 1 &&
                        (TypingSelectionMatches(selection[0], range, fresh, before[line]) ||
                         ManualRangeMatches(selection[0], fresh, current, start, before[line])))
                    {
                        selected = true;
                        break;
                    }
                    System.Threading.Thread.Sleep(25);
                }
                if (!selected)
                {
                    UnstickSelection(pattern, original, originalCaret);
                    return false;
                }
                System.Threading.Interlocked.Increment(ref localReset);
                reason = "line-write";
                if (!SendUnicode(after[line])) { UnstickSelection(pattern, original, originalCaret); return false; }
                current = current.Substring(0, start) + after[line] + current.Substring(start + before[line].Length);
                reason = "line-ack";
                var ack = Stopwatch.StartNew();
                while (ack.ElapsedMilliseconds < 500 && FieldStillFocused(anchor) &&
                    pattern.DocumentRange.GetText(ManualFieldLimit + 1) != current)
                    System.Threading.Thread.Sleep(20);
                if (!FieldStillFocused(anchor) || pattern.DocumentRange.GetText(ManualFieldLimit + 1) != current) return false;
            }
            if (restoreEnd && current == replacement && FieldStillFocused(anchor) && !ModsDown())
            {
                var caret = pattern.DocumentRange;
                caret.MoveEndpointByRange(TextPatternRangeEndpoint.Start, caret, TextPatternRangeEndpoint.End);
                caret.Select();
            }
            return current == replacement;
        }

        // >>> SHIMMER_PURE
        // Geometry is in physical screen pixels. Never expand A's alpha beyond the frozen line rects.
        static bool ShimmerRectOk(System.Windows.Rect r)
        {
            return !r.IsEmpty && !double.IsNaN(r.X) && !double.IsNaN(r.Y) && !double.IsInfinity(r.X) &&
                !double.IsInfinity(r.Y) && r.Width > 0 && r.Height > 0 && r.Width < 16000 && r.Height < 16000;
        }
        static System.Windows.Rect[] ShimmerFilter(System.Windows.Rect[] raw, System.Windows.Rect viewport, double lineHeight)
        {
            if (!ShimmerRectOk(viewport) || raw == null || raw.Length == 0 || raw.Length > 300 ||
                !(lineHeight >= 5 && lineHeight <= 180)) return new System.Windows.Rect[0];
            var lines = new List<System.Windows.Rect>();
            foreach (var r in raw)
            {
                // Reject before clipping: a fake whole-field rectangle must not become a valid line.
                if (!ShimmerRectOk(r) || r.Height > 2.2 * lineHeight ||
                    // Some providers also fake the one-character/caret height: the viewport guard must
                    // remain independent of that height. A suspicious large single line uses B safely.
                    (raw.Length == 1 && viewport.Height >= 48 && r.Height >= viewport.Height * .72))
                    return new System.Windows.Rect[0];
                var clipped = System.Windows.Rect.Intersect(r, viewport);
                if (ShimmerRectOk(clipped)) lines.Add(clipped);
            }
            return lines.ToArray();
        }
        static bool ShimmerOptions(bool on, string tone, double seconds)
        {
            return (tone == "ice" || tone == "gold" || tone == "violet" || tone == "champagne" || tone == "aurora") &&
                !double.IsNaN(seconds) && seconds >= .8 && seconds <= 3 && Math.Abs(seconds * 10 - Math.Round(seconds * 10)) < .00001;
        }
        static int ShimmerCaretLength(int start, int length, int caret)
        {
            return caret < 0 ? length : Math.Max(0, Math.Min(length, caret - start));
        }
        static float ShimmerScale(uint dpi) { return dpi >= 72 && dpi <= 768 ? dpi / 96f : 1f; }
        // <<< SHIMMER_PURE
        class ShimmerShot
        {
            public long key, top, focus;
            public string rid, text, view;
            public System.Windows.Rect viewport, caret, field;
            public System.Windows.Rect[] lines = new System.Windows.Rect[0];
            public TextPatternRange range;
            public int invalid, checking;
            public float scale = 1;
            public bool preview;
            // [AI-SHIMMER] > 0: mot nhip ngan (vd 400 ms) phu dung doan vua duoc AI thay; het gio thi tu tat.
            public int oneShotMs;
            public string[] displayLines;
        }
        class ShimmerPrefs { public int fontPx = 13; public bool on = true; public string tone = "ice"; public double seconds = 1.8; }
        static ShimmerPrefs shimmerPrefs = new ShimmerPrefs();
        static int shimmerVisible, shimmerPreviewActive;
        static long shimmerFrameCount;
        static double shimmerLastScale = 1;
        [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT point, uint flags);
        [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
        [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
        [DllImport("shcore.dll")] static extern int GetScaleFactorForMonitor(IntPtr monitor, out int scale);
        static float ShimmerScaleAt(int x, int y, long top)
        {
            var monitor = MonitorFromPoint(new POINT { x = x, y = y }, 2);
            try
            {
                uint dx, dy; int percent;
                if (GetDpiForMonitor(monitor, 0, out dx, out dy) == 0)
                {
                    // Powershell's process DPI context can make MDT_EFFECTIVE_DPI report 96.
                    // Monitor scale is independent of whether the target application is DPI-aware.
                    if (GetScaleFactorForMonitor(monitor, out percent) == 0 && percent >= 100 && percent <= 800)
                        dx = (uint)Math.Round(96 * percent / 100.0);
                    return ShimmerScale(dx);
                }
            }
            catch { }
            try { return ShimmerScale(GetDpiForWindow(new IntPtr(top))); } catch { return 1; }
        }
        static IntPtr ShimmerDpi() { try { return SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch { return IntPtr.Zero; } }
        static void ShimmerDpiRestore(IntPtr old) { if (old != IntPtr.Zero) try { SetThreadDpiAwarenessContext(old); } catch { } }
        static ShimmerShot ShimmerCapture(InlineTarget t, int caret)
        {
            var fallback = new ShimmerShot { key = t.revision, top = t.top, focus = t.focus, rid = t.rid,
                text = t.segment, viewport = new System.Windows.Rect(t.fx, t.fy, Math.Max(1, t.fw), Math.Max(1, t.fh)) };
            fallback.field = fallback.viewport;
            // Win32 caret is already physical under PMv2. The UIA result is never used after this 100ms deadline.
            IntPtr old = ShimmerDpi();
            try
            {
                var gui = new GUITHREADINFO { cbSize = (uint)Marshal.SizeOf(typeof(GUITHREADINFO)) };
                uint pid; uint tid = GetWindowThreadProcessId(new IntPtr(t.top), out pid);
                if (GetGUIThreadInfo(tid, out gui) && gui.hwndCaret != IntPtr.Zero)
                {
                    var pt = new POINT { x = gui.rcCaret.left, y = gui.rcCaret.top };
                    if (ClientToScreen(gui.hwndCaret, ref pt)) fallback.caret = new System.Windows.Rect(pt.x, pt.y, 1, Math.Max(12, gui.rcCaret.bottom - gui.rcCaret.top));
                }
            }
            finally { ShimmerDpiRestore(old); }
            return UiaCall(() => {
                IntPtr previous = ShimmerDpi();
                try
                {
                    var el = AutomationElement.FocusedElement;
                    object p;
                    if (el == null || el.Current.IsPassword || RidOf(el) != t.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out p)) return fallback;
                    var pattern = (TextPattern)p;
                    var doc = pattern.DocumentRange;
                    if (doc.GetText(ManualFieldLimit + 1) != t.value) return fallback;
                    var shot = new ShimmerShot { key = t.revision, top = t.top, focus = t.focus, rid = t.rid, text = t.segment,
                        viewport = el.Current.BoundingRectangle, caret = fallback.caret };
                    shot.field = shot.viewport;
                    // Intersect editable viewport with its visible ancestors and the physical top-level window.
                    var parent = el;
                    for (int i = 0; i < 12 && parent != null; i++)
                    {
                        var box = parent.Current.BoundingRectangle;
                        if (ShimmerRectOk(box)) shot.viewport.Intersect(box);
                        parent = TreeWalker.ControlViewWalker.GetParent(parent);
                    }
                    RECT wr;
                    if (!GetWindowRect(new IntPtr(t.top), out wr)) return fallback;
                    var window = new System.Windows.Rect(wr.left, wr.top, Math.Max(1, wr.right - wr.left), Math.Max(1, wr.bottom - wr.top));
                    // UIA must report physical coordinates inside the actual window, not DPI-scaled logical coordinates.
                    if (!ShimmerRectOk(shot.viewport) || !window.Contains(shot.viewport)) return fallback;
                    shot.view = ShimmerView(el, pattern);
                    var sel = pattern.GetSelection();
                    double lineHeight = 0;
                    if (sel.Length == 1)
                    {
                        var one = sel[0].Clone();
                        one.MoveEndpointByRange(TextPatternRangeEndpoint.Start, one, TextPatternRangeEndpoint.End);
                        var cr = one.GetBoundingRectangles();
                        if (cr.Length > 0 && ShimmerRectOk(cr[0])) { shot.caret = cr[0]; lineHeight = cr[0].Height; }
                        one.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, -1);
                        var nr = one.GetBoundingRectangles();
                        if (nr.Length == 1 && ShimmerRectOk(nr[0]))
                        {
                            if (lineHeight == 0) lineHeight = nr[0].Height;
                            if (!ShimmerRectOk(shot.caret)) shot.caret = new System.Windows.Rect(nr[0].Right, nr[0].Top, 1, nr[0].Height);
                        }
                    }
                    // No trustworthy caret => floating band, never guess a full-field line mask.
                    if (caret < 0 || !ShimmerRectOk(shot.caret) || !window.Contains(shot.caret)) return shot;
                    if (lineHeight == 0) lineHeight = shot.caret.Height;
                    var range = ManualLineRange(doc, t.value, t.segAt, t.segment);
                    if (range == null) return shot;
                    // Exact substring and end <= captured caret were checked before calling GetBoundingRectangles.
                    var raw = range.GetBoundingRectangles();
                    var lines = ShimmerFilter(raw, shot.viewport, lineHeight);
                    if (lines.Length > 0)
                    {
                        var last = lines[lines.Length - 1];
                        // Catch common fake/DPI geometry: last line must end at the captured caret (trailing spaces allowed).
                        if (Math.Abs(last.Bottom - shot.caret.Bottom) <= lineHeight &&
                            last.Right <= shot.caret.Left + lineHeight && last.Right >= shot.caret.Left - lineHeight * 2)
                        { shot.lines = lines; shot.range = range.Clone(); }
                    }
                    return shot;
                }
                catch { return fallback; }
                finally { ShimmerDpiRestore(previous); }
            }, 100, fallback, "shimmerrect");
        }
        static string ShimmerView(AutomationElement el, TextPattern pattern)
        {
            var bits = new StringBuilder();
            var doc = pattern.DocumentRange;
            foreach (var visible in pattern.GetVisibleRanges())
            {
                var prefix = doc.Clone();
                prefix.MoveEndpointByRange(TextPatternRangeEndpoint.End, visible, TextPatternRangeEndpoint.Start);
                bits.Append(prefix.GetText(ManualFieldLimit + 1).Length).Append(':');
                var point = visible.Clone();
                point.MoveEndpointByRange(TextPatternRangeEndpoint.End, point, TextPatternRangeEndpoint.Start);
                point.MoveEndpointByUnit(TextPatternRangeEndpoint.End, TextUnit.Character, 1);
                foreach (var r in point.GetBoundingRectangles()) bits.Append(r.X).Append(',').Append(r.Y).Append(';');
            }
            for (int i = 0; i < 8 && el != null; i++, el = TreeWalker.ControlViewWalker.GetParent(el))
            {
                object p;
                if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out p))
                {
                    var scroll = ((ScrollPattern)p).Current;
                    bits.Append(scroll.HorizontalScrollPercent).Append('/').Append(scroll.VerticalScrollPercent).Append(';');
                }
            }
            return bits.ToString();
        }
        static bool ShimmerStill(ShimmerShot current)
        {
            return UiaCall(() => {
                                    IntPtr old = ShimmerDpi();
                                    try
                                    {
                                        var el = AutomationElement.FocusedElement;
                                        // Preview is sample text, not a document-bound mask. Electron may
                                        // rebuild accessibility IDs while updating controls; retain only
                                        // the password gate here, with native foreground/focus checked each frame.
                                        if (current.preview) return el != null && !el.Current.IsPassword;
                                        if (el == null || el.Current.IsPassword || !el.Current.HasKeyboardFocus || RidOf(el) != current.rid) return false;
                                        object pattern;
                                        if (current.view != null && el.TryGetCurrentPattern(TextPattern.Pattern, out pattern) &&
                                            current.view != ShimmerView(el, (TextPattern)pattern)) return false;
                                        var vp = el.Current.BoundingRectangle;
                                        if (!ShimmerRectOk(vp) || Math.Abs(vp.Left - current.field.Left) > 2 || Math.Abs(vp.Top - current.field.Top) > 2) return false;
                                        if (current.range != null)
                                        {
                                            var raw = current.range.GetBoundingRectangles();
                                            var lines = ShimmerFilter(raw, current.viewport, current.caret.Height);
                                            if (lines.Length != current.lines.Length) return false;
                                            for (int i = 0; i < lines.Length; i++) if (lines[i] != current.lines[i]) return false;
                                        }
                                        return true;
                                    }
                                    catch { return false; }
                                    finally { ShimmerDpiRestore(old); }
            }, 100, false, "shimmerwatch");
        }
        static Dictionary<string, object> ShimmerConfigure(string text)
        {
            var parts = (text ?? "").Split('|'); double seconds; int fontPx = 13;
            if ((parts.Length != 3 && parts.Length != 4) || (parts[0] != "0" && parts[0] != "1") ||
                !double.TryParse(parts[2], System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out seconds) ||
                !ShimmerOptions(parts[0] == "1", parts[1], seconds) ||
                (parts.Length == 4 && !int.TryParse(parts[3], out fontPx))) return new Dictionary<string, object> { { "ok", false } };
            var next = new ShimmerPrefs { fontPx = ShimmerFontClamp(fontPx), on = parts[0] == "1", tone = parts[1] == "champagne" ? "gold" : parts[1] == "aurora" ? "violet" : parts[1], seconds = seconds };
            System.Threading.Volatile.Write(ref shimmerPrefs, next);
            if (!next.on) ShimmerStop(null);
            return new Dictionary<string, object> { { "ok", true }, { "enabled", next.on }, { "tone", next.tone }, { "seconds", next.seconds }, { "fontPx", next.fontPx } };
        }
        static Dictionary<string, object> ShimmerPreview()
        {
            IntPtr old = ShimmerDpi();
            try
            {
                var top = GetForegroundWindow(); var focus = FocusOf(top); bool late;
                if (!DesktopOk() || top == IntPtr.Zero || focus == IntPtr.Zero || IsPasswordCls(focus, out late, ClipPasswordTag) || late)
                    return new Dictionary<string, object> { { "ok", false }, { "reason", "password-or-unavailable" } };
                var shot = UiaCall(() => {
                    try
                    {
                        var el = AutomationElement.FocusedElement;
                        if (el == null || el.Current.IsPassword || !el.Current.HasKeyboardFocus) return null;
                        RECT wr; if (!GetWindowRect(top, out wr)) return null;
                        var box = el.Current.BoundingRectangle;
                        if (!ShimmerRectOk(box)) return null;
                        var scale = ShimmerScaleAt(wr.left, wr.top, top.ToInt64());
                        return new ShimmerShot { key = -1, top = top.ToInt64(), focus = focus.ToInt64(), rid = RidOf(el),
                            viewport = box, field = box, preview = true,
                            caret = new System.Windows.Rect(wr.left + 12 * scale, wr.bottom + 112 * scale, 1, 20 * scale),
                            text = "MiTi đang sửa câu cho bạn.\nKính mờ rõ chữ, vệt sáng nhẹ nhàng." };
                    }
                    catch { return null; }
                }, 100, (ShimmerShot)null, ClipPasswordTag);
                if (shot == null || GetForegroundWindow() != top || FocusOf(top) != focus)
                    return new Dictionary<string, object> { { "ok", false }, { "reason", "focus-or-password" } };
                if (System.Threading.Volatile.Read(ref shimmerPending) != null && shimmerForm != null && shimmerForm.Key != null && shimmerForm.Key != "-1")
                    return new Dictionary<string, object> { { "ok", false }, { "reason", "busy" } };
                System.Threading.Volatile.Write(ref shimmerPending, shot);
                ShimmerPost(() => { try { shimmerForm.Begin(shot); } catch { shimmerForm.End(); } });
                return new Dictionary<string, object> { { "ok", true }, { "previewMs", 2000 } };
            }
            finally { ShimmerDpiRestore(old); }
        }
        static Dictionary<string, object> ShimmerStart(string key, string text)
        {
            long k; InlineTarget t;
            if (!long.TryParse(key, out k) || !System.Threading.Volatile.Read(ref shimmerPrefs).on) return new Dictionary<string, object> { { "ok", false } };
            if (!manualTargets.TryGetValue(k, out t))
            {
                var java = javaTarget;
                if (java == null || k != javaToken || string.IsNullOrEmpty(text) || text.Length > InlineReplacementLimit)
                    return new Dictionary<string, object> { { "ok", false } };
                var box = UiaCall(() => { try { var el = AutomationElement.FocusedElement;
                    return el != null && !el.Current.IsPassword && RidOf(el) == java.rid ? el.Current.BoundingRectangle : System.Windows.Rect.Empty;
                    } catch { return System.Windows.Rect.Empty; } }, 100, System.Windows.Rect.Empty, "shimmerjava");
                if (!ShimmerRectOk(box)) return new Dictionary<string, object> { { "ok", false } };
                t = new InlineTarget { top = java.top.ToInt64(), focus = java.focus.ToInt64(), rid = java.rid,
                    revision = k, segment = text, fx = (int)box.X, fy = (int)box.Y, fw = (int)box.Width, fh = (int)box.Height };
                t.shimmer = ShimmerCapture(t, -1); // Swing has no TextPattern: local floating band only.
            }
            if (t.shimmer == null) return new Dictionary<string, object> { { "ok", false } };
            var shot = t.shimmer;
            System.Threading.Volatile.Write(ref shimmerPending, shot);
            // Password/UIA checks and UI startup never hold the stdin loop (nor inputGate/keyboard hook).
            System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                bool late;
                if (shot.invalid != 0 || !DesktopOk() || GetForegroundWindow().ToInt64() != t.top ||
                    FocusOf(new IntPtr(t.top)).ToInt64() != t.focus || IsPasswordCls(new IntPtr(t.focus), out late, ClipPasswordTag) || late) return;
                bool safe = UiaCall(() => {
                    try { var el = AutomationElement.FocusedElement; return el != null && !el.Current.IsPassword && el.Current.HasKeyboardFocus && RidOf(el) == t.rid; }
                    catch { return false; }
                }, 100, false, ClipPasswordTag);
                if (!safe || shot.invalid != 0 || !ShimmerStill(shot) || !object.ReferenceEquals(System.Threading.Volatile.Read(ref shimmerPending), shot)) return;
                ShimmerPost(() => { try { shimmerForm.Begin(shot); } catch { shimmerForm.End(); } });
            });
            return new Dictionary<string, object> { { "ok", true }, { "branch", shot.lines.Length > 0 ? "A" : "B" } };
        }
        static ShimmerShot shimmerPending;
        static readonly object shimmerStartGate = new object();
        static ShimmerForm shimmerForm;
        static System.Threading.Thread shimmerThread;
        static readonly System.Threading.ManualResetEvent shimmerReady = new System.Threading.ManualResetEvent(false);
        static void ShimmerPost(Action action)
        {
            lock (shimmerStartGate)
            {
                if (workerStopping) return;
                if (shimmerThread == null)
                {
                    shimmerThread = new System.Threading.Thread(() => {
                        ShimmerDpi();
                        using (var form = new ShimmerForm())
                        {
                            shimmerForm = form; var handle = form.Handle; shimmerReady.Set();
                            try { if (!workerStopping) System.Windows.Forms.Application.Run(); }
                            finally { form.End(); }
                        }
                    });
                    shimmerThread.Name = "mitpin-shimmer-ui"; shimmerThread.IsBackground = true;
                    shimmerThread.SetApartmentState(System.Threading.ApartmentState.STA); shimmerThread.Start();
                }
            }
            if (shimmerReady.WaitOne(1500)) try { shimmerForm.BeginInvoke(action); } catch { }
        }
        static void ShimmerStop(string key)
        {
            var pending = System.Threading.Volatile.Read(ref shimmerPending);
            if (pending != null && (key == null || key == pending.key.ToString())) System.Threading.Interlocked.Exchange(ref pending.invalid, 1);
            long target;
            if (key != null && long.TryParse(key, out target) && manualTargets.ContainsKey(target) && manualTargets[target].shimmerOnly)
                manualTargets.Remove(target); // [DICT-SHIMMER] lớp dictation không phải anchor sửa chữ
            // No thread/window/timer creation while idle, disabled or for a failed password check.
            if (shimmerThread == null) return;
            ShimmerPost(() => { if (key == null || shimmerForm.Key == key) shimmerForm.End(); });
        }
        // [AI-SHIMMER] Mot nhip ngan (~400 ms) phu dung doan vua duoc AI thay trong o, roi tu tat.
        // Khong go/dan lan hai va khong can anchor/manualTargets; bo qua khi shimmer tat hoac khong co hop le.
        const int ShimmerFlashMs = 400;
        static void ShimmerFlash(long top, long focus, string rid, System.Windows.Rect box, string value, int segAt, string segment)
        {
            try
            {
                if (!System.Threading.Volatile.Read(ref shimmerPrefs).on || !ShimmerRectOk(box) || string.IsNullOrEmpty(segment)) return;
                var t = new InlineTarget { top = top, focus = focus, rid = rid, value = value, segment = segment, segAt = segAt,
                    revision = ++inlineRevision, armedAt = DateTime.UtcNow, shimmerOnly = true,
                    fx = (int)box.X, fy = (int)box.Y, fw = (int)Math.Max(1, box.Width), fh = (int)Math.Max(1, box.Height) };
                var shot = ShimmerCapture(t, segAt + segment.Length);
                if (shot == null) return;
                shot.oneShotMs = ShimmerFlashMs;
                System.Threading.Volatile.Write(ref shimmerPending, shot);
                ShimmerPost(() => { try { shimmerForm.Begin(shot); } catch { shimmerForm.End(); } });
            }
            catch { }
        }
        [StructLayout(LayoutKind.Sequential)] struct ShimmerBlend { public byte op, flags, alpha, format; }
        [StructLayout(LayoutKind.Sequential)] struct ShimmerSize { public int cx, cy; }
        [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
        [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
        [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr window, IntPtr dst, ref POINT pos, ref ShimmerSize size,
            IntPtr source, ref POINT origin, uint key, ref ShimmerBlend blend, uint flags);
        static int ShimmerFontClamp(int fontPx) { return Math.Max(10, Math.Min(22, fontPx)); }
        static float ShimmerPixelSize(int fontPx, float scale) { return (float)Math.Round(ShimmerFontClamp(fontPx) * scale); }
        class ShimmerBandLayout { public int width, height; public string[] lines; }
        static ShimmerBandLayout ShimmerLayout(string text, float scale, int maxWidth, int fontPx)
        {
            fontPx = ShimmerFontClamp(fontPx);
            maxWidth = Math.Max(1, Math.Min(maxWidth, (int)Math.Ceiling(38 * fontPx * scale)));
            using (var probe = new Bitmap(1, 1))
            using (var g = Graphics.FromImage(probe))
            using (var font = new Font("Segoe UI", ShimmerPixelSize(fontPx, scale), FontStyle.Regular, GraphicsUnit.Pixel))
            using (var format = (StringFormat)StringFormat.GenericTypographic.Clone())
            {
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                format.FormatFlags |= StringFormatFlags.MeasureTrailingSpaces;
                var value = (text ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
                if (value.Length > 2048) value = value.Substring(0, 2048) + "...";
                int px = (int)Math.Ceiling(0.85 * fontPx * scale), py = (int)Math.Ceiling(0.45 * fontPx * scale);
                int width = Math.Min(maxWidth, Math.Max(2 * px + 1,
                    (int)Math.Ceiling(g.MeasureString(value.Replace('\n', ' '), font, int.MaxValue, format).Width) + 2 * px));
                float available = Math.Max(1, width - 2 * px);
                var lines = new List<string>(); var line = new StringBuilder(); bool clipped = false;
                var chars = System.Globalization.StringInfo.GetTextElementEnumerator(value);
                while (chars.MoveNext())
                {
                    string ch = chars.GetTextElement();
                    bool newline = ch == "\n";
                    if (newline || (line.Length > 0 && g.MeasureString(line.ToString() + ch, font, int.MaxValue, format).Width > available))
                    {
                        string full = line.ToString(), carry = "";
                        int split = Math.Max(full.LastIndexOf(' '), full.LastIndexOf('\t'));
                        if (!newline && split > 0) { carry = full.Substring(split + 1); full = full.Substring(0, split); }
                        lines.Add(full.TrimEnd()); line.Length = 0;
                        if (lines.Count == 3) { clipped = !newline || chars.ElementIndex + ch.Length < value.Length; break; }
                        if (newline) continue;
                        line.Append(carry);
                        if (line.Length == 0 && char.IsWhiteSpace(ch, 0)) continue;
                    }
                    line.Append(ch);
                }
                if (lines.Count < 3 && (line.Length > 0 || lines.Count == 0)) lines.Add(line.ToString().TrimEnd());
                if (clipped && lines.Count > 0)
                {
                    string tail = lines[lines.Count - 1];
                    while (tail.Length > 0 && g.MeasureString(tail + "...", font, int.MaxValue, format).Width > available)
                    { var elements = new System.Globalization.StringInfo(tail); tail = elements.SubstringByTextElements(0, Math.Max(0, elements.LengthInTextElements - 1)); }
                    lines[lines.Count - 1] = tail.TrimEnd(' ', '.') + "...";
                }
                float measured = 0; foreach (var v in lines) measured = Math.Max(measured, g.MeasureString(v, font, int.MaxValue, format).Width);
                width = Math.Min(width, (int)Math.Ceiling(measured) + 2 * px);
                return new ShimmerBandLayout { width = width, height = (int)Math.Ceiling(lines.Count * (float)Math.Round(1.3 * fontPx * scale)) + 2 * py, lines = lines.ToArray() };
            }
        }
        class ShimmerForm : System.Windows.Forms.Form
        {
            readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 31 };
            readonly Stopwatch clock = new Stopwatch();
            ShimmerShot shot;
            System.Drawing.Rectangle bounds;
            long checkAt;
            IntPtr events, scroll, mouse;
            readonly FocusEventProc eventProc;
            readonly LowLevelKeyProc mouseProc;
            public string Key { get { return shot == null ? null : shot.key.ToString(); } }
            public ShimmerForm()
            {
                FormBorderStyle = System.Windows.Forms.FormBorderStyle.None; ShowInTaskbar = false;
                eventProc = OnEvent; mouseProc = OnMouse;
                timer.Tick += (s, e) => TickFrame();
            }
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override System.Windows.Forms.CreateParams CreateParams
            {
                get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x08000000 | 0x8 | 0x80; return p; }
            }
            void OnEvent(IntPtr hook, uint ev, IntPtr window, int obj, int child, uint tid, uint time)
            {
                if (shot == null) return;
                // Showing a no-activate layered window can emit accessibility focus notifications
                // without changing the target. Re-check actual foreground/focus on the next frame.
                if (ev == 0x8005 || ev == 3) { checkAt = 0; return; }
                if (window.ToInt64() == shot.top || window.ToInt64() == shot.focus) End();
            }
            IntPtr OnMouse(int code, IntPtr wp, IntPtr lp)
            {
                if (code >= 0 && (wp.ToInt32() == 0x20A || wp.ToInt32() == 0x20E)) End();
                return CallNextHookEx(IntPtr.Zero, code, wp, lp);
            }
            public void Begin(ShimmerShot next)
            {
                End();
                if ((!System.Threading.Volatile.Read(ref shimmerPrefs).on && !next.preview) || next.invalid != 0 ||
                    GetForegroundWindow().ToInt64() != next.top || FocusOf(new IntPtr(next.top)).ToInt64() != next.focus) return;
                shot = next;
                PositionShot(System.Threading.Volatile.Read(ref shimmerPrefs));
                events = SetWinEventHook(3, 3, IntPtr.Zero, eventProc, 0, 0, 0);
                uint pid; GetWindowThreadProcessId(new IntPtr(next.top), out pid);
                scroll = SetWinEventHook(0x8015, 0x8015, IntPtr.Zero, eventProc, pid, 0, 0);
                mouse = SetWindowsHookEx(14, mouseProc, GetModuleHandle(null), 0);
                GetAsyncKeyState(0x1B); clock.Restart(); checkAt = 0;
                PaintFrame(); if (shot == null) return; Show(); timer.Start();
                System.Threading.Volatile.Write(ref shimmerVisible, 1);
                System.Threading.Volatile.Write(ref shimmerPreviewActive, shot.preview ? 1 : 0);
            }
            int layoutFontPx;
            void PositionShot(ShimmerPrefs cfg)
            {
                // UIA A rectangles are already physical pixels: never multiply their coordinates by scale.
                var anchor = !shot.preview && ShimmerRectOk(shot.caret) ? shot.caret : shot.viewport;
                shot.scale = ShimmerScaleAt((int)anchor.Left, (int)anchor.Top, shot.top);
                System.Threading.Volatile.Write(ref shimmerLastScale, (double)shot.scale);
                var area = System.Windows.Rect.Empty;
                foreach (var r in shot.lines) area.Union(r);
                if (!area.IsEmpty && (area.Width > 4096 || area.Height > 2160)) { shot.lines = new System.Windows.Rect[0]; area = System.Windows.Rect.Empty; }
                if (area.IsEmpty)
                {
                    var wa = System.Windows.Forms.Screen.FromPoint(new System.Drawing.Point((int)anchor.Left, (int)anchor.Top)).WorkingArea;
                    int margin = (int)Math.Ceiling(8 * shot.scale);
                    var layout = ShimmerLayout(shot.text, shot.scale, wa.Width - 2 * margin, cfg.fontPx);
                    shot.displayLines = layout.lines;
                    layoutFontPx = cfg.fontPx;
                    int w = layout.width, h = layout.height;
                    double x = ShimmerRectOk(shot.caret) ? shot.caret.Left : shot.viewport.Left;
                    double y = ShimmerRectOk(shot.caret) ? shot.caret.Top : shot.viewport.Top;
                    area = new System.Windows.Rect(Math.Max(wa.Left + margin, Math.Min(x, wa.Right - w - margin)),
                        Math.Max(wa.Top + margin, Math.Min(y - h - 6 * shot.scale, wa.Bottom - h - margin)), w, h);
                }
                // Only the union bounding box (+ 4px shadow margin), never a screen-sized bitmap.
                bounds = System.Drawing.Rectangle.FromLTRB((int)Math.Floor(area.Left) - 4, (int)Math.Floor(area.Top) - 4,
                    (int)Math.Ceiling(area.Right) + 4, (int)Math.Ceiling(area.Bottom) + 4);
                SetBounds(bounds.X, bounds.Y, bounds.Width, bounds.Height);
            }
            public void End()
            {
                timer.Stop(); clock.Stop();
                System.Threading.Volatile.Write(ref shimmerVisible, 0);
                System.Threading.Volatile.Write(ref shimmerPreviewActive, 0);
                if (shot != null) System.Threading.Interlocked.Exchange(ref shot.invalid, 1);
                shot = null; Hide();
                if (events != IntPtr.Zero) { UnhookWinEvent(events); events = IntPtr.Zero; }
                if (scroll != IntPtr.Zero) { UnhookWinEvent(scroll); scroll = IntPtr.Zero; }
                if (mouse != IntPtr.Zero) { UnhookWindowsHookEx(mouse); mouse = IntPtr.Zero; }
            }
            void TickFrame()
            {
                try
                {
                    if (shot == null) return;
                    if (shot.invalid != 0 || (!System.Threading.Volatile.Read(ref shimmerPrefs).on && !shot.preview) || clock.ElapsedMilliseconds >= (shot.preview ? 2000 : shot.oneShotMs > 0 ? shot.oneShotMs : 65000) ||
                        GetForegroundWindow().ToInt64() != shot.top || FocusOf(new IntPtr(shot.top)).ToInt64() != shot.focus ||
                        (GetAsyncKeyState(0x1B) & 0x8001) != 0) { End(); return; }
                    // Mot nhip ngan: mien kiem tra lai vung chu (doan vua doi nen range da cu); van theo doi
                    // foreground/focus moi khung de khong ve nham cho.
                    if (shot.oneShotMs <= 0 && clock.ElapsedMilliseconds >= checkAt)
                    {
                        checkAt = clock.ElapsedMilliseconds + 125;
                        var current = shot;
                        if (System.Threading.Interlocked.CompareExchange(ref current.checking, 1, 0) == 0)
                            System.Threading.ThreadPool.QueueUserWorkItem(_ => {
                                bool ok = ShimmerStill(current);
                                if (!ok) System.Threading.Interlocked.Exchange(ref current.invalid, 1);
                                System.Threading.Interlocked.Exchange(ref current.checking, 0);
                            });
                    }
                    PaintFrame();
                }
                catch { End(); }
            }
            void PaintFrame()
            {
                if (shot == null) return;
                var cfg = System.Threading.Volatile.Read(ref shimmerPrefs);
                if (shot.lines.Length == 0 && layoutFontPx != cfg.fontPx) PositionShot(cfg);
                using (var bitmap = RenderFrame(shot, cfg, bounds, clock.Elapsed.TotalSeconds)) UploadFrame(bitmap);
            }
            static System.Drawing.Drawing2D.GraphicsPath GlassRound(RectangleF r, float radius)
            {
                var path = new System.Drawing.Drawing2D.GraphicsPath();
                float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
                path.AddArc(r.X, r.Y, d, d, 180, 90); path.AddArc(r.Right-d, r.Y, d, d, 270, 90);
                path.AddArc(r.Right-d, r.Bottom-d, d, d, 0, 90); path.AddArc(r.X, r.Bottom-d, d, d, 90, 90);
                path.CloseFigure(); return path;
            }
            static Bitmap RenderFrame(ShimmerShot shot, ShimmerPrefs cfg, System.Drawing.Rectangle bounds, double elapsed)
            {
                Color tint = cfg.tone == "gold" || cfg.tone == "champagne" ? Color.FromArgb(244, 204, 125) :
                    cfg.tone == "violet" || cfg.tone == "aurora" ? Color.FromArgb(190, 154, 255) : Color.FromArgb(162, 222, 255);
                var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppPArgb);
                try
                {
                    using (var g = Graphics.FromImage(bitmap))
                    {
                        g.Clear(Color.Transparent); g.SmoothingMode = SmoothingMode.AntiAlias;
                        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                        g.TranslateTransform(-bounds.X, -bounds.Y);
                        bool inline = shot.lines.Length > 0;
                        var lines = inline ? shot.lines : new[] { new System.Windows.Rect(bounds.X + 4, bounds.Y + 4, bounds.Width - 8, bounds.Height - 8) };
                        // Mot nhip ngan: quet MOT luot tu dau den cuoi trong dung oneShotMs thay vi lap theo cfg.seconds.
                        float phase = shot.oneShotMs > 0
                            ? (float)Math.Min(1.0, elapsed * 1000.0 / shot.oneShotMs)
                            : (float)((elapsed % cfg.seconds) / cfg.seconds);
                        float band = 42 * shot.scale;
                        float center = bounds.Left - bounds.Height * .405f - band + phase * (bounds.Width + bounds.Height * .405f + 2 * band);
                        foreach (var r in lines)
                        {
                            var rect = new RectangleF((float)r.X, (float)r.Y, (float)r.Width, (float)r.Height);
                            var state = g.Save();
                            // A remains clipped to exact physical UIA lines, including the final caret edge.
                            if (inline) g.SetClip(rect);
                            using (var shape = GlassRound(rect, inline ? 3 : .65f * cfg.fontPx * shot.scale))
                            {
                                if (!inline)
                                    for (int j = 4; j >= 1; j--)
                                        using (var pen = new Pen(Color.FromArgb(6, 12, 19, 30), j * 2)) g.DrawPath(pen, shape);
                                using (var neutral = new SolidBrush(Color.FromArgb(inline ? 24 : 156, 235, 241, 247))) g.FillPath(neutral, shape);
                                using (var edge = new Pen(Color.FromArgb(inline ? 55 : 175, Color.White), 1)) g.DrawPath(edge, shape);
                                g.SetClip(shape, CombineMode.Intersect);
                                using (var shine = new LinearGradientBrush(new PointF(center-band, bounds.Top), new PointF(center+band, bounds.Top + 2*band*.405f), Color.Transparent, Color.White))
                                {
                                    // 112 degree sweep: neutral glass never takes the selected tone.
                                    shine.WrapMode = WrapMode.TileFlipXY;
                                    shine.InterpolationColors = new ColorBlend { Colors = new[] { Color.Transparent, Color.FromArgb(190,tint), Color.White, Color.FromArgb(190,tint), Color.Transparent }, Positions = new[] { 0f,.34f,.5f,.66f,1f } };
                                    if (inline)
                                    {
                                        // UIA owns the original glyphs; a low-alpha line sheen leaves them sharp.
                                        using (var wash = new LinearGradientBrush(new PointF(center-band,bounds.Top),new PointF(center+band,bounds.Top+2*band*.405f),Color.Transparent,Color.Transparent))
                                        {
                                            wash.WrapMode=WrapMode.TileFlipXY;
                                            wash.InterpolationColors=new ColorBlend { Colors=new[]{Color.Transparent,Color.FromArgb(90,tint),Color.FromArgb(140,Color.White),Color.Transparent},Positions=new[]{0f,.35f,.5f,1f} };
                                            using(var sweep=new GraphicsPath()) { float skew=bounds.Height*.405f; sweep.AddPolygon(new[]{new PointF(center-band,bounds.Top),new PointF(center+band,bounds.Top),new PointF(center+band-skew,bounds.Bottom),new PointF(center-band-skew,bounds.Bottom)}); var sw=g.Save(); g.SetClip(sweep,CombineMode.Intersect);g.FillRectangle(wash,rect);g.Restore(sw); }
                                        }
                                    }
                                    else using (var font = new Font("Segoe UI",ShimmerPixelSize(cfg.fontPx, shot.scale),FontStyle.Regular,GraphicsUnit.Pixel))
                                    using (var format = (StringFormat)StringFormat.GenericTypographic.Clone())
                                    using (var glyphs = new GraphicsPath())
                                    using (var shadow = new SolidBrush(Color.FromArgb(55,0,0,0)))
                                    using (var ink = new SolidBrush(Color.FromArgb(255,36,45,61)))
                                    {
                                        var display = shot.displayLines ?? ShimmerLayout(shot.text, shot.scale, (int)rect.Width, cfg.fontPx).lines;
                                        for (int i=0;i<display.Length && i<3;i++)
                                        {
                                            var pt = new PointF(rect.X+(float)Math.Ceiling(0.85*cfg.fontPx*shot.scale),rect.Y+(float)Math.Ceiling(0.45*cfg.fontPx*shot.scale)+i*(float)Math.Round(1.3*cfg.fontPx*shot.scale));
                                            glyphs.AddString(display[i],font.FontFamily,(int)font.Style,font.Size,pt,format);
                                        }
                                        var shadowState=g.Save();g.TranslateTransform(0,shot.scale);g.FillPath(shadow,glyphs);g.Restore(shadowState);
                                        g.FillPath(ink,glyphs);
                                        var sweepState=g.Save();
                                        using(var sweep=new GraphicsPath()) { float skew=bounds.Height*.405f; sweep.AddPolygon(new[]{new PointF(center-band,bounds.Top),new PointF(center+band,bounds.Top),new PointF(center+band-skew,bounds.Bottom),new PointF(center-band-skew,bounds.Bottom)}); g.SetClip(sweep,CombineMode.Intersect);g.FillPath(shine,glyphs); }
                                        g.Restore(sweepState);
                                    }
                                    using(var rim=new Pen(Color.FromArgb(55,tint),1)) g.DrawPath(rim,shape);
                                }
                            }
                            g.Restore(state);
                        }
                    }
                    return bitmap;
                }
                catch { bitmap.Dispose(); throw; }
            }
            bool UploadFrame(Bitmap bitmap)
            {
                    IntPtr dc = IntPtr.Zero, mem = IntPtr.Zero, hb = IntPtr.Zero, previous = IntPtr.Zero;
                    try
                    {
                        dc = GetDC(IntPtr.Zero); mem = CreateCompatibleDC(dc); hb = bitmap.GetHbitmap(Color.FromArgb(0)); previous = SelectObject(mem, hb);
                        var pos = new POINT { x = bounds.X, y = bounds.Y }; var size = new ShimmerSize { cx = bounds.Width, cy = bounds.Height };
                        var origin = new POINT(); var blend = new ShimmerBlend { alpha = 255, format = 1 };
                        bool updated = UpdateLayeredWindow(Handle, dc, ref pos, ref size, mem, ref origin, 0, ref blend, 2);
                        if (!updated) End();
                        else System.Threading.Interlocked.Increment(ref shimmerFrameCount);
                        return updated;
                    }
                    finally
                    {
                        if (previous != IntPtr.Zero && mem != IntPtr.Zero) SelectObject(mem, previous);
                        if (hb != IntPtr.Zero) DeleteObject(hb);
                        if (mem != IntPtr.Zero) DeleteDC(mem);
                        if (dc != IntPtr.Zero) ReleaseDC(IntPtr.Zero, dc);
                    }
            }
            protected override void Dispose(bool disposing) { if (disposing) { End(); timer.Dispose(); } base.Dispose(disposing); }
        }

        static bool SameManualField(InlineTarget a, InlineTarget b)
        {
            return a.top == b.top && a.focus == b.focus && a.rid == b.rid;
        }

        static LocalTypingTarget javaTarget;
        static long javaToken;
        static int realKeyTick, javaCopyTick;
        [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
        // [JB-PROOF] Keys for one JetBrains Space×2/Copilot job: "copy" = Ctrl+A, Ctrl+C, Ctrl+End;
        // "paste" = Ctrl+A, Ctrl+V. Only into the same window that was armed, never taking focus.
        static Dictionary<string, object> JavaKeysRaw(string key, string step)
        {
            var r = new Dictionary<string, object> { { "ok", false }, { "reason", "editor-unavailable" } };
            var t = javaTarget;
            long k;
            if (t == null || !long.TryParse(key ?? "", out k) || k != javaToken) return r;
            if (step == "clear") { javaTarget = null; r["ok"] = true; r["reason"] = "cleared"; return r; }
            ushort[] keys = step == "copy" ? new ushort[] { 0x41, 0x43, 0x23 } : step == "paste" ? new ushort[] { 0x41, 0x56 } : null;
            if (keys == null) return r;
            if (!DesktopOk() || GetForegroundWindow() != t.top || FocusOf(t.top) != t.focus) { r["reason"] = "not-focused"; return r; }
            if (!WaitTypingIdle(ProofreadIdleMs, 600)) { r["reason"] = "user-typing"; return r; }
            var wait = Stopwatch.StartNew();
            while (ModsDown() && wait.ElapsedMilliseconds < 500) System.Threading.Thread.Sleep(20);
            if (ModsDown()) { r["reason"] = "user-typing"; return r; }
            if (GetForegroundWindow() != t.top || FocusOf(t.top) != t.focus) { r["reason"] = "not-focused"; return r; }
            // [JB-SAFE] Paste replaces the whole field with what was read at "copy": any real key since
            // then would be wiped, so refuse and let the backend re-read.
            if (step == "paste" && unchecked(System.Threading.Volatile.Read(ref realKeyTick) - javaCopyTick) > 0) { r["reason"] = "user-typing"; return r; }
            // Copy also ends with a plain End so the selection is always collapsed at the end.
            if (step == "copy") keys = new ushort[] { 0x41, 0x43, 0x23, 0 };
            var batch = new INPUT[keys.Length * 4];
            int n = 0;
            for (int i = 0; i < keys.Length; i++)
            {
                ushort vk = keys[i] == 0 ? (ushort)0x23 : keys[i];
                bool ctrl = keys[i] != 0;
                uint ext = vk == 0x23 ? 1u : 0u; // End is an extended key
                ushort[] vks = ctrl ? new ushort[] { 0x11, vk, vk, 0x11 } : new ushort[] { vk, vk };
                uint[] flags = ctrl ? new uint[] { 0, ext, ext | KEYEVENTF_KEYUP, KEYEVENTF_KEYUP } : new uint[] { ext, ext | KEYEVENTF_KEYUP };
                for (int j = 0; j < vks.Length; j++)
                {
                    batch[n].type = INPUT_KEYBOARD;
                    batch[n].u.ki = new KEYBDINPUT { wVk = vks[j], wScan = (ushort)MapVirtualKey(vks[j], 0), dwFlags = flags[j], dwExtraInfo = LocalTypingMarker };
                    n++;
                }
            }
            System.Threading.Interlocked.Increment(ref localReset);
            // [JB-SAFE] One SendInput call: Windows never interleaves the user's keys inside it, so a key
            // typed meanwhile lands after Ctrl+End/Ctrl+V instead of over the Ctrl+A selection.
            uint sent = SendInput((uint)n, batch, Marshal.SizeOf(typeof(INPUT)));
            if (step == "copy") javaCopyTick = Environment.TickCount;
            r["ok"] = sent == n;
            r["reason"] = sent == n ? "sent" : "sendinput";
            return r;
        }

        static Dictionary<string, object> ManualFieldRaw(string cmd, string key, string text)
        {
            var result = new Dictionary<string, object> { { "ok", false }, { "reason", "editor-unavailable" } };
            foreach (var k in new List<long>(manualTargets.Keys))
                if ((DateTime.UtcNow - manualTargets[k].armedAt).TotalSeconds > 300) manualTargets.Remove(k);
            long akey = 0;
            bool hasKey = !string.IsNullOrEmpty(key) && long.TryParse(key, out akey);
            if (cmd == "typingclearfield")
            {
                if (hasKey) { manualTargets.Remove(akey); manualBaseCand.Remove(akey); } else { manualTargets.Clear(); manualBaseCand.Clear(); }
                return result;
            }
            if (cmd == "typingbaselinefield")
            {
                // [MUSE-LATENCY-SEGMENT] Backend reports applied / no-change / same only (R2): move the mark.
                result["ok"] = hasKey && manualBaseCand.ContainsKey(akey);
                result["reason"] = (bool)result["ok"] ? "committed" : "no-candidate";
                if (hasKey) ManualBaselineCommit(akey);
                return result;
            }
            if (cmd == "typingarmfield")
            {
                if (text == "fresh") { manualTargets.Clear(); manualBaseCand.Clear(); } // backend has nothing queued
                LocalTypingTarget scope = null;
                if (!string.IsNullOrEmpty(key))
                {
                    var gesture = System.Threading.Volatile.Read(ref pendingManualKey);
                    if (gesture == null || gesture.bindings != System.Threading.Volatile.Read(ref manualKeys) ||
                        key != gesture.sequence.ToString() ||
                        System.Threading.Interlocked.CompareExchange(ref pendingManualKey, null, gesture) != gesture) return result;
                    scope = gesture.scope;
                }
                if (scope != null && scope.java)
                {
                    // [JB-PROOF] Swing gives no UIA text; the backend reads/writes through the clipboard.
                    if (GetForegroundWindow() != scope.top || FocusOf(scope.top) != scope.focus) { result["reason"] = "focus-changed"; return result; }
                    javaTarget = scope;
                    javaToken = ++inlineRevision;
                    result["reason"] = "java-window";
                    result["token"] = javaToken.ToString();
                    return result;
                }
                // [MANUAL-READ-RETRY] UIA sometimes misses on the first read (short 35 ms budget). The
                // press is explicit, so retry briefly instead of reporting the whole field unreadable.
                InlineTarget target = ReadInline(null, true);
                for (int attempt = 0; target == null && attempt < 2; attempt++)
                {
                    System.Threading.Thread.Sleep(60);
                    target = ReadInline(null, true);
                }
                if (target == null)
                {
                    // [FIX-UNREAD-FALLBACK] UIA khong doc duoc o (Chromium contenteditable lop Group, renderer
                    // ban, UIA het gio): quay ve duong clipboard nhu JetBrains — Ctrl+A/C de doc, Ctrl+A/V de
                    // ghi, clipboard duoc tra lai sau moi buoc. Chi lam khi cua so/focus van dung scope da kiem
                    // mat khau/quyen (khong tu nhan o khi chua kiem).
                    var ftop = GetForegroundWindow();
                    IntPtr ffocus = FocusOf(ftop);
                    if (scope != null && (ftop != scope.top || ffocus != scope.focus)) { result["reason"] = "focus-changed"; return result; }
                    LocalTypingTarget src = scope;
                    if (src == null && localTypingTarget != null && localTypingTarget.top == ftop && localTypingTarget.focus == ffocus)
                        src = localTypingTarget;
                    if (src == null || src.msaaOnly || !DesktopOk()) { result["reason"] = "editor-unavailable"; return result; }
                    javaTarget = src;
                    javaToken = ++inlineRevision;
                    result["reason"] = "java-window";
                    result["token"] = javaToken.ToString();
                    result["fallback"] = "clipboard";
                    return result;
                }
                // [MUSE-LATENCY-SEGMENT] Long fields are fine now: only the segment (<= 600 chars) is sent.
                if (target.value.Length > ManualFieldLimit) { result["reason"] = "too-long"; return result; }
                if (scope != null && (target.top != scope.top.ToInt64() || target.focus != scope.focus.ToInt64() || target.rid != scope.rid))
                {
                    result["reason"] = "focus-changed";
                    return result;
                }
                if (manualTargets.Count >= ManualQueueLimit) { result["reason"] = "busy"; return result; }
                // A request for this field is still waiting: the new segment is the text typed after it.
                InlineTarget pending = null;
                foreach (var t in manualTargets.Values)
                    if (SameManualField(t, target) && (pending == null || t.revision > pending.revision)) pending = t;
                string before = "", baseKind;
                int segAt = 0, segLen = 0;
                int capturedCaret = ManualCaret(target);
                bool baseUsed = false, candOk = true;
                string sv = MsNorm(target.value);
                if (pending != null)
                {
                    int pcs, pol, pat; string pnc, pexp, pwhy;
                    ManualPlan(target.value, pending.segment, pending.segAt, pending.segCtx, pending.segment + "\u0001",
                        out pcs, out pol, out pnc, out pexp, out pwhy, out pat);
                    if (pwhy != "planned" || pat < 0) { result["reason"] = "pending-changed"; return result; }
                    int s = pat + SegTrim(pending.segment).Length, e = capturedCaret >= 0 ? capturedCaret : sv.Length;
                    while (s < e && MsSpace(sv[s])) s++;
                    while (e > s && MsSpace(sv[e - 1])) e--;
                    if (s >= e) { result["reason"] = "nothing-new"; return result; }
                    s = MsCapStart(sv, s, e, ManualSegmentMax);
                    segAt = s; segLen = e - s;
                    before = ManualContext(target.value, s);
                    baseKind = "queued";
                }
                else
                {
                    int caret = capturedCaret, baseEnd = -1;
                    var mark = ManualBaselineOf(target);
                    if (mark != null) baseEnd = ManualBaselineFind(target.value, mark.end, mark.ctx);
                    baseUsed = baseEnd >= 0;
                    // Caret moved back into already corrected text: correct there, keep the later mark.
                    if (baseUsed && caret >= 0 && caret < baseEnd) candOk = false;
                    baseKind = ManualSegmentBounds(target.value, caret, baseEnd, out segAt, out segLen, out before);
                    if (baseKind == "nothing-new") { result["reason"] = "no-new-text"; result["base"] = "baseline"; return result; }
                    if (baseKind == "empty") { result["reason"] = "empty"; return result; }
                }
                // [FIX-SEGMENT-RANGE] Khong cat cut phan ben phai con tro bang ShimmerCaretLength nua:
                // giu tron doan van do ManualSegmentBounds/queued da chon.
                if (segLen <= 0) { result["reason"] = "no-new-text"; return result; }
                string segText = target.value.Substring(segAt, segLen);
                // Short field taken whole: keep the old whole-field write (exact value, ManualWholeField).
                bool whole = target.value.Length <= ManualSegmentMax && segAt == 0 && segText == target.value && pending == null;
                target.segment = whole ? target.value : segText;
                target.isSegment = !whole;
                target.segAt = segAt;
                target.segCtx = ManualBaseCtx(target.value, segAt);
                target.revision = ++inlineRevision;
                target.armedAt = DateTime.UtcNow;
                if (System.Threading.Volatile.Read(ref shimmerPrefs).on) target.shimmer = ShimmerCapture(target, segAt + segLen);
                manualTargets[target.revision] = target;
                if (candOk)
                    manualBaseCand[target.revision] = new ManualBaseline { top = target.top, focus = target.focus, rid = target.rid,
                        end = segAt + segLen, ctx = ManualBaseCtx(target.value, segAt + segLen) };
                result["ok"] = true;
                result["revision"] = target.revision;
                result["text"] = target.segment;
                result["segment"] = target.isSegment;
                result["base"] = baseKind;
                result["baseline"] = baseUsed;
                result["fieldLen"] = target.value.Length;
                if (target.isSegment) result["before"] = before;
                result["fx"] = target.fx; result["fy"] = target.fy; result["fw"] = target.fw; result["fh"] = target.fh;
                return result;
            }

            InlineTarget anchor;
            if (!hasKey || !manualTargets.TryGetValue(akey, out anchor)) return result;
            if (cmd == "typingcheckfield")
            {
                // Queued request about to be sent: drop it if the user already edited inside its segment.
                result["ok"] = true; result["reason"] = "unchecked";
                if (!FieldStillFocused(anchor)) return result;
                var live = ReadInline(anchor, true);
                if (live == null) return result;
                int cs, cl, cat; string cn, ce, why;
                ManualPlan(live.value, anchor.segment, anchor.segAt, anchor.segCtx, anchor.segment + "\u0001", out cs, out cl, out cn, out ce, out why, out cat);
                if (why == "planned" || why == "no-change") { result["reason"] = "intact"; return result; }
                if (!anchor.isSegment && DraftKey(live.value) == DraftKey(anchor.value)) { result["reason"] = "intact"; return result; }
                manualTargets.Remove(akey);
                result["ok"] = false; result["reason"] = why;
                return result;
            }
            if (cmd != "typingapplyfield") return result;
            if (string.IsNullOrEmpty(text) || text.Length > InlineReplacementLimit || text.IndexOf('\0') >= 0)
            {
                manualTargets.Remove(akey);
                return result;
            }
            // Never take focus: wait (anchor kept) until the user is back in the field.
            if (!FieldStillFocused(anchor)) { result["reason"] = "not-focused"; return result; }
            var current = ReadInline(anchor, true);
            if (current == null) { result["reason"] = "not-focused"; return result; }
            if (!anchor.isSegment && DraftKey(current.value) == DraftKey(anchor.value))
            {
                // Field untouched since the press: the original whole-field write.
                manualTargets.Remove(akey);
                result["reason"] = "draft-changed";
                result["mode"] = "field";
                anchor.value = current.value;
                var wait = Stopwatch.StartNew();
                while (ModsDown() && wait.ElapsedMilliseconds < 500) System.Threading.Thread.Sleep(20);
                if (ModsDown() || !FieldStillFocused(anchor)) return result;
                // Baseline candidate = end of the written text; committed only if the backend sees ok (R2).
                ManualBaseline wc;
                if (manualBaseCand.TryGetValue(akey, out wc))
                {
                    int we = text.Length;
                    while (we > 0 && MsSpace(text[we - 1])) we--;
                    wc.end = we; wc.ctx = ManualBaseCtx(text, we);
                }
                return ManualWholeField(anchor, text, result);
            }
            result["mode"] = "segment";
            if (current.value.Length > ManualFieldLimit) { manualTargets.Remove(akey); result["reason"] = "too-long"; return result; }
            int coreStart, oldLen, segFound; string newCore, expected, plan;
            if (!ManualPlan(current.value, anchor.segment, anchor.segAt, anchor.segCtx, text, out coreStart, out oldLen, out newCore, out expected, out plan, out segFound))
            {
                manualTargets.Remove(akey);
                result["reason"] = plan;
                return result;
            }
            // Do not select text under the user's fingers; the backend retries while the anchor is kept.
            if (!WaitTypingIdle(ProofreadIdleMs, 600)) { result["reason"] = "user-typing"; return result; }
            var modsWait = Stopwatch.StartNew();
            while (ModsDown() && modsWait.ElapsedMilliseconds < 500) System.Threading.Thread.Sleep(20);
            if (ModsDown()) { result["reason"] = "user-typing"; return result; }
            if (!FieldStillFocused(anchor)) { result["reason"] = "not-focused"; return result; }
            current = ReadInline(anchor, true);
            if (current == null) { result["reason"] = "not-focused"; return result; }
            if (!ManualPlan(current.value, anchor.segment, anchor.segAt, anchor.segCtx, text, out coreStart, out oldLen, out newCore, out expected, out plan, out segFound))
            {
                manualTargets.Remove(akey);
                result["reason"] = plan;
                return result;
            }
            manualTargets.Remove(akey); // one write attempt; never retry an uncertain write
            ManualBaseline sc;
            if (segFound >= 0 && manualBaseCand.TryGetValue(akey, out sc))
            {
                int ne = segFound + SegTrim(anchor.segment).Length - oldLen + newCore.Length;
                sc.end = ne; sc.ctx = ManualBaseCtx(expected, ne);
            }
            string oldCore = current.value.Substring(coreStart, oldLen);
            result["reason"] = "draft-changed";
            result["caret"] = "unknown";
            var focus = new IntPtr(anchor.focus);
            uint native = ReviewNativePid(anchor.top, anchor.focus);
            if (native != 0)
            {
                var na = new ReviewAnchor { top = anchor.top, focus = anchor.focus, nativePid = native };
                int caretStart, caretEnd, start, end;
                SendMessage(focus, EM_GETSEL, out caretStart, out caretEnd);
                if (ReviewNativeValue(na) != current.value) return result;
                SendMessage(focus, EM_SETSEL, new IntPtr(coreStart), new IntPtr(coreStart + oldLen));
                SendMessage(focus, EM_GETSEL, out start, out end);
                if (start != coreStart || end != coreStart + oldLen || !FieldStillFocused(anchor))
                {
                    // [FIX-NO-STUCK-SELECTION] Vung chon native bi lech: thu gon ve caret cu ngay.
                    ReleaseModifiers();
                    SendMessage(focus, EM_SETSEL, new IntPtr(caretStart), new IntPtr(caretStart));
                    return result;
                }
                System.Threading.Interlocked.Increment(ref localReset);
                result["reason"] = "write-unconfirmed";
                bool written = (bool)ReplaceRaw(anchor.focus, newCore)["ok"];
                result["ok"] = written && ReviewNativeValue(na) == expected;
                // [FIX-NO-STUCK-SELECTION] Ghi that bai: bo vung chon, khong de phim sau xoa doan.
                if (!written) SendMessage(focus, EM_SETSEL, new IntPtr(caretStart), new IntPtr(caretStart));
                int after = ShiftCaret(caretStart == caretEnd ? caretEnd : -1, coreStart, oldLen, newCore.Length);
                if ((bool)result["ok"] && after >= 0 && FieldStillFocused(anchor))
                {
                    SendMessage(focus, EM_SETSEL, new IntPtr(after), new IntPtr(after));
                    result["caret"] = "restored";
                }
                return result;
            }

            var el = Focused();
            object pattern;
            if (el == null || RidOf(el) != anchor.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return result;
            var textPattern = (TextPattern)pattern;
            var document = textPattern.DocumentRange;
            if (document.GetText(ManualFieldLimit + 1) != current.value) return result;
            int caretAfter = ShiftCaret(CaretOffset(textPattern), coreStart, oldLen, newCore.Length);
            var breaks = new char[] { '\r', '\n', '\u2028', '\u2029' };
            // [MUSE-STALL-FIX] Paste co the den muon (Chromium ban): ghi nhan de mo rong cua so xac nhan o duoi.
            bool delayed = false;
            // [FIX-PASTE-PROOF] FastPaste "pasted" = app DA doc du lieu tu clipboard: bang chung paste da chay.
            bool pasteProven = false;
            if (oldCore.IndexOfAny(breaks) >= 0 || newCore.IndexOfAny(breaks) >= 0)
            {
                var copy = new InlineTarget { top = anchor.top, focus = anchor.focus, rid = anchor.rid, value = current.value };
                string reason;
                if (!ReplaceManualLines(copy, textPattern, expected, out reason))
                {
                    if ((reason == "line-selection" || reason == "line-range") &&
                        FallbackSelectAllPaste(anchor, textPattern, current.value, expected, out pasteProven, out delayed))
                    {
                        // Da dan toan o bang expected (giu nguyen phan truoc & phan go them); xuong ack ben duoi.
                    }
                    else
                    {
                        result["reason"] = reason;
                        return result;
                    }
                }
            }
            else
            {
                var range = ManualLineRange(document, current.value, coreStart, oldCore);
                if (range == null)
                {
                    if (!FallbackSelectAllPaste(anchor, textPattern, current.value, expected, out pasteProven, out delayed))
                    {
                        result["reason"] = "line-range";
                        return result;
                    }
                }
                else
                {
                // [FIX-NO-STUCK-SELECTION] Giu caret cu de thu gon neu chon-vung that bai.
                int originalCaret = CaretOffset(textPattern);
                var original = SelOf(textPattern);
                range.Select();
                bool selected = false;
                for (int attempt = 0; attempt < 10; attempt++)
                {
                    if (!FieldStillFocused(anchor) || ModsDown()) break;
                    var fresh = textPattern.DocumentRange;
                    if (fresh.GetText(ManualFieldLimit + 1) != current.value) break;
                    var selection = SelOf(textPattern);
                    if (selection.Length == 1 &&
                        (TypingSelectionMatches(selection[0], range, fresh, oldCore) ||
                         ManualRangeMatches(selection[0], fresh, current.value, coreStart, oldCore)))
                    {
                        selected = true;
                        break;
                    }
                    System.Threading.Thread.Sleep(25);
                }
                bool fallbackApplied = false;
                if (!selected)
                {
                    UnstickSelection(textPattern, original, originalCaret);
                    if (FallbackSelectAllPaste(anchor, textPattern, current.value, expected, out pasteProven, out delayed))
                    {
                        fallbackApplied = true;
                    }
                    else
                    {
                        result["reason"] = "line-selection";
                        return result;
                    }
                }
                if (!fallbackApplied)
                {
                System.Threading.Interlocked.Increment(ref localReset);
                result["reason"] = "write-unconfirmed";
                bool typed = false;
                if (newCore.Length > 20 && !ConsoleCls(ClassName(new IntPtr(anchor.top))) && !ConsoleCls(ClassName(new IntPtr(anchor.focus))))
                {
                    string clipInfo; long pasteMs;
                    string pr = FastPaste(new IntPtr(anchor.top), new IntPtr(anchor.focus), newCore, out clipInfo, out pasteMs);
                    if (pr == "pasted") { typed = true; pasteProven = true; }
                    else if (pr == "unconsumed" || pr == "hung") { typed = true; delayed = true; }
                }
                if (!typed)
                {
                    // [MUSE-STALL-FIX] Chua dan duoc (FastPaste skipped/khong gui phim): App/Chromium co the lam
                    // mat vung chon khi ghi clipboard. Kiem lai va chon lai dung doan truoc khi go; chon lai
                    // van khong dung -> tu choi, khong go sai cho (truoc day go thang vao caret, lam lech chu).
                    var reselect = SelOf(textPattern);
                    var docNow = textPattern.DocumentRange;
                    bool still = reselect.Length == 1 &&
                        (TypingSelectionMatches(reselect[0], range, docNow, oldCore) ||
                         ManualRangeMatches(reselect[0], docNow, current.value, coreStart, oldCore));
                    if (!still)
                    {
                        range.Select();
                        for (int attempt = 0; attempt < 10 && !still; attempt++)
                        {
                            if (!FieldStillFocused(anchor) || ModsDown()) break;
                            var again = SelOf(textPattern);
                            var docAgain = textPattern.DocumentRange;
                            still = again.Length == 1 &&
                                (TypingSelectionMatches(again[0], range, docAgain, oldCore) ||
                                 ManualRangeMatches(again[0], docAgain, current.value, coreStart, oldCore));
                            if (!still) System.Threading.Thread.Sleep(25);
                        }
                    }
                    if (!still)
                    {
                        // [FIX-NO-STUCK-SELECTION] Khong chon lai duoc: thu gon ve caret cu, khong de vung xanh.
                        UnstickSelection(textPattern, original, originalCaret);
                        if (!FallbackSelectAllPaste(anchor, textPattern, current.value, expected, out pasteProven, out delayed))
                        {
                            result["reason"] = "line-selection";
                            return result;
                        }
                    }
                    else if (!SendUnicode(newCore)) return result;
                }
                }
                }
            }
            result["reason"] = "write-unconfirmed";
            var ack = Stopwatch.StartNew();
            // [MUSE-STALL-FIX] "8/88@5:sp/chr" (log 2026-12-05 07:33): chu doc lai la MOT chuoi khac han,
            // khong chi lech khoang trang, nen DraftLoose khong cuu duoc. Ba nhan: exact/loose = da thay;
            // unchanged = o van y nguyen ban truoc (paste chua toi, App xu ly muon); changed = dan sai, tu choi.
            // Paste "unconsumed"/"hung" (Chromium dang ban) co the dan MUON -> cho cua so rong hon + doc lai settle.
            int windowMs = delayed ? 2000 : 1200;
            bool loose = false, settleCheck = false;
            string lastActual = null, lastKind = null;
            while (ack.ElapsedMilliseconds < windowMs && GetForegroundWindow().ToInt64() == anchor.top)
            {
                var observed = Focused();
                object latest;
                if (observed != null && RidOf(observed) == anchor.rid &&
                    observed.TryGetCurrentPattern(TextPattern.Pattern, out latest))
                {
                    string actualText = ((TextPattern)latest).DocumentRange.GetText(ManualFieldLimit + 1);
                    lastActual = actualText;
                    string kind = VerifyKind(actualText, expected, current.value); lastKind = kind;
                    if (kind == "exact" || kind == "loose")
                    {
                        if (kind == "loose" && !settleCheck) { settleCheck = true; loose = true; System.Threading.Thread.Sleep(120); continue; }
                        result["ok"] = true;
                        if (kind == "loose" || loose) { result["reason"] = "written-loose"; result["diag"] = DraftDiff(actualText, expected); }
                        if (caretAfter >= 0 && FieldStillFocused(anchor) && RestoreCaret((TextPattern)latest, expected, caretAfter))
                            result["caret"] = "restored";
                        break;
                    }
                }
                System.Threading.Thread.Sleep(20);
            }
            // [MUSE-STALL-FIX] Doc lai settle: Ctrl+V da gui nhung renderer cua App co the xu ly sau cua so chinh.
            if (!(bool)result["ok"])
            {
                System.Threading.Thread.Sleep(150);
                var observed = Focused();
                object latest;
                if (observed != null && RidOf(observed) == anchor.rid &&
                    observed.TryGetCurrentPattern(TextPattern.Pattern, out latest))
                {
                    string actualText = ((TextPattern)latest).DocumentRange.GetText(ManualFieldLimit + 1);
                    string kind = VerifyKind(actualText, expected, current.value);
                    if (kind == "exact" || kind == "loose")
                    {
                        result["ok"] = true;
                        if (kind == "loose") { result["reason"] = "written-loose"; result["diag"] = DraftDiff(actualText, expected); }
                        if (caretAfter >= 0 && FieldStillFocused(anchor) && RestoreCaret((TextPattern)latest, expected, caretAfter))
                            result["caret"] = "restored";
                    }
                    else { if (actualText != null) lastActual = actualText; lastKind = kind; }
                }
            }
            // [FIX-PASTE-PROOF] Paste chac chan da chay (app da doc clipboard) ma doc lai UIA rong, cham
            // hoac van la ban cu: KHONG coi la that bai neu khong co bang chung trai nguoc (chuoi khac han).
            // Truoc day ca nay bao "chua xac nhan thay chu" du chu da vao o.
            if (!(bool)result["ok"] && pasteProven && GetForegroundWindow().ToInt64() == anchor.top)
            {
                var observed = Focused();
                object latest;
                string actualText = null;
                bool sameField = observed != null && RidOf(observed) == anchor.rid;
                if (sameField && observed.TryGetCurrentPattern(TextPattern.Pattern, out latest))
                    actualText = ((TextPattern)latest).DocumentRange.GetText(ManualFieldLimit + 1);
                bool contradiction = actualText != null && VerifyKind(actualText, expected, current.value) == "changed";
                if (!contradiction)
                {
                    result["ok"] = true;
                    result["reason"] = "written-pasted";
                    if (caretAfter >= 0 && sameField && actualText != null && FieldStillFocused(anchor))
                    {
                        object pat;
                        if (observed.TryGetCurrentPattern(TextPattern.Pattern, out pat) && RestoreCaret((TextPattern)pat, expected, caretAfter))
                            result["caret"] = "restored";
                    }
                }
            }
            if (!(bool)result["ok"])
            {
                if (lastKind == "unchanged") result["reason"] = "write-not-delivered";
                if (lastActual != null) result["diag"] = DraftDiff(lastActual, expected);
            }
            return result;
        }

        static Dictionary<string, object> ManualWholeField(InlineTarget anchor, string text, Dictionary<string, object> result)
        {
            var focus = new IntPtr(anchor.focus);
            uint native = ReviewNativePid(anchor.top, anchor.focus);
            if (native != 0)
            {
                if (ReviewNativeValue(new ReviewAnchor { top = anchor.top, focus = anchor.focus, nativePid = native }) != anchor.value)
                    return result;
                int start, end;
                SendMessage(focus, EM_GETSEL, out start, out end);
                int oldCaret = start;
                SendMessage(focus, EM_SETSEL, IntPtr.Zero, new IntPtr(anchor.value.Length));
                SendMessage(focus, EM_GETSEL, out start, out end);
                if (start != 0 || end != anchor.value.Length || !FieldStillFocused(anchor))
                {
                    // [FIX-NO-STUCK-SELECTION] Khong chon duoc ca o: thu gon ve caret cu.
                    ReleaseModifiers();
                    SendMessage(focus, EM_SETSEL, new IntPtr(oldCaret), new IntPtr(oldCaret));
                    return result;
                }
                System.Threading.Interlocked.Increment(ref localReset);
                result["ok"] = (bool)ReplaceRaw(anchor.focus, text)["ok"];
                if (!(bool)result["ok"]) SendMessage(focus, EM_SETSEL, new IntPtr(oldCaret), new IntPtr(oldCaret));
                return result;
            }

            result["reason"] = "write-unconfirmed";
            var el = Focused();
            object pattern;
            if (el == null || RidOf(el) != anchor.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out pattern)) return result;
            var textPattern = (TextPattern)pattern;
            var document = textPattern.DocumentRange;
            if (document.GetText(InlineReplacementLimit + 1) != anchor.value) return result;
            if (text.IndexOfAny(new char[] { '\r', '\n', '\u2028', '\u2029' }) >= 0)
            {
                if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ||
                    ((ValuePattern)pattern).Current.IsReadOnly || FieldLines(((ValuePattern)pattern).Current.Value) != FieldLines(anchor.value))
                {
                    string reason;
                    result["ok"] = ReplaceManualLines(anchor, textPattern, text, out reason);
                    if (!(bool)result["ok"]) result["reason"] = reason;
                    return result;
                }
                if (!FieldStillFocused(anchor) || ModsDown()) return result;
                System.Threading.Interlocked.Increment(ref localReset);
                if (!SetValueSafe((ValuePattern)pattern, text)) return result; // het gio: ghi chua chac
            }
            else
            {
                var originalSelection = SelOf(textPattern);
                // [FIX-NO-STUCK-SELECTION] Caret cu de thu gon neu chon ca o that bai / go that bai.
                int originalCaret = CaretOffset(textPattern);
                document.Select();
                bool selected = false, sent = false;
                try
                {
                    for (int attempt = 0; attempt < 6; attempt++)
                    {
                        var fresh = textPattern.DocumentRange;
                        if (!FieldStillFocused(anchor) || ModsDown() || fresh.GetText(InlineReplacementLimit + 1) != anchor.value)
                            return result;
                        var ranges = SelOf(textPattern);
                        if (ranges.Length == 1 && TypingSelectionMatches(ranges[0], document, fresh, anchor.value))
                        {
                            selected = true;
                            break;
                        }
                        System.Threading.Thread.Sleep(18);
                    }
                    if (!selected || !FieldStillFocused(anchor)) return result;
                    System.Threading.Interlocked.Increment(ref localReset);
                    if (!SendUnicode(text)) return result;
                    sent = true;
                }
                finally
                {
                    if (!sent) UnstickSelection(textPattern, originalSelection, originalCaret);
                }
            }
            var ack = Stopwatch.StartNew();
            string expectedText = FieldLines(text).Replace('\u00a0', ' ').TrimEnd('\n', ' ');
            while (ack.ElapsedMilliseconds < 700 && GetForegroundWindow().ToInt64() == anchor.top)
            {
                var observed = Focused();
                object latest;
                if (observed != null && RidOf(observed) == anchor.rid &&
                    observed.TryGetCurrentPattern(TextPattern.Pattern, out latest))
                {
                    string actualText = ((TextPattern)latest).DocumentRange.GetText(InlineReplacementLimit + 1);
                    if (actualText != null && FieldLines(actualText).Replace('\u00a0', ' ').TrimEnd('\n', ' ') == expectedText)
                    {
                        result["ok"] = true;
                        break;
                    }
                }
                System.Threading.Thread.Sleep(20);
            }
            return result;
        }

        static Dictionary<string, object> InlineRaw(string cmd, string key, string text)
        {
            var r = new Dictionary<string, object> { { "ok", false } };
            if (cmd == "inlineclear") { inlineTarget = null; System.Threading.Volatile.Write(ref armedTab, null); r["ok"] = true; return r; }
            bool proofread = cmd == "typingapplyauto";
            bool automatic = cmd == "typingread" || cmd == "typingapply" || cmd == "typingapplyauto";
            bool apply = cmd == "typingapply" || cmd == "inlineapply" || proofread;
            if (apply) r["reason"] = "editor";
            if (cmd == "typingread" && (localTypingEnabled || System.Threading.Volatile.Read(ref manualKeys) != null)) RefreshLocalScope();
            if (automatic && !TypingLanguage()) { inlineTarget = null; return r; }
            if (proofread && TypingIdle() < ProofreadIdleMs) return r;
            var prev = cmd == "inlinearm" ? null : inlineTarget;
            if (apply && prev == null) return r;
            if (cmd == "inlineread" && prev == null) return r;
            if (apply)
            {
                // Wait for the global shortcut's modifiers to come up before injecting input.
                var wait = Stopwatch.StartNew();
                while (ModsDown() && wait.ElapsedMilliseconds < 500) System.Threading.Thread.Sleep(20);
                if (ModsDown() || string.IsNullOrEmpty(text) || text.Length > InlineReplacementLimit ||
                    text.IndexOfAny(new char[] { '\r', '\n', '\t', '\0' }) >= 0) return r;
            }
            var next = ReadInline(prev);
            if (cmd == "typingread" && next == null && prev != null)
            {
                prev = null;
                next = ReadInline(null);
            }
            inlineTarget = next;
            if (next == null) return r;
            next.field = prev == null ? ++inlineField : prev.field;
            bool changed = prev != null && next.value != prev.value;
            bool same = prev != null && !changed && next.prefix == prev.prefix && SameCaret(prev, next);
            next.revision = same ? prev.revision : ++inlineRevision;
            next.editVersion = prev == null ? 0 : prev.editVersion + (changed ? 1 : 0);
            if (apply)
            {
                r["reason"] = "revision";
                if (!same || key != next.revision.ToString() || string.IsNullOrEmpty(next.prefix) ||
                    (proofread && (!next.atParagraphEnd || TypingIdle() < ProofreadIdleMs))) return r;
                int shared = 0;
                if (proofread)
                    while (shared < Math.Min(text.Length, next.prefix.Length) && text[shared] == next.prefix[shared]) shared++;
                if (shared > 0 && shared < next.prefix.Length && char.IsLowSurrogate(next.prefix[shared])) shared--;
                string target = next.prefix.Substring(shared), replacement = text.Substring(shared);
                if (target.Length == 0 && replacement.Length == 0) return r;
                r["reason"] = "range";
                var selectionRange = next.range;
                if (shared > 0 && selectionRange != null)
                {
                    selectionRange = selectionRange.Clone();
                    int characters = new System.Globalization.StringInfo(next.prefix.Substring(0, shared)).LengthInTextElements;
                    selectionRange.MoveEndpointByUnit(TextPatternRangeEndpoint.Start, TextUnit.Character, characters);
                    if (!RangeInsideDocument(selectionRange, next.range)) return r;
                    if (selectionRange.GetText(InlineLimit + 1) != target) return r;
                }
                IntPtr fg = new IntPtr(next.top), focus = new IntPtr(next.focus);
                r["reason"] = "selection";
                bool selectedByUs = false;
                try
                {
                    if (next.nativeCaret >= 0)
                    {
                        int start, end;
                        SendMessage(focus, EM_SETSEL, new IntPtr(next.nativeCaret - target.Length), new IntPtr(next.nativeCaret));
                        selectedByUs = true;
                        SendMessage(focus, EM_GETSEL, out start, out end);
                        if (start != next.nativeCaret - target.Length || end != next.nativeCaret) return r;
                    }
                    else
                    {
                        if (selectionRange == null) return r;
                        selectionRange.Select();
                        selectedByUs = true;
                        object obj;
                        var el = Focused();
                        if (RidOf(el) != next.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out obj)) return r;
                        var textPattern = (TextPattern)obj;
                        bool confirmed = false;
                        // Chromium publishes accessibility selections asynchronously after Select.
                        for (int attempt = 0; attempt < 4; attempt++)
                        {
                            var document = textPattern.DocumentRange;
                            if (document.GetText(200001) != next.value || GetForegroundWindow() != fg ||
                                FocusOf(fg) != focus || RidOf(Focused()) != next.rid ||
                                (proofread && TypingIdle() < ProofreadIdleMs)) return r;
                            var selected = SelOf(textPattern);
                            if (selected.Length == 1 && TypingSelectionMatches(selected[0], selectionRange, document, target))
                            {
                                confirmed = true;
                                break;
                            }
                            if (attempt < 3) System.Threading.Thread.Sleep(18);
                        }
                        if (!confirmed) return r;
                    }
                    r["reason"] = "focus";
                    if (GetForegroundWindow() != fg || FocusOf(fg) != focus || RidOf(Focused()) != next.rid ||
                        !DesktopOk() || IsPasswordCls(focus) || ModsDown() ||
                        (automatic && !TypingLanguage()) || (proofread && TypingIdle() < ProofreadIdleMs)) return r;
                    if (next.nativeCaret >= 0)
                    {
                        if (ReviewNativeValue(new ReviewAnchor { top = next.top, focus = next.focus, nativePid = ReviewNativePid(next.top, next.focus) })
                            != next.value) return r;
                        System.Threading.Interlocked.Increment(ref localReset);
                        r["reason"] = "write";
                        r["attempted"] = true;
                        r["ok"] = (bool)ReplaceRaw(next.focus, replacement)["ok"];
                    }
                    else
                    {
                        object pattern;
                        var el = Focused();
                        if (RidOf(el) != next.rid || !el.TryGetCurrentPattern(TextPattern.Pattern, out pattern) ||
                            ((TextPattern)pattern).DocumentRange.GetText(200001) != next.value ||
                            GetForegroundWindow() != fg || FocusOf(fg) != focus || RidOf(Focused()) != next.rid ||
                            ModsDown() || !DesktopOk()) return r;
                        if (replacement.Length == 0 || (proofread && TypingIdle() < ProofreadIdleMs)) return r;
                        System.Threading.Interlocked.Increment(ref localReset);
                        r["reason"] = "write";
                        r["attempted"] = true;
                        r["ok"] = SendUnicode(replacement);
                    }
                }
                finally
                {
                    // [FIX-NO-STUCK-SELECTION] Chua ghi (hoac ghi that bai): tra caret/vung chon cu,
                    // khong de vung xanh con tro cho phim go sau xoa mat doan.
                    if (selectedByUs && (!r.ContainsKey("attempted") || !(bool)r["ok"]))
                    {
                        try { RestoreTypingCaret(next, selectionRange, target.Length); } catch { }
                    }
                }
                if ((bool)r["ok"]) r.Remove("reason");
                return r;
            }
            r["ok"] = true;
            r["field"] = next.field;
            r["revision"] = next.revision;
            r["editVersion"] = next.editVersion;
            r["prefix"] = next.prefix;
            r["x"] = next.x;
            r["y"] = next.y;
            r["caretKnown"] = next.caretKnown;
            r["atParagraphEnd"] = next.atParagraphEnd;
            r["paragraphStart"] = next.paragraphStart;
            r["idleMs"] = TypingIdle();
            r["localTelex"] = localTypingEnabled && ForegroundLanguage() == 0x0409;
            var keyTarget = System.Threading.Volatile.Read(ref localTypingTarget);
            if (keyTarget != null && keyTarget.top.ToInt64() == next.top && keyTarget.focus.ToInt64() == next.focus && keyTarget.rid == next.rid)
            {
                long keyAt = System.Threading.Interlocked.Read(ref keyTarget.keyAt);
                r["recentTyping"] = keyAt > 0 && Stopwatch.GetTimestamp() - keyAt <= Stopwatch.Frequency;
            }
            return r;
        }


        static Dictionary<string, object> EditTrackRaw(long top, long focus, string rid, string text)
        {
            var r = new Dictionary<string, object>(); r["ok"] = false; r["reason"] = "unavailable";
            if (!DesktopOk() || string.IsNullOrEmpty(text) || string.IsNullOrEmpty(rid)) return r;
            var st = StateRaw(top, focus, rid);
            if (!(bool)st["fg"] || !(bool)st["focusOk"] || (bool)st["isPassword"] || (bool)st["elevated"]) return r;
            var el = Focused();
            if (RidOf(el) != rid) return r;
            string value = ReviewValue(el);
            int at = value == null ? -1 : value.IndexOf(text, StringComparison.Ordinal);
            var clk = System.Diagnostics.Stopwatch.StartNew();
            while (at < 0 && clk.ElapsedMilliseconds < 400)
            {
                System.Threading.Thread.Sleep(25);
                var cs = StateRaw(top, focus, rid);
                if (!(bool)cs["fg"] || !(bool)cs["focusOk"] || RidOf(Focused()) != rid) return r;
                value = ReviewValue(el);
                at = value == null ? -1 : value.IndexOf(text, StringComparison.Ordinal);
            }
            if (at < 0) { r["reason"] = "not-observed"; return r; }
            lastEdit = new ReviewAnchor { el = el, rid = rid, value = value, draft = text, top = top, focus = focus, at = DateTime.UtcNow };
            r["ok"] = true; r["reason"] = "tracked"; return r;
        }
        static Dictionary<string, object> EditCheckRaw(string commitText)
        {
            var r = new Dictionary<string, object>(); r["ok"] = false; r["reason"] = "no-anchor";
            if (lastEdit == null) return r;
            if ((DateTime.UtcNow - lastEdit.at).TotalSeconds > 300 || !DesktopOk() ||
                !IsWindow(new IntPtr(lastEdit.top)) || !IsWindow(new IntPtr(lastEdit.focus)) || RidOf(lastEdit.el) != lastEdit.rid)
            {
                lastEdit = null; r["reason"] = "expired"; return r;
            }
            uint pid; GetWindowThreadProcessId(new IntPtr(lastEdit.top), out pid);
            if (IsElevated(pid)) { lastEdit = null; r["reason"] = "elevated"; return r; }
            string current = ReviewValue(lastEdit.el);
            if (current == null) { r["reason"] = "unreadable"; return r; }
            if (current.Trim().Length == 0) { lastEdit = null; r["reason"] = "cleared"; return r; }
            if (!string.IsNullOrEmpty(commitText))
            {
                lastEdit.draft = commitText; lastEdit.value = current; lastEdit.at = DateTime.UtcNow;
                r["ok"] = true; r["reason"] = "committed"; return r;
            }
            int pos, spanLen;
            if (!FindEditedSpan(current, lastEdit.draft, lastEdit.value, out pos, out spanLen))
            {
                r["reason"] = "span-lost"; return r;
            }
            string matched = current.Substring(pos, spanLen);
            r["ok"] = true; r["changed"] = matched != lastEdit.draft;
            r["currentSpan"] = matched; r["baseline"] = lastEdit.draft;
            return r;
        }
        // ---- [P5-RADIAL] Clipboard Radial Menu: nghe copy, Esc/click, dan vao cua so dich ----------------
        // Khong tra/khong ghi tieu de cua so, ten tien trinh hay noi dung clipboard.
        delegate bool EnumWindowsProc(IntPtr h, IntPtr lp);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lp);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
        [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
        [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
        static volatile bool clipWatchOn;
        static uint clipOwnPid; // [B1] Volatile.Read/Write: luong phim (sendtotarget) doc, luong stdin ghi
        static int ccLast, ccPrev;
        static volatile bool ccDown;
        static int radialArmUntil; // [B1] Volatile.Read/Write (hook phim, luong stdin)
        static volatile bool radialEscDown;
        static bool RadialArmed() { int u = System.Threading.Volatile.Read(ref radialArmUntil); return u != 0 && u - Environment.TickCount > 0; }

        static Dictionary<string, object> ClipWatchRaw(string key, string pid)
        {
            var r = new Dictionary<string, object>();
            bool listening = false;
            if (key == "1")
            {
                StartTabHook();
                tabReady.WaitOne(350);
                uint own;
                System.Threading.Volatile.Write(ref clipOwnPid, uint.TryParse(pid ?? "", out own) ? own : 0u);
                var host = ClipStart();
                if (host != null) host.Run(() => { listening = host.Watch(true); }, 1000);
                clipWatchOn = listening;
                r["ok"] = listening;
            }
            else
            {
                clipWatchOn = false;
                var host = clipHost;
                if (host != null) host.Run(() => { host.Watch(false); }, 1000);
                r["ok"] = true;
            }
            r["listening"] = listening;
            r["hook"] = (bool)localHooksReady;
            return r;
        }
        static Dictionary<string, object> RadialArmRaw(string key)
        {
            if (key == "1")
            {
                StartTabHook();
                int until = Environment.TickCount + 10000;
                System.Threading.Volatile.Write(ref radialArmUntil, until == 0 ? 1 : until);
            }
            else System.Threading.Volatile.Write(ref radialArmUntil, 0);
            return new Dictionary<string, object> { { "ok", true } };
        }
        static bool WaitForeground(IntPtr h, int ms)
        {
            var sw = Stopwatch.StartNew();
            while (true)
            {
                if (GetForegroundWindow() == h) return true;
                if (sw.ElapsedMilliseconds >= ms) return false;
                System.Threading.Thread.Sleep(15);
            }
        }
        static INPUT RadialKey(ushort vk, bool up)
        {
            var k = new INPUT { type = INPUT_KEYBOARD };
            k.u.ki = new KEYBDINPUT { wVk = vk, wScan = (ushort)MapVirtualKey(vk, 0), dwFlags = up ? KEYEVENTF_KEYUP : 0u, dwExtraInfo = LocalTypingMarker };
            return k;
        }
        // 3 tang: SetForegroundWindow -> AttachThreadInput + BringWindowToTop -> meo Alt (F24 de Alt khong mo menu).
        static bool RadialFocus(IntPtr h)
        {
            var sw = Stopwatch.StartNew();
            if (GetForegroundWindow() == h) return true;
            SetForegroundWindow(h);
            if (WaitForeground(h, 120)) return true;
            uint dummy;
            uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out dummy), me = GetCurrentThreadId();
            bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
            try { BringWindowToTop(h); SetForegroundWindow(h); }
            finally { if (attached) AttachThreadInput(me, fgThread, false); }
            if (WaitForeground(h, 120)) return true;
            int size = Marshal.SizeOf(typeof(INPUT));
            System.Threading.Interlocked.Increment(ref localReset);
            uint downs = SendInput(3, new[] { RadialKey(0x12, false), RadialKey(0x87, false), RadialKey(0x87, true) }, size);
            try { SetForegroundWindow(h); }
            finally
            {
                if (downs >= 2 && downs < 3) SendInput(1, new[] { RadialKey(0x87, true) }, size);
                if (downs >= 1) SendInput(1, new[] { RadialKey(0x12, true) }, size);
            }
            return WaitForeground(h, Math.Max(50, 500 - (int)sw.ElapsedMilliseconds));
        }
        static Dictionary<string, object> SendToTargetRaw(string proc, string titleHas, string rid)
        {
            var sw = Stopwatch.StartNew();
            var r = new Dictionary<string, object> { { "ok", false }, { "reason", "bad-args" }, { "restored", false } };
            try
            {
                string[] parts = (rid ?? "").Split('|');
                uint seq;
                if (parts.Length != 2 || !uint.TryParse(parts[0], out seq) || (parts[1] != "0" && parts[1] != "1")) return r;
                bool submit = parts[1] == "1";
                if (!DesktopOk()) { r["reason"] = "locked"; return r; }
                var wins = new List<RadialWin>();
                var exes = new Dictionary<uint, string>();
                uint ownPid = System.Threading.Volatile.Read(ref clipOwnPid), workerPid = (uint)Process.GetCurrentProcess().Id;
                // [B3] Loc re truoc (pid/hien/tool/owned), roi moi goi Cloaked/TitleOf/ExeOf (dat: DWM, WM_GETTEXT, mo process).
                // Cua so bi loai o day RadialPickAll cung loai, nen ket qua chon khong doi.
                EnumWindowsProc cb = (h, lp) => {
                    var w = new RadialWin { h = h.ToInt64() };
                    GetWindowThreadProcessId(h, out w.pid);
                    if ((ownPid != 0 && w.pid == ownPid) || (workerPid != 0 && w.pid == workerPid)) return true;
                    w.visible = IsWindowVisible(h);
                    w.iconic = IsIconic(h);
                    if (!w.visible && !w.iconic) return true;
                    w.tool = (GetWindowLong(h, GWL_EXSTYLE) & 0x80) != 0;
                    if (w.tool) return true;
                    w.owned = GetWindow(h, 4) != IntPtr.Zero;
                    if (w.owned) return true;
                    w.cloaked = Cloaked(h);
                    if (w.cloaked && !w.iconic) return true;
                    w.title = TitleOf(h);
                    if (string.IsNullOrEmpty((w.title ?? "").Trim())) return true;
                    string exe;
                    if (!exes.TryGetValue(w.pid, out exe)) { exe = ExeOf(w.pid); exes[w.pid] = exe; }
                    w.exe = exe;
                    wins.Add(w);
                    return true;
                };
                EnumWindows(cb, IntPtr.Zero);
                GC.KeepAlive(cb);
                // [R2] Nhieu cua so cung khop (nhieu workspace/cua so trinh duyet): theo Z-order (gan nhat truoc),
                // uu tien cua so co o chat (quet UIA tung cua so khong thu nho, tong tran ChatPickBudgetMs).
                var picks = RadialPickAll(wins, proc, titleHas, ownPid, workerPid, 4);
                if (picks.Count == 0) { r["reason"] = "not-found"; return r; }
                int at = picks[0];
                int profile = ChatProfile(wins[at].exe, wins[at].title);
                if (picks.Count > 1)
                {
                    var pickSw = Stopwatch.StartNew();
                    foreach (int i in picks)
                    {
                        if (pickSw.ElapsedMilliseconds > ChatPickBudgetMs) break;
                        var cw = wins[i];
                        if (cw.iconic) continue;
                        int pf = ChatProfile(cw.exe, cw.title);
                        var cs = ChatScanWin(new IntPtr(cw.h), cw.pid, pf, false, ChatScanMs);
                        if (cs != null && cs.box != null) { at = i; profile = pf; break; }
                    }
                    r["winPick"] = picks.IndexOf(at);
                }
                var target = wins[at];
                wins.Clear();
                IntPtr top = new IntPtr(target.h);
                if (IsElevated(target.pid)) { r["reason"] = "elevated"; return r; }
                if (seq != GetClipboardSequenceNumber() || !IsClipboardFormatAvailable(CF_UNICODETEXT)) { r["reason"] = "clip-changed"; return r; }
                if (IsIconic(top)) { ShowWindow(top, 9); r["restored"] = true; }
                if (!RadialFocus(top)) { r["reason"] = "focus-denied"; return r; }
                // [B3] Cho focus vao cua so dich: toi thieu 50 ms, roi poll 15 ms toi khi co focus, tran 150 ms.
                var focusSw = Stopwatch.StartNew();
                System.Threading.Thread.Sleep(50);
                while ((GetForegroundWindow() != top || FocusOf(top) == IntPtr.Zero) && focusSw.ElapsedMilliseconds < 150)
                    System.Threading.Thread.Sleep(15);
                if (GetForegroundWindow() != top) { r["reason"] = "focus-denied"; return r; }
                if (IsPasswordCls(FocusOf(top))) { r["reason"] = "password"; return r; }
                // [R2] Chi dan khi focus o dung o chat (hoac app tu them khong tu Enter); khong thay -> giu clipboard,
                // cua so dich van o foreground, tra chat-box-not-found.
                var chatSw = Stopwatch.StartNew();
                string chatWhy;
                bool chatOk = ChatEnsure(top, target.pid, profile, submit, out chatWhy);
                r["chatTargetWhy"] = chatWhy;
                r["chatMs"] = chatSw.ElapsedMilliseconds;
                if (!chatOk) { r["reason"] = "chat-box-not-found"; return r; }
                var wait = Stopwatch.StartNew();
                while (ModsDown() && wait.ElapsedMilliseconds < 1000) System.Threading.Thread.Sleep(20);
                if (ModsDown()) { r["reason"] = "mods-held"; return r; }
                if (seq != GetClipboardSequenceNumber() || !IsClipboardFormatAvailable(CF_UNICODETEXT)) { r["reason"] = "clip-changed"; return r; }
                var keys = new[] { RadialKey(0x11, false), RadialKey(0x56, false), RadialKey(0x56, true), RadialKey(0x11, true) };
                int size = Marshal.SizeOf(typeof(INPUT));
                System.Threading.Interlocked.Increment(ref localReset);
                uint sent = SendInput(4, keys, size);
                if (sent < 4)
                {
                    var ups = new List<INPUT>();
                    for (int i = (int)sent; i < 4; i++) if (keys[i].u.ki.dwFlags == KEYEVENTF_KEYUP) ups.Add(keys[i]);
                    if (sent > 0 && ups.Count > 0) SendInput((uint)ups.Count, ups.ToArray(), size);
                    r["reason"] = "sendinput"; return r;
                }
                if (submit)
                {
                    System.Threading.Thread.Sleep(120);
                    uint entered = SendInput(2, new[] { RadialKey(0x0D, false), RadialKey(0x0D, true) }, size);
                    if (entered == 1) SendInput(1, new[] { RadialKey(0x0D, true) }, size);
                    if (entered < 2) { r["reason"] = "sendinput"; return r; }
                    r["ok"] = true; r["reason"] = "sent-submit"; return r;
                }
                r["ok"] = true; r["reason"] = "sent"; return r;
            }
            finally { r["ms"] = sw.ElapsedMilliseconds; }
        }

        // [R2 RADIAL-CHAT-TARGET] UIA: doc o dang focus + quet o chat trong cua so dich (1 lan FindAll co cache,
        // tran ChatScanMs qua UiaCallIn theo PID app dich). Khong doc Value/noi dung o.
        // Do that 2026-11-29 (Kiro/Antigravity/ChatGPT/Gemini): FindAll hep 77-220 ms, dinh 378 ms; FindAll moi phan tu focus 170-490 ms.
        const int ChatScanMs = 350, ChatPickBudgetMs = 500;
        const uint ChatInputMouse = 0, ChatMouseDown = 0x2, ChatMouseUp = 0x4;
        [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
        sealed class ChatScan { public ChatCand focus; public AutomationElement box; public int count; }
        static CacheRequest ChatReq()
        {
            var q = new CacheRequest();
            q.Add(AutomationElement.ControlTypeProperty);
            q.Add(AutomationElement.NameProperty);
            q.Add(AutomationElement.AutomationIdProperty);
            q.Add(AutomationElement.ClassNameProperty);
            q.Add(AutomationElement.IsKeyboardFocusableProperty);
            q.Add(AutomationElement.IsOffscreenProperty);
            q.Add(AutomationElement.IsValuePatternAvailableProperty);
            q.Add(AutomationElement.IsTextPatternAvailableProperty);
            q.Add(ValuePattern.IsReadOnlyProperty);
            q.Add(AutomationElement.BoundingRectangleProperty);
            q.TreeScope = TreeScope.Element;
            return q;
        }
        static ChatCand ChatCandOf(AutomationElement e, double wy, double wh)
        {
            var c = new ChatCand();
            try
            {
                var ct = e.GetCachedPropertyValue(AutomationElement.ControlTypeProperty) as ControlType;
                c.type = ct == null ? "" : ct.ProgrammaticName.Replace("ControlType.", "");
                c.name = e.GetCachedPropertyValue(AutomationElement.NameProperty) as string ?? "";
                c.aid = e.GetCachedPropertyValue(AutomationElement.AutomationIdProperty) as string ?? "";
                c.cls = e.GetCachedPropertyValue(AutomationElement.ClassNameProperty) as string ?? "";
                c.kbd = e.GetCachedPropertyValue(AutomationElement.IsKeyboardFocusableProperty) is bool && (bool)e.GetCachedPropertyValue(AutomationElement.IsKeyboardFocusableProperty);
                c.off = e.GetCachedPropertyValue(AutomationElement.IsOffscreenProperty) is bool && (bool)e.GetCachedPropertyValue(AutomationElement.IsOffscreenProperty);
                bool hasV = e.GetCachedPropertyValue(AutomationElement.IsValuePatternAvailableProperty) is bool && (bool)e.GetCachedPropertyValue(AutomationElement.IsValuePatternAvailableProperty);
                c.text = e.GetCachedPropertyValue(AutomationElement.IsTextPatternAvailableProperty) is bool && (bool)e.GetCachedPropertyValue(AutomationElement.IsTextPatternAvailableProperty);
                if (hasV) { object ro = e.GetCachedPropertyValue(ValuePattern.IsReadOnlyProperty, true); c.valueRw = ro is bool && !(bool)ro; }
                object rb = e.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty, true);
                if (rb is System.Windows.Rect && !((System.Windows.Rect)rb).IsEmpty && wh > 0) c.y = (((System.Windows.Rect)rb).Y - wy) / wh;
            }
            catch { }
            return c;
        }
        static string ChatAnc(AutomationElement e, AutomationElement root)
        {
            var sb = new StringBuilder();
            try
            {
                var walker = TreeWalker.ControlViewWalker;
                var p = e;
                for (int i = 0; i < 12 && p != null; i++)
                {
                    p = walker.GetParent(p);
                    if (p == null || (root != null && Automation.Compare(p, root))) break;
                    sb.Append(p.Current.ClassName).Append('|');
                }
            }
            catch { }
            return sb.ToString();
        }
        static ChatScan ChatScanWin(IntPtr top, uint pid, int profile, bool withFocus, int ms)
        {
            return UiaCallIn(pid, () => ChatScanCore(top, pid, profile, withFocus), ms, (ChatScan)null, "chatscan");
        }
        static ChatScan ChatScanCore(IntPtr top, uint pid, int profile, bool withFocus)
        {
            var s = new ChatScan();
            var root = AutomationElement.FromHandle(top);
            var wr = root.Current.BoundingRectangle;
            double wy = wr.IsEmpty ? 0 : wr.Y, wh = wr.IsEmpty ? 0 : wr.Height;
            var req = ChatReq();
            if (withFocus)
            {
                try
                {
                    var f = AutomationElement.FocusedElement;
                    if (f != null && f.Current.ProcessId == (int)pid)
                    {
                        s.focus = ChatCandOf(f.GetUpdatedCache(req), wy, wh);
                        s.focus.anc = ChatAnc(f, root);
                        if (ChatIsBox(s.focus, profile)) return s;
                    }
                }
                catch { }
            }
            // Chi Edit / ComboBox / phan tu co TextPattern (contenteditable) nhan focus: nhanh gap 2 so voi moi phan tu focus.
            var cond = new AndCondition(new PropertyCondition(AutomationElement.IsKeyboardFocusableProperty, true),
                new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit),
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ComboBox),
                    new PropertyCondition(AutomationElement.IsTextPatternAvailableProperty, true)));
            AutomationElementCollection all;
            using (req.Activate()) all = root.FindAll(TreeScope.Descendants, cond);
            s.count = all.Count;
            var cands = new List<ChatCand>();
            var els = new List<AutomationElement>();
            foreach (AutomationElement e in all)
            {
                var c = ChatCandOf(e, wy, wh);
                if (!ChatIsBox(c, profile)) continue;
                c.anc = ChatAnc(e, root);
                if (!ChatIsBox(c, profile)) continue;
                cands.Add(c);
                els.Add(e);
            }
            int at = ChatPick(cands, profile);
            if (at >= 0) s.box = els[at];
            return s;
        }
        // Focus dang o o chat (hoac phan tu con cua no, vd doan ProseMirror)?
        static bool ChatFocusIs(AutomationElement box, uint pid)
        {
            return UiaCallIn(pid, () => {
                try
                {
                    var f = AutomationElement.FocusedElement;
                    var walker = TreeWalker.ControlViewWalker;
                    for (int i = 0; i < 5 && f != null; i++)
                    {
                        if (Automation.Compare(f, box)) return true;
                        f = walker.GetParent(f);
                    }
                }
                catch { }
                return false;
            }, 150, false, "chatfocused");
        }
        // Click trai 1 lan vao tam o chat: chi khi cua so dich con foreground, diem nam trong khung cua so,
        // WindowFromPoint thuoc dung cua so va UIA tai diem do la chinh o chat. Tra con tro chuot ve cho cu.
        static bool ChatClick(IntPtr top, uint pid, AutomationElement box)
        {
            if (GetForegroundWindow() != top || ModsDown()) return false;
            var r = UiaCallIn(pid, () => { try { return box.Current.BoundingRectangle; } catch { return System.Windows.Rect.Empty; } },
                150, System.Windows.Rect.Empty, "chatrect");
            if (r.IsEmpty) return false;
            RECT wr;
            if (!GetWindowRect(top, out wr)) return false;
            int x, y;
            if (!ChatClickPoint((int)r.Left, (int)r.Top, (int)r.Right, (int)r.Bottom, wr.left, wr.top, wr.right, wr.bottom, out x, out y)) return false;
            IntPtr hit = WindowFromPoint(new POINT { x = x, y = y });
            if (hit == IntPtr.Zero || GetAncestor(hit, 2) != top) return false;
            bool same = UiaCallIn(pid, () => {
                try
                {
                    var e = AutomationElement.FromPoint(new System.Windows.Point(x, y));
                    var walker = TreeWalker.ControlViewWalker;
                    for (int i = 0; i < 5 && e != null; i++)
                    {
                        if (Automation.Compare(e, box)) return true;
                        e = walker.GetParent(e);
                    }
                }
                catch { }
                return false;
            }, 150, false, "chatpoint");
            if (!same) return false;
            POINT old;
            bool hadOld = GetCursorPos(out old);
            if (!SetCursorPos(x, y)) return false;
            int size = Marshal.SizeOf(typeof(INPUT));
            var down = new INPUT { type = ChatInputMouse };
            down.u.mi = new MOUSEINPUT { dwFlags = ChatMouseDown, dwExtraInfo = LocalTypingMarker };
            var up = new INPUT { type = ChatInputMouse };
            up.u.mi = new MOUSEINPUT { dwFlags = ChatMouseUp, dwExtraInfo = LocalTypingMarker };
            System.Threading.Interlocked.Increment(ref localReset);
            uint sent = SendInput(2, new[] { down, up }, size);
            if (sent == 1) SendInput(1, new[] { up }, size);
            System.Threading.Thread.Sleep(20);
            if (hadOld) SetCursorPos(old.x, old.y);
            return sent == 2;
        }
        // true = duoc dan. why: focused | found-setfocus | found-click | custom-legacy | excluded-<x> | known-no-box |
        // known-no-focus | custom-enter | focus-failed | scan-<...> (UIA het gio).
        static bool ChatEnsure(IntPtr top, uint pid, int profile, bool willEnter, out string why)
        {
            var s = ChatScanWin(top, pid, profile, true, ChatScanMs);
            string act = ChatDecide(s == null ? null : s.focus, profile, s != null && s.box != null, willEnter, out why);
            if (s == null) why = "scan-" + why;
            if (act == "paste") return true;
            if (act == "block") return false;
            var box = s.box;
            UiaCallIn(pid, () => { try { box.SetFocus(); return true; } catch { return false; } }, 150, false, "chatsetfocus");
            System.Threading.Thread.Sleep(40);
            if (ChatFocusIs(box, pid)) { why = "found-setfocus"; return true; }
            if (ChatClick(top, pid, box))
            {
                System.Threading.Thread.Sleep(50);
                if (ChatFocusIs(box, pid)) { why = "found-click"; return true; }
            }
            why = "focus-failed";
            return false;
        }
        // >>> RADIAL_MATCH
        // Ham thuan (khong DllImport, khong UIA): lab\acc\radial-window.test.ps1 cat khoi nay de kiem.
        sealed class RadialWin { public long h; public uint pid; public string exe, title; public bool visible, iconic, cloaked, tool, owned; }
        static string RadialNorm(string s)
        {
            string v = (s ?? "").Trim().ToLowerInvariant();
            if (v.EndsWith(".exe")) v = v.Substring(0, v.Length - 4).TrimEnd();
            return v;
        }
        static bool RadialMatch(RadialWin w, string proc, string titleHas)
        {
            if (w == null) return false;
            string p = RadialNorm(proc), t = (titleHas ?? "").Trim();
            if (p.Length == 0 && t.Length == 0) return false;
            if (p.Length > 0 && RadialNorm(w.exe) != p) return false;
            if (t.Length > 0 && (w.title ?? "").IndexOf(t, StringComparison.OrdinalIgnoreCase) < 0) return false;
            return true;
        }
        // wins theo Z-order (EnumWindows): cua so khop dau tien = gan nhat.
        static int RadialPick(List<RadialWin> wins, string proc, string titleHas, uint ownPid, uint workerPid)
        {
            if (wins == null) return -1;
            for (int i = 0; i < wins.Count; i++)
            {
                var w = wins[i];
                if (w == null) continue;
                if ((ownPid != 0 && w.pid == ownPid) || (workerPid != 0 && w.pid == workerPid)) continue;
                if (!w.visible && !w.iconic) continue;
                if (w.cloaked && !w.iconic) continue;
                if (w.tool || w.owned) continue;
                if (string.IsNullOrEmpty((w.title ?? "").Trim())) continue;
                if (RadialMatch(w, proc, titleHas)) return i;
            }
            return -1;
        }
        // null = bao copy; khac = ly do bo qua (excluded | self | no-text).
        static string ClipSkip(bool excluded, uint ownerPid, uint workerPid, uint ownPid, int sinceJavaCopyMs, bool hasText)
        {
            if (excluded) return "excluded";
            if (ownerPid != 0 && (ownerPid == workerPid || ownerPid == ownPid)) return "self";
            if (sinceJavaCopyMs >= 0 && sinceJavaCopyMs < 2000) return "self";
            if (!hasText) return "no-text";
            return null;
        }
        static string ClipPreview(string s, int max)
        {
            if (string.IsNullOrEmpty(s) || max <= 0) return "";
            var b = new StringBuilder(Math.Min(s.Length, max * 2 + 8));
            bool space = false;
            foreach (char c in s)
            {
                if (char.IsWhiteSpace(c) || char.IsControl(c)) { space = true; continue; }
                if (space && b.Length > 0) b.Append(' ');
                space = false;
                b.Append(c);
                if (b.Length > max + 1) break;
            }
            string v = b.ToString();
            if (v.Length <= max) return v;
            int cut = max - 1;
            if (cut > 0 && char.IsHighSurrogate(v[cut - 1])) cut--;
            return v.Substring(0, cut).TrimEnd() + "\u2026";
        }
        static int ClipLen(string head, long totalChars)
        {
            head = head ?? "";
            if (totalChars <= head.Length) return head.Trim().Length;
            return (int)Math.Min(totalChars, int.MaxValue);
        }
        // [R2 RADIAL-CHAT-TARGET] Chon o chat truoc khi dan (ham thuan; dau hieu do that 2026-11-29:
        // src\.agents\tasks\radial-chat-target\UIA-FINDINGS.md). anc = ClassName cac tang cha, noi bang '|'.
        sealed class ChatCand { public string type = "", name = "", aid = "", cls = "", anc = ""; public bool kbd, off, valueRw, text; public double y; }
        const int ChatNone = 0, ChatKiro = 1, ChatAntigravity = 2, ChatGpt = 3, ChatGemini = 4;
        static readonly string[] ChatBrowsers = { "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "zen", "browser", "coccoc", "thorium", "chromium" };
        static readonly string[] ChatWords = { "chat", "prompt", "message", "composer", "ask ", "nhắn", "hỏi", "prosemirror", "ql-editor", "lexical", "tiptap" };
        static bool ChatHas(string s, string part) { return (s ?? "").IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0; }
        // Ho so theo cua so dich: exe cua app (Kiro/Antigravity/ChatGPT/Gemini desktop); trinh duyet thi theo tieu de.
        static int ChatProfile(string exe, string title)
        {
            string e = RadialNorm(exe);
            if (e == "kiro") return ChatKiro;
            if (e == "antigravity") return ChatAntigravity;
            if (e == "chatgpt") return ChatGpt;
            if (e == "gemini") return ChatGemini;
            if (Array.IndexOf(ChatBrowsers, e) < 0) return ChatNone;
            if (ChatHas(title, "ChatGPT")) return ChatGpt;
            if (ChatHas(title, "Gemini")) return ChatGemini;
            return ChatNone;
        }
        // null = khong thuoc vung loai; khac = ly do (khong bao gio dan vao day).
        static string ChatExcluded(ChatCand c)
        {
            if (c == null) return "none";
            string cls = c.cls ?? "", anc = c.anc ?? "", nm = (c.name ?? "").Trim(), aid = c.aid ?? "";
            if (aid == "RootWebArea" || c.type == "Document") return "page";
            if (ChatHas(cls, "xterm-helper-textarea")) return "terminal";
            if (ChatHas(cls, "OmniboxViewViews") || ChatHas(cls, "urlbar") || aid == "urlbar-input" ||
                nm.Equals("Address and search bar", StringComparison.OrdinalIgnoreCase) ||
                nm.StartsWith("Thanh địa chỉ", StringComparison.OrdinalIgnoreCase)) return "urlbar";
            if (ChatHas(cls, "ql-clipboard")) return "clipbuf";
            bool chatPart = ChatHas(anc, "interactive-input-part") || ChatHas(anc, "chat-input");
            if (!chatPart && (ChatHas(cls, "inputarea") || ChatHas(cls, "native-edit-context") ||
                ChatHas(anc, "monaco-editor") || ChatHas(anc, "editor-instance"))) return "code";
            return null;
        }
        static bool ChatIsBox(ChatCand c, int profile)
        {
            if (c == null || !c.kbd || c.off || !(c.valueRw || c.text) || ChatExcluded(c) != null) return false;
            string cls = c.cls ?? "", nm = (c.name ?? "").Trim(), aid = c.aid ?? "";
            switch (profile)
            {
                case ChatKiro: return ChatHas(cls, "chat-input-content");
                case ChatAntigravity:
                    return c.type == "ComboBox" && c.valueRw && (nm.Equals("Message input", StringComparison.OrdinalIgnoreCase) || ChatHas(cls, "cursor-text"));
                case ChatGpt: return ChatHas(cls, "ProseMirror") || aid == "prompt-textarea";
                case ChatGemini: return ChatHas(cls, "ql-editor") || ChatHas(nm, "prompt for Gemini");
                default:
                    if (c.type != "Edit" && c.type != "Group" && c.type != "ComboBox" && c.type != "Custom") return false;
                    string all = cls + " " + nm + " " + aid + " ";
                    foreach (var w in ChatWords) if (ChatHas(all, w)) return true;
                    return false;
            }
        }
        // O chat thap nhat trong cua so (o nhap nam o day panel); -1 = khong co.
        static int ChatPick(List<ChatCand> list, int profile)
        {
            int at = -1;
            if (list == null) return at;
            for (int i = 0; i < list.Count; i++)
                if (ChatIsBox(list[i], profile) && (at < 0 || list[i].y > list[at].y)) at = i;
            return at;
        }
        // paste = dan ngay | focus = dua focus vao o tim thay roi dan | block = chat-box-not-found.
        static string ChatDecide(ChatCand focus, int profile, bool found, bool willEnter, out string why)
        {
            if (focus != null && ChatIsBox(focus, profile)) { why = "focused"; return "paste"; }
            if (found) { why = "found"; return "focus"; }
            string ex = focus == null ? null : ChatExcluded(focus);
            if (ex != null) { why = "excluded-" + ex; return "block"; }
            if (profile != ChatNone) { why = focus == null ? "known-no-focus" : "known-no-box"; return "block"; }
            if (willEnter) { why = "custom-enter"; return "block"; }
            why = "custom-legacy";
            return "paste";
        }
        // Moi cua so khop theo Z-order (gan nhat truoc), cung luat loc voi RadialPick.
        static List<int> RadialPickAll(List<RadialWin> wins, string proc, string titleHas, uint ownPid, uint workerPid, int max)
        {
            var l = new List<int>();
            if (wins == null) return l;
            for (int i = 0; i < wins.Count && l.Count < max; i++)
            {
                var w = wins[i];
                if (w == null) continue;
                if ((ownPid != 0 && w.pid == ownPid) || (workerPid != 0 && w.pid == workerPid)) continue;
                if (!w.visible && !w.iconic) continue;
                if (w.cloaked && !w.iconic) continue;
                if (w.tool || w.owned) continue;
                if (string.IsNullOrEmpty((w.title ?? "").Trim())) continue;
                if (RadialMatch(w, proc, titleHas)) l.Add(i);
            }
            return l;
        }
        // Diem click du phong: tam o, phai nam trong khung cua so dich (khong click ra ngoai).
        static bool ChatClickPoint(int l, int t, int r, int b, int wl, int wt, int wr, int wb, out int x, out int y)
        {
            x = l + (r - l) / 2; y = t + (b - t) / 2;
            if (r - l < 4 || b - t < 4) return false;
            return x > wl && x < wr && y > wt && y < wb;
        }
        // <<< RADIAL_MATCH
        public static string Ready(long loadMs) { InputStart(); var kv = new List<string>(); Add(kv, "ready", true); Add(kv, "load_ms", loadMs); return Done(kv, null); }
    }
}
'@

$t0 = [Diagnostics.Stopwatch]::StartNew()
$refs = 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.Core', 'System.Drawing'
# Cache the compiled worker by source hash so a restart skips the ~1 s C# compile.
$pinLoaded = $false
try {
  $sha1 = [Security.Cryptography.SHA1]::Create()
  $hash = ([BitConverter]::ToString($sha1.ComputeHash([Text.Encoding]::UTF8.GetBytes($src))) -replace '-', '').Substring(0, 20).ToLowerInvariant()
  $cacheDir = Join-Path $env:LOCALAPPDATA 'MiTiFlow\pin-cache'
  $dll = Join-Path $cacheDir "mitpin-$hash.dll"
  if (-not (Test-Path -LiteralPath $dll)) {
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    $tmp = Join-Path $cacheDir "mitpin-$hash-$PID.dll"
    Add-Type -TypeDefinition $src -ReferencedAssemblies $refs -OutputAssembly $tmp -OutputType Library
    try { Move-Item -LiteralPath $tmp -Destination $dll -ErrorAction Stop } catch { Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue }
    Get-ChildItem -LiteralPath $cacheDir -Filter 'mitpin-*.dll' -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -ne $dll } | Remove-Item -ErrorAction SilentlyContinue
  }
  Add-Type -LiteralPath $dll
  $pinLoaded = $true
} catch { $pinLoaded = $false }
if (-not $pinLoaded -and -not ('MitPin.W' -as [type])) {
  Add-Type -TypeDefinition $src -ReferencedAssemblies $refs
}
$ready = [MitPin.W]::Ready($t0.ElapsedMilliseconds)

# Console da khoa UTF-8 o dau file ([P2-UTF8]); van tu doc stdin bang StreamReader UTF-8 khong BOM
# va ghi stdout qua EmitLine (UTF-8) de khong phu thuoc bang ma console khi stdout la pipe.
$enc = New-Object System.Text.UTF8Encoding($false)
$sr = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $enc)
[MitPin.W]::EmitLine($ready)

try {
while ($true) {
  $line = $sr.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  try { $o = ConvertFrom-Json $line } catch { [MitPin.W]::EmitLine('{"err":"bad-json"}'); continue }
  if ($o.cmd -eq 'bye') { break }
  $top = 0L; $focus = 0L
  if ($null -ne $o.top) { $top = [long]$o.top }
  if ($null -ne $o.focus) { $focus = [long]$o.focus }
  $rid = if ($null -ne $o.rid) { [string]$o.rid } else { $null }
  $txt = if ($null -ne $o.text) { [string]$o.text } else { $null }
  # [B1] typeall dan nhanh/sendtotarget tra $null: luong phim tu EmitLine dung id khi xong.
  $res = [MitPin.W]::Exec([string]$o.id, [string]$o.cmd, $top, $focus, $rid, $txt, [string]$o.key)
  if (-not [string]::IsNullOrEmpty($res)) { [MitPin.W]::EmitLine($res) }
}
} finally {
  [void][MitPin.W]::ShutdownWorker(2600)
  $sr.Dispose()
}
