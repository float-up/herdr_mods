"""Install and synchronize the `hopen` CLI locally and to connected Herdr SSH machines."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess

OWNED_MARKER = "# herdr-code-search-owned"
REMOTE_BUNDLE_MARKER = "# herdr-remote-bundle-v1"
DEFAULT_REMOTE_WORKERS = 6

REMOTE_INSTALL_SCRIPT = r"""
import json, os, pathlib, sys

marker = "# herdr-code-search-owned"
cli_name = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else "hopen"
content = sys.stdin.read()
if marker not in content:
    print(json.dumps({"status": "failed", "reason": "invalid source content"}))
    raise SystemExit(1)

home = pathlib.Path.home()
bin_dir = home / ".local" / "bin"
bin_dir.mkdir(parents=True, exist_ok=True)
dest = bin_dir / cli_name

if dest.exists() or dest.is_symlink():
    try:
        existing = dest.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        existing = ""
    if marker not in existing:
        print(json.dumps({
            "status": "skipped",
            "path": str(dest),
            "reason": "已存在同名非本项目文件，跳过覆盖",
        }, ensure_ascii=False))
        raise SystemExit(0)

tmp = bin_dir / f".{cli_name}.tmp.{os.getpid()}"
tmp.write_text(content, encoding="utf-8")
os.chmod(tmp, 0o755)
os.replace(tmp, dest)

path_entries = [os.path.realpath(p) for p in os.environ.get("PATH", "").split(os.pathsep) if p]
bin_real = os.path.realpath(str(bin_dir))
in_path = bin_real in path_entries
if not in_path:
    for rc_name in (".zshrc", ".bashrc", ".profile", ".bash_profile"):
        rc = home / rc_name
        if rc.is_file():
            try:
                text = rc.read_text(encoding="utf-8", errors="ignore")
                if ".local/bin" in text:
                    in_path = True
                    break
            except OSError:
                pass

print(json.dumps({
    "status": "installed",
    "path": str(dest),
    "in_path": in_path,
}, ensure_ascii=False))
"""


def find_hc(env=None):
    env = env if env is not None else os.environ
    found = shutil.which("hc", path=env.get("PATH", ""))
    if found:
        return found
    home = Path(env.get("HOME", str(Path.home())))
    for candidate in (
        home / ".local" / "bin" / "hc",
        home / ".herdr" / "bin" / "hc",
        Path("/opt/homebrew/bin/hc"),
        Path("/usr/local/bin/hc"),
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return None


def is_dir_in_path(bin_dir, env=None):
    env = env if env is not None else os.environ
    target = os.path.realpath(str(bin_dir))
    for entry in env.get("PATH", "").split(os.pathsep):
        if entry and os.path.realpath(os.path.expanduser(entry)) == target:
            return True
    return False


def install_local_cli(source_path, bin_dir=None, backup_dir=None, env=None, cli_name=None):
    source = Path(source_path)
    name = cli_name or source.name
    content = source.read_text(encoding="utf-8")
    if OWNED_MARKER not in content:
        raise ValueError(f"Missing ownership marker in {source}")

    target_dir = Path(bin_dir) if bin_dir is not None else (Path.home() / ".local" / "bin")
    target_dir.mkdir(parents=True, exist_ok=True)
    dest = target_dir / name

    if dest.exists() or dest.is_symlink():
        try:
            existing = dest.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            existing = ""
        if OWNED_MARKER not in existing:
            return {
                "status": "skipped",
                "path": str(dest),
                "reason": "已存在同名非本项目文件，跳过覆盖",
                "in_path": is_dir_in_path(target_dir, env),
            }
        if backup_dir is not None:
            backup_path = Path(backup_dir) / name
            backup_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dest, backup_path)

    tmp = target_dir / f".{name}.tmp.{os.getpid()}"
    tmp.write_text(content, encoding="utf-8")
    os.chmod(tmp, 0o755)
    os.replace(tmp, dest)
    return {
        "status": "installed",
        "path": str(dest),
        "in_path": is_dir_in_path(target_dir, env),
    }


def list_connected_remote_machines(hc_bin=None, runner=subprocess.run):
    hc_cmd = hc_bin or find_hc()
    if not hc_cmd:
        return [], "未找到 hc 命令，跳过远端机器发现"
    try:
        res = runner([hc_cmd, "machine", "ls", "--json"], capture_output=True, text=True, timeout=8)
    except Exception as exc:
        return [], f"调用 hc machine ls 失败: {exc}"
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip()
        return [], f"hc machine ls 返回非零 ({res.returncode}): {detail}"
    try:
        payload = json.loads(res.stdout or "{}")
    except json.JSONDecodeError as exc:
        return [], f"解析 hc machine ls 输出失败: {exc}"
    machines = [
        m["name"]
        for m in payload.get("machines", [])
        if isinstance(m, dict)
        and m.get("name")
        and m.get("state") == "connected"
        and not m.get("temporary")
    ]
    return machines, None


def install_remote_cli(machine, source_text, hc_bin=None, runner=subprocess.run, cli_name="hopen"):
    hc_cmd = hc_bin or find_hc()
    if not hc_cmd:
        return {"machine": machine, "status": "failed", "reason": "未找到 hc 命令"}
    try:
        res = runner(
            [hc_cmd, "exec", "-i", "--on", machine, "--", "python3", "-c", REMOTE_INSTALL_SCRIPT, cli_name],
            input=source_text,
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
        return {"machine": machine, "status": "failed", "reason": "远端未返回安装结果"}
    try:
        data = json.loads(lines[-1])
    except json.JSONDecodeError:
        return {"machine": machine, "status": "failed", "reason": f"无法解析远端输出: {lines[-1]}"}
    data["machine"] = machine
    return data


REMOTE_BUNDLE_SCRIPT = r"""
# herdr-remote-bundle-v1
import json, os, pathlib, re, sys

