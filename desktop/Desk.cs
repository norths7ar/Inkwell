using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Inkwell.Desktop
{
    sealed class Desk : Form
    {
        const int NonClientLeftButtonDown = 0x00A1;
        const int HitCaption = 2;
        const int HitBottomRight = 17;
        const int WsOverlappedWindow = 0x00CF0000;
        const int NonClientCalcSize = 0x0083;

        [StructLayout(LayoutKind.Sequential)]
        struct WindowRect
        {
            public int Left, Top, Right, Bottom;
        }

        readonly Backend backend;
        readonly SingleInstance instance;
        readonly Uri origin;
        readonly WebView2 view = new WebView2();
        readonly Label loading = new Label();
        readonly CancellationTokenSource startup = new CancellationTokenSource();

        bool pageReady;
        bool checkingClose;
        bool closeApproved;

        [STAThread]
        static void Main()
        {
            try
            {
                var backend = new Backend();
                var instance = new SingleInstance(backend.DataDirectory);
                instance.Run(() =>
                {
                    SetProcessDpiAwarenessContext(new IntPtr(-4)); // Per-monitor aware v2.
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    using (var desk = new Desk(backend, instance))
                        Application.Run(desk);
                });
            }
            catch (Exception error)
            {
                MessageBox.Show(error.Message, SingleInstance.Caption, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        Desk(Backend backend, SingleInstance instance)
        {
            this.backend = backend;
            this.instance = instance;
            origin = backend.Origin;

            Text = SingleInstance.Caption;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            var area = Screen.PrimaryScreen.WorkingArea;
            MinimumSize = new Size(Math.Min(1480, area.Width), Math.Min(720, area.Height));
            Size = new Size(Math.Min(1920, area.Width), Math.Min(1080, area.Height));
            Location = new Point(area.X + (area.Width - Width) / 2, area.Y + (area.Height - Height) / 2);
            WindowState = FormWindowState.Maximized;
            BackColor = Color.FromArgb(242, 236, 224);
            loading.Dock = DockStyle.Fill;
            loading.Text = "墨匣正在启动…";
            loading.TextAlign = ContentAlignment.MiddleCenter;
            view.Dock = DockStyle.Fill;
            view.Visible = false;
            Controls.Add(view);
            Controls.Add(loading);
        }

        // The shell uses standard window styles for taskbar actions and DWM transitions.
        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                parameters.Style |= WsOverlappedWindow;
                return parameters;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            instance.Register(Handle);
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            instance.Unregister(Handle);
            base.OnHandleDestroyed(e);
        }

        protected override void WndProc(ref Message message)
        {
            // Let the WebView draw into the entire window, including the title bar.
            if (message.Msg == NonClientCalcSize)
            {
                // On restore the HWND can still be at its minimized coordinates.
                // Both forms of WM_NCCALCSIZE start with the proposed screen rectangle.
                if (IsZoomed(message.HWnd) && !IsIconic(message.HWnd))
                {
                    var rect = Marshal.PtrToStructure<WindowRect>(message.LParam);
                    var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
                    var client = Rectangle.Intersect(bounds, Screen.FromRectangle(bounds).WorkingArea);
                    if (client.Width > 0 && client.Height > 0)
                    {
                        rect.Left = client.Left;
                        rect.Top = client.Top;
                        rect.Right = client.Right;
                        rect.Bottom = client.Bottom;
                        Marshal.StructureToPtr(rect, message.LParam, false);
                    }
                }
                message.Result = IntPtr.Zero;
                return;
            }
            if (SingleInstance.HandleActivation(message.Msg, message.HWnd, WindowState == FormWindowState.Minimized))
            {
                message.Result = new IntPtr(1);
                return;
            }
            base.WndProc(ref message);
        }

        async Task InitializeWebViewAsync()
        {
            var environment = await CoreWebView2Environment.CreateAsync(null, backend.ProfileDirectory);
            if (IsDisposed) return;
            await view.EnsureCoreWebView2Async(environment);
        }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            try
            {
                await Task.WhenAll(backend.StartAsync(startup.Token), InitializeWebViewAsync());
                if (IsDisposed) return;

                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.NavigationStarting += (sender, navigation) =>
                {
                    if (IsLocal(navigation.Uri)) return;
                    navigation.Cancel = true;
                    if (navigation.IsUserInitiated && !navigation.IsRedirected)
                        BeginInvoke(new Action(() => OpenLink(navigation.Uri)));
                };
                core.NewWindowRequested += (sender, request) =>
                {
                    request.Handled = true;
                    if (request.IsUserInitiated)
                        BeginInvoke(new Action(() => OpenLink(request.Uri)));
                };
                core.WebMessageReceived += (sender, message) =>
                {
                    if (!IsLocal(message.Source)) return;
                    string command;
                    try { command = message.TryGetWebMessageAsString(); }
                    catch (ArgumentException) { return; }
                    BeginInvoke(new Action(() => Command(command)));
                };
                core.NavigationCompleted += (sender, navigation) =>
                {
                    if (!pageReady && !navigation.IsSuccess)
                    {
                        BeginInvoke(new Action(() => StartupFailed("无法打开墨匣页面：" + navigation.WebErrorStatus)));
                        return;
                    }
                    pageReady = true;
                    loading.Visible = false;
                    view.Visible = true;
                    ReportState();
                };
                // Use a distinct entry URL so existing profiles bypass cached copies of "/".
                core.Navigate(new Uri(origin, "index.html").AbsoluteUri);
            }
            catch (OperationCanceledException) { }
            catch (WebView2RuntimeNotFoundException)
            {
                StartupFailed("找不到 Microsoft Edge WebView2 运行时。请安装后重新打开墨匣。");
            }
            catch (Exception error)
            {
                StartupFailed(error.Message);
            }
        }

        bool IsLocal(string value)
        {
            Uri address;
            return Uri.TryCreate(value, UriKind.Absolute, out address) && address.Scheme == origin.Scheme
                && address.Host == origin.Host && address.Port == origin.Port && address.UserInfo.Length == 0;
        }

        void OpenLink(string value)
        {
            Uri address;
            if (!Uri.TryCreate(value, UriKind.Absolute, out address) ||
                (address.Scheme != Uri.UriSchemeHttp && address.Scheme != Uri.UriSchemeHttps))
                return;
            try { Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true }); }
            catch (Win32Exception)
            {
                MessageBox.Show(this, "无法在默认浏览器中打开链接。", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        void StartupFailed(string message)
        {
            if (IsDisposed) return;
            MessageBox.Show(this, message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.Cancel || closeApproved || !pageReady || e.CloseReason == CloseReason.WindowsShutDown)
                return;

            e.Cancel = true;
            if (!checkingClose)
            {
                checkingClose = true;
                BeginInvoke(new Action(ConfirmClose));
            }
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            startup.Cancel();
            startup.Dispose();
            base.OnFormClosed(e);
        }

        async void ConfirmClose()
        {
            try
            {
                bool safeToClose;
                try
                {
                    // Ask the same guards that protect a browser tab, without navigating away.
                    string answer = await view.CoreWebView2.ExecuteScriptAsync(
                        "window.dispatchEvent(new Event('beforeunload', { cancelable: true }))");
                    safeToClose = answer == "true";
                }
                catch (InvalidOperationException) { safeToClose = false; }
                catch (COMException) { safeToClose = false; }

                if (IsDisposed) return;
                if (!safeToClose && MessageBox.Show(this, "可能有尚未保存的修改。仍要关闭墨匣吗？",
                    Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2)
                    != DialogResult.Yes)
                    return;
                closeApproved = true;
                Close();
            }
            finally { checkingClose = false; }
        }

        protected override void OnResize(EventArgs e)
        {
            base.OnResize(e);
            ReportState();
        }

        void ReportState()
        {
            if (pageReady && !IsDisposed && WindowState != FormWindowState.Minimized)
                view.CoreWebView2.PostWebMessageAsString(WindowState == FormWindowState.Maximized ? "max" : "normal");
        }

        void Command(string command)
        {
            switch (command)
            {
                case "state": ReportState(); break;
                case "close": Close(); break;
                case "min": WindowState = FormWindowState.Minimized; break;
                case "max":
                    WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                    ReportState();
                    break;
                case "move": MoveWindow(); break;
                case "resize":
                    if (WindowState == FormWindowState.Normal && MouseButtons == MouseButtons.Left)
                        BeginWindowGesture(HitBottomRight);
                    break;
            }
        }

        void MoveWindow()
        {
            if (MouseButtons != MouseButtons.Left) return;
            if (WindowState == FormWindowState.Maximized)
            {
                double ratio = (double)PointToClient(Cursor.Position).X / Width;
                WindowState = FormWindowState.Normal;
                Location = new Point(Cursor.Position.X - (int)(Width * ratio), Cursor.Position.Y - 24);
            }
            BeginWindowGesture(HitCaption);
        }

        void BeginWindowGesture(int hit)
        {
            ReleaseCapture();
            SendMessage(Handle, NonClientLeftButtonDown, new IntPtr(hit), IntPtr.Zero);
        }

        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")]
        static extern bool IsZoomed(IntPtr window);
        [DllImport("user32.dll")]
        static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    }
}
