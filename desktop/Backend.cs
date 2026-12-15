using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Inkwell.Desktop
{
    sealed class Backend
    {
        const string Host = "127.0.0.1";
        const int DefaultPort = 18082;
        const string PortFile = "inkwell-port.txt";
        const string DataFile = "inkwell-data-dir.txt";
        // A concurrent restart can spend up to 30s stopping and 45s starting the service.
        static readonly TimeSpan BusyWait = TimeSpan.FromSeconds(80);

        readonly string root;
        readonly int port;

        public Backend()
        {
            for (var directory = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
                 directory != null; directory = directory.Parent)
            {
                if (!File.Exists(Path.Combine(directory.FullName, "desktop", "Inkwell.Desktop.csproj")))
                    continue;
                root = directory.FullName;
                break;
            }
            if (root == null)
                throw new InvalidOperationException("请从墨匣项目目录内启动桌面程序。");

            string localPort = ReadSetting(PortFile);
            string environmentPort = Environment.GetEnvironmentVariable("INKWELL_PORT");
            string configuredPort = localPort ?? (String.IsNullOrEmpty(environmentPort) ? null : environmentPort);
            if (configuredPort == null)
                port = DefaultPort;
            else if (!Int32.TryParse(configuredPort, NumberStyles.Integer, CultureInfo.InvariantCulture, out port)
                     || port < 1 || port > 65535)
                throw new InvalidOperationException("请在 " + PortFile + " 或 INKWELL_PORT 中填写 1 到 65535 之间的端口。");

            // A local port override is an isolated checkout and must not inherit the primary data directory.
            string data = ReadSetting(DataFile)
                ?? (localPort == null ? Environment.GetEnvironmentVariable("INKWELL_DATA_DIR") : null);
            DataDirectory = ResolveDataDirectory(data);
        }

        string ReadSetting(string name)
        {
            string path = Path.Combine(root, "desktop", name);
            return File.Exists(path) ? File.ReadAllText(path).Trim() : null;
        }

        string ResolveDataDirectory(string value)
        {
            if (String.IsNullOrEmpty(value)) return Path.Combine(root, "data");
            if (value == "~" || value.StartsWith("~/", StringComparison.Ordinal)
                || value.StartsWith("~\\", StringComparison.Ordinal))
                value = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile) + value.Substring(1);
            string path = Path.GetFullPath(Path.Combine(root, value));
            return path.Length > Path.GetPathRoot(path).Length ? path.TrimEnd('\\', '/') : path;
        }

        public string DataDirectory { get; private set; }
        public string ProfileDirectory { get { return Path.Combine(root, "desktop", "profile"); } }
        public Uri Origin { get { return new Uri("http://" + Host + ":" + port.ToString(CultureInfo.InvariantCulture) + "/"); } }

        public Task StartAsync(CancellationToken cancellationToken)
        {
            return Task.Run(() => StartService(cancellationToken), cancellationToken);
        }

        async Task StartService(CancellationToken cancellationToken)
        {
            string python = Path.Combine(root, ".venv", "Scripts", "python.exe");
            if (!File.Exists(python))
                throw new InvalidOperationException("找不到墨匣的 Python 环境。请在项目目录运行 uv sync --frozen。");
            if (!File.Exists(Path.Combine(root, "frontend", "dist", "index.html")))
                throw new InvalidOperationException("找不到墨匣的页面。请先构建前端。");

            // Quoted Windows arguments need the final backslash doubled for a drive or share root.
            string dataArgument = DataDirectory.EndsWith("\\", StringComparison.Ordinal)
                ? DataDirectory + "\\" : DataDirectory;
            var start = new ProcessStartInfo(python)
            {
                Arguments = "-m service start --json --data-path \"" + dataArgument
                    + "\" --port " + port.ToString(CultureInfo.InvariantCulture) + " --host " + Host,
                WorkingDirectory = root,
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
            start.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";

            var waiting = Stopwatch.StartNew();
            while (true)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (await TryStartService(start, waiting).ConfigureAwait(false))
                    return;
                await Task.Delay(500, cancellationToken).ConfigureAwait(false);
            }
        }

        async Task<bool> TryStartService(ProcessStartInfo start, Stopwatch waiting)
        {
            using (var process = Process.Start(start))
            {
                Task<string> output = process.StandardOutput.ReadToEndAsync();
                Task<string> error = process.StandardError.ReadToEndAsync();
                await Task.WhenAll(output, error).ConfigureAwait(false);
                process.WaitForExit();

                ManagerResult result = ReadResult(output.Result);
                if (result != null && result.schema_version == 1 && result.port == port)
                {
                    // The manager resolves and verifies the directory passed to it, including symlinks.
                    if (process.ExitCode == 0 && result.ok && result.state == "running"
                        && !String.IsNullOrEmpty(result.data_directory))
                        return true;
                    if (result.busy)
                    {
                        if (waiting.Elapsed < BusyWait) return false;
                        throw new InvalidOperationException("本地服务仍在启动、停止或重启。请稍后重新打开墨匣。");
                    }
                }

                string detail = result == null || String.IsNullOrEmpty(result.detail)
                    ? error.Result.Trim() : result.detail;
                throw new InvalidOperationException(String.IsNullOrEmpty(detail)
                    ? "本地服务没有返回有效的启动结果。"
                    : "无法启动本地服务。\n\n" + detail);
            }
        }

        static ManagerResult ReadResult(string json)
        {
            try { return new JavaScriptSerializer().Deserialize<ManagerResult>(json); }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
        }

        sealed class ManagerResult
        {
            public int schema_version { get; set; }
            public bool ok { get; set; }
            public bool busy { get; set; }
            public string state { get; set; }
            public int port { get; set; }
            public string data_directory { get; set; }
            public string detail { get; set; }
        }
    }
}
