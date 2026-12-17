"""Real Python worker, RPC subprocess, signal-orphan, CLI startup & remote probe benchmarks."""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import tracemalloc
import uuid

REPO_ROOT = Path(__file__).resolve().parents[2]


def _load_worker_module():
    path = REPO_ROOT / "mods/code-search/worker.py"
    spec = importlib.util.spec_from_file_location("herdr_code_search_worker", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _pstats(samples: list[float]) -> dict:
    if not samples:
        return {"mean_ms": 0.0, "p50_ms": 0.0, "p95_ms": 0.0}
    s = sorted(samples)
    pick = lambda p: s[min(len(s) - 1, int((len(s) - 1) * p))]
    return {
        "mean_ms": round(sum(s) / len(s), 2),
        "p50_ms": round(pick(0.5), 2),
        "p95_ms": round(pick(0.95), 2),
    }


def bench_w1_worker_file_search() -> dict:
    """Feed 200k synthetic monorepo paths in 32 KiB chunks into real FileMatches."""
    worker = _load_worker_module()
    paths = [
        f"./src/service_{i % 40}/module_{i % 250}/component_{i % 500}/file_{i}.cc".encode()
        for i in range(200_000)
    ]
    blob = b"\x00".join(paths) + b"\x00"
    chunk_size = 32768
    chunks = [blob[i : i + chunk_size] for i in range(0, len(blob), chunk_size)]

    queries = ["appcfg", "zzzzz", "service module", "component"]
    per_query = {}
    total_wall = 0.0
    for q in queries:
        tracemalloc.start()
        t0 = time.perf_counter()
        cpu0 = time.process_time()
        fm = worker.FileMatches(q)
        snap_count = 0
        for idx, ch in enumerate(chunks):
            fm.feed(ch)
            if idx % 25 == 24:  # simulate periodic 180ms poll snapshots
                fm.snapshot()
                snap_count += 1
        final_rows = fm.snapshot()
        wall_ms = (time.perf_counter() - t0) * 1000.0
        cpu_ms = (time.process_time() - cpu0) * 1000.0
        _, peak_bytes = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        total_wall += wall_ms
        per_query[q] = {
            "wall_ms": round(wall_ms, 2),
            "cpu_ms": round(cpu_ms, 2),
            "peak_alloc_mib": round(peak_bytes / (1024 * 1024), 2),
            "snapshots": snap_count + 1,
            "matches": len(final_rows),
        }
    return {
        "paths_count": len(paths),
        "payload_mib": round(len(blob) / (1024 * 1024), 2),
        "total_wall_ms": round(total_wall, 2),
        "per_query": per_query,
    }


def bench_w2_worker_content_and_rpc_e2e() -> dict:
    """Measure real worker.py + rpc.py subprocess spawn cost, burst drain & peak RSS."""
    worker_src = (REPO_ROOT / "mods/code-search/worker.py").read_text(encoding="utf-8")
    rpc_src = (REPO_ROOT / "mods/code-search/rpc.py").read_text(encoding="utf-8")

    # 1. Measure cold rpc.py spawn cost (10 spawns against a missing token -> fast pending JSON)
    rpc_times = []
    for _ in range(10):
        t0 = time.perf_counter()
        subprocess.run(
            [sys.executable, "-c", rpc_src, "0" * 32, "poll"],
            capture_output=True,
            text=True,
            check=True,
        )
        rpc_times.append((time.perf_counter() - t0) * 1000.0)

    # 2. End-to-end 2,000-match burst drain through real worker.py + rg + rpc.py
    tmp_dir = Path(tempfile.mkdtemp(prefix="herdr-bench-w2-"))
    try:
        for f in range(80):
            lines = [f"const item_{f}_{l} = benchmark_needle_token({l});" for l in range(40)]
            (tmp_dir / f"file_{f}.js").write_text("\n".join(lines) + "\n", encoding="utf-8")

        token = uuid.uuid4().hex
        r0 = resource.getrusage(resource.RUSAGE_CHILDREN)
        t_start = time.perf_counter()
        proc = subprocess.Popen(
            [sys.executable, "-c", worker_src, "run", token, json.dumps({"root": str(tmp_dir), "query": "benchmark_needle_token", "mode": "content"})],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        rpc_spawns = 0
        total_rows = 0
        transfer_bytes = 0
        peak_worker_kib = 0
        try:
            for _ in range(120):
                time.sleep(0.18)
                ps_out = subprocess.run(["ps", "-p", str(proc.pid), "-o", "rss="], capture_output=True, text=True).stdout.strip()
                if ps_out.isdigit():
                    peak_worker_kib = max(peak_worker_kib, int(ps_out))
                rpc_spawns += 1
                reply = subprocess.check_output([sys.executable, "-c", rpc_src, token, "poll"], text=True)
                data = json.loads(reply)
                if data.get("pending"):
                    continue
                transfer_bytes += len(reply.encode())
                total_rows += len(data.get("rows") or [])
                if data.get("done"):
                    break
            proc.communicate(timeout=3)
        finally:
            if proc.poll() is None:
                subprocess.run([sys.executable, "-c", rpc_src, token, "stop"], stdout=subprocess.DEVNULL)
                proc.wait(timeout=3)

        wall_ms = (time.perf_counter() - t_start) * 1000.0
        r1 = resource.getrusage(resource.RUSAGE_CHILDREN)
        child_cpu_ms = ((r1.ru_utime - r0.ru_utime) + (r1.ru_stime - r0.ru_stime)) * 1000.0
        return {
            "single_rpc_spawn_ms": _pstats(rpc_times),
            "burst_2k_wall_ms": round(wall_ms, 1),
            "burst_2k_rpc_spawns": rpc_spawns,
            "burst_2k_matches": total_rows,
            "burst_2k_transfer_kib": round(transfer_bytes / 1024.0, 1),
            "burst_2k_child_cpu_ms": round(child_cpu_ms, 1),
            "worker_peak_rss_mib": round(peak_worker_kib / 1024.0, 2),
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def bench_w3_worker_sigterm_orphan_check() -> dict:
    """Verify whether sending SIGTERM to worker.py leaks an orphaned rg child and .sock file."""
    worker_src = (REPO_ROOT / "mods/code-search/worker.py").read_text(encoding="utf-8")
    tmp_dir = Path(tempfile.mkdtemp(prefix="herdr-bench-w3-"))
    fake_bin = tmp_dir / "bin"
    fake_bin.mkdir()
    pid_file = tmp_dir / "fake_rg.pid"
    fake_rg = fake_bin / "rg"
    fake_rg.write_text(
        f"#!/bin/sh\necho $$ > '{pid_file}'\nexec sleep 20\n",
        encoding="utf-8",
    )
    fake_rg.chmod(0o755)
    token = uuid.uuid4().hex
    sock_path = Path(f"/tmp/herdr-code-search-{os.getuid()}/{token}.sock")
    env = dict(os.environ)
    env["PATH"] = f"{fake_bin}:{env.get('PATH', '')}"

    proc = subprocess.Popen(
        [sys.executable, "-c", worker_src, "run", token, json.dumps({"root": str(tmp_dir), "query": "never", "mode": "content"})],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    rg_pid = None
    try:
        for _ in range(40):
            if pid_file.is_file() and sock_path.exists():
                txt = pid_file.read_text(encoding="utf-8").strip()
                if txt.isdigit():
                    rg_pid = int(txt)
                    break
            time.sleep(0.05)
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=3)
        time.sleep(0.15)
        rg_orphaned = False
        if rg_pid is not None:
            try:
                os.kill(rg_pid, 0)
                rg_orphaned = True
            except ProcessLookupError:
                rg_orphaned = False
        sock_leaked = sock_path.exists()
        return {
            "rg_spawned": rg_pid is not None,
            "rg_orphaned_after_sigterm": rg_orphaned,
            "sock_leaked_after_sigterm": sock_leaked,
        }
    finally:
        if rg_pid is not None:
            try:
                os.kill(rg_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=2)
        if sock_path.exists():
            try:
                sock_path.unlink()
            except OSError:
                pass
        shutil.rmtree(tmp_dir, ignore_errors=True)


def bench_w4_cli_startup_and_agy_hook() -> dict:
    """Measure CLI startup latency (hopen, hget) & herdr-agy-title-sync hook overhead."""
    tmp_dir = Path(tempfile.mkdtemp(prefix="herdr-bench-w4-"))
    try:
        # 1. hopen & hget startup (--help)
        hopen_times = []
        hget_times = []
        for _ in range(10):
            t0 = time.perf_counter()
            subprocess.run([str(REPO_ROOT / "bin/hopen"), "--help"], capture_output=True, check=True)
            hopen_times.append((time.perf_counter() - t0) * 1000.0)
            t0 = time.perf_counter()
            subprocess.run([str(REPO_ROOT / "bin/hget"), "--help"], capture_output=True, check=True)
            hget_times.append((time.perf_counter() - t0) * 1000.0)

        # 2. herdr-agy-title-sync outside Herdr (HC_TERMINAL_ID unset, 50 KiB stdin JSON)
        big_hook_payload = json.dumps({"hook_event_name": "PreInvocation", "conversation_id": "conv-1", "pad": "x" * 50000})
        no_herdr_env = {k: v for k, v in os.environ.items() if k != "HC_TERMINAL_ID"}
        no_herdr_times = []
        for _ in range(10):
            t0 = time.perf_counter()
            subprocess.run(
                [str(REPO_ROOT / "bin/herdr-agy-title-sync")],
                input=big_hook_payload,
                text=True,
                capture_output=True,
                env=no_herdr_env,
                check=True,
            )
            no_herdr_times.append((time.perf_counter() - t0) * 1000.0)

        # 3. herdr-agy-title-sync steady-state PreInvocation when title is ALREADY synced!
        fake_bin = tmp_dir / "bin"
        fake_bin.mkdir()
        ann_dir = tmp_dir / "agy_data" / "annotations"
        ann_dir.mkdir(parents=True)
        (ann_dir / "conv-1.pbtxt").write_text('title: "Existing Title"\n', encoding="utf-8")
        hc_log = tmp_dir / "hc_calls.log"
        fake_hc = fake_bin / "hc"
        fake_hc.write_text(
            "#!/bin/sh\n"
            f"echo \"$*\" >> '{hc_log}'\n"
            "if [ \"$1\" = \"get\" ]; then\n"
            "  printf '{\"address\":\"t1\",\"created_ms\":1700000000,\"foreground\":{\"name\":\"agy\",\"pid\":999},\"labels\":{\"herdr.session-id\":\"conv-1\",\"herdr.session-owner\":\"1700000000:999\",\"herdr.session-title\":\"Existing Title\"}}\\n'\n"
            "  exit 0\n"
            "fi\n"
            "exit 0\n",
            encoding="utf-8",
        )
        fake_hc.chmod(0o755)
        steady_env = dict(os.environ)
        steady_env["HC_TERMINAL_ID"] = "t1"
        steady_env["ANTIGRAVITY_APP_DATA_DIR"] = str(tmp_dir / "agy_data")
        steady_env["PATH"] = f"{fake_bin}:{steady_env.get('PATH', '')}"
        steady_env["HOME"] = str(tmp_dir)
        steady_payload = json.dumps({"hook_event_name": "PreInvocation", "conversation_id": "conv-1"})
        steady_times = []
        for _ in range(5):
            t0 = time.perf_counter()
            subprocess.run(
                [str(REPO_ROOT / "bin/herdr-agy-title-sync")],
                input=steady_payload,
                text=True,
                capture_output=True,
                env=steady_env,
                check=True,
            )
            steady_times.append((time.perf_counter() - t0) * 1000.0)
        time.sleep(0.5)  # let any spawned detached workers hit fake_hc
        hc_calls_total = len(hc_log.read_text(encoding="utf-8").splitlines()) if hc_log.is_file() else 0

        return {
            "hopen_help_ms": _pstats(hopen_times),
            "hget_help_ms": _pstats(hget_times),
            "agy_hook_outside_herdr_50kb_ms": _pstats(no_herdr_times),
            "agy_hook_steady_preinvocation_ms": _pstats(steady_times),
            "agy_hook_steady_hc_calls_for_5_turns": hc_calls_total,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def bench_w5_remote_probe_script() -> dict:
    """Measure remote-status PROBE_SCRIPT local sh execution latency & subcommand density."""
    metrics_js = (REPO_ROOT / "mods/remote-status/metrics.js").read_text(encoding="utf-8")
    # Extract PROBE_SCRIPT cleanly via node
    script = subprocess.check_output(
        [
            "node",
            "-e",
            f"import({json.dumps(str(REPO_ROOT / 'mods/remote-status/metrics.js'))}).then(m => process.stdout.write(m.PROBE_SCRIPT))",
        ],
        text=True,
    )
    awk_mentions = script.count("awk ")
    df_mentions = script.count("df ")
    nproc_mentions = script.count("nproc")
    samples = []
    for _ in range(20):
        t0 = time.perf_counter()
        subprocess.run(["sh", "-c", script, "herdr-metrics", "/tmp"], capture_output=True, text=True)
        samples.append((time.perf_counter() - t0) * 1000.0)
    return {
        "script_bytes": len(script.encode()),
        "awk_invocations_in_script": awk_mentions,
        "df_invocations_in_script": df_mentions,
        "nproc_invocations_in_script": nproc_mentions,
        "local_sh_exec_ms": _pstats(samples),
    }


def bench_w6_remote_cli_sync_10_machines() -> dict:
    """Measure remote CLI/hook/codex sync across 10 healthy SSH machines (80ms RTT) + 1 slow machine (400ms)."""
    scripts_dir = str(REPO_ROOT / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import cli_installer
    import agy_hooks_installer
    import codex_copy_installer

    import threading
    machines = [f"ssh-{i}" for i in range(1, 11)] + ["ssh-slow"]
    hc_ls_calls = 0
    remote_exec_calls = 0
    lock = threading.Lock()

    def fake_runner(cmd, **kwargs):
        nonlocal hc_ls_calls, remote_exec_calls
        if len(cmd) >= 3 and cmd[1] == "machine" and cmd[2] == "ls":
            with lock:
                hc_ls_calls += 1
            time.sleep(0.01)
            payload = {"machines": [{"name": m, "state": "connected", "temporary": False} for m in machines]}
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(payload), stderr="")
        if "--on" in cmd:
            machine = cmd[cmd.index("--on") + 1]
            with lock:
                remote_exec_calls += 1
            time.sleep(0.40 if machine == "ssh-slow" else 0.08)
            joined = " ".join(cmd)
            if "herdr-remote-bundle-v1" in joined:
                payload = json.loads(kwargs.get("input") or "{}")
                clis = {
                    item["name"]: {"status": "installed", "path": f"/home/u/.local/bin/{item['name']}", "in_path": True}
                    for item in payload.get("clis", [])
                }
                out = json.dumps({
                    "clis": clis,
                    "agy_hook": {"status": "unchanged", "path": "/home/u/.gemini/config/hooks.json"},
                    "codex_copy": {"status": "unchanged", "path": "/home/u/.codex/config.toml"},
                })
            elif "codex" in joined:
                out = json.dumps({"status": "unchanged", "path": "/home/u/.codex/config.toml"})
            elif "hooks" in joined:
                out = json.dumps({"status": "unchanged", "path": "/home/u/.gemini/config/hooks.json"})
            else:
                out = json.dumps({"status": "installed", "path": "/home/u/.local/bin/cli", "in_path": True})
            return subprocess.CompletedProcess(cmd, 0, stdout=out + "\n", stderr="")
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    tmp_dir = Path(tempfile.mkdtemp(prefix="herdr-w6-sync-"))
    try:
        orig_cli_list = cli_installer.list_connected_remote_machines
        orig_cli_remote = cli_installer.install_remote_cli
        orig_agy_list = agy_hooks_installer.list_connected_remote_machines
        orig_agy_remote = agy_hooks_installer.install_remote_agy_hook
        orig_codex_list = codex_copy_installer.list_connected_remote_machines
        orig_codex_remote = codex_copy_installer.install_remote_codex_copy
        orig_cli_local = cli_installer.install_local_cli
        orig_agy_local = agy_hooks_installer.install_local_agy_hook
        orig_codex_local = codex_copy_installer.install_local_codex_copy
        orig_find_hc = cli_installer.find_hc
        orig_agy_find_hc = agy_hooks_installer.find_hc
        orig_codex_find_hc = codex_copy_installer.find_hc

        cli_installer.list_connected_remote_machines = lambda hc_bin=None, runner=fake_runner: orig_cli_list(hc_bin=hc_bin, runner=fake_runner)
        agy_hooks_installer.list_connected_remote_machines = lambda hc_bin=None, runner=fake_runner: orig_agy_list(hc_bin=hc_bin, runner=fake_runner)
        codex_copy_installer.list_connected_remote_machines = lambda hc_bin=None, runner=fake_runner: orig_codex_list(hc_bin=hc_bin, runner=fake_runner)
        cli_installer.install_remote_cli = lambda machine, source_text, hc_bin=None, runner=fake_runner, cli_name="hopen": orig_cli_remote(machine, source_text, hc_bin=hc_bin, runner=fake_runner, cli_name=cli_name)
        agy_hooks_installer.install_remote_agy_hook = lambda machine, hc_bin=None, runner=fake_runner: orig_agy_remote(machine, hc_bin=hc_bin, runner=fake_runner)
        codex_copy_installer.install_remote_codex_copy = lambda machine, hc_bin=None, runner=fake_runner: orig_codex_remote(machine, hc_bin=hc_bin, runner=fake_runner)
        cli_installer.find_hc = lambda env=None: "/usr/local/bin/hc"
        agy_hooks_installer.find_hc = lambda env=None: "/usr/local/bin/hc"
        codex_copy_installer.find_hc = lambda env=None: "/usr/local/bin/hc"
        cli_installer.install_local_cli = lambda *a, **kw: {"status": "installed", "path": str(tmp_dir / "bin"), "in_path": True}
        agy_hooks_installer.install_local_agy_hook = lambda *a, **kw: {"status": "unchanged", "path": str(tmp_dir / "hooks.json")}
        codex_copy_installer.install_local_codex_copy = lambda *a, **kw: {"status": "unchanged", "path": str(tmp_dir / "config.toml")}

        t0 = time.perf_counter()
        try:
            if hasattr(cli_installer, "sync_all_remote_tools"):
                cli_installer.sync_all_remote_tools(
                    cli_sources=[
                        REPO_ROOT / "bin/hopen",
                        REPO_ROOT / "bin/hget",
                        REPO_ROOT / "bin/herdr-agy-title-sync",
                    ],
                    include_remote=True,
                    runner=fake_runner,
                    print_fn=lambda _msg: None,
                )
            else:
                cli_installer.sync_cli(REPO_ROOT / "bin/hopen", include_remote=True, print_fn=lambda _msg: None)
                cli_installer.sync_cli(REPO_ROOT / "bin/hget", include_remote=True, print_fn=lambda _msg: None)
                cli_installer.sync_cli(REPO_ROOT / "bin/herdr-agy-title-sync", include_remote=True, print_fn=lambda _msg: None)
                agy_hooks_installer.sync_agy_hooks(include_remote=True, print_fn=lambda _msg: None)
                codex_copy_installer.sync_codex_copy(include_remote=True, print_fn=lambda _msg: None)
        finally:
            cli_installer.list_connected_remote_machines = orig_cli_list
            cli_installer.install_remote_cli = orig_cli_remote
            agy_hooks_installer.list_connected_remote_machines = orig_agy_list
            agy_hooks_installer.install_remote_agy_hook = orig_agy_remote
            codex_copy_installer.list_connected_remote_machines = orig_codex_list
            codex_copy_installer.install_remote_codex_copy = orig_codex_remote
            cli_installer.install_local_cli = orig_cli_local
            agy_hooks_installer.install_local_agy_hook = orig_agy_local
            codex_copy_installer.install_local_codex_copy = orig_codex_local
            cli_installer.find_hc = orig_find_hc
            agy_hooks_installer.find_hc = orig_agy_find_hc
            codex_copy_installer.find_hc = orig_codex_find_hc

        wall_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return {
            "machines": len(machines),
            "sync_wall_ms": wall_ms,
            "hc_machine_ls_calls": hc_ls_calls,
            "remote_exec_calls": remote_exec_calls,
        }
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def run_worker_cli_suite(filter_str: str = "") -> dict:
    f = filter_str.lower()
    cases = [
        ("W1_worker_file_search_200k", "worker.py FileMatches 200k paths CPU & tracemalloc peak", bench_w1_worker_file_search),
        ("W2_worker_content_and_rpc_e2e", "worker.py + rpc.py 2k-match burst drain CPU, spawns & RSS", bench_w2_worker_content_and_rpc_e2e),
        ("W3_worker_sigterm_orphan_check", "worker.py SIGTERM cleanup (rg orphan & .sock leak check)", bench_w3_worker_sigterm_orphan_check),
        ("W4_cli_startup_and_agy_hook", "CLI startup (hopen/hget) & herdr-agy-title-sync steady-state turns", bench_w4_cli_startup_and_agy_hook),
        ("W5_remote_probe_script", "remote-status PROBE_SCRIPT fork density & sh execution latency", bench_w5_remote_probe_script),
        ("W6_remote_cli_sync_10_machines", "Remote CLI/hook/codex sync across 10 SSH machines (80ms RTT) + 1 slow (400ms)", bench_w6_remote_cli_sync_10_machines),
    ]
    t_all = time.perf_counter()
    scenarios = {}
    errors = {}
    for cid, title, fn in cases:
        if f and f not in cid.lower() and f not in title.lower():
            continue
        t0 = time.perf_counter()
        try:
            data = fn()
            scenarios[cid] = {
                "title": title,
                "wall_ms": round((time.perf_counter() - t0) * 1000.0, 1),
                "metrics": data,
            }
        except Exception as exc:
            errors[cid] = {"message": str(exc)}
    return {
        "python_version": sys.version.split()[0],
        "total_wall_ms": round((time.perf_counter() - t_all) * 1000.0, 1),
        "scenarios": scenarios,
        "errors": errors,
    }


if __name__ == "__main__":
    filt = sys.argv[1] if len(sys.argv) > 1 else ""
    print(json.dumps(run_worker_cli_suite(filt), indent=2))
