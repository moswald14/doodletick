// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

namespace DoodleverseMiner
{
    internal struct GpuActivitySample
    {
        internal double? ThreeD, Compute, DedicatedBytes;
    }

    internal sealed class GpuCounters : IDisposable
    {
        private const uint MoreData = 0x800007d2;
        private const uint FormatDouble = 0x00000200;
        private const uint SnapshotProcesses = 0x00000002;
        private IntPtr query, engines, dedicatedMemory;

        [StructLayout(LayoutKind.Sequential)]
        private struct CounterValue
        {
            public uint Status;
            public double Value;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CounterItem
        {
            public IntPtr Name;
            public CounterValue Value;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ProcessEntry
        {
            public uint Size, Usage, ProcessId;
            public UIntPtr DefaultHeapId;
            public uint ModuleId, ThreadCount, ParentProcessId;
            public int BasePriority;
            public uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string Executable;
        }

        [DllImport("kernel32.dll", ExactSpelling = true)]
        private static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool Process32FirstW(SafeFileHandle snapshot, ref ProcessEntry entry);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool Process32NextW(SafeFileHandle snapshot, ref ProcessEntry entry);

        [DllImport("pdh.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern uint PdhOpenQueryW(string source, IntPtr userData, out IntPtr query);
        [DllImport("pdh.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern uint PdhAddEnglishCounterW(IntPtr query, string counter, IntPtr userData, out IntPtr result);
        [DllImport("pdh.dll", ExactSpelling = true)]
        private static extern uint PdhCollectQueryData(IntPtr query);
        [DllImport("pdh.dll", ExactSpelling = true)]
        private static extern uint PdhGetFormattedCounterArrayW(IntPtr counter, uint format, ref uint bytes, out uint count, IntPtr items);
        [DllImport("pdh.dll", ExactSpelling = true)]
        private static extern uint PdhCloseQuery(IntPtr query);

        internal GpuCounters()
        {
            if (PdhOpenQueryW(null, IntPtr.Zero, out query) != 0 || query == IntPtr.Zero) return;
            if (PdhAddEnglishCounterW(query, @"\GPU Engine(*)\Utilization Percentage", IntPtr.Zero, out engines) != 0)
                engines = IntPtr.Zero;
            if (PdhAddEnglishCounterW(query, @"\GPU Process Memory(*)\Dedicated Usage", IntPtr.Zero, out dedicatedMemory) != 0)
                dedicatedMemory = IntPtr.Zero;
            PdhCollectQueryData(query);
        }

        private static List<KeyValuePair<string, double>> ReadItems(IntPtr counter)
        {
            var items = new List<KeyValuePair<string, double>>();
            uint bytes = 0, count;
            if (counter == IntPtr.Zero || PdhGetFormattedCounterArrayW(counter, FormatDouble, ref bytes, out count, IntPtr.Zero) != MoreData ||
                bytes == 0 || bytes > 4 * 1024 * 1024) return items;
            IntPtr buffer = Marshal.AllocHGlobal((int)bytes);
            try
            {
                int stride = Marshal.SizeOf(typeof(CounterItem));
                if (PdhGetFormattedCounterArrayW(counter, FormatDouble, ref bytes, out count, buffer) != 0 ||
                    (long)count * stride > bytes) return items;
                for (int i = 0; i < count; i++)
                {
                    var row = (CounterItem)Marshal.PtrToStructure(IntPtr.Add(buffer, i * stride), typeof(CounterItem));
                    if (row.Value.Status > 1 || row.Name == IntPtr.Zero || Double.IsNaN(row.Value.Value) || Double.IsInfinity(row.Value.Value)) continue;
                    items.Add(new KeyValuePair<string, double>(Marshal.PtrToStringUni(row.Name), Math.Max(0, row.Value.Value)));
                }
            }
            finally { Marshal.FreeHGlobal(buffer); }
            return items;
        }

        internal static HashSet<int> MinerProcesses(int pid, bool includeNativeWorkers)
        {
            var processes = new HashSet<int> { pid };
            if (!includeNativeWorkers) return processes;
            using (SafeFileHandle snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0))
            {
                if (snapshot.IsInvalid) return processes;
                var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
                bool found = Process32FirstW(snapshot, ref entry);
                for (int index = 0; found && index < 4096; index++)
                {
                    if (entry.ParentProcessId == (uint)pid && entry.ProcessId <= Int32.MaxValue &&
                        String.Equals(entry.Executable, GpuDiscovery.HelperName, StringComparison.OrdinalIgnoreCase))
                        processes.Add((int)entry.ProcessId);
                    found = Process32NextW(snapshot, ref entry);
                }
            }
            return processes;
        }

        private static bool IsMinerProcess(string instance, HashSet<int> processes)
        {
            const string prefix = "pid_";
            if (!instance.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
            int end = instance.IndexOf('_', prefix.Length);
            int pid;
            return end > prefix.Length &&
                Int32.TryParse(instance.Substring(prefix.Length, end - prefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out pid) &&
                processes.Contains(pid);
        }

        internal static GpuActivitySample Summarize(IEnumerable<KeyValuePair<string, double>> rows, HashSet<int> processes)
        {
            var graphics = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            var compute = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            bool sawGraphics = false, sawCompute = false;
            foreach (var row in rows)
            {
                int device = row.Key.IndexOf("_luid_", StringComparison.OrdinalIgnoreCase);
                int type = row.Key.IndexOf("_engtype_", StringComparison.OrdinalIgnoreCase);
                if (device < 0 || type <= device) continue;
                string kind = row.Key.Substring(type + "_engtype_".Length);
                bool isGraphics = kind.Equals("3D", StringComparison.OrdinalIgnoreCase) || kind.StartsWith("3D#", StringComparison.OrdinalIgnoreCase);
                bool isCompute = kind.StartsWith("Compute", StringComparison.OrdinalIgnoreCase);
                if (!isGraphics && !isCompute) continue;
                sawGraphics |= isGraphics;
                sawCompute |= isCompute;
                if (processes != null && !IsMinerProcess(row.Key, processes)) continue;
                var group = isGraphics ? graphics : compute;
                string engine = row.Key.Substring(device, type - device);
                double previous;
                group.TryGetValue(engine, out previous);
                group[engine] = previous + row.Value;
            }
            return new GpuActivitySample { ThreeD = Peak(graphics, sawGraphics), Compute = Peak(compute, sawCompute) };
        }

        private static double? Peak(Dictionary<string, double> values, bool available)
        {
            if (!available) return null;
            double peak = 0;
            foreach (double value in values.Values) peak = Math.Max(peak, value);
            return Math.Min(100, peak);
        }

        internal GpuActivitySample Read(bool minerOnly, int? minerPid, bool includeNativeWorkers)
        {
            if (query == IntPtr.Zero || PdhCollectQueryData(query) != 0) return new GpuActivitySample();
            var processes = minerPid.HasValue ? MinerProcesses(minerPid.Value, includeNativeWorkers) : null;
            var result = Summarize(ReadItems(engines), minerOnly ? processes : null);
            if (processes != null)
                foreach (var row in ReadItems(dedicatedMemory))
                    if (IsMinerProcess(row.Key, processes))
                        result.DedicatedBytes = (result.DedicatedBytes ?? 0) + row.Value;
            return result;
        }

        public void Dispose()
        {
            if (query == IntPtr.Zero) return;
            PdhCloseQuery(query);
            query = IntPtr.Zero;
        }
    }

    internal sealed class GpuActivityWindow : Form
    {
        private static readonly Color GraphicsColor = Color.FromArgb(181, 45, 66);
        private static readonly Color ComputeColor = Color.FromArgb(79, 63, 156);
        private readonly Func<int?> minerProcess;
        private readonly Func<bool> includesWorkers;
        private readonly GpuCounters counters = new GpuCounters();
        private readonly Timer timer = new Timer { Interval = 1000 };
        private readonly GpuHistory graph = new GpuHistory();
        private readonly Label graphics = new Label { Text = "3D —", AutoSize = true, ForeColor = GraphicsColor };
        private readonly Label compute = new Label { Text = "Compute —", AutoSize = true, ForeColor = ComputeColor };
        private readonly Label details = new Label { AutoSize = true, Text = "Reading Windows GPU engines…" };
        private readonly CheckBox minerOnly = new CheckBox { Text = "Miner only while running", AutoSize = true, Checked = true };
        private int? previousScope;

        internal GpuActivityWindow(Func<int?> minerProcess, Func<bool> includesWorkers)
        {
            this.minerProcess = minerProcess;
            this.includesWorkers = includesWorkers;
            Text = "GPU activity";
            TopMost = true;
            ShowInTaskbar = false;
            FormBorderStyle = FormBorderStyle.FixedToolWindow;
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(330, 165);
            Font = new Font("Segoe UI", 9F);
            BackColor = Color.FromArgb(246, 241, 248);

            var readings = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
            readings.Controls.Add(graphics);
            readings.Controls.Add(compute);
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4, Padding = new Padding(8) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(readings, 0, 0);
            layout.Controls.Add(graph, 0, 1);
            layout.Controls.Add(details, 0, 2);
            layout.Controls.Add(minerOnly, 0, 3);
            Controls.Add(layout);
            timer.Tick += (sender, args) => RefreshCounters();
            Shown += (sender, args) => timer.Start();
        }

        private void RefreshCounters()
        {
            int? pid = minerProcess();
            int? scope = minerOnly.Checked ? pid : null;
            if (scope != previousScope) graph.Clear();
            previousScope = scope;
            bool native = pid.HasValue && includesWorkers();
            var sample = counters.Read(minerOnly.Checked, pid, native);
            graphics.Text = "3D " + FormatPercent(sample.ThreeD);
            compute.Text = "Compute " + FormatPercent(sample.Compute);
            details.Text = sample.ThreeD == null && sample.Compute == null ? "Windows GPU engine counters unavailable" :
                (scope.HasValue ? (native ? "Miner and GPU workers" : "Miner process") : "All apps") + (sample.DedicatedBytes.HasValue ?
                    " · Miner VRAM " + (sample.DedicatedBytes.Value / 1048576).ToString("N0") + " MiB" : "");
            graph.Add(sample);
        }

        private static string FormatPercent(double? reading)
        {
            return reading.HasValue ? reading.Value.ToString("0") + "%" : "—";
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer.Dispose();
                counters.Dispose();
            }
            base.Dispose(disposing);
        }

        private sealed class GpuHistory : Control
        {
            private const int Capacity = 40;
            private readonly Queue<GpuActivitySample> samples = new Queue<GpuActivitySample>();

            internal GpuHistory()
            {
                Dock = DockStyle.Fill;
                DoubleBuffered = true;
                BackColor = Color.FromArgb(252, 248, 253);
                AccessibleName = "Last 40 seconds of 3D and Compute engine activity";
            }

            internal void Add(GpuActivitySample sample)
            {
                if (samples.Count == Capacity) samples.Dequeue();
                samples.Enqueue(sample);
                Invalidate();
            }

            internal void Clear() { samples.Clear(); Invalidate(); }

            protected override void OnPaint(PaintEventArgs e)
            {
                base.OnPaint(e);
                var area = Rectangle.Inflate(ClientRectangle, -4, -4);
                if (area.Width < 2 || area.Height < 2) return;
                using (var guide = new Pen(Color.FromArgb(231, 218, 235)))
                    for (int i = 0; i <= 4; i++) e.Graphics.DrawLine(guide, area.Left, area.Top + area.Height * i / 4,
                        area.Right, area.Top + area.Height * i / 4);
                var history = samples.ToArray();
                e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                Plot(e.Graphics, area, history, false, GraphicsColor);
                Plot(e.Graphics, area, history, true, ComputeColor);
            }

            private static void Plot(Graphics target, Rectangle area, GpuActivitySample[] history, bool compute, Color color)
            {
                float step = (float)area.Width / (Capacity - 1);
                PointF? previous = null;
                using (var pen = new Pen(color, 2))
                    for (int i = 0; i < history.Length; i++)
                    {
                        double? value = compute ? history[i].Compute : history[i].ThreeD;
                        PointF? current = value.HasValue ? new PointF(area.Right - (history.Length - 1 - i) * step,
                            area.Bottom - (float)value.Value * area.Height / 100) : (PointF?)null;
                        if (previous.HasValue && current.HasValue) target.DrawLine(pen, previous.Value, current.Value);
                        previous = current;
                    }
            }
        }
    }
}
