"""Enable copy_on_select = "always" in Codex ~/.codex/config.toml locally and on SSH remotes."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

try:
    import tomllib
except ImportError:  # Python < 3.11
    tomllib = None

try:
    from cli_installer import DEFAULT_REMOTE_WORKERS, _map_parallel, find_hc, list_connected_remote_machines
except ImportError:
    from scripts.cli_installer import DEFAULT_REMOTE_WORKERS, _map_parallel, find_hc, list_connected_remote_machines

TABLE_HEADER_RE = re.compile(r"^\s*\[(.+?)\]\s*(?:#.*)?$")
TUI_HEADER_RE = re.compile(r"^\s*\[tui\]\s*(?:#.*)?$")
COPY_ON_SELECT_RE = re.compile(
    r"^(\s*)copy_on_select(\s*=\s*)(\"(?:[^\"\\]|\\.)*\"|'(?:[^'\\]|\\.)*'|[^#\r\n]*?)(\s*(?:#.*)?)$"
)

REMOTE_CODEX_COPY_SCRIPT = r"""
import json, os, pathlib, re, sys

try:
    import tomllib
except ImportError:
    tomllib = None

TABLE_HEADER_RE = re.compile(r"^\s*\[(.+?)\]\s*(?:#.*)?$")
TUI_HEADER_RE = re.compile(r"^\s*\[tui\]\s*(?:#.*)?$")
COPY_ON_SELECT_RE = re.compile(
    r"^(\s*)copy_on_select(\s*=\s*)(\"(?:[^\"\\]|\\.)*\"|'(?:[^'\\]|\\.)*'|[^#\r\n]*?)(\s*(?:#.*)?)$"
)

def patch_codex_config(raw_text):
    newline = "\r\n" if "\r\n" in raw_text else "\n"
    lines = raw_text.splitlines(keepends=True)

    tui_start = None
    tui_end = len(lines)
    for idx, line in enumerate(lines):
        if TUI_HEADER_RE.match(line):
            tui_start = idx
            for j in range(idx + 1, len(lines)):
                if TABLE_HEADER_RE.match(lines[j]):
                    tui_end = j
                    break
            break

    if tui_start is not None:
        for idx in range(tui_start + 1, tui_end):
            m = COPY_ON_SELECT_RE.match(lines[idx].rstrip("\r\n"))
            if not m:
                continue
            indent, eq, raw_val, suffix = m.groups()
            val = raw_val.strip()
            if val in ('"always"', "'always'"):
                return raw_text, "unchanged"
            if val in ('"never"', "'never'"):
                return raw_text, "skipped_never"
            line_end = lines[idx][len(lines[idx].rstrip("\r\n")):] or newline
            lines[idx] = f'{indent}copy_on_select{eq}"always"{suffix}{line_end}'
            updated = "".join(lines)
            if tomllib is not None:
                tomllib.loads(updated)
            return updated, "updated"

        insert_at = tui_end
        while insert_at > tui_start + 1 and lines[insert_at - 1].strip() == "":
            insert_at -= 1
        if insert_at > 0 and not lines[insert_at - 1].endswith(("\n", "\r")):
            lines[insert_at - 1] += newline
        lines.insert(insert_at, f'copy_on_select = "always"{newline}')
        updated = "".join(lines)
        if tomllib is not None:
            tomllib.loads(updated)
        return updated, "updated"

    prefix = raw_text
    if prefix and not prefix.endswith(("\n", "\r")):
        prefix += newline
    if prefix and not prefix.endswith((newline + newline, "\n\n", "\r\n\r\n")):
        prefix += newline
    updated = f'{prefix}[tui]{newline}copy_on_select = "always"{newline}'
    if tomllib is not None:
        tomllib.loads(updated)
    return updated, "updated"

config_path = pathlib.Path.home() / ".codex" / "config.toml"
if not config_path.is_file():
    print(json.dumps({"status": "skipped", "reason": "远端未检测到 ~/.codex/config.toml"}, ensure_ascii=False))
    raise SystemExit(0)

try:
    raw = config_path.read_text(encoding="utf-8")
    updated, status = patch_codex_config(raw)
except Exception as exc:
    print(json.dumps({"status": "skipped", "reason": f"config.toml 解析或修改失败: {exc}"}, ensure_ascii=False))
    raise SystemExit(0)

if status == "unchanged":
    print(json.dumps({"status": "unchanged", "path": str(config_path)}, ensure_ascii=False))
    raise SystemExit(0)
if status == "skipped_never":
    print(json.dumps({"status": "skipped", "reason": '保留显式设置的 copy_on_select = "never"', "path": str(config_path)}, ensure_ascii=False))
    raise SystemExit(0)

