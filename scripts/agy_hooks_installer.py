"""Install and merge the Antigravity (agy) session-title sync hook into ~/.gemini/config/hooks.json."""
import json
from pathlib import Path
import shutil
import subprocess

try:
    from cli_installer import DEFAULT_REMOTE_WORKERS, _map_parallel, find_hc, list_connected_remote_machines
except ImportError:
    from scripts.cli_installer import DEFAULT_REMOTE_WORKERS, _map_parallel, find_hc, list_connected_remote_machines

HOOK_NAME = "herdr-session-title"
HOOK_COMMAND = "~/.local/bin/herdr-agy-title-sync"
HOOK_SPEC = {
    "SessionStart": [{"type": "command", "command": HOOK_COMMAND, "timeout": 5}],
    "PreInvocation": [{"type": "command", "command": HOOK_COMMAND, "timeout": 5}],
    "Stop": [{"type": "command", "command": HOOK_COMMAND, "timeout": 5}],
}

REMOTE_HOOK_SCRIPT = r"""
import json, pathlib, sys

hook_name = "herdr-session-title"
hook_spec = json.loads(sys.argv[1])
config_dir = pathlib.Path.home() / ".gemini" / "config"
if not config_dir.exists() and not (pathlib.Path.home() / ".gemini").exists():
    print(json.dumps({"status": "skipped", "reason": "远端未检测到 Antigravity 配置目录"}, ensure_ascii=False))
    raise SystemExit(0)

config_dir.mkdir(parents=True, exist_ok=True)
hooks_path = config_dir / "hooks.json"
data = {}
if hooks_path.is_file():
    try:
        raw = hooks_path.read_text(encoding="utf-8").strip()
        if raw:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                data = parsed
    except Exception as exc:
        print(json.dumps({"status": "skipped", "reason": f"hooks.json 解析失败: {exc}"}, ensure_ascii=False))
        raise SystemExit(0)

if data.get(hook_name) == hook_spec:
    print(json.dumps({"status": "unchanged", "path": str(hooks_path)}, ensure_ascii=False))
    raise SystemExit(0)

data[hook_name] = hook_spec
tmp = config_dir / ".hooks.herdr.tmp"
tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
tmp.replace(hooks_path)
print(json.dumps({"status": "installed", "path": str(hooks_path)}, ensure_ascii=False))
"""


def install_local_agy_hook(config_dir=None, backup_dir=None):
    target_dir = Path(config_dir) if config_dir is not None else (Path.home() / ".gemini" / "config")
    hooks_path = target_dir / "hooks.json"
    if not target_dir.exists() and not target_dir.parent.exists():
        return {"status": "skipped", "reason": "未检测到 ~/.gemini 配置目录", "path": str(hooks_path)}

    target_dir.mkdir(parents=True, exist_ok=True)
    data = {}
    if hooks_path.is_file():
        raw = hooks_path.read_text(encoding="utf-8").strip()
        if raw:
            try:
                parsed = json.loads(raw)
            except json.JSONDecodeError as exc:
                return {"status": "skipped", "reason": f"hooks.json 格式错误: {exc}", "path": str(hooks_path)}
            if not isinstance(parsed, dict):
                return {"status": "skipped", "reason": "hooks.json 根节点不是 JSON 对象", "path": str(hooks_path)}
            data = parsed

    if data.get(HOOK_NAME) == HOOK_SPEC:
        return {"status": "unchanged", "path": str(hooks_path)}

    if hooks_path.is_file() and backup_dir is not None:
        backup_path = Path(backup_dir) / "agy-hooks.json"
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(hooks_path, backup_path)

    data[HOOK_NAME] = HOOK_SPEC
    tmp = target_dir / ".hooks.herdr.tmp"
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(hooks_path)
    return {"status": "installed", "path": str(hooks_path)}


def install_remote_agy_hook(machine, hc_bin=None, runner=subprocess.run):
    hc_cmd = hc_bin or find_hc()
    if not hc_cmd:
        return {"machine": machine, "status": "failed", "reason": "未找到 hc 命令"}
    try:
        res = runner(
            [hc_cmd, "exec", "--on", machine, "--", "python3", "-c", REMOTE_HOOK_SCRIPT, json.dumps(HOOK_SPEC)],
            capture_output=True,
            text=True,
            timeout=15,
        )
    except Exception as exc:
        return {"machine": machine, "status": "failed", "reason": str(exc)}
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip()
        return {"machine": machine, "status": "failed", "reason": detail or f"exit {res.returncode}"}
    lines = [line.strip() for line in (res.stdout or "").splitlines() if line.strip()]
    if not lines:
        return {"machine": machine, "status": "failed", "reason": "远端未返回 hook 安装结果"}
    try:
        result = json.loads(lines[-1])
    except json.JSONDecodeError:
        return {"machine": machine, "status": "failed", "reason": f"无法解析远端输出: {lines[-1]}"}
    result["machine"] = machine
    return result


def sync_agy_hooks(include_remote=True, remote_targets=None, backup_dir=None, print_fn=print):
    local_result = install_local_agy_hook(backup_dir=backup_dir)
    if local_result["status"] == "installed":
        print_fn(f"agy session-title hook (本机): ✓ 已写入 {local_result['path']}")
    elif local_result["status"] == "unchanged":
        print_fn(f"agy session-title hook (本机): ✓ 已是最新 ({local_result['path']})")
    else:
        print_fn(f"agy session-title hook (本机): ⊘ {local_result.get('reason')}")

    remote_results = []
    if include_remote:
        hc_bin = find_hc()
        if remote_targets:
            machines, warn = list(remote_targets), None
        else:
            machines, warn = list_connected_remote_machines(hc_bin=hc_bin)
        if not warn:
            remote_results = _map_parallel(
                machines,
                lambda machine: install_remote_agy_hook(machine, hc_bin=hc_bin),
                max_workers=DEFAULT_REMOTE_WORKERS,
            )
            for result in remote_results:
                if result["status"] in ("installed", "unchanged"):
                    print_fn(f"agy session-title hook ({result.get('machine')}): ✓ {result['status']}")
    return {"local": local_result, "remotes": remote_results}
