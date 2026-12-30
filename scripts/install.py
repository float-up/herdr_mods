"""Install only our mod and unused shortcuts; back up any existing keys."""
import argparse
import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from agents_patch import patch_agents
from chrome_patch import patch_chrome
from cli_installer import sync_all_remote_tools
from freehand_installer import install_freehand
from keys_installer import install_keys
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
from themes_installer import PREVIEW_SVG, apply_cupertino_layout, install_themes
from update_meta import write_install_meta

parser = argparse.ArgumentParser(description="Install Herdr Mods and the hopen CLI.")
parser.add_argument(
    "--sync-cli",
    nargs="*",
    metavar="MACHINE",
    help="Only install/sync the `hopen` CLI locally and to connected (or specified) SSH remote machines.",
)
parser.add_argument(
    "--skip-remote-cli",
    action="store_true",
    help="Skip syncing `hopen` to connected SSH remote machines.",
)
parser.add_argument('--only', choices=['sticky-notes', 'scratch-close', 'file-search', 'code-search', 'code-search-files', 'mods-updater', 'cloud-sync', 'session-agents', 'theme', 'freehand'], help='Install the selected module (or theme/agent integration) without touching unrelated modules or keys.')
cli_args = parser.parse_args()

repo_root = Path(__file__).resolve().parents[1]
BACKUP_IGNORE = shutil.ignore_patterns('gpui-kit.d.ts', 'herdr.d.ts', 'jsconfig.json', '__pycache__', '*.pyc')


def copy_if_changed(src, dst):
    """Copy a file only when destination is missing or differs, avoiding needless mod hot-reloads."""
    src_path = Path(src)
    dst_path = Path(dst)
    if dst_path.exists():
        try:
            if dst_path.read_bytes() == src_path.read_bytes():
                return False
        except OSError:
            pass
    shutil.copy2(src_path, dst_path)
    return True


def backup_mod_dir(src, dst):
    """Copy an installed mod into backup/staging without duplicating huge generated .d.ts files."""
    shutil.copytree(src, dst, ignore=BACKUP_IGNORE)
hopen_source = repo_root / "bin" / "hopen"
hget_source = repo_root / "bin" / "hget"
agy_title_sync_source = repo_root / "bin" / "herdr-agy-title-sync"

if cli_args.sync_cli is not None:
    sync_all_remote_tools(
        [hopen_source, hget_source, agy_title_sync_source],
        include_remote=not cli_args.skip_remote_cli,
        remote_targets=cli_args.sync_cli or None,
    )
    raise SystemExit(0)

source = repo_root / "mods" / "code-search"
editor_source = repo_root / "mods" / "code-search-files"
router_source = editor_source / "editor-router.js"
home = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))
if cli_args.only == 'freehand':
    backup = home / 'code-search-backups' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    changed = install_freehand(home, backup)
    print('Freehand recognition: ' + ('installed; backup: ' + str(backup) if changed else 'already installed'))
    raise SystemExit(0)

if cli_args.only == 'theme':
    backup = home / 'code-search-backups' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    backup.mkdir(parents=True, exist_ok=True)
    installed_themes = install_themes(repo_root, home, backup_dir=backup)
    status = json.loads(subprocess.check_output(['herdr-app', 'status'], text=True))
    layout_name = status['layout']
    layout_path = home / 'layouts' / (layout_name + '.json')
    tree = json.loads(layout_path.read_text())
    shutil.copy2(layout_path, backup / (layout_name + '.json'))
    if apply_cupertino_layout(tree, home=home, force_theme=True):
        if layout_name.endswith('-code-search') or '-code-search-' in layout_name:
            preview = home / 'layouts' / (layout_name + '.svg')
            preview.write_text(PREVIEW_SVG)
            tree['preview'] = 'layouts/' + layout_name + '.svg'
        subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)
    print('Installed themes: ' + ', '.join(p.name for p in installed_themes) + '; applied to layout ' + layout_name + '. Backup: ' + str(backup))
    raise SystemExit(0)