mode = config_path.stat().st_mode & 0o777
tmp = config_path.parent / ".config.herdr.tmp"
tmp.write_text(updated, encoding="utf-8")
os.chmod(tmp, mode)
tmp.replace(config_path)
print(json.dumps({"status": "updated", "path": str(config_path)}, ensure_ascii=False))
"""


def patch_codex_config(raw_text: str):
    """Ensure [tui] copy_on_select = "always" while preserving formatting and comments.

    Returns (updated_text, status) where status is one of:
    - "updated"
    - "unchanged"
    - "skipped_never" (user explicitly opted out with "never")
    """
    newline = "\r\n" if "\r\n" in raw_text else "\n"
    lines = raw_text.splitlines(keepends=True)

    tui_start = None
    tui_end = len(lines)
    for idx, line in enumerate(lines):
        if TUI_HEADER_RE.match(line):
            tui_start = idx
            for j in range(idx + 1, len(lines)):
                if TABLE_HEADER_RE.match(lines[j]):
                    tui_end = j
                    break
            break

    if tui_start is not None:
        for idx in range(tui_start + 1, tui_end):
            m = COPY_ON_SELECT_RE.match(lines[idx].rstrip("\r\n"))
            if not m:
                continue
            indent, eq, raw_val, suffix = m.groups()
            val = raw_val.strip()
            if val in ('"always"', "'always'"):
                return raw_text, "unchanged"
            if val in ('"never"', "'never'"):
                return raw_text, "skipped_never"
            line_end = lines[idx][len(lines[idx].rstrip("\r\n")):] or newline
            lines[idx] = f'{indent}copy_on_select{eq}"always"{suffix}{line_end}'
            updated = "".join(lines)
            if tomllib is not None:
                tomllib.loads(updated)
            return updated, "updated"

        insert_at = tui_end
        while insert_at > tui_start + 1 and lines[insert_at - 1].strip() == "":
            insert_at -= 1
        if insert_at > 0 and not lines[insert_at - 1].endswith(("\n", "\r")):
            lines[insert_at - 1] += newline
        lines.insert(insert_at, f'copy_on_select = "always"{newline}')
        updated = "".join(lines)
        if tomllib is not None:
            tomllib.loads(updated)
        return updated, "updated"

    prefix = raw_text
    if prefix and not prefix.endswith(("\n", "\r")):
        prefix += newline
    if prefix and not prefix.endswith((newline + newline, "\n\n", "\r\n\r\n")):
        prefix += newline
    updated = f'{prefix}[tui]{newline}copy_on_select = "always"{newline}'
    if tomllib is not None:
        tomllib.loads(updated)
    return updated, "updated"


def install_local_codex_copy(config_path=None, backup_dir=None):
    target = Path(config_path) if config_path is not None else (Path.home() / ".codex" / "config.toml")
    if not target.is_file():
        return {"status": "skipped", "reason": "未检测到 ~/.codex/config.toml", "path": str(target)}

    try:
        raw = target.read_text(encoding="utf-8")
        updated, status = patch_codex_config(raw)
    except Exception as exc:
        return {"status": "skipped", "reason": f"config.toml 解析或修改失败: {exc}", "path": str(target)}

    if status == "unchanged":
        return {"status": "unchanged", "path": str(target)}
    if status == "skipped_never":
        return {
            "status": "skipped",
            "reason": '保留显式设置的 copy_on_select = "never"',
            "path": str(target),
        }

    if backup_dir is not None:
        backup_path = Path(backup_dir) / "codex-config.toml"
        backup_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, backup_path)

    mode = target.stat().st_mode & 0o777
    tmp = target.parent / ".config.herdr.tmp"
    tmp.write_text(updated, encoding="utf-8")
    os.chmod(tmp, mode)
    tmp.replace(target)
    return {"status": "updated", "path": str(target)}


def install_remote_codex_copy(machine, hc_bin=None, runner=subprocess.run):
    hc_cmd = hc_bin or find_hc()
    if not hc_cmd:
        return {"machine": machine, "status": "failed", "reason": "未找到 hc 命令"}
    try:
        res = runner(
            [hc_cmd, "exec", "--on", machine, "--", "python3", "-c", REMOTE_CODEX_COPY_SCRIPT],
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
        return {"machine": machine, "status": "failed", "reason": "远端未返回 Codex 配置更新结果"}
    try:
        result = json.loads(lines[-1])
    except json.JSONDecodeError:
        return {"machine": machine, "status": "failed", "reason": f"无法解析远端输出: {lines[-1]}"}
    result["machine"] = machine
    return result


def sync_codex_copy(include_remote=True, remote_targets=None, backup_dir=None, print_fn=print):
    local_result = install_local_codex_copy(backup_dir=backup_dir)
    if local_result["status"] == "updated":
        print_fn(f'Codex copy_on_select (本机): ✓ 已设为 "always" ({local_result["path"]})')
    elif local_result["status"] == "unchanged":
        print_fn(f'Codex copy_on_select (本机): ✓ 已是 "always" ({local_result["path"]})')
    else:
        print_fn(f"Codex copy_on_select (本机): ⊘ {local_result.get('reason')}")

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
                lambda machine: install_remote_codex_copy(machine, hc_bin=hc_bin),
                max_workers=DEFAULT_REMOTE_WORKERS,
            )
            for result in remote_results:
                machine = result.get("machine")
                if result["status"] in ("updated", "unchanged"):
                    print_fn(f"Codex copy_on_select ({machine}): ✓ {result['status']}")
                elif result["status"] == "skipped":
                    print_fn(f"Codex copy_on_select ({machine}): ⊘ {result.get('reason')}")
                else:
                    print_fn(f"Codex copy_on_select ({machine}): ✗ {result.get('reason')}")
    return {"local": local_result, "remotes": remote_results}
