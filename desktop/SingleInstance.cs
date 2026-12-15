using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace Inkwell.Desktop
{
    sealed class SingleInstance
    {
        public const string Caption = "墨匣";
        const int RestoreWindow = 9;
        const uint AbortIfHungOrExited = 0x02 | 0x20;
        static readonly uint ActivateMessage = RegisterWindowMessage("Inkwell.Desktop.Activate");

        readonly string key;

        public SingleInstance(string dataDirectory)
        {
            using (var sha = SHA256.Create())
            {
                var bytes = Encoding.UTF8.GetBytes(dataDirectory.ToUpperInvariant());
                key = "Inkwell.Desktop." + Convert.ToBase64String(sha.ComputeHash(bytes));
                key = key.Replace('/', '_').Replace('+', '-');
            }
        }

        public void Run(Action runWindow)
        {
            using (var mutex = new Mutex(false, "Local\\" + key))
            {
                var retry = Stopwatch.StartNew();
                do
                {
                    if (TakeOwnership(mutex))
                    {
                        try { runWindow(); }
                        finally { mutex.ReleaseMutex(); }
                        return;
                    }
                    if (ForwardActivation()) return;
                    Thread.Sleep(50);
                } while (retry.ElapsedMilliseconds < 5000);
            }
            throw new InvalidOperationException("墨匣已在运行，但暂时无法切换到已有窗口。");
        }

        public void Register(IntPtr window)
        {
            SetProp(window, key, new IntPtr(1));
        }

        public void Unregister(IntPtr window)
        {
            RemoveProp(window, key);
        }

        public static bool HandleActivation(int message, IntPtr window, bool minimized)
        {
            if (message != ActivateMessage) return false;
            if (minimized) ShowWindow(window, RestoreWindow);
            if (!SetForegroundWindow(window)) FlashWindow(window, true);
            return true;
        }

        static bool TakeOwnership(Mutex mutex)
        {
            try { return mutex.WaitOne(0); }
            catch (AbandonedMutexException) { return true; }
        }

        bool ForwardActivation()
        {
            IntPtr window = IntPtr.Zero;
            do
            {
                window = FindWindowEx(IntPtr.Zero, window, null, Caption);
                if (window == IntPtr.Zero) return false;
            } while (GetProp(window, key) == IntPtr.Zero);

            uint pid;
            if (GetWindowThreadProcessId(window, out pid) == 0) return false;
            AllowSetForegroundWindow(pid);
            IntPtr accepted;
            return SendMessageTimeout(window, ActivateMessage, IntPtr.Zero, IntPtr.Zero,
                AbortIfHungOrExited, 750, out accepted) != IntPtr.Zero && accepted != IntPtr.Zero;
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern uint RegisterWindowMessage(string name);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern bool SetProp(IntPtr window, string name, IntPtr data);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr GetProp(IntPtr window, string name);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr RemoveProp(IntPtr window, string name);
        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll")]
        static extern bool AllowSetForegroundWindow(uint pid);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr window, int command);
        [DllImport("user32.dll")]
        static extern bool FlashWindow(IntPtr window, bool invert);
        [DllImport("user32.dll")]
        static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam,
            IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    }
}
