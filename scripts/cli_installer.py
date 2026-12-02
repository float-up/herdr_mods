"""Install and synchronize the `hopen` CLI locally and to connected Herdr SSH machines."""
import json
import os
from pathlib import Path
import shutil
import subprocess

OWNED_MARKER = "# herdr-code-search-owned"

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


def sync_cli(source_path, include_remote=True, remote_targets=None, backup_dir=None, print_fn=print, cli_name=None):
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
            for machine in machines:
                result = install_remote_cli(machine, source_text, hc_bin=hc_bin, cli_name=name)
                remote_results.append(result)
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
