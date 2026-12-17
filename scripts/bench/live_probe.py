"""Non-invasive live telemetry probe for running Herdr App, herdr-core, and disk state."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def _herdr_home() -> Path:
    return Path(os.environ.get("HERDR_APP_HOME", str(Path.home() / ".config/herdr-app")))


def _parse_cputime(text: str) -> float:
    # Formats: MM:SS.ss or HH:MM:SS.ss or D-HH:MM:SS
    days = 0.0
    if "-" in text:
        day_s, text = text.split("-", 1)
        days = float(day_s)
    parts = text.split(":")
    secs = sum(float(p) * (60 ** i) for i, p in enumerate(reversed(parts)))
    return days * 86400.0 + secs


def _parse_size_to_mib(val_str: str, unit: str) -> float:
    val = float(val_str)
    u = unit.upper()
    if u == "B":
        return val / (1024 * 1024)
    if u in ("K", "KB", "KIB"):
        return val / 1024.0
    if u in ("M", "MB", "MIB"):
        return val
    if u in ("G", "GB", "GIB"):
        return val * 1024.0
    return val


def _find_herdr_pid() -> int | None:
    res = subprocess.run(["pgrep", "-x", "Herdr"], capture_output=True, text=True)
    if res.returncode != 0 or not res.stdout.strip():
        return None
    return int(res.stdout.strip().splitlines()[0])


def _proc_sample(pid: int) -> dict | None:
    res = subprocess.run(
        ["ps", "-p", str(pid), "-o", "%cpu=,rss=,vsz=,cputime=,etime="],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0 or not res.stdout.strip():
        return None
    parts = res.stdout.strip().split()
    if len(parts) < 5:
        return None
    return {
        "cpu_pct": float(parts[0]),
        "rss_mib": round(int(parts[1]) / 1024.0, 2),
        "vsz_mib": round(int(parts[2]) / 1024.0, 2),
        "cputime_s": _parse_cputime(parts[3]),
        "elapsed": parts[4],
    }


def _footprint_breakdown(pid: int) -> dict:
    if sys.platform != "darwin":
        return {"supported": False}
    res = subprocess.run(["footprint", "-p", str(pid)], capture_output=True, text=True, timeout=15)
    if res.returncode != 0:
        return {"supported": False, "error": res.stderr.strip()}
    total_mib = None
    categories: dict[str, float] = {}
    m_total = re.search(r"Footprint:\s+([\d.]+)\s+([A-Za-z]+)", res.stdout)
    if m_total:
        total_mib = round(_parse_size_to_mib(m_total.group(1), m_total.group(2)), 2)
    row_re = re.compile(
        r"^\s*([\d.]+)\s+([A-Za-z]+)\s+[\d.]+\s+[A-Za-z]+\s+[\d.]+\s+[A-Za-z]+\s+\d+\s+(.+?)\s*$"
    )
    for line in res.stdout.splitlines():
        m = row_re.match(line)
        if m:
            mib = round(_parse_size_to_mib(m.group(1), m.group(2)), 2)
            name = m.group(3)
            if mib >= 1.0:
                categories[name] = round(categories.get(name, 0.0) + mib, 2)
    return {"supported": True, "total_mib": total_mib, "top_dirty_mib": categories}


def _core_and_ssh_summary() -> dict:
    res = subprocess.run(["ps", "-eo", "pid=,ppid=,%cpu=,rss=,command="], capture_output=True, text=True)
    if res.returncode != 0:
        return {}
    core_procs = []
    ssh_procs = []
    for line in res.stdout.splitlines():
        parts = line.strip().split(None, 4)
        if len(parts) < 5:
            continue
        pid, ppid, cpu, rss, cmd = int(parts[0]), int(parts[1]), float(parts[2]), int(parts[3]), parts[4]
        if "herdr-core" in cmd and "ssh " not in cmd:
            core_procs.append({"pid": pid, "cpu_pct": cpu, "rss_mib": round(rss / 1024.0, 2)})
        elif "herdr-core" in cmd and "ssh " in cmd:
            ssh_procs.append({"pid": pid, "cpu_pct": cpu, "rss_mib": round(rss / 1024.0, 2)})
    return {
        "herdr_core_count": len(core_procs),
        "herdr_core_rss_mib": round(sum(p["rss_mib"] for p in core_procs), 2),
        "herdr_core_cpu_pct": round(sum(p["cpu_pct"] for p in core_procs), 2),
        "ssh_connector_count": len(ssh_procs),
        "ssh_connector_rss_mib": round(sum(p["rss_mib"] for p in ssh_procs), 2),
    }


def _dir_size_bytes(path: Path) -> tuple[int, int]:
    total = 0
    files = 0
    if not path.exists():
        return 0, 0
    for root, _, filenames in os.walk(path):
        for fn in filenames:
            try:
                total += os.path.getsize(os.path.join(root, fn))
                files += 1
            except OSError:
                pass
    return total, files


def _disk_hygiene(home: Path) -> dict:
    shared_path = home / "shared.json"
    shared_bytes = shared_path.stat().st_size if shared_path.is_file() else 0
    shared_top_keys = {}
    if shared_path.is_file():
        try:
            data = json.loads(shared_path.read_text(encoding="utf-8"))
            pairs = sorted(
                ((k, len(json.dumps(v))) for k, v in data.items()),
                key=lambda kv: kv[1],
                reverse=True,
            )
            shared_top_keys = {k: n for k, n in pairs[:8]}
        except Exception:
            pass
    backups_dir = home / "code-search-backups"
    backup_count = len(list(backups_dir.iterdir())) if backups_dir.is_dir() else 0
    backup_bytes, _ = _dir_size_bytes(backups_dir)
    agy_lock_dir = Path.home() / ".cache/herdr-agy-title-sync"
    agy_locks = len(list(agy_lock_dir.glob("*.lock"))) if agy_lock_dir.is_dir() else 0
    return {
        "shared_json_bytes": shared_bytes,
        "shared_top_keys_bytes": shared_top_keys,
        "backup_dir_count": backup_count,
        "backup_dir_mib": round(backup_bytes / (1024 * 1024), 2),
        "agy_title_sync_lock_files": agy_locks,
    }


def _stat_sig(path: Path):
    try:
        st = path.stat()
        return (st.st_ino, st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def run_live_probe(duration_s: float = 10.0, interval_s: float = 0.5) -> dict:
    home = _herdr_home()
    pid = _find_herdr_pid()
    status_info = None
    try:
        res = subprocess.run(["herdr-app", "status"], capture_output=True, text=True, timeout=5)
        if res.returncode == 0:
            raw = json.loads(res.stdout)
            status_info = {
                "layout": raw.get("layout"),
                "overlays_count": len(raw.get("overlays") or []),
                "errors_count": len(raw.get("errors") or []),
                "floats": sorted((raw.get("floats") or {}).keys()),
            }
    except Exception:
        pass

    result: dict = {
        "available": pid is not None,
        "status": status_info,
        "core_and_ssh": _core_and_ssh_summary(),
        "disk_hygiene": _disk_hygiene(home),
    }
    if pid is None:
        return result

    s0 = _proc_sample(pid)
    if s0 is None:
        result["available"] = False
        return result

    shared_p = home / "shared.json"
    view_p = home / "view.json"
    shared_sig = _stat_sig(shared_p)
    view_sig = _stat_sig(view_p)
    shared_writes = 0
    view_writes = 0
    cpu_samples = [s0["cpu_pct"]]
    rss_samples = [s0["rss_mib"]]
    children_max = 0

    wall_start = time.monotonic()
    steps = max(1, int(round(duration_s / interval_s)))
    for _ in range(steps):
        time.sleep(interval_s)
        sample = _proc_sample(pid)
        if sample is None:
            break
        cpu_samples.append(sample["cpu_pct"])
        rss_samples.append(sample["rss_mib"])
        kids = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True).stdout.split()
        children_max = max(children_max, len(kids))
        cur_shared = _stat_sig(shared_p)
        if cur_shared != shared_sig:
            shared_writes += 1
            shared_sig = cur_shared
        cur_view = _stat_sig(view_p)
        if cur_view != view_sig:
            view_writes += 1
            view_sig = cur_view

    s1 = _proc_sample(pid) or s0
    wall = max(0.001, time.monotonic() - wall_start)
    cpu_delta = max(0.0, s1["cputime_s"] - s0["cputime_s"])

    result["herdr_app"] = {
        "pid": pid,
        "elapsed": s1["elapsed"],
        "cumulative_cputime_s": round(s1["cputime_s"], 2),
        "sample_window_s": round(wall, 2),
        "window_cputime_delta_s": round(cpu_delta, 3),
        "avg_cpu_pct": round(100.0 * cpu_delta / wall, 2),
        "ps_cpu_pct_min": round(min(cpu_samples), 2),
        "ps_cpu_pct_avg": round(sum(cpu_samples) / len(cpu_samples), 2),
        "ps_cpu_pct_max": round(max(cpu_samples), 2),
        "rss_mib_avg": round(sum(rss_samples) / len(rss_samples), 2),
        "rss_mib_max": round(max(rss_samples), 2),
        "children_max": children_max,
        "shared_json_writes_in_window": shared_writes,
        "view_json_writes_in_window": view_writes,
        "footprint": _footprint_breakdown(pid),
    }
    return result


if __name__ == "__main__":
    secs = float(sys.argv[1]) if len(sys.argv) > 1 else 10.0
    print(json.dumps(run_live_probe(secs), indent=2))
