# One long-lived, unprivileged counter query. No paths, command lines or names of processes leave the helper.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies System.Web.Extensions,System.Core,System -TypeDefinition @'
using System;
using System.Linq;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

public class ResourceCounters {
    [DllImport("pdh.dll")] static extern uint PdhOpenQueryW(IntPtr src, IntPtr user, out IntPtr result);
    [DllImport("pdh.dll", CharSet=CharSet.Unicode)] static extern uint PdhAddEnglishCounterW(IntPtr q, string path, IntPtr user, out IntPtr result);
    [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr q);
    [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterArrayW(IntPtr h, uint fmt, ref uint bytes, out uint count, IntPtr buffer);
    [StructLayout(LayoutKind.Sequential)] struct Item { public IntPtr name; public int status; public double value; }
    IntPtr query;
    Dictionary<string,IntPtr> handles = new Dictionary<string,IntPtr>();
    void Add(string path) {
        IntPtr h;
        if (PdhAddEnglishCounterW(query, path, IntPtr.Zero, out h) == 0) handles[path] = h;
    }
    Dictionary<string,double> Read(string path) {
        var result = new Dictionary<string,double>(StringComparer.OrdinalIgnoreCase);
        IntPtr h;
        if (!handles.TryGetValue(path, out h)) return result;
        uint bytes = 0, count = 0;
        const uint format = 0x8200; // PDH_FMT_DOUBLE | PDH_FMT_NOCAP100
        PdhGetFormattedCounterArrayW(h, format, ref bytes, out count, IntPtr.Zero);
        if (bytes == 0 || bytes > 16777216) return result;
        var buffer = Marshal.AllocHGlobal((int)bytes);
        try {
            if (PdhGetFormattedCounterArrayW(h, format, ref bytes, out count, buffer) != 0) return result;
            int size = Marshal.SizeOf(typeof(Item));
            for (int i = 0; i < count; i++) {
                var item = (Item)Marshal.PtrToStructure(IntPtr.Add(buffer,i * size),typeof(Item));
                if (item.status <= 1 && item.status >= 0 && !Double.IsInfinity(item.value) && !Double.IsNaN(item.value)) {
                    string key = Marshal.PtrToStringUni(item.name);
                    // The legacy Process object repeats instance names. Keep the original
                    // query index, including invalid samples, so sibling processes stay distinct.
                    if (path.StartsWith(proc)) key = i.ToString() + ":" + key;
                    result[key] = item.value;
                }
            }
        } finally { Marshal.FreeHGlobal(buffer); }
        return result;
    }
    [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx(ref Memory data);
    [StructLayout(LayoutKind.Sequential)] struct Memory {
        public uint size,load;
        public ulong total,available,page,freePage,virt,freeVirt,extended;
    }
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory(ref Guid id, out Factory result);
    [ComImport,Guid("7b7166ec-21c7-44ae-b21a-c9ae321ae369"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Factory {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        [PreserveSig] int EnumAdapters(uint index, out Adapter result);
    }
    [ComImport,Guid("2411e7e1-12ac-4ccf-bd14-9798e8534dc0"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Adapter {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent(); void EnumOutputs();
        [PreserveSig] int GetDesc(out Desc result);
    }
    [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct Desc {
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=128)] public string name;
        public uint vendor,device,subsystem,revision;
        public UIntPtr dedicated,system,shared;
        public uint low,high;
    }
    Dictionary<string,Desc> adapters = new Dictionary<string,Desc>(StringComparer.OrdinalIgnoreCase);
    void Identify() {
        Factory f;
        var id = typeof(Factory).GUID;
        if (CreateDXGIFactory(ref id,out f) != 0) return;
        try {
            Adapter a;
            for (uint i=0; i<32 && f.EnumAdapters(i,out a)==0; i++) {
                Desc d;
                if (a.GetDesc(out d)==0 && d.vendor!=0x1414)
                    adapters[String.Format("luid_0x{0:x8}_0x{1:x8}_phys_0",d.high,d.low)] = d;
                Marshal.ReleaseComObject(a);
            }
        } finally { Marshal.ReleaseComObject(f); }
    }
    const string proc = @"\Process(*)\", disk = @"\PhysicalDisk(*)\", cpu = @"\Processor(*)\% Processor Time",
        engine = @"\GPU Engine(*)\Utilization Percentage", vram = @"\GPU Adapter Memory(*)\Dedicated Usage",
        pidVram = @"\GPU Process Memory(*)\Dedicated Usage";
    const int mb = 1048576;
    public ResourceCounters() {
        if (PdhOpenQueryW(IntPtr.Zero,IntPtr.Zero,out query)!=0) throw new Exception("PDH unavailable");
        foreach(var s in new[]{"ID Process","Creating Process ID","Elapsed Time","% Processor Time","Working Set","IO Data Bytes/sec"}) Add(proc+s);
        foreach(var s in new[]{"% Idle Time","Disk Read Bytes/sec","Disk Write Bytes/sec"}) Add(disk+s);
        Add(cpu); Add(engine); Add(vram); Add(pidVram);
        try { Identify(); } catch { }
        PdhCollectQueryData(query);
    }
    static double? Value(Dictionary<string,double> values,string name) {
        double n;
        return values.TryGetValue(name,out n) ? (double?)Math.Round(n,3) : null;
    }
    static Regex pid = new Regex(@"^pid_(\d+)_(luid_.+?_phys_\d+)(?:_eng_(\d+)_engtype_(.*))?$",RegexOptions.IgnoreCase);
    public string Sample() {
        if (PdhCollectQueryData(query)!=0) throw new Exception("Collection failed");
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var mem = new Memory {size=(uint)Marshal.SizeOf(typeof(Memory))};
        GlobalMemoryStatusEx(ref mem);
        var parent=Read(proc+"Creating Process ID");
        var elapsed=Read(proc+"Elapsed Time");
        var work=Read(proc+"Working Set");
        var time=Read(proc+"% Processor Time");
        var io=Read(proc+"IO Data Bytes/sec");
        var rows = Read(proc+"ID Process").Where(p=>p.Value>0).Select(p=>new double?[]{
            p.Value, Value(parent,p.Key), now-Value(elapsed,p.Key)*1000, Value(time,p.Key)/Environment.ProcessorCount,
            Value(work,p.Key)/mb, Value(io,p.Key)/mb
        }).ToArray();
        var graphics = Read(engine);
        var engines = new List<object[]>();
        foreach(var p in graphics) {
            if (p.Value<=0.001) continue;
            var m=pid.Match(p.Key);
            if (m.Success) engines.Add(new object[]{int.Parse(m.Groups[1].Value),m.Groups[2].Value,m.Groups[3].Value,m.Groups[4].Value,Math.Round(p.Value,3)});
        }
        var allocated = new List<object[]>();
        foreach(var p in Read(pidVram)) {
            var m=pid.Match(p.Key);
            if (m.Success && p.Value>0) allocated.Add(new object[]{int.Parse(m.Groups[1].Value),m.Groups[2].Value,(long)p.Value/mb});
        }
        var used = Read(vram);
        var devices = (used.Count>0 ? used.Keys.AsEnumerable() : adapters.Keys.AsEnumerable()).Select(key=>{
            Desc d;
            adapters.TryGetValue(key,out d);
            return new {id=key,name=d.name,totalMiB=(long)d.dedicated.ToUInt64()/mb,usedMiB=Value(used,key)/mb};
        }).Where(d=>d.name!=null || d.usedMiB>0 || engines.Any(e=>(string)e[1]==d.id)).ToArray();
        int[] ports = null;
        try {
            var ip=IPGlobalProperties.GetIPGlobalProperties();
            ports=ip.GetActiveTcpListeners().Concat(ip.GetActiveUdpListeners()).Select(p=>p.Port).Distinct().ToArray();
        } catch { }
        var idle = Read(disk+"% Idle Time");
        return new JavaScriptSerializer().Serialize(new {
            now, cpu=Value(Read(cpu),"_Total"),totalMiB=mem.total/mb,availableMiB=mem.available/mb,
            disk=idle.Count==0 ? (double?)null : 100-idle.Values.Min(),
            readMiB=Value(Read(disk+"Disk Read Bytes/sec"),"_Total")/mb,
            writeMiB=Value(Read(disk+"Disk Write Bytes/sec"),"_Total")/mb,
            rows, devices, engines=graphics.Count>0 ? engines : null, allocated, ports
        });
    }
}
'@
$machine = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid).MachineGuid
$counter = [ResourceCounters]::new()
[Console]::WriteLine($machine)
while (($request = [Console]::ReadLine()) -ne $null) {
    [Console]::WriteLine($counter.Sample())
}
