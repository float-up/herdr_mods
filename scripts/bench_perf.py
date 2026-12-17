#!/usr/bin/env python3
"""Unified CPU & Memory benchmark runner for herdr_mods.

Suites:
  mods   - Deterministic Node (--expose-gc) real-mod FFI, render, timer, memory & leak suite (S1-S13)
  worker - Real Python worker.py/rpc.py, SIGTERM orphan check, CLI & remote probe suite (W1-W6)
  ux     - Product UX-First Invariant Gate (tests/ux-invariants.test.js); runs automatically with mods/all
  live   - Non-invasive live Herdr App / herdr-core / footprint / disk telemetry probe

Examples:
  python3 scripts/bench_perf.py                              # run mods + worker
  python3 scripts/bench_perf.py --suite all --live-secs 10   # include live Herdr process probe
  python3 scripts/bench_perf.py --save /tmp/baseline.json
  python3 scripts/bench_perf.py --compare /tmp/baseline.json /tmp/after.json
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time

BENCH_DIR = Path(__file__).resolve().parent / "bench"
REPO_ROOT = Path(__file__).resolve().parents[1]
if str(BENCH_DIR) not in sys.path:
    sys.path.insert(0, str(BENCH_DIR))

from live_probe import run_live_probe
from stage_bundles import stage_all_mods
from worker_cli_bench import run_worker_cli_suite


def _git_meta() -> dict:
    def _cmd(args):
        res = subprocess.run(args, cwd=REPO_ROOT, capture_output=True, text=True)
        return res.stdout.strip() if res.returncode == 0 else None

    return {
        "commit": _cmd(["git", "rev-parse", "--short", "HEAD"]),
        "branch": _cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"]),
        "dirty": bool(_cmd(["git", "status", "--porcelain"])),
    }


def run_mod_suite(filter_str: str = "") -> dict:
    stage_root = Path(tempfile.mkdtemp(prefix="herdr-bench-stage-"))
    try:
        manifest = stage_all_mods(stage_root)
        manifest_path = stage_root / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        cmd = ["node", "--expose-gc", str(BENCH_DIR / "mod_bench.mjs"), str(manifest_path)]
        if filter_str:
            cmd.append(filter_str)
        res = subprocess.run(cmd, cwd=REPO_ROOT, capture_output=True, text=True)
        if not res.stdout.strip():
            raise RuntimeError(f"mod_bench.mjs produced no output (code={res.returncode}):\n{res.stderr}")
        data = json.loads(res.stdout)
        data["staged_mods_count"] = len(manifest)
        data["staged_patched_mods"] = sorted(k for k, v in manifest.items() if v["kind"] == "patched")
        if res.stderr.strip():
            data["stderr_notes"] = res.stderr.strip()
        return data
    finally:
        shutil.rmtree(stage_root, ignore_errors=True)


def run_ux_gate() -> dict:
    """Run product UX-first invariants so performance gains cannot come from degrading UX."""
    ux_test = REPO_ROOT / "tests" / "ux-invariants.test.js"
    t0 = time.perf_counter()
    res = subprocess.run(
        ["node", "--test", "--test-reporter=tap", str(ux_test)],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )
    wall_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    total = passed = failed = 0
    failures: list[str] = []
    for line in (res.stdout or "").splitlines():
        m_t = re.match(r"^# tests\s+(\d+)$", line.strip())
        if m_t:
            total = int(m_t.group(1))
            continue
        m_p = re.match(r"^# pass\s+(\d+)$", line.strip())
        if m_p:
            passed = int(m_p.group(1))
            continue
        m_f = re.match(r"^# fail\s+(\d+)$", line.strip())
        if m_f:
            failed = int(m_f.group(1))
            continue
        if line.startswith("not ok "):
            failures.append(line.strip())
    if res.returncode != 0 and not failures and res.stderr.strip():
        failures.append(res.stderr.strip().splitlines()[-1])
    ok = (res.returncode == 0 and failed == 0 and passed > 0)
    return {
        "passed": ok,
        "total": total,
        "pass": passed,
        "fail": failed,
        "wall_ms": wall_ms,
        "failures": failures,
    }


def _flatten_numeric(obj, prefix="") -> dict[str, float]:
    out: dict[str, float] = {}
    if isinstance(obj, dict):
        for k, v in obj.items():
            p = f"{prefix}.{k}" if prefix else str(k)
            out.update(_flatten_numeric(v, p))
    elif isinstance(obj, bool):
        out[prefix] = 1.0 if obj else 0.0
    elif isinstance(obj, (int, float)):
        out[prefix] = float(obj)
    return out


def _key_metrics_from_report(report: dict) -> list[tuple[str, str, float | int | bool]]:
    """Extract high-signal KPI rows (label, metric_path, value) for summary & compare views."""
    rows: list[tuple[str, str, float | int | bool]] = []
    mods = report.get("mods", {}).get("scenarios", {})
    worker = report.get("worker", {}).get("scenarios", {})
    live = report.get("live", {})
    ux_gate = report.get("ux_gate", {})

    def add(label: str, source: dict, path_str: str):
        cur = source
        for part in path_str.split("."):
            if not isinstance(cur, dict) or part not in cur:
                return
            cur = cur[part]
        if isinstance(cur, (int, float, bool)):
            rows.append((label, path_str, cur))

    if ux_gate:
        add("UX Gate: all invariants pass", ux_gate, "passed")
        add("UX Gate: invariant failures (must be 0)", ux_gate, "fail")

    if live.get("available") and "herdr_app" in live:
        add("Live Herdr avg CPU (%)", live, "herdr_app.avg_cpu_pct")
        add("Live Herdr RSS max (MiB)", live, "herdr_app.rss_mib_max")
        add("Live Herdr Footprint (MiB)", live, "herdr_app.footprint.total_mib")
        add("Live Herdr Malloc Small (MiB)", live, "herdr_app.footprint.top_dirty_mib.Malloc Small")
        add("Live Herdr Malloc Large (MiB)", live, "herdr_app.footprint.top_dirty_mib.Malloc Large")
        add("Live backups disk bloat (MiB)", live, "disk_hygiene.backup_dir_mib")

    # Mod KPIs
    add("S1 Layout render mean (ms/frame)", mods, "S1_always_mounted_render_fanout.metrics.frame_ms_mean")
    add("S1 Layout FFI calls/frame", mods, "S1_always_mounted_render_fanout.metrics.ffi_calls_per_frame")
    add("S1 Layout elements/frame", mods, "S1_always_mounted_render_fanout.metrics.elements_per_frame")
    add("S1 Layout terminals() FFI/frame", mods, "S1_always_mounted_render_fanout.metrics.terminals_ffi_per_frame")
    add("S1 Layout updates() FFI/frame", mods, "S1_always_mounted_render_fanout.metrics.updates_ffi_per_frame")
    add("S2 Idle 60s focused: timer fires/min", mods, "S2_idle_60s_timers_and_execs.metrics.focused_ssh.timer_fires_per_min")
    add("S2 Idle 60s focused: redraws/min", mods, "S2_idle_60s_timers_and_execs.metrics.focused_ssh.notify_redraws_per_min")
    add("S2 Idle 60s focused: exec() spawns/min", mods, "S2_idle_60s_timers_and_execs.metrics.focused_ssh.exec_calls_per_min")
    add("S2 Idle 60s focused: FFI calls/min", mods, "S2_idle_60s_timers_and_execs.metrics.focused_ssh.ffi_calls_per_min")
    add("S2 Idle 60s hidden: timer fires/min", mods, "S2_idle_60s_timers_and_execs.metrics.hidden.timer_fires_per_min")
    add("S2 Idle 60s hidden: redraws/min", mods, "S2_idle_60s_timers_and_execs.metrics.hidden.notify_redraws_per_min")
    add("S2 Idle 60s hidden: exec() spawns/min", mods, "S2_idle_60s_timers_and_execs.metrics.hidden.exec_calls_per_min")
    add("S3 120Hz hover FFI calls", mods, "S3_pointer_hover_120hz.metrics.total_ffi_calls")
    add("S3 20 agent hover transitions -> notifies", mods, "S3_pointer_hover_120hz.metrics.agent_hover_notify_calls")
    add("S4 1 MiB formatCopyToast mean (ms)", mods, "S4_copy_toast_and_notifications.metrics.formatCopyToast_mean_ms")
    add("S4 20 copy toasts -> total FFI calls", mods, "S4_copy_toast_and_notifications.metrics.copy_toasts_20x5_renders.total_ffi_calls")
    add("S4 20 copy toasts -> setShared() writes", mods, "S4_copy_toast_and_notifications.metrics.copy_toasts_20x5_renders.setShared_calls")
    add("S4 10 bg notifications -> exec spawns", mods, "S4_copy_toast_and_notifications.metrics.bg_notifications_10.exec_spawns")
    add("S5 3x8 editor tabs -> retained heap (MiB)", mods, "S5_editor_multitab_memory_and_drafts.metrics.retained_heap_delta_mb")
    add("S5 3x8 editor tabs -> live EditorStates", mods, "S5_editor_multitab_memory_and_drafts.metrics.live_EditorState_retained_while_open")
    add("S5 Eager blameRows (blameMode=off)", mods, "S5_editor_multitab_memory_and_drafts.metrics.buffers_with_eager_blameRows_despite_blameMode_off")
    add("S5 Disk MiB read on open (drafts+files)", mods, "S5_editor_multitab_memory_and_drafts.metrics.disk_mib_read_during_open")
    add("S5 watchFolder leaked after close()", mods, "S5_editor_multitab_memory_and_drafts.metrics.watches_after_close_leak")
    add("S5 watchFolder re-armed bug on close()", mods, "S5_editor_multitab_memory_and_drafts.metrics.watches_rearmed_on_close_bug")
    add("S6 Explorer 2k render mean (ms/frame)", mods, "S6_explorer_find_and_save_hotpaths.metrics.explorer_2k_render_ms_mean")
    add("S6 Explorer 2k elements/frame", mods, "S6_explorer_find_and_save_hotpaths.metrics.explorer_2k_elements_per_frame")
    add("S6 Find 500KB 1-char whole-word (ms)", mods, "S6_explorer_find_and_save_hotpaths.metrics.find_500kb_wholeword_1char_ms_mean")
    add("S6 Remote save 1 MiB encode (ms)", mods, "S6_explorer_find_and_save_hotpaths.metrics.remote_save_1mb_encode_ms_mean")
    add("S7 GitChanges working refresh git spawns", mods, "S7_git_changes_diff_and_refresh.metrics.working_scope_refresh_git_spawns")
    add("S7 GitChanges 20-cycle leaked handles", mods, "S7_git_changes_diff_and_refresh.metrics.leaked_handles_after_20_cycles")
    add("S8 SmartPicker 10ch+60scroll FFI calls", mods, "S8_smart_picker_ffi_and_scroll.metrics.total_ffi_calls")
    add("S8 SmartPicker 10ch+60scroll spaces() FFI", mods, "S8_smart_picker_ffi_and_scroll.metrics.spaces_ffi_calls")
    add("S9 CodeSearch 300 arrow selects (ms)", mods, "S9_code_search_ui_and_recent.metrics.select_300_arrows_ms")
    add("S9 CodeSearch literalParts 60x30 (ms)", mods, "S9_code_search_ui_and_recent.metrics.literalParts_60x30_ms")
    add("S10 StickyNotes 300 cold open (ms)", mods, "S10_sticky_notes_300_open_and_typing.metrics.cold_open.load_ms")
    add("S10 StickyNotes max concurrent reads", mods, "S10_sticky_notes_300_open_and_typing.metrics.cold_open.readTextFile_max_concurrency")
    add("S10 StickyNotes typing mean (ms/key)", mods, "S10_sticky_notes_300_open_and_typing.metrics.typing_50_keystrokes_ms_mean")
    add("S10 StickyNotes elements/keystroke", mods, "S10_sticky_notes_300_open_and_typing.metrics.elements_per_keystroke")
    add("S11 ScratchClose terminals() FFI/Cmd+W", mods, "S11_scratch_hotpath_ffi.metrics.scratch_close_normal_shell_tab.terminals_ffi_per_cmd_w")
    add("S11 ScratchTitlebar terminals() FFI/frame", mods, "S11_scratch_hotpath_ffi.metrics.scratch_titlebar_terminals_ffi_per_render")
    add("S12 Soak 30 cycles: total leaked handles", mods, "S12_native_handle_and_keymap_leak_soak.metrics.total_leaked_handles")
    add("S12 Soak 30 cycles: global bind_keys added", mods, "S12_native_handle_and_keymap_leak_soak.metrics.total_global_bind_keys_accumulated")
    add("S13 Multi-SSH: 30 healthy spaces resolve (ms)", mods, "S13_multi_ssh_scale_and_blackhole.metrics.spaces_blackhole_hol.healthy_all_resolved_ms")
    add("S13 Multi-SSH: 3min remote git execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.spaces_blackhole_hol.remote_git_execs_3min")
    add("S13 Multi-SSH: 3min blackhole git execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.spaces_blackhole_hol.blackhole_git_execs_3min")
    add("S13 Multi-SSH: 3min offline git execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.spaces_blackhole_hol.offline_git_execs_3min")
    add("S13 Multi-SSH: 3min hc machine ls calls", mods, "S13_multi_ssh_scale_and_blackhole.metrics.spaces_blackhole_hol.hc_machine_ls_3min")
    add("S13 Multi-SSH: Editor 3 remote files execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.editor_remote_open.total_remote_execs")
    add("S13 Multi-SSH: Editor eager full blame execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.editor_remote_open.eager_full_blame_execs")
    add("S13 Multi-SSH: Editor ancestry-path execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.editor_remote_open.ancestry_path_execs")
    add("S13 Multi-SSH: Editor repo meta execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.editor_remote_open.repo_meta_execs")
    add("S13 Multi-SSH: GitChanges 18 picks execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.git_changes_remote_browsing.diff_and_log_remote_execs")
    add("S13 Multi-SSH: RemoteStatus rapid switch execs", mods, "S13_multi_ssh_scale_and_blackhole.metrics.remote_status_rapid_switch.rapid_switch_probe_execs")

    # Worker & CLI KPIs
    add("W1 Worker 200k file search total (ms)", worker, "W1_worker_file_search_200k.metrics.total_wall_ms")
    add("W2 Single rpc.py spawn mean (ms)", worker, "W2_worker_content_and_rpc_e2e.metrics.single_rpc_spawn_ms.mean_ms")
    add("W2 Burst 2k drain wall (ms)", worker, "W2_worker_content_and_rpc_e2e.metrics.burst_2k_wall_ms")
    add("W2 Burst 2k RPC spawns", worker, "W2_worker_content_and_rpc_e2e.metrics.burst_2k_rpc_spawns")
    add("W2 Burst 2k child CPU (ms)", worker, "W2_worker_content_and_rpc_e2e.metrics.burst_2k_child_cpu_ms")
    add("W2 Worker peak RSS (MiB)", worker, "W2_worker_content_and_rpc_e2e.metrics.worker_peak_rss_mib")
    add("W3 SIGTERM rg orphaned (1=leaked)", worker, "W3_worker_sigterm_orphan_check.metrics.rg_orphaned_after_sigterm")
    add("W3 SIGTERM .sock leaked (1=leaked)", worker, "W3_worker_sigterm_orphan_check.metrics.sock_leaked_after_sigterm")
    add("W4 agy-title-sync outside Herdr (ms)", worker, "W4_cli_startup_and_agy_hook.metrics.agy_hook_outside_herdr_50kb_ms.mean_ms")
    add("W4 agy-title-sync 5 steady turns -> hc calls", worker, "W4_cli_startup_and_agy_hook.metrics.agy_hook_steady_hc_calls_for_5_turns")
    add("W5 remote PROBE_SCRIPT awk forks", worker, "W5_remote_probe_script.metrics.awk_invocations_in_script")
    add("W6 Remote CLI sync 11 machines wall (ms)", worker, "W6_remote_cli_sync_10_machines.metrics.sync_wall_ms")
    add("W6 Remote CLI sync hc machine ls calls", worker, "W6_remote_cli_sync_10_machines.metrics.hc_machine_ls_calls")
    add("W6 Remote CLI sync remote exec calls", worker, "W6_remote_cli_sync_10_machines.metrics.remote_exec_calls")

    return rows


def print_summary(report: dict):
    meta = report.get("meta", {})
    print(f"# Herdr Mods CPU & Memory Benchmark")
    print(f"- Timestamp: {meta.get('timestamp')} | Host: {meta.get('platform')} | Git: {meta.get('git', {}).get('branch')}@{meta.get('git', {}).get('commit')}")
    if "ux_gate" in report:
        ug = report["ux_gate"]
        status_label = "PASS" if ug.get("passed") else "FAIL"
        print(f"- UX Gate: {status_label} ({ug.get('pass', 0)}/{ug.get('total', 0)} invariants, {ug.get('wall_ms')} ms)")
    if "mods" in report:
        m = report["mods"]
        print(f"- Mod suite: {len(m.get('scenarios', {}))} scenarios ({m.get('total_wall_ms')} ms), Node {m.get('node_version')}, gc_exposed={m.get('gc_exposed')}, errors={len(m.get('errors', {}))}")
    if "worker" in report:
        w = report["worker"]
        print(f"- Worker/CLI suite: {len(w.get('scenarios', {}))} scenarios ({w.get('total_wall_ms')} ms), Python {w.get('python_version')}, errors={len(w.get('errors', {}))}")
    if "live" in report and report["live"].get("available"):
        ha = report["live"].get("herdr_app", {})
        print(f"- Live Herdr (PID {ha.get('pid')}): avg CPU {ha.get('avg_cpu_pct')}%, RSS max {ha.get('rss_mib_max')} MiB, Footprint {ha.get('footprint', {}).get('total_mib')} MiB")
    print()

    rows = _key_metrics_from_report(report)
    print(f"| Metric | Value |")
    print(f"| --- | ---: |")
    for label, _, val in rows:
        fmt = ("YES (1)" if val else "NO (0)") if isinstance(val, bool) else str(val)
        print(f"| {label} | {fmt} |")

    if "ux_gate" in report and not report["ux_gate"].get("passed", False):
        print("\n[UX GATE FAILED — performance gains MUST NOT degrade UX invariants]")
        for item in report["ux_gate"].get("failures") or []:
            print(f"  - {item}")
    for suite_name in ("mods", "worker"):
        errs = report.get(suite_name, {}).get("errors") or {}
        if errs:
            print(f"\n[ERRORS in {suite_name}]")
            for k, v in errs.items():
                print(f"  - {k}: {v.get('message')}")


def compare_reports(before_path: Path, after_path: Path):
    before = json.loads(before_path.read_text(encoding="utf-8"))
    after = json.loads(after_path.read_text(encoding="utf-8"))
    b_rows = _key_metrics_from_report(before)
    a_map = {label: val for label, _, val in _key_metrics_from_report(after)}
    print(f"# Benchmark Comparison: {before_path.name} -> {after_path.name}\n")
    print(f"| Metric | Before | After | Delta |")
    print(f"| --- | ---: | ---: | ---: |")
    for label, _, b_val in b_rows:
        if label not in a_map:
            continue
        a_val = a_map[label]
        bn = float(1 if b_val is True else (0 if b_val is False else b_val))
        an = float(1 if a_val is True else (0 if a_val is False else a_val))
        diff = an - bn
        if bn != 0:
            pct = (diff / abs(bn)) * 100.0
            delta = f"{diff:+.2f} ({pct:+.1f}%)"
        else:
            delta = f"{diff:+.2f}" if diff != 0 else "0"
        print(f"| {label} | {b_val} | {a_val} | {delta} |")


def main():
    parser = argparse.ArgumentParser(description="Herdr Mods CPU & Memory benchmark suite")
    parser.add_argument("--suite", default="mods,worker", help="Comma-separated: mods,worker,ux,live,all")
    parser.add_argument("--live-secs", type=float, default=10.0, help="Live Herdr sampling duration (s)")
    parser.add_argument("--filter", default="", help="Substring filter for scenario IDs/titles")
    parser.add_argument("--skip-ux-gate", action="store_true", help="Skip the automatic UX invariant gate (diagnostic use only)")
    parser.add_argument("--save", help="Write full JSON benchmark report to this path")
    parser.add_argument("--compare", nargs=2, metavar=("BEFORE", "AFTER"), help="Compare two saved JSON reports")
    parser.add_argument("--json", action="store_true", help="Print full JSON report to stdout")
    args = parser.parse_args()

    if args.compare:
        compare_reports(Path(args.compare[0]), Path(args.compare[1]))
        return

    suites = set(s.strip().lower() for s in args.suite.split(",") if s.strip())
    if "all" in suites:
        suites = {"live", "mods", "worker", "ux"}
    if "mods" in suites and not args.skip_ux_gate:
        suites.add("ux")

    report = {
        "meta": {
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "platform": f"{platform.system()} {platform.machine()}",
            "git": _git_meta(),
        }
    }

    if "ux" in suites:
        report["ux_gate"] = run_ux_gate()
    if "live" in suites:
        report["live"] = run_live_probe(duration_s=args.live_secs)
    if "mods" in suites:
        report["mods"] = run_mod_suite(filter_str=args.filter)
    if "worker" in suites:
        report["worker"] = run_worker_cli_suite(filter_str=args.filter)

    if args.save:
        out_path = Path(args.save)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print_summary(report)

    has_err = any(
        bool(report.get(s, {}).get("errors"))
        for s in ("mods", "worker")
    ) or (report.get("ux_gate") is not None and not report["ux_gate"].get("passed", False))
    if has_err:
        sys.exit(1)


if __name__ == "__main__":
    main()