if cli_args.only in ('file-search', 'code-search', 'code-search-files'):
    # Stage and check both ends of the successful-open history contract before writing.
    names = ('code-search-files',) if cli_args.only == 'code-search-files' else (
        ('file-search', 'code-search-files') + (('code-search',) if cli_args.only == 'code-search' else ()))
    destinations = {name: home / 'mods' / name for name in names}
    for name, destination in destinations.items():
        if not (destination / '.herdr-code-search-owned').exists():
            raise SystemExit(f'{name} must already be installed and owned; run the full installer first')
    backup = home / 'code-search-backups' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    obsolete_editor_files = ('upstream.js', 'find-view.js', 'syntax-task.js', 'syntax-vendor.js', 'syntax-LICENSE.txt')
    with tempfile.TemporaryDirectory(prefix='herdr-recent-files-') as tmp:
        for name, destination in destinations.items():
            bundle = Path(tmp) / name
            backup_mod_dir(destination, bundle)
            if name == 'code-search-files':
                for stale in obsolete_editor_files:
                    if (bundle / stale).exists():
                        (bundle / stale).unlink()
            for file in (repo_root / 'mods' / name).iterdir():
                if file.is_file() and file.suffix in ('.js', '.json', '.txt', '.py', '.svg'):
                    shutil.copy2(file, bundle / file.name)
            for file in ('history.js', 'recent-files.js'):
                shutil.copy2(source / file, bundle / file)
            shutil.copy2(router_source, bundle / 'editor-router.js')
            if name == 'file-search':
                for file in ('model.js', 'task.js', 'worker.py', 'rpc.py'):
                    shutil.copy2(source / file, bundle / file)
                shutil.copy2(source / 'main.js', bundle / 'search-base.js')
            subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
        for name, destination in destinations.items():
            backup_mod_dir(destination, backup / name)
            if name == 'code-search-files':
                for stale in obsolete_editor_files:
                    if (destination / stale).exists():
                        (destination / stale).unlink()
            for file in sorted((Path(tmp) / name).iterdir(), key=lambda file: file.name in ('main.js', 'search-base.js', 'link.js')):
                if file.is_file():
                    shutil.copy2(file, destination / file.name)
    syntax_marker = home / 'bin' / '.herdr-syntax-owned'
    syntax_bin = home / 'bin' / 'herdr-syntax'
    if syntax_marker.exists():
        if syntax_bin.exists():
            (backup / 'bin').mkdir(parents=True, exist_ok=True)
            shutil.copy2(syntax_bin, backup / 'bin' / 'herdr-syntax')
            syntax_bin.unlink()
        syntax_marker.unlink()
    print('Installed ' + ', '.join(names) + '; keys and layouts unchanged. Backup: ' + str(backup))
    raise SystemExit(0)

if cli_args.only == 'session-agents':
    backup = home / 'code-search-backups' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    updated = []
    agents_mod = home / 'mods/session-agents'
    if agents_mod.exists():
        if not (agents_mod / '.herdr-code-search-owned').exists():
            raise SystemExit('session-agents name already taken; refusing to overwrite')
        backup_mod_dir(agents_mod, backup / 'session-agents')
        patched_agents = patch_agents((agents_mod / 'upstream.js').read_text())
        for name in ('names.js', 'codex-main-title.js', 'lfu.js', 'sort-menu.js', 'codex.svg'):
            shutil.copy2(source.parent / 'session-agents' / name, agents_mod / name)
        if (agents_mod / 'lru.js').exists():
            (agents_mod / 'lru.js').unlink()
        for name in ('machine-aliases.js', 'group-order.js', 'theme-palette.js'):
            shutil.copy2(source.parent / 'compact-spaces' / name, agents_mod / name)
        (agents_mod / 'main.js').write_text(patched_agents)
        subprocess.run(['herdr-app', 'check', str(agents_mod)], check=True)
        updated.append('session-agents')
    sheet_side_mod = home / 'mods/sheet-side-aliases'
    if sheet_side_mod.exists():
        if not (sheet_side_mod / '.herdr-code-search-owned').exists():
            raise SystemExit('sheet-side-aliases name already taken; refusing to overwrite')
        backup_mod_dir(sheet_side_mod, backup / 'sheet-side-aliases')
        for name in ('machine-aliases.js', 'machine-alias-dialog.js', 'machine-reconnect.js', 'group-order.js', 'reconnect.svg'):
            shutil.copy2(source.parent / 'compact-spaces' / name, sheet_side_mod / name)
        for name in ('codex-main-title.js', 'lfu.js', 'sort-menu.js'):
            shutil.copy2(source.parent / 'session-agents' / name, sheet_side_mod / name)
        if (sheet_side_mod / 'lru.js').exists():
            (sheet_side_mod / 'lru.js').unlink()
        (sheet_side_mod / 'main.js').write_text(patch_sheet_side_main((sheet_side_mod / 'upstream-main.js').read_text()))
        (sheet_side_mod / 'spaces.js').write_text(patch_sheet_side_spaces((sheet_side_mod / 'upstream-spaces.js').read_text()))
        (sheet_side_mod / 'menus.js').write_text(patch_sheet_side_menus((sheet_side_mod / 'upstream-menus.js').read_text()))
        (sheet_side_mod / 'agents.js').write_text(patch_sheet_side_agents((sheet_side_mod / 'upstream-agents.js').read_text()))
        subprocess.run(['herdr-app', 'check', str(sheet_side_mod)], check=True)
        updated.append('sheet-side-aliases')
    if not updated:
        raise SystemExit('session-agents/sheet-side-aliases must already be installed; run the full installer first')
    print('Installed ' + ', '.join(updated) + '; keys and layouts unchanged. Backup: ' + str(backup))
    raise SystemExit(0)

