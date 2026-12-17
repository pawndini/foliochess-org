using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Windows.Forms;

internal static class Launcher
{
    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            var localData = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrWhiteSpace(localData))
                localData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            var cache = Path.Combine(localData, "FolioChess", "Runtime");
            var runtime = Path.Combine(cache, BuildId.Version);
            var executable = Path.Combine(runtime, "FolioChess.exe");
            if (!File.Exists(executable))
                ExtractRuntime(cache, runtime, executable);

            var start = new ProcessStartInfo(executable, String.Join(" ", args.Select(QuoteArgument)))
            {
                WorkingDirectory = runtime,
                UseShellExecute = false,
            };
            using (var child = Process.Start(start))
            {
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Could not open FolioChess", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static void ExtractRuntime(string cache, string runtime, string executable)
    {
        Directory.CreateDirectory(cache);
        var staging = Path.Combine(cache, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("FolioChess.Runtime"))
            using (var archive = new ZipArchive(resource, ZipArchiveMode.Read))
                archive.ExtractToDirectory(staging);
            try
            {
                Directory.Move(staging, runtime);
            }
            catch (IOException)
            {
                if (!File.Exists(executable)) throw;
            }
        }
        finally
        {
            if (Directory.Exists(staging)) Directory.Delete(staging, true);
        }
    }

    private static string QuoteArgument(string arg)
    {
        return "\"" + Regex.Replace(arg, @"(\\*)(""|\z)", match =>
            match.Groups[1].Value + match.Value.Replace("\"", "\\\"")) + "\"";
    }
}
