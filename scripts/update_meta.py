"""Record installed git repository metadata for daily Herdr Mods update checks."""
import json
import os
from pathlib import Path
import subprocess
import time


META_REL_PATH = Path("data") / "mods-updater" / "install-meta.json"


def _git_output(repo_root, *args):
    try:
        res = subprocess.run(
            ["git", "-C", str(repo_root), *args],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    if res.returncode != 0:
        return ""
    return res.stdout.strip()


def collect_install_meta(repo_root, now_ms=None):
    repo_root = Path(repo_root).resolve()
    commit = _git_output(repo_root, "rev-parse", "HEAD")
    if not commit:
        return None
    short_commit = _git_output(repo_root, "rev-parse", "--short", "HEAD") or commit[:7]
    subject = _git_output(repo_root, "log", "-1", "--format=%s", "HEAD")
    branch = _git_output(repo_root, "rev-parse", "--abbrev-ref", "HEAD")
    if not branch or branch == "HEAD":
        origin_head = _git_output(repo_root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
        if origin_head and "/" in origin_head:
            remote, branch = origin_head.split("/", 1)
        else:
            remote, branch = "origin", "main"
    else:
        remote = _git_output(repo_root, "config", "--get", f"branch.{branch}.remote") or "origin"

    return {
        "repo_path": str(repo_root),
        "commit": commit,
        "short_commit": short_commit,
        "subject": subject,
        "branch": branch,
        "remote": remote,
        "installed_at": int(time.time() * 1000) if now_ms is None else int(now_ms),
    }


def write_install_meta(repo_root, home, now_ms=None):
    meta = collect_install_meta(repo_root, now_ms=now_ms)
    if meta is None:
        return None
    target = Path(home) / META_REL_PATH
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, target)
    return target
