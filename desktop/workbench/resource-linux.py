"""Read-only Linux host sampling over a single local pipe or SSH channel."""
import csv
import json
import os
import shutil
import subprocess
import sys
import time


MB = 1024 * 1024
HZ = os.sysconf('SC_CLK_TCK')
PAGE = os.sysconf('SC_PAGE_SIZE')
CORES = os.cpu_count() or 1
NVIDIA = shutil.which('nvidia-smi')


def read(path):
    with open(path, encoding='utf-8', errors='replace') as file:
        return file.read()


def listeners():
    result = set()
    for name in ['tcp', 'tcp6', 'udp', 'udp6']:
        try:
            lines = read('/proc/net/' + name).splitlines()[1:]
        except FileNotFoundError:
            if name.endswith('6'):
                continue
            return None
        except OSError:
            return None
        for line in lines:
            fields = line.split()
            if name.startswith('udp') or fields[3] == '0A':
                result.add(int(fields[1].split(':')[1], 16))
    return sorted(result)


def counters():
    stat = read('/proc/stat').splitlines()
    cpu = list(map(int, stat[0].split()[1:9]))
    boot = int(next(s for s in stat if s.startswith('btime ')).split()[1])
    disks = {}
    for line in read('/proc/diskstats').splitlines():
        fields = line.split()
        name = fields[2]
        if len(fields) >= 14 and not name.startswith(('loop', 'ram', 'dm-', 'md')) and os.path.isdir('/sys/block/' + name):
            disks[name] = (int(fields[5]), int(fields[9]), int(fields[12]))
    processes = {}
    for name in os.listdir('/proc'):
        if not name.isdigit() or len(processes) >= 8192:
            continue
        base = '/proc/' + name
        try:
            fields = read(base + '/stat').rsplit(')', 1)[1].split()
            pid = int(name)
            start = int((boot + int(fields[19]) / HZ) * 1000)
            io = None
            try:
                io = sum(int(s.split()[1]) for s in read(base + '/io').splitlines()
                         if s.startswith(('read_bytes:', 'write_bytes:')))
            except OSError:
                pass
            processes[pid] = (int(fields[1]), start, int(fields[11]) + int(fields[12]), int(fields[21]), io)
        except (OSError, ValueError, IndexError):
            continue
    return time.monotonic(), (sum(cpu), sum(cpu[3:5])), disks, processes


def devices():
    if not NVIDIA:
        return []
    try:
        fields = 'index,name,utilization.gpu,memory.used,memory.total,utilization.encoder,utilization.decoder'
        output = subprocess.check_output([NVIDIA, '--query-gpu=' + fields, '--format=csv,noheader,nounits'],
                                         timeout=2, stderr=subprocess.DEVNULL, text=True)
        def number(value):
            return int(value) if value.isdigit() else None

        return [dict(id=index, name=name, usage=number(gpu), usedMiB=number(used), totalMiB=number(total),
                     encode=number(encode), decode=number(decode))
                for index, name, gpu, used, total, encode, decode in csv.reader(output.splitlines(), skipinitialspace=True)]
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def process_graphics(output):
    """Parse by header: the set of available engines differs between drivers."""
    fields, engines, allocated, measured = [], [], [], set()
    for line in output.splitlines():
        if line.lstrip().startswith('#'):
            header = line.lstrip()[1:].split()
            if 'pid' in header and 'gpu' in header:
                fields = header
            continue
        row = dict(zip(fields, line.split()))
        if not row.get('pid', '').isdigit() or not row.get('gpu', '').isdigit():
            continue
        pid, device = int(row['pid']), row['gpu']
        for name, kind in [('sm', 'compute'), ('enc', 'encode'), ('dec', 'decode')]:
            if row.get(name, '').isdigit():
                engines.append([pid, device, name, kind, int(row[name])])
                if name == 'sm':
                    measured.add(device)
        if row.get('fb', '').isdigit():
            allocated.append([pid, device, int(row['fb'])])
    return dict(engines=engines, allocated=allocated or None, measured=list(measured))


def attribution():
    try:
        return process_graphics(subprocess.check_output([NVIDIA, 'pmon', '-s', 'um', '-c', '1'],
                                timeout=2, stderr=subprocess.DEVNULL, text=True, errors='replace'))
    except (OSError, ValueError, subprocess.SubprocessError):
        return {}


def sample(previous, current):
    now, cpu, disks, processes = current
    elapsed = max(now - previous[0], .001)
    total = cpu[0] - previous[1][0]
    idle = cpu[1] - previous[1][1]
    memory = {row.split(':')[0]: int(row.split()[1]) // 1024 for row in read('/proc/meminfo').splitlines()
              if row.startswith(('MemTotal:', 'MemAvailable:'))}
    delta = [[max(0, x - y) for x, y in zip(values, previous[2][name])]
             for name, values in disks.items() if name in previous[2]]
    rows = []
    for pid, (parent, start, ticks, rss, io) in processes.items():
        old = previous[3].get(pid)
        own_cpu = own_io = None
        if old and old[1] == start:
            own_cpu = round(100 * (ticks - old[2]) / HZ / elapsed / CORES, 3)
            if io is not None and old[4] is not None:
                own_io = round((io - old[4]) / elapsed / MB, 3)
        rows.append([pid, parent, start, own_cpu, round(rss * PAGE / MB, 2), own_io])
    graphics = devices()
    return dict(now=int(time.time() * 1000), cpu=100 * (1 - idle / total) if total > 0 else None,
                totalMiB=memory.get('MemTotal'), availableMiB=memory.get('MemAvailable'),
                disk=max(d[2] for d in delta) / elapsed / 10 if delta else None,
                readMiB=sum(d[0] for d in delta) * 512 / MB / elapsed if delta else None,
                writeMiB=sum(d[1] for d in delta) * 512 / MB / elapsed if delta else None,
                rows=rows, devices=graphics, ports=listeners(), truncated=len(processes) >= 8192,
                **(attribution() if graphics else {}))


def main():
    # Containers sharing a kernel and SSH aliases should enter the same queue.
    identity = read('/proc/sys/kernel/random/boot_id').strip()
    previous = counters()
    print(identity, flush=True)
    for _ in sys.stdin:
        current = counters()
        print(json.dumps(sample(previous, current), separators=(',', ':')), flush=True)
        previous = current


if __name__ == '__main__':
    main()
