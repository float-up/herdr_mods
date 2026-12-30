"""Stage read-only temporary mod bundles for benchmarking without touching HERDR_APP_HOME."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import sys

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from agents_patch import patch_agents
from chrome_patch import patch_chrome
from picker_patch import patch_picker
from sheet_side_patch import (
    patch_sheet_side_agents,
    patch_sheet_side_main,
    patch_sheet_side_menus,
    patch_sheet_side_spaces,
)
from spaces_patch import patch_spaces
from status_patch import patch_status
from tabs_patch import patch_tabs


def herdr_app_home() -> Path:
    return Path(os.environ.get("HERDR_APP_HOME", str(Path.home() / ".config/herdr-app")))


def _copy_files(src_dir: Path, dst_dir: Path, names=None):
    dst_dir.mkdir(parents=True, exist_ok=True)
    if names is None:
        for file in src_dir.iterdir():
            if file.is_file() and file.suffix in (".js", ".json", ".py", ".svg", ".txt"):
                shutil.copy2(file, dst_dir / file.name)
    else:
        for name in names:
            src = src_dir / name
            if src.is_file():
                shutil.copy2(src, dst_dir / name)


def _upstream_source(home: Path, mod_name: str, shipped_name: str, file_name: str = "main.js", upstream_name: str = "upstream.js") -> str | None:
    installed_upstream = home / "mods" / mod_name / upstream_name
    if installed_upstream.is_file():
        return installed_upstream.read_text(encoding="utf-8")
    shipped = home / "mods" / shipped_name / file_name
    if shipped.is_file():
        text = shipped.read_text(encoding="utf-8")
        if shipped_name != mod_name:
            text = text.replace(f"mods/{shipped_name}/", f"mods/{mod_name}/")
        return text
    return None


def stage_all_mods(stage_root: Path, home: Path | None = None) -> dict[str, dict]:
    """Assemble every mod bundle under stage_root and return a manifest of mod entrypoints."""
    home = home or herdr_app_home()
    mods_src = REPO_ROOT / "mods"
    router_src = mods_src / "code-search-files" / "editor-router.js"
    manifest: dict[str, dict] = {}

    def record(name: str, entry: Path, kind: str):
        manifest[name] = {"dir": str(entry.parent), "entry": str(entry), "kind": kind}

    # 1. code-search
    d = stage_root / "code-search"
    _copy_files(mods_src / "code-search", d)
    shutil.copy2(router_src, d / "editor-router.js")
    record("code-search", d / "main.js", "source")

    # 2. file-search
    d = stage_root / "file-search"
    _copy_files(mods_src / "file-search", d, ("main.js", "mod.json"))
    _copy_files(mods_src / "code-search", d, ("model.js", "task.js", "history.js", "recent-files.js", "worker.py", "rpc.py"))
    shutil.copy2(router_src, d / "editor-router.js")
    shutil.copy2(mods_src / "code-search" / "main.js", d / "search-base.js")
    record("file-search", d / "main.js", "source")

    # 3. code-search-files
    d = stage_root / "code-search-files"
    _copy_files(mods_src / "code-search-files", d)
    _copy_files(mods_src / "code-search", d, ("history.js", "recent-files.js"))
    record("code-search-files", d / "main.js", "source")

    # 4. files-panel
    d = stage_root / "files-panel"
    _copy_files(mods_src / "files-panel", d, ("main.js", "mod.json"))
    shutil.copy2(router_src, d / "editor-router.js")
    record("files-panel", d / "main.js", "source")

    # 5. git-changes
    d = stage_root / "git-changes"
    _copy_files(mods_src / "git-changes", d, ("main.js", "model.js", "mod.json"))
    shutil.copy2(router_src, d / "editor-router.js")
    record("git-changes", d / "main.js", "source")

    # 6. remote-download
    d = stage_root / "remote-download"
    _copy_files(mods_src / "remote-download", d, ("main.js", "model.js", "downloader.js", "mod.json"))
    record("remote-download", d / "main.js", "source")

    # 7. mods-updater
    d = stage_root / "mods-updater"
    _copy_files(mods_src / "mods-updater", d, ("main.js", "model.js", "watcher.js", "mod.json"))
    record("mods-updater", d / "main.js", "source")

    # 8. sticky-notes
    d = stage_root / "sticky-notes"
    _copy_files(mods_src / "sticky-notes", d, ("main.js", "model.js", "persistence.js", "mod.json"))
    record("sticky-notes", d / "main.js", "source")

    # 9. scratch-terminal
    d = stage_root / "scratch-terminal"
    _copy_files(mods_src / "scratch-terminal", d, ("main.js", "model.js", "mod.json"))
    record("scratch-terminal", d / "main.js", "source")

    # 10. scratch-close
    d = stage_root / "scratch-close"
    _copy_files(mods_src / "scratch-close", d, ("main.js", "model.js", "mod.json"))
    record("scratch-close", d / "main.js", "source")

    # 11. system-toast
    d = stage_root / "system-toast"
    _copy_files(mods_src / "system-toast", d, ("main.js", "model.js", "mod.json"))
    shutil.copy2(mods_src / "done-inbox" / "model.js", d / "done-inbox-model.js")
    shutil.copy2(mods_src / "session-agents" / "names.js", d / "names.js")
    shutil.copy2(mods_src / "smart-picker" / "tab-label.js", d / "tab-label.js")
    record("system-toast", d / "main.js", "source")

    # 12. done-inbox
    d = stage_root / "done-inbox"
    _copy_files(mods_src / "done-inbox", d, ("main.js", "model.js", "mod.json"))
    shutil.copy2(mods_src / "session-agents" / "names.js", d / "names.js")
    record("done-inbox", d / "main.js", "source")

    # 13. Patched upstream mods (built fresh from repo patches + installed upstream snapshots)
    src = _upstream_source(home, "session-agents", "agents")
    if src is not None:
        d = stage_root / "session-agents"
        d.mkdir(parents=True, exist_ok=True)
        for name in ("names.js", "codex-main-title.js", "lfu.js", "sort-menu.js"):
            shutil.copy2(mods_src / "session-agents" / name, d / name)
        shutil.copy2(mods_src / "compact-spaces" / "machine-aliases.js", d / "machine-aliases.js")
        shutil.copy2(mods_src / "compact-spaces" / "machine-reconnect.js", d / "machine-reconnect.js")
        shutil.copy2(mods_src / "compact-spaces" / "reconnect.svg", d / "reconnect.svg")
        shutil.copy2(mods_src / "compact-spaces" / "group-order.js", d / "group-order.js")
        shutil.copy2(mods_src / "compact-spaces" / "theme-palette.js", d / "theme-palette.js")
        (d / "main.js").write_text(patch_agents(src), encoding="utf-8")
        record("session-agents", d / "main.js", "patched")

    src = _upstream_source(home, "compact-spaces", "spaces")
    if src is not None:
        d = stage_root / "compact-spaces"
        _copy_files(
            mods_src / "compact-spaces",
            d,
            ("sizing.js", "theme-palette.js", "machine-aliases.js", "machine-alias-dialog.js", "machine-reconnect.js", "group-order.js", "reconnect.svg"),
        )
        (d / "main.js").write_text(patch_spaces(src), encoding="utf-8")
        record("compact-spaces", d / "main.js", "patched")

    src = _upstream_source(home, "sidebar-chrome", "workspace-chrome")
    if src is not None:
        d = stage_root / "sidebar-chrome"
        d.mkdir(parents=True, exist_ok=True)
        (d / "main.js").write_text(patch_chrome(src), encoding="utf-8")
        record("sidebar-chrome", d / "main.js", "patched")

    src = _upstream_source(home, "smart-picker", "picker")
    if src is not None:
        d = stage_root / "smart-picker"
        d.mkdir(parents=True, exist_ok=True)
        shutil.copy2(mods_src / "session-agents" / "names.js", d / "names.js")
        shutil.copy2(mods_src / "smart-picker" / "tab-label.js", d / "tab-label.js")
        shutil.copy2(mods_src / "compact-spaces" / "machine-aliases.js", d / "machine-aliases.js")
        shutil.copy2(mods_src / "compact-spaces" / "machine-reconnect.js", d / "machine-reconnect.js")
        shutil.copy2(mods_src / "compact-spaces" / "reconnect.svg", d / "reconnect.svg")
        (d / "main.js").write_text(patch_picker(src), encoding="utf-8")
        record("smart-picker", d / "main.js", "patched")

    src = _upstream_source(home, "git-tabs", "tabs")
    if src is not None:
        d = stage_root / "git-tabs"
        _copy_files(
            mods_src / "git-tabs",
            d,
            (
                "changes-tab.js",
                "files-tab.js",
                "open-file-model.js",
                "open-file-listener.js",
                "copy-toast-model.js",
                "copy-toast-watcher.js",
            ),
        )
        shutil.copy2(mods_src / "mods-updater" / "model.js", d / "mods-updater-model.js")
        shutil.copy2(mods_src / "mods-updater" / "watcher.js", d / "mods-updater-watcher.js")
        shutil.copy2(mods_src / "compact-spaces" / "theme-palette.js", d / "theme-palette.js")
        shutil.copy2(router_src, d / "editor-router.js")
        (d / "main.js").write_text(patch_tabs(src), encoding="utf-8")
        record("git-tabs", d / "main.js", "patched")

    src = _upstream_source(home, "remote-status", "workspace-status")
    if src is not None:
        d = stage_root / "remote-status"
        _copy_files(
            mods_src / "remote-status",
            d,
            ("metrics.js", "monitor.js", "shortcuts-data.js", "shortcuts.js", "keyboard.svg", "update.svg", "cloud-sync.svg"),
        )
        shutil.copy2(mods_src / "compact-spaces" / "machine-aliases.js", d / "machine-aliases.js")
        shutil.copy2(mods_src / "compact-spaces" / "machine-reconnect.js", d / "machine-reconnect.js")
        shutil.copy2(mods_src / "compact-spaces" / "reconnect.svg", d / "reconnect.svg")
        (d / "main.js").write_text(patch_status(src), encoding="utf-8")
        record("remote-status", d / "main.js", "patched")

    sheet_main = _upstream_source(home, "sheet-side-aliases", "sheet-side", "main.js", "upstream-main.js")
    sheet_spaces = _upstream_source(home, "sheet-side-aliases", "sheet-side", "spaces.js", "upstream-spaces.js")
    sheet_menus = _upstream_source(home, "sheet-side-aliases", "sheet-side", "menus.js", "upstream-menus.js")
    sheet_agents = _upstream_source(home, "sheet-side-aliases", "sheet-side", "agents.js", "upstream-agents.js")
    if all(x is not None for x in (sheet_main, sheet_spaces, sheet_menus, sheet_agents)):
        d = stage_root / "sheet-side-aliases"
        _copy_files(mods_src / "compact-spaces", d, ("machine-aliases.js", "machine-alias-dialog.js", "machine-reconnect.js", "group-order.js", "reconnect.svg"))
        _copy_files(mods_src / "session-agents", d, ("codex-main-title.js", "lfu.js", "sort-menu.js"))
        sidebar_js = home / "mods" / "sheet-side-aliases" / "sidebar.js"
        if not sidebar_js.is_file():
            sidebar_js = home / "mods" / "sheet-side" / "sidebar.js"
        if sidebar_js.is_file():
            shutil.copy2(sidebar_js, d / "sidebar.js")
        (d / "main.js").write_text(patch_sheet_side_main(sheet_main), encoding="utf-8")
        (d / "spaces.js").write_text(patch_sheet_side_spaces(sheet_spaces), encoding="utf-8")
        (d / "menus.js").write_text(patch_sheet_side_menus(sheet_menus), encoding="utf-8")
        (d / "agents.js").write_text(patch_sheet_side_agents(sheet_agents), encoding="utf-8")
        record("sheet-side-aliases", d / "main.js", "patched")

    # Standalone helper dialog
    d = stage_root / "machine-alias-dialog"
    _copy_files(mods_src / "compact-spaces", d, ("machine-aliases.js", "machine-alias-dialog.js", "machine-reconnect.js"))
    record("machine-alias-dialog", d / "machine-alias-dialog.js", "source")

    return manifest


if __name__ == "__main__":
    import tempfile
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(tempfile.mkdtemp(prefix="herdr-bench-stage-"))
    print(json.dumps(stage_all_mods(out), indent=2))
