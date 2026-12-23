using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;

// Only started by the user's Desktop shortcut. Use the vendor's active
// version, never a directory sorted by date (it may be a staged update).
internal static class WorkBuddyTelex
{
    internal static string Resolve(string root)
    {
        string[] record = File.ReadAllLines(Path.Combine(root, "activation.record"));
        if (record.Length < 4 || record[0] != "WB-ACTIVATION-1" || record[2] != "healthy" ||
            !Regex.IsMatch(record[3], @"^\d+(?:\.\d+){2,3}$")) return null;
        return Path.Combine(root, "versions", record[3], "WorkBuddyAI-app.exe");
    }

    [STAThread]
    static void Main()
    {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "WorkBuddyAI");
        string app = null;
        try { app = Resolve(root); }
        catch (IOException) {}
        catch (UnauthorizedAccessException) {}
        // Let WorkBuddy finish installation or recovery if its layout changes.
        if (!File.Exists(app)) app = Path.Combine(root, "WorkBuddyAI.exe");
        if (!File.Exists(app)) return;
        Process.Start(new ProcessStartInfo(app, "--force-renderer-accessibility=complete") {
            WorkingDirectory = Path.GetDirectoryName(app), UseShellExecute = false
        });
    }
}