if cli_args.only:
    notes_source = repo_root / 'mods' / cli_args.only
    notes_destination = home / 'mods' / cli_args.only
    if notes_destination.exists() and not (notes_destination / '.herdr-code-search-owned').exists():
        raise SystemExit(f'{cli_args.only} name already taken; refusing to overwrite')
    subprocess.run(['herdr-app', 'check', str(notes_source)], check=True)
    backup = home / 'code-search-backups' / datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    if notes_destination.exists():
        backup_mod_dir(notes_destination, backup / cli_args.only)
    notes_destination.mkdir(parents=True, exist_ok=True)
    for name in ('model.js',) + (('persistence.js',) if cli_args.only == 'sticky-notes' else ()) + ('mod.json', 'main.js'):
        shutil.copy2(notes_source / name, notes_destination / name)
    (notes_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
    subprocess.run(['herdr-app', 'check', str(notes_destination)], check=True)
    if cli_args.only == 'cloud-sync':
        status_mod = home / 'mods/remote-status'
        if status_mod.exists():
            if not (status_mod / '.herdr-code-search-owned').exists():
                raise SystemExit('remote-status name already taken; refusing to overwrite')
            backup_mod_dir(status_mod, backup / 'remote-status')
            shipped_status = home / 'mods/workspace-status/main.js'
            if shipped_status.is_file():
                refreshed_status = shipped_status.read_text().replace('mods/workspace-status/', 'mods/remote-status/')
                patch_status(refreshed_status)
                (status_mod / 'upstream.js').write_text(refreshed_status)
            patched_status = patch_status((status_mod / 'upstream.js').read_text())
            for name in ('metrics.js', 'monitor.js', 'shortcuts-data.js', 'shortcuts.js', 'keyboard.svg', 'update.svg', 'cloud-sync.svg'):
                shutil.copy2(repo_root / 'mods/remote-status' / name, status_mod / name)
            for name in ('machine-aliases.js', 'machine-reconnect.js', 'reconnect.svg'):
                shutil.copy2(repo_root / 'mods/compact-spaces' / name, status_mod / name)
            (status_mod / 'main.js').write_text(patched_status)
            subprocess.run(['herdr-app', 'check', str(status_mod)], check=True)
    if cli_args.only == 'mods-updater':
        write_install_meta(repo_root, home)
    print(f'Installed {cli_args.only} only; other modules, keys and layouts unchanged.')
    raise SystemExit(0)

destination = home / "mods/code-search"
stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
backup = home / "code-search-backups" / stamp
backup.mkdir(parents=True)
install_freehand(home, backup)
# Herdr rebuilds its keymap when keys.json changes, dropping cx.bind_keys.
# Apply keys before the checked module copies; code-search-files initializes after it.
install_keys(home, backup)
if destination.exists():
    if not (destination / ".herdr-code-search-owned").exists():
        raise SystemExit("Mod name is already taken; refusing to overwrite")
    backup_mod_dir(destination, backup / "code-search")
with tempfile.TemporaryDirectory(prefix="herdr-code-search-") as temporary_bundle:
    bundle = Path(temporary_bundle)
    for file in source.iterdir():
        if file.is_file():
            shutil.copy2(file, bundle / file.name)
    shutil.copy2(router_source, bundle / "editor-router.js")
    subprocess.run(["herdr-app", "check", str(bundle)], check=True)
    destination.mkdir(parents=True, exist_ok=True)
    for file in sorted(bundle.iterdir(), key=lambda file: file.name == "main.js"):
        if file.is_file():
            shutil.copy2(file, destination / file.name)
(destination / ".herdr-code-search-owned").write_text("herdr-code-search\n")

# Bundle shared code at install time: mods never read another mod's JS at runtime.
file_destination = home / 'mods/file-search'
if file_destination.exists():
    if not (file_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('file-search name already taken; refusing to overwrite')
    backup_mod_dir(file_destination, backup / 'file-search')
with tempfile.TemporaryDirectory(prefix='herdr-file-search-') as temporary_bundle:
    bundle = Path(temporary_bundle)
    for name in ('main.js', 'mod.json'):
        shutil.copy2(source.parent / 'file-search' / name, bundle / name)
    for name in ('model.js', 'task.js', 'history.js', 'recent-files.js', 'worker.py', 'rpc.py'):
        shutil.copy2(source / name, bundle / name)
    shutil.copy2(router_source, bundle / 'editor-router.js')
    shutil.copy2(source / 'main.js', bundle / 'search-base.js')
    subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
    file_destination.mkdir(parents=True, exist_ok=True)
    for file in sorted(bundle.iterdir(), key=lambda file: file.name in ('main.js', 'search-base.js')):
        if file.is_file():
            shutil.copy2(file, file_destination / file.name)
(file_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(file_destination)], check=True)

panel_source = source.parent / 'files-panel'
panel_destination = home / 'mods/files-panel'
if panel_destination.exists():
    if not (panel_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('files-panel name already taken; refusing to overwrite')
    backup_mod_dir(panel_destination, backup / 'files-panel')
with tempfile.TemporaryDirectory(prefix='herdr-files-panel-') as temporary_bundle:
    bundle = Path(temporary_bundle)
    for name in ('main.js', 'mod.json'):
        shutil.copy2(panel_source / name, bundle / name)
    shutil.copy2(router_source, bundle / 'editor-router.js')
    subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
    panel_destination.mkdir(parents=True, exist_ok=True)
    for file in sorted(bundle.iterdir(), key=lambda file: file.name == 'main.js'):
        if file.is_file():
            shutil.copy2(file, panel_destination / file.name)
(panel_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(panel_destination)], check=True)

git_source = source.parent / 'git-changes'
git_destination = home / 'mods/git-changes'
if git_destination.exists():
    if not (git_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('git-changes name already taken; refusing to overwrite')
    backup_mod_dir(git_destination, backup / 'git-changes')
with tempfile.TemporaryDirectory(prefix='herdr-git-changes-') as temporary_bundle:
    bundle = Path(temporary_bundle)
    for name in ('main.js', 'model.js', 'mod.json'):
        shutil.copy2(git_source / name, bundle / name)
    shutil.copy2(router_source, bundle / 'editor-router.js')
    subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
    git_destination.mkdir(parents=True, exist_ok=True)
    for file in sorted(bundle.iterdir(), key=lambda file: file.name == 'main.js'):
        if file.is_file():
            shutil.copy2(file, git_destination / file.name)
(git_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(git_destination)], check=True)

dl_source = source.parent / 'remote-download'
dl_destination = home / 'mods/remote-download'
subprocess.run(['herdr-app', 'check', str(dl_source)], check=True)
if dl_destination.exists():
    if not (dl_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('remote-download name already taken; refusing to overwrite')
    backup_mod_dir(dl_destination, backup / 'remote-download')
dl_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'downloader.js', 'mod.json'):
    shutil.copy2(dl_source / name, dl_destination / name)
(dl_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(dl_destination)], check=True)