try:
    import tomllib
except ImportError:
    tomllib = None

marker = "# herdr-code-search-owned"
payload = json.loads(sys.stdin.read() or "{}")
home = pathlib.Path.home()

def check_in_path(bin_dir):
    path_entries = [os.path.realpath(p) for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    bin_real = os.path.realpath(str(bin_dir))
    if bin_real in path_entries:
        return True
    for rc_name in (".zshrc", ".bashrc", ".profile", ".bash_profile"):
        rc = home / rc_name
        if rc.is_file():
            try:
                if ".local/bin" in rc.read_text(encoding="utf-8", errors="ignore"):
                    return True
            except OSError:
                pass
    return False

bin_dir = home / ".local" / "bin"
bin_dir.mkdir(parents=True, exist_ok=True)
in_path = check_in_path(bin_dir)

clis_out = {}
for item in payload.get("clis", []):
    cli_name = item.get("name") or "hopen"
    content = item.get("content") or ""
    if marker not in content:
        clis_out[cli_name] = {"status": "failed", "reason": "invalid source content"}
        continue
    dest = bin_dir / cli_name
    if dest.exists() or dest.is_symlink():
        try:
            existing = dest.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            existing = ""
        if marker not in existing:
            clis_out[cli_name] = {
                "status": "skipped",
                "path": str(dest),
                "reason": "已存在同名非本项目文件，跳过覆盖",
            }
            continue
        if existing == content and os.access(dest, os.X_OK):
            clis_out[cli_name] = {"status": "installed", "path": str(dest), "in_path": in_path}
            continue
    tmp = bin_dir / f".{cli_name}.tmp.{os.getpid()}"
    tmp.write_text(content, encoding="utf-8")
    os.chmod(tmp, 0o755)
    os.replace(tmp, dest)
    clis_out[cli_name] = {"status": "installed", "path": str(dest), "in_path": in_path}

agy_out = None
if payload.get("hook_name") and payload.get("hook_spec") is not None:
    hook_name = payload["hook_name"]
    hook_spec = payload["hook_spec"]
    config_dir = home / ".gemini" / "config"
    if not config_dir.exists() and not (home / ".gemini").exists():
        agy_out = {"status": "skipped", "reason": "远端未检测到 Antigravity 配置目录"}
    else:
        config_dir.mkdir(parents=True, exist_ok=True)
        hooks_path = config_dir / "hooks.json"
        data = {}
        parse_err = None
        if hooks_path.is_file():
            try:
                raw = hooks_path.read_text(encoding="utf-8").strip()
                if raw:
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        data = parsed
            except Exception as exc:
                parse_err = str(exc)
        if parse_err:
            agy_out = {"status": "skipped", "reason": f"hooks.json 解析失败: {parse_err}"}
        elif data.get(hook_name) == hook_spec:
            agy_out = {"status": "unchanged", "path": str(hooks_path)}
        else:
            data[hook_name] = hook_spec
            tmp = config_dir / f".hooks.herdr.tmp.{os.getpid()}"
            tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            tmp.replace(hooks_path)
            agy_out = {"status": "installed", "path": str(hooks_path)}

codex_out = None
if payload.get("patch_codex"):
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

    config_path = home / ".codex" / "config.toml"
    if not config_path.is_file():
        codex_out = {"status": "skipped", "reason": "远端未检测到 ~/.codex/config.toml"}
    else:
        try:
            raw = config_path.read_text(encoding="utf-8")
            updated, status = patch_codex_config(raw)
        except Exception as exc:
            codex_out = {"status": "skipped", "reason": f"config.toml 解析或修改失败: {exc}"}
        else:
            if status == "unchanged":
                codex_out = {"status": "unchanged", "path": str(config_path)}
            elif status == "skipped_never":
                codex_out = {"status": "skipped", "reason": '保留显式设置的 copy_on_select = "never"', "path": str(config_path)}
            else:
                mode = config_path.stat().st_mode & 0o777
                tmp = config_path.parent / f".config.herdr.tmp.{os.getpid()}"
                tmp.write_text(updated, encoding="utf-8")
                os.chmod(tmp, mode)
                tmp.replace(config_path)
                codex_out = {"status": "updated", "path": str(config_path)}

print(json.dumps({"clis": clis_out, "agy_hook": agy_out, "codex_copy": codex_out}, ensure_ascii=False))
"""


def _map_parallel(items, worker, max_workers=DEFAULT_REMOTE_WORKERS):
    items = list(items)
    if len(items) <= 1:
        return [worker(item) for item in items]
    workers = max(1, min(int(max_workers or DEFAULT_REMOTE_WORKERS), len(items)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(worker, items))


def install_remote_bundle(machine, bundle_payload, hc_bin=None, runner=subprocess.run):
    hc_cmd = hc_bin or find_hc()
    if not hc_cmd:
        return {"machine": machine, "status": "failed", "reason": "未找到 hc 命令"}
    try:
        res = runner(
            [hc_cmd, "exec", "-i", "--on", machine, "--", "python3", "-S", "-c", REMOTE_BUNDLE_SCRIPT],
            input=json.dumps(bundle_payload, ensure_ascii=False),
            capture_output=True,
            text=True,
            timeout=20,
        )
    except Exception as exc:
        return {"machine": machine, "status": "failed", "reason": str(exc)}
    if res.returncode != 0:
        detail = (res.stderr or res.stdout or "").strip()
        return {"machine": machine, "status": "failed", "reason": detail or f"exit {res.returncode}"}
    lines = [line.strip() for line in (res.stdout or "").splitlines() if line.strip()]
    if not lines:
        return {"machine": machine, "status": "failed", "reason": "远端未返回安装结果"}
    try:
        data = json.loads(lines[-1])
    except json.JSONDecodeError:
        return {"machine": machine, "status": "failed", "reason": f"无法解析远端输出: {lines[-1]}"}
    data["machine"] = machine
    data["status"] = "ok"
    return data


def sync_cli(source_path, include_remote=True, remote_targets=None, backup_dir=None, print_fn=print, cli_name=None, max_workers=DEFAULT_REMOTE_WORKERS):
    source = Path(source_path)
    name = cli_name or source.name
    source_text = source.read_text(encoding="utf-8")
    local_result = install_local_cli(source, backup_dir=backup_dir, cli_name=name)
    if local_result["status"] == "installed":
        print_fn(f"{name} (本机): ✓ 已安装到 {local_result['path']}")
        if not local_result.get("in_path"):
            print_fn('  提示: ~/.local/bin 尚未在 PATH 中，可添加到 ~/.zshrc 或 ~/.bashrc:')
            print_fn('        export PATH="$HOME/.local/bin:$PATH"')
    else:
        print_fn(f"{name} (本机): ⊘ {local_result.get('reason')} ({local_result['path']})")

    remote_results = []
    if include_remote:
        hc_bin = find_hc()
        if remote_targets:
            machines, warn = list(remote_targets), None
        else:
            machines, warn = list_connected_remote_machines(hc_bin=hc_bin)
        if warn:
            print_fn(f"{name} (远端): ⊘ {warn}")
        elif not machines:
            print_fn(f"{name} (远端): 当前无已连通的 SSH 远端机器（后续新增机器可运行 python3 scripts/install.py --sync-cli）")
        else:
            remote_results = _map_parallel(
                machines,
                lambda machine: install_remote_cli(machine, source_text, hc_bin=hc_bin, cli_name=name),
                max_workers=max_workers,
            )
            for result in remote_results:
                machine = result.get("machine")
                if result["status"] == "installed":
                    note = "" if result.get("in_path", True) else '（提示：请将 ~/.local/bin 加入远端 PATH）'
                    print_fn(f"{name} ({machine}): ✓ 已同步到 {result.get('path')}{note}")
                elif result["status"] == "skipped":
                    print_fn(f"{name} ({machine}): ⊘ {result.get('reason')} ({result.get('path')})")
                else:
                    print_fn(f"{name} ({machine}): ✗ 同步失败: {result.get('reason')}")

    if name == "hopen":
        print_fn("快速用法: hopen <文件[:行[:列]]> | hopen -b <文件> (Blame) | hopen -k <文件> (保持终端焦点) | hopen . | hopen -c")
    elif name == "hget":
        print_fn("快速用法: hget <远端文件或目录> [...] | hget -o <保存名> <文件> | hget --check")
    return {"local": local_result, "remotes": remote_results}


def sync_all_remote_tools(
    cli_sources,
    include_remote=True,
    remote_targets=None,
    backup_dir=None,
    print_fn=print,
    runner=subprocess.run,
    max_workers=DEFAULT_REMOTE_WORKERS,
):
    """Sync all CLIs, agy hooks, and Codex copy_on_select locally and via 1 bundled exec per SSH host in parallel."""
    try:
        from agy_hooks_installer import HOOK_NAME, HOOK_SPEC, install_local_agy_hook
        from codex_copy_installer import install_local_codex_copy
    except ImportError:
        from scripts.agy_hooks_installer import HOOK_NAME, HOOK_SPEC, install_local_agy_hook
        from scripts.codex_copy_installer import install_local_codex_copy

    cli_items = []
    local_clis = {}
    for src in cli_sources:
        source = Path(src)
        name = source.name
        content = source.read_text(encoding="utf-8")
        cli_items.append({"name": name, "content": content})
        local_result = install_local_cli(source, backup_dir=backup_dir, cli_name=name)
        local_clis[name] = local_result
        if local_result["status"] == "installed":
            print_fn(f"{name} (本机): ✓ 已安装到 {local_result['path']}")
            if not local_result.get("in_path"):
                print_fn('  提示: ~/.local/bin 尚未在 PATH 中，可添加到 ~/.zshrc 或 ~/.bashrc:')
                print_fn('        export PATH="$HOME/.local/bin:$PATH"')
        else:
            print_fn(f"{name} (本机): ⊘ {local_result.get('reason')} ({local_result['path']})")

    local_agy = install_local_agy_hook(backup_dir=backup_dir)
    if local_agy["status"] == "installed":
        print_fn(f"agy session-title hook (本机): ✓ 已写入 {local_agy['path']}")
    elif local_agy["status"] == "unchanged":
        print_fn(f"agy session-title hook (本机): ✓ 已是最新 ({local_agy['path']})")
    else:
        print_fn(f"agy session-title hook (本机): ⊘ {local_agy.get('reason')}")

    local_codex = install_local_codex_copy(backup_dir=backup_dir)
    if local_codex["status"] == "updated":
        print_fn(f'Codex copy_on_select (本机): ✓ 已设为 "always" ({local_codex["path"]})')
    elif local_codex["status"] == "unchanged":
        print_fn(f'Codex copy_on_select (本机): ✓ 已是 "always" ({local_codex["path"]})')
    else:
        print_fn(f"Codex copy_on_select (本机): ⊘ {local_codex.get('reason')}")

    remote_results = []
    if include_remote:
        hc_bin = find_hc()
        if remote_targets:
            machines, warn = list(remote_targets), None
        else:
            machines, warn = list_connected_remote_machines(hc_bin=hc_bin, runner=runner)
        if warn:
            print_fn(f"远端 CLI 同步: ⊘ {warn}")
        elif not machines:
            print_fn("远端 CLI 同步: 当前无已连通的 SSH 远端机器（后续新增机器可运行 python3 scripts/install.py --sync-cli）")
        else:
            bundle = {
                "clis": cli_items,
                "hook_name": HOOK_NAME,
                "hook_spec": HOOK_SPEC,
                "patch_codex": True,
            }
            remote_results = _map_parallel(
                machines,
                lambda machine: install_remote_bundle(machine, bundle, hc_bin=hc_bin, runner=runner),
                max_workers=max_workers,
            )
            for res in remote_results:
                machine = res.get("machine")
                if res.get("status") != "ok":
                    print_fn(f"远端同步 ({machine}): ✗ 同步失败: {res.get('reason')}")
                    continue
                clis_map = res.get("clis") or {}
                for item in cli_items:
                    name = item["name"]
                    c_res = clis_map.get(name) or {"status": "failed", "reason": "远端未返回结果"}
                    if c_res["status"] == "installed":
                        note = "" if c_res.get("in_path", True) else '（提示：请将 ~/.local/bin 加入远端 PATH）'
                        print_fn(f"{name} ({machine}): ✓ 已同步到 {c_res.get('path')}{note}")
                    elif c_res["status"] == "skipped":
                        print_fn(f"{name} ({machine}): ⊘ {c_res.get('reason')} ({c_res.get('path')})")
                    else:
                        print_fn(f"{name} ({machine}): ✗ 同步失败: {c_res.get('reason')}")
                agy_res = res.get("agy_hook")
                if isinstance(agy_res, dict) and agy_res.get("status") in ("installed", "unchanged"):
                    print_fn(f"agy session-title hook ({machine}): ✓ {agy_res['status']}")
                codex_res = res.get("codex_copy")
                if isinstance(codex_res, dict):
                    if codex_res.get("status") in ("updated", "unchanged"):
                        print_fn(f"Codex copy_on_select ({machine}): ✓ {codex_res['status']}")
                    elif codex_res.get("status") == "skipped":
                        print_fn(f"Codex copy_on_select ({machine}): ⊘ {codex_res.get('reason')}")
                    else:
                        print_fn(f"Codex copy_on_select ({machine}): ✗ {codex_res.get('reason')}")

    cli_names = {item["name"] for item in cli_items}
    if "hopen" in cli_names:
        print_fn("快速用法: hopen <文件[:行[:列]]> | hopen -b <文件> (Blame) | hopen -k <文件> (保持终端焦点) | hopen . | hopen -c")
    if "hget" in cli_names:
        print_fn("快速用法: hget <远端文件或目录> [...] | hget -o <保存名> <文件> | hget --check")
    return {
        "local": {"clis": local_clis, "agy_hook": local_agy, "codex_copy": local_codex},
        "remotes": remote_results,
    }