updater_source = source.parent / 'mods-updater'
updater_destination = home / 'mods/mods-updater'
subprocess.run(['herdr-app', 'check', str(updater_source)], check=True)
if updater_destination.exists():
    if not (updater_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('mods-updater name already taken; refusing to overwrite')
    backup_mod_dir(updater_destination, backup / 'mods-updater')

notes_source = source.parent / 'sticky-notes'
notes_destination = home / 'mods/sticky-notes'
subprocess.run(['herdr-app', 'check', str(notes_source)], check=True)
if notes_destination.exists():
    if not (notes_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('sticky-notes name already taken; refusing to overwrite')
    backup_mod_dir(notes_destination, backup / 'sticky-notes')
notes_destination.mkdir(parents=True, exist_ok=True)
for name in ('model.js', 'persistence.js', 'mod.json', 'main.js'):
    shutil.copy2(notes_source / name, notes_destination / name)
(notes_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(notes_destination)], check=True)

cloud_sync_source = source.parent / 'cloud-sync'
cloud_sync_destination = home / 'mods/cloud-sync'
subprocess.run(['herdr-app', 'check', str(cloud_sync_source)], check=True)
if cloud_sync_destination.exists():
    if not (cloud_sync_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('cloud-sync name already taken; refusing to overwrite')
    backup_mod_dir(cloud_sync_destination, backup / 'cloud-sync')
cloud_sync_destination.mkdir(parents=True, exist_ok=True)
for name in ('model.js', 'mod.json', 'main.js'):
    shutil.copy2(cloud_sync_source / name, cloud_sync_destination / name)
(cloud_sync_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(cloud_sync_destination)], check=True)

scratch_source = source.parent / 'scratch-terminal'
scratch_destination = home / 'mods/scratch-terminal'
subprocess.run(['herdr-app', 'check', str(scratch_source)], check=True)
if scratch_destination.exists():
    if not (scratch_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('scratch-terminal name already taken; refusing to overwrite')
    backup_mod_dir(scratch_destination, backup / 'scratch-terminal')
scratch_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(scratch_source / name, scratch_destination / name)
(scratch_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(scratch_destination)], check=True)

scratch_close_source = source.parent / 'scratch-close'
scratch_close_destination = home / 'mods/scratch-close'
subprocess.run(['herdr-app', 'check', str(scratch_close_source)], check=True)
if scratch_close_destination.exists():
    if not (scratch_close_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('scratch-close name already taken; refusing to overwrite')
    backup_mod_dir(scratch_close_destination, backup / 'scratch-close')
scratch_close_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(scratch_close_source / name, scratch_close_destination / name)
(scratch_close_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(scratch_close_destination)], check=True)

# Retire only our obsolete Cmd+F router, keeping a restorable backup.
# Files handles its own native focus path; no global/terminal popup is needed.
legacy_find = home / 'mods/files-find'
if (legacy_find / '.herdr-code-search-owned').is_file():
    shutil.move(str(legacy_find), str(backup / 'files-find'))

toast_source = source.parent / 'system-toast'
toast_destination = home / 'mods/system-toast'
if toast_destination.exists():
    if not (toast_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('system-toast name already taken; refusing to overwrite')
    backup_mod_dir(toast_destination, backup / 'system-toast')
with tempfile.TemporaryDirectory(prefix='herdr-system-toast-') as temporary_toast:
    toast_bundle = Path(temporary_toast)
    for name in ('main.js', 'model.js', 'mod.json'):
        shutil.copy2(toast_source / name, toast_bundle / name)
    shutil.copy2(source.parent / 'done-inbox' / 'model.js', toast_bundle / 'done-inbox-model.js')
    shutil.copy2(source.parent / 'session-agents' / 'names.js', toast_bundle / 'names.js')
    shutil.copy2(source.parent / 'smart-picker' / 'tab-label.js', toast_bundle / 'tab-label.js')
    subprocess.run(['herdr-app', 'check', str(toast_bundle)], check=True)
    toast_destination.mkdir(parents=True, exist_ok=True)
    for file in toast_bundle.iterdir():
        if file.is_file():
            shutil.copy2(file, toast_destination / file.name)
(toast_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(toast_destination)], check=True)

inbox_source = source.parent / 'done-inbox'
inbox_destination = home / 'mods/done-inbox'
if inbox_destination.exists():
    if not (inbox_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('done-inbox name already taken; refusing to overwrite')
    backup_mod_dir(inbox_destination, backup / 'done-inbox')
with tempfile.TemporaryDirectory(prefix='herdr-done-inbox-') as temporary_inbox:
    inbox_bundle = Path(temporary_inbox)
    for name in ('main.js', 'model.js', 'mod.json'):
        shutil.copy2(inbox_source / name, inbox_bundle / name)
    shutil.copy2(source.parent / 'session-agents' / 'names.js', inbox_bundle / 'names.js')
    subprocess.run(['herdr-app', 'check', str(inbox_bundle)], check=True)
    inbox_destination.mkdir(parents=True, exist_ok=True)
    for file in inbox_bundle.iterdir():
        if file.is_file():
            shutil.copy2(file, inbox_destination / file.name)
(inbox_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(inbox_destination)], check=True)

# Official mods/layouts are replaced by Herdr updates. Clone before extending.
agents_mod = home / 'mods/session-agents'
if not agents_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'agents', 'as': 'session-agents'})], check=True)
    shutil.copy2(agents_mod / 'main.js', agents_mod / 'upstream.js')
    (agents_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (agents_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('session-agents name already taken; refusing to overwrite')
else:
    backup_mod_dir(agents_mod, backup / 'session-agents')
patched_agents = patch_agents((agents_mod / 'upstream.js').read_text())
for name in ('names.js', 'codex-main-title.js', 'lfu.js', 'sort-menu.js', 'codex.svg'):
    shutil.copy2(source.parent / 'session-agents' / name, agents_mod / name)
if (agents_mod / 'lru.js').exists():
    (agents_mod / 'lru.js').unlink()
shutil.copy2(source.parent / 'compact-spaces/machine-aliases.js', agents_mod / 'machine-aliases.js')
shutil.copy2(source.parent / 'compact-spaces/group-order.js', agents_mod / 'group-order.js')
shutil.copy2(source.parent / 'compact-spaces/theme-palette.js', agents_mod / 'theme-palette.js')
(agents_mod / 'main.js').write_text(patched_agents)
subprocess.run(['herdr-app', 'check', str(agents_mod)], check=True)

spaces_mod = home / 'mods/compact-spaces'
if not spaces_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'spaces', 'as': 'compact-spaces'})], check=True)
    shutil.copy2(spaces_mod / 'main.js', spaces_mod / 'upstream.js')
    (spaces_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (spaces_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('compact-spaces name already taken; refusing to overwrite')
else:
    backup_mod_dir(spaces_mod, backup / 'compact-spaces')
patched_spaces = patch_spaces((spaces_mod / 'upstream.js').read_text())
for name in ('sizing.js', 'theme-palette.js', 'machine-aliases.js', 'machine-alias-dialog.js', 'machine-reconnect.js', 'group-order.js', 'space-repo.svg', 'space-folder.svg', 'space-home.svg', 'reconnect.svg'):
    shutil.copy2(source.parent / 'compact-spaces' / name, spaces_mod / name)
(spaces_mod / 'main.js').write_text(patched_spaces)
subprocess.run(['herdr-app', 'check', str(spaces_mod)], check=True)

chrome_mod = home / 'mods/sidebar-chrome'
if not chrome_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'workspace-chrome', 'as': 'sidebar-chrome'})], check=True)
    shutil.copy2(chrome_mod / 'main.js', chrome_mod / 'upstream.js')
    (chrome_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (chrome_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('sidebar-chrome name already taken; refusing to overwrite')
else:
    backup_mod_dir(chrome_mod, backup / 'sidebar-chrome')
    shipped_chrome = home / 'mods/workspace-chrome/main.js'
    if shipped_chrome.is_file():
        refreshed_chrome = shipped_chrome.read_text().replace('mods/workspace-chrome/', 'mods/sidebar-chrome/')
        patch_chrome(refreshed_chrome)
        (chrome_mod / 'upstream.js').write_text(refreshed_chrome)
patched_chrome = patch_chrome((chrome_mod / 'upstream.js').read_text())
(chrome_mod / 'main.js').write_text(patched_chrome)
subprocess.run(['herdr-app', 'check', str(chrome_mod)], check=True)

picker_mod = home / 'mods/smart-picker'
if not picker_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'picker', 'as': 'smart-picker'})], check=True)
    shutil.copy2(picker_mod / 'main.js', picker_mod / 'upstream.js')
    (picker_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (picker_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('smart-picker name already taken; refusing to overwrite')
else:
    backup_mod_dir(picker_mod, backup / 'smart-picker')
patched_picker = patch_picker((picker_mod / 'upstream.js').read_text())
shutil.copy2(source.parent / 'session-agents/names.js', picker_mod / 'names.js')
shutil.copy2(source.parent / 'smart-picker/tab-label.js', picker_mod / 'tab-label.js')
shutil.copy2(source.parent / 'compact-spaces/machine-aliases.js', picker_mod / 'machine-aliases.js')
(picker_mod / 'main.js').write_text(patched_picker)
subprocess.run(['herdr-app', 'check', str(picker_mod)], check=True)

tabs_mod = home / 'mods/git-tabs'
if not tabs_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'tabs', 'as': 'git-tabs'})], check=True)
    shutil.copy2(tabs_mod / 'main.js', tabs_mod / 'upstream.js')
    (tabs_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (tabs_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('git-tabs name already taken; refusing to overwrite')
else:
    backup_mod_dir(tabs_mod, backup / 'git-tabs')
patched_tabs = patch_tabs((tabs_mod / 'upstream.js').read_text())
for name in ('changes-tab.js', 'files-tab.js', 'open-file-model.js', 'open-file-listener.js', 'copy-toast-model.js', 'copy-toast-watcher.js'):
    shutil.copy2(source.parent / 'git-tabs' / name, tabs_mod / name)
shutil.copy2(source.parent / 'mods-updater' / 'model.js', tabs_mod / 'mods-updater-model.js')
shutil.copy2(source.parent / 'mods-updater' / 'watcher.js', tabs_mod / 'mods-updater-watcher.js')
shutil.copy2(source.parent / 'compact-spaces' / 'theme-palette.js', tabs_mod / 'theme-palette.js')
shutil.copy2(router_source, tabs_mod / 'editor-router.js')
(tabs_mod / 'main.js').write_text(patched_tabs)
subprocess.run(['herdr-app', 'check', str(tabs_mod)], check=True)

status_mod = home / 'mods/remote-status'
if not status_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'workspace-status', 'as': 'remote-status'})], check=True)
    shutil.copy2(status_mod / 'main.js', status_mod / 'upstream.js')
    (status_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (status_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('remote-status name already taken; refusing to overwrite')
else:
    backup_mod_dir(status_mod, backup / 'remote-status')
    shipped_status = home / 'mods/workspace-status/main.js'
    if shipped_status.is_file():
        refreshed_status = shipped_status.read_text().replace('mods/workspace-status/', 'mods/remote-status/')
        patch_status(refreshed_status)
        (status_mod / 'upstream.js').write_text(refreshed_status)
patched_status = patch_status((status_mod / 'upstream.js').read_text())
for name in ('metrics.js', 'monitor.js', 'shortcuts-data.js', 'shortcuts.js', 'keyboard.svg', 'update.svg', 'cloud-sync.svg'):
    shutil.copy2(source.parent / 'remote-status' / name, status_mod / name)
for name in ('machine-aliases.js', 'machine-reconnect.js', 'reconnect.svg'):
    shutil.copy2(source.parent / 'compact-spaces' / name, status_mod / name)
(status_mod / 'main.js').write_text(patched_status)
subprocess.run(['herdr-app', 'check', str(status_mod)], check=True)

if (home / 'mods/sheet-side').exists():
    sheet_side_mod = home / 'mods/sheet-side-aliases'
    if not sheet_side_mod.exists():
        subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'sheet-side', 'as': 'sheet-side-aliases'})], check=True)
        for filename in ('main.js', 'spaces.js', 'menus.js', 'agents.js'):
            shutil.copy2(sheet_side_mod / filename, sheet_side_mod / ('upstream-' + filename))
        (sheet_side_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
    elif not (sheet_side_mod / '.herdr-code-search-owned').exists():
        raise SystemExit('sheet-side-aliases name already taken; refusing to overwrite')
    else:
        backup_mod_dir(sheet_side_mod, backup / 'sheet-side-aliases')
    for name in ('machine-aliases.js', 'machine-alias-dialog.js', 'machine-reconnect.js', 'group-order.js', 'reconnect.svg'):
        shutil.copy2(source.parent / 'compact-spaces' / name, sheet_side_mod / name)
    for name in ('codex-main-title.js', 'lfu.js', 'sort-menu.js'):
        shutil.copy2(source.parent / 'session-agents' / name, sheet_side_mod / name)
    if (sheet_side_mod / 'lru.js').exists():
        (sheet_side_mod / 'lru.js').unlink()
    (sheet_side_mod / 'main.js').write_text(patch_sheet_side_main((sheet_side_mod / 'upstream-main.js').read_text()))
    (sheet_side_mod / 'spaces.js').write_text(patch_sheet_side_spaces((sheet_side_mod / 'upstream-spaces.js').read_text()))
    (sheet_side_mod / 'menus.js').write_text(patch_sheet_side_menus((sheet_side_mod / 'upstream-menus.js').read_text()))
    (sheet_side_mod / 'agents.js').write_text(patch_sheet_side_agents((sheet_side_mod / 'upstream-agents.js').read_text()))
    subprocess.run(['herdr-app', 'check', str(sheet_side_mod)], check=True)

files_mod = home / 'mods/code-search-files'
files_source = editor_source
if files_mod.exists():
    if not (files_mod / '.herdr-code-search-owned').exists():
        raise SystemExit('code-search-files name already taken; refusing to overwrite')
    backup_mod_dir(files_mod, backup / 'code-search-files')
syntax_marker = home / 'bin' / '.herdr-syntax-owned'
syntax_bin = home / 'bin' / 'herdr-syntax'
if syntax_marker.exists():
    if syntax_bin.exists():
        (backup / 'bin').mkdir(parents=True, exist_ok=True)
        shutil.copy2(syntax_bin, backup / 'bin' / 'herdr-syntax')
        syntax_bin.unlink()
    syntax_marker.unlink()
with tempfile.TemporaryDirectory(prefix='herdr-code-editor-') as temporary_bundle:
    bundle = Path(temporary_bundle)
    for file in files_source.iterdir():
        if file.is_file():
            shutil.copy2(file, bundle / file.name)
    shutil.copy2(source / 'history.js', bundle / 'history.js')
    shutil.copy2(source / 'recent-files.js', bundle / 'recent-files.js')
    subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
    files_mod.mkdir(parents=True, exist_ok=True)
    for stale in ('upstream.js', 'find-view.js', 'syntax-task.js', 'syntax-vendor.js', 'syntax-LICENSE.txt'):
        if (files_mod / stale).exists():
            (files_mod / stale).unlink()
    for file in sorted(bundle.iterdir(), key=lambda file: file.name in ('main.js', 'link.js')):
        if file.is_file():
            shutil.copy2(file, files_mod / file.name)
(files_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
repo_env = source.parent.parent / '.env'
if repo_env.is_file():
    target_env = files_mod / '.env'
    shutil.copy2(repo_env, target_env)
    os.chmod(target_env, 0o600)
subprocess.run(['herdr-app', 'check', str(files_mod)], check=True)

status = json.loads(subprocess.check_output(['herdr-app', 'status'], text=True))
layout_name = status['layout']
layout_path = home / 'layouts' / (layout_name + '.json')
tree = json.loads(layout_path.read_text())

def find(node, name):
    if node.get('id') == name:
        return node
    for child in node.get('children', []):
        result = find(child, name)
        if result is not None:
            return result

# Clone shipped layouts before applying our sidebar/chrome/link_handlers enhancements.
layout_dirty = False
if layout_name in ('main', 'terminals', 'win98'):
    candidate = layout_name + '-code-search'
    number = 2
    while (home / 'layouts' / (candidate + '.json')).exists():
        candidate = layout_name + '-code-search-' + str(number)
        number += 1
    subprocess.run(['herdr-app', 'do', 'layout.clone', json.dumps({'name': layout_name, 'as': candidate})], check=True)
    layout_path = home / 'layouts' / (candidate + '.json')
    tree = json.loads(layout_path.read_text())
    preview = home / 'layouts' / (candidate + '.svg')
    preview.write_text(PREVIEW_SVG)
    tree['preview'] = 'layouts/' + candidate + '.svg'
    layout_dirty = True

# Restore the right-hand Files drawer to the clean shipped `files` mod: our
# standalone `code-search-files` now opens as native Mod Panes / Mod Tabs.
files_node = find(tree, 'files')
if files_node and files_node.get('content', {}).get('mod') == 'code-search-files':
    files_node['content'] = {'mod': 'files', 'props': {'bare': True}}
    layout_dirty = True

# Enable terminal Cmd/Ctrl-click file link handling for local & SSH terminals.
link_handlers = tree.get('link_handlers')
if not isinstance(link_handlers, list):
    link_handlers = []
if 'code-search-files' not in link_handlers:
    link_handlers.append('code-search-files')
    tree['link_handlers'] = link_handlers
    layout_dirty = True

agents_node = find(tree, 'agents')
if agents_node and agents_node.get('content', {}).get('mod') == 'agents':
    agents_node['content']['mod'] = 'session-agents'
    layout_dirty = True

spaces_node = find(tree, 'spaces')
if spaces_node and spaces_node.get('content', {}).get('mod') in ('spaces', 'compact-spaces'):
    if spaces_node['content'].get('mod') == 'spaces':
        spaces_node['content']['mod'] = 'compact-spaces'
        layout_dirty = True
    if isinstance(spaces_node.get('min'), (int, float)) and spaces_node['min'] > 76:
        spaces_node['min'] = 76
        layout_dirty = True

for chrome_id in ('brand', 'sidebar-footer'):
    chrome_node = find(tree, chrome_id)
    if chrome_node and chrome_node.get('content', {}).get('mod') == 'workspace-chrome':
        chrome_node['content']['mod'] = 'sidebar-chrome'
        layout_dirty = True
footer_node = find(tree, 'sidebar-footer')
if footer_node and footer_node.get('content', {}).get('mod') == 'sidebar-chrome':
    size = footer_node.get('size')
    if isinstance(size, dict) and size.get('px') in (60, 69):
        size['px'] = 64
        layout_dirty = True

tabs_node = find(tree, 'tabs')
if tabs_node and tabs_node.get('content', {}).get('mod') == 'tabs':
    tabs_node['content']['mod'] = 'git-tabs'
    layout_dirty = True

status_node = find(tree, 'status')
if status_node and status_node.get('content', {}).get('mod') == 'workspace-status':
    status_node['content']['mod'] = 'remote-status'
    layout_dirty = True

if (home / 'mods/sheet-side-aliases').exists():
    def replace_sheet_side(node):
        changed = False
        if isinstance(node, dict):
            content = node.get('content')
            if isinstance(content, dict) and content.get('mod') == 'sheet-side':
                content['mod'] = 'sheet-side-aliases'
                changed = True
            for child in node.get('children', []):
                if replace_sheet_side(child):
                    changed = True
        return changed
    if replace_sheet_side(tree):
        layout_dirty = True

panel_node = find(tree, 'panel')
if panel_node and isinstance(panel_node.get('max'), (int, float)) and panel_node['max'] < 1200:
    panel_node['max'] = 1200
    layout_dirty = True

if tree.get('toast') in (None, '', 'toast'):
    tree['toast'] = 'system-toast'
    layout_dirty = True

work_body = find(tree, 'work-body')
if work_body is not None:
    floating = work_body.get('floating')
    if not isinstance(floating, list):
        floating = []
    if not any(isinstance(item, dict) and item.get('id') == 'done-inbox' for item in floating):
        floating.append({
            'id': 'done-inbox',
            'content': {'mod': 'done-inbox'},
            'edge': 'right',
            'align': 'end',
        })
        work_body['floating'] = floating
        layout_dirty = True

install_themes(repo_root, home, backup_dir=backup)
if apply_cupertino_layout(tree, home=home, force_theme=False):
    preview = home / 'layouts' / (layout_path.stem + '.svg')
    preview.write_text(PREVIEW_SVG)
    tree['preview'] = 'layouts/' + layout_path.stem + '.svg'
    layout_dirty = True

if layout_dirty:
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

subprocess.run(["herdr-app", "check", str(destination)], check=True)
sync_all_remote_tools(
    [hopen_source, hget_source, agy_title_sync_source],
    include_remote=not cli_args.skip_remote_cli,
    backup_dir=backup,
)
# Install mods-updater last (and only write changed files) so a live one-click update
# dialog does not reload mid-installation before metadata is updated.
updater_destination.mkdir(parents=True, exist_ok=True)
for name in ('model.js', 'mod.json', 'main.js'):
    copy_if_changed(updater_source / name, updater_destination / name)
owned_marker = updater_destination / '.herdr-code-search-owned'
if not owned_marker.exists() or owned_marker.read_text() != 'herdr-code-search\n':
    owned_marker.write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(updater_destination)], check=True)
write_install_meta(repo_root, home)
print("Installed:", destination)
print("Backup:", backup)
