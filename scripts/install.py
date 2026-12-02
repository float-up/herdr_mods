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
from cli_installer import sync_cli
from status_patch import patch_status
from tabs_patch import patch_tabs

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
cli_args = parser.parse_args()

repo_root = Path(__file__).resolve().parents[1]
hopen_source = repo_root / "bin" / "hopen"
hget_source = repo_root / "bin" / "hget"

if cli_args.sync_cli is not None:
    sync_cli(
        hopen_source,
        include_remote=not cli_args.skip_remote_cli,
        remote_targets=cli_args.sync_cli or None,
    )
    sync_cli(
        hget_source,
        include_remote=not cli_args.skip_remote_cli,
        remote_targets=cli_args.sync_cli or None,
    )
    raise SystemExit(0)

source = repo_root / "mods" / "code-search"
home = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))
destination = home / "mods/code-search"
subprocess.run(["herdr-app", "check", str(source)], check=True)
stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
backup = home / "code-search-backups" / stamp
backup.mkdir(parents=True)
if destination.exists():
    if not (destination / ".herdr-code-search-owned").exists():
        raise SystemExit("Mod name is already taken; refusing to overwrite")
    shutil.copytree(destination, backup / "code-search")
destination.mkdir(parents=True, exist_ok=True)
for file in source.iterdir():
    if file.is_file():
        shutil.copy2(file, destination / file.name)
(destination / ".herdr-code-search-owned").write_text("herdr-code-search\n")

# Bundle shared code at install time: mods never read another mod's JS at runtime.
file_destination = home / 'mods/file-search'
if file_destination.exists():
    if not (file_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('file-search name already taken; refusing to overwrite')
    shutil.copytree(file_destination, backup / 'file-search')
with tempfile.TemporaryDirectory(prefix='herdr-file-search-') as temporary_bundle:
    bundle = Path(temporary_bundle)
    for name in ('main.js', 'mod.json'):
        shutil.copy2(source.parent / 'file-search' / name, bundle / name)
    for name in ('model.js', 'worker.py', 'rpc.py'):
        shutil.copy2(source / name, bundle / name)
    shutil.copy2(source / 'main.js', bundle / 'search-base.js')
    subprocess.run(['herdr-app', 'check', str(bundle)], check=True)
    file_destination.mkdir(parents=True, exist_ok=True)
    for file in bundle.iterdir():
        if file.is_file():
            shutil.copy2(file, file_destination / file.name)
(file_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(file_destination)], check=True)

panel_source = source.parent / 'files-panel'
panel_destination = home / 'mods/files-panel'
subprocess.run(['herdr-app', 'check', str(panel_source)], check=True)
if panel_destination.exists():
    if not (panel_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('files-panel name already taken; refusing to overwrite')
    shutil.copytree(panel_destination, backup / 'files-panel')
panel_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'mod.json'):
    shutil.copy2(panel_source / name, panel_destination / name)
(panel_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(panel_destination)], check=True)

git_source = source.parent / 'git-changes'
git_destination = home / 'mods/git-changes'
subprocess.run(['herdr-app', 'check', str(git_source)], check=True)
if git_destination.exists():
    if not (git_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('git-changes name already taken; refusing to overwrite')
    shutil.copytree(git_destination, backup / 'git-changes')
git_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(git_source / name, git_destination / name)
(git_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(git_destination)], check=True)

dl_source = source.parent / 'remote-download'
dl_destination = home / 'mods/remote-download'
subprocess.run(['herdr-app', 'check', str(dl_source)], check=True)
if dl_destination.exists():
    if not (dl_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('remote-download name already taken; refusing to overwrite')
    shutil.copytree(dl_destination, backup / 'remote-download')
dl_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'downloader.js', 'mod.json'):
    shutil.copy2(dl_source / name, dl_destination / name)
(dl_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(dl_destination)], check=True)

notes_source = source.parent / 'sticky-notes'
notes_destination = home / 'mods/sticky-notes'
subprocess.run(['herdr-app', 'check', str(notes_source)], check=True)
if notes_destination.exists():
    if not (notes_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('sticky-notes name already taken; refusing to overwrite')
    shutil.copytree(notes_destination, backup / 'sticky-notes')
notes_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(notes_source / name, notes_destination / name)
(notes_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(notes_destination)], check=True)

scratch_source = source.parent / 'scratch-terminal'
scratch_destination = home / 'mods/scratch-terminal'
subprocess.run(['herdr-app', 'check', str(scratch_source)], check=True)
if scratch_destination.exists():
    if not (scratch_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('scratch-terminal name already taken; refusing to overwrite')
    shutil.copytree(scratch_destination, backup / 'scratch-terminal')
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
    shutil.copytree(scratch_close_destination, backup / 'scratch-close')
scratch_close_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(scratch_close_source / name, scratch_close_destination / name)
(scratch_close_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(scratch_close_destination)], check=True)

toast_source = source.parent / 'system-toast'
toast_destination = home / 'mods/system-toast'
subprocess.run(['herdr-app', 'check', str(toast_source)], check=True)
if toast_destination.exists():
    if not (toast_destination / '.herdr-code-search-owned').exists():
        raise SystemExit('system-toast name already taken; refusing to overwrite')
    shutil.copytree(toast_destination, backup / 'system-toast')
toast_destination.mkdir(parents=True, exist_ok=True)
for name in ('main.js', 'model.js', 'mod.json'):
    shutil.copy2(toast_source / name, toast_destination / name)
(toast_destination / '.herdr-code-search-owned').write_text('herdr-code-search\n')
subprocess.run(['herdr-app', 'check', str(toast_destination)], check=True)

# Official mods/layouts are replaced by Herdr updates. Clone before extending.
agents_mod = home / 'mods/session-agents'
if not agents_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'agents', 'as': 'session-agents'})], check=True)
    shutil.copy2(agents_mod / 'main.js', agents_mod / 'upstream.js')
    (agents_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (agents_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('session-agents name already taken; refusing to overwrite')
else:
    shutil.copytree(agents_mod, backup / 'session-agents')
patched_agents = patch_agents((agents_mod / 'upstream.js').read_text())
shutil.copy2(source.parent / 'session-agents/names.js', agents_mod / 'names.js')
(agents_mod / 'main.js').write_text(patched_agents)
subprocess.run(['herdr-app', 'check', str(agents_mod)], check=True)

tabs_mod = home / 'mods/git-tabs'
if not tabs_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'tabs', 'as': 'git-tabs'})], check=True)
    shutil.copy2(tabs_mod / 'main.js', tabs_mod / 'upstream.js')
    (tabs_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (tabs_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('git-tabs name already taken; refusing to overwrite')
else:
    shutil.copytree(tabs_mod, backup / 'git-tabs')
patched_tabs = patch_tabs((tabs_mod / 'upstream.js').read_text())
for name in ('changes-tab.js', 'open-file-model.js', 'open-file-listener.js'):
    shutil.copy2(source.parent / 'git-tabs' / name, tabs_mod / name)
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
    shutil.copytree(status_mod, backup / 'remote-status')
patched_status = patch_status((status_mod / 'upstream.js').read_text())
for name in ('metrics.js', 'monitor.js'):
    shutil.copy2(source.parent / 'remote-status' / name, status_mod / name)
(status_mod / 'main.js').write_text(patched_status)
subprocess.run(['herdr-app', 'check', str(status_mod)], check=True)

files_mod = home / 'mods/code-search-files'
files_source = source.parent / 'code-search-files'
if not files_mod.exists():
    subprocess.run(['herdr-app', 'do', 'mod.clone', json.dumps({'name': 'files', 'as': 'code-search-files'})], check=True)
    shutil.copy2(files_mod / 'main.js', files_mod / 'upstream.js')
    (files_mod / '.herdr-code-search-owned').write_text('herdr-code-search\n')
elif not (files_mod / '.herdr-code-search-owned').exists():
    raise SystemExit('code-search-files name already taken; refusing to overwrite')
else:
    shutil.copytree(files_mod, backup / 'code-search-files')
for file in files_source.iterdir():
    if file.is_file():
        shutil.copy2(file, files_mod / file.name)
repo_env = source.parent.parent / '.env'
if repo_env.is_file():
    target_env = files_mod / '.env'
    shutil.copy2(repo_env, target_env)
    os.chmod(target_env, 0o600)
# Pin an opened search file to its origin while this tab is shown. Native
# editor focus otherwise makes upstream location() briefly lose the terminal.
upstream = files_mod / 'upstream.js'
upstream_text = upstream.read_text()
anchor = 'function location() {\n'
addition = '''function location() {
  const search = shared("code-search.files-context"), active = focused();
  if (search && active?.space === search.space && active?.tab === search.tab) return search;
'''
if 'code-search.files-context' not in upstream_text:
    if anchor not in upstream_text:
        raise SystemExit('Installed Files version has an incompatible location helper')
    upstream_text = upstream_text.replace('import { spaces,', 'import { shared, spaces,', 1)
    upstream_text = upstream_text.replace(anchor, addition, 1)
if 'code-search.files-context", null' not in upstream_text:
    upstream_text = upstream_text.replace('import { shared, spaces,', 'import { shared, setShared, spaces,', 1)
    upstream_text = upstream_text.replace('this.show(null); cx.notify();', 'setShared("code-search.files-context", null); this.show(null); cx.notify();')
upstream.write_text(upstream_text)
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

files_node = find(tree, 'files')
if not files_node or not find(tree, 'panel-body') or not find(tree, 'panel'):
    raise SystemExit('Current layout has no standard Files panel; cannot integrate automatically')
if files_node.get('content', {}).get('mod') != 'code-search-files':
    if files_node.get('content', {}).get('mod') != 'files':
        raise SystemExit('Current Files panel is customized; refusing to replace it')
    candidate = layout_name + '-code-search'
    number = 2
    while (home / 'layouts' / (candidate + '.json')).exists():
        candidate = layout_name + '-code-search-' + str(number)
        number += 1
    subprocess.run(['herdr-app', 'do', 'layout.clone', json.dumps({'name': layout_name, 'as': candidate})], check=True)
    layout_path = home / 'layouts' / (candidate + '.json')
    tree = json.loads(layout_path.read_text())
    find(tree, 'files')['content']['mod'] = 'code-search-files'
    preview = home / 'layouts' / (candidate + '.svg')
    preview.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" rx="12" fill="#16191f"/><rect x="12" y="12" width="125" height="376" rx="8" fill="#252a34"/><rect x="149" y="12" width="285" height="376" rx="8" fill="#20242c"/><rect x="446" y="12" width="182" height="376" rx="8" fill="#252a34"/><text x="165" y="48" fill="#b9c9ee" font-family="sans-serif" font-size="18">Code Search + Files</text></svg>')
    tree['preview'] = 'layouts/' + candidate + '.svg'
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

agents_node = find(tree, 'agents')
if agents_node and agents_node.get('content', {}).get('mod') == 'agents':
    agents_node['content']['mod'] = 'session-agents'
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

tabs_node = find(tree, 'tabs')
if tabs_node and tabs_node.get('content', {}).get('mod') == 'tabs':
    tabs_node['content']['mod'] = 'git-tabs'
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

status_node = find(tree, 'status')
if status_node and status_node.get('content', {}).get('mod') == 'workspace-status':
    status_node['content']['mod'] = 'remote-status'
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

panel_node = find(tree, 'panel')
if panel_node and isinstance(panel_node.get('max'), (int, float)) and panel_node['max'] < 1200:
    panel_node['max'] = 1200
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

if tree.get('toast') in (None, '', 'toast'):
    tree['toast'] = 'system-toast'
    subprocess.run(['herdr-app', 'do', 'layout.set', json.dumps({'layout': tree})], check=True)

keys_file = home / "keys.json"
keys = json.loads(keys_file.read_text()) if keys_file.exists() else {}
bindings = keys.setdefault("global", {})
action = "mod.open:code-search"
for key in ("cmd-shift-f", "ctrl-shift-f"):
    # No replacement of an existing binding in any applicable section.
    conflicts = [section for section, values in keys.items()
                 if key in values and values[key] != action]
    if conflicts:
        print("Shortcut skipped:", key, "already bound in", conflicts)
    else:
        bindings[key] = action
# Cmd-P is explicitly requested for Quick Open; migrate the shipped picker only.
# Preserve unrelated custom bindings, including more-specific sections.
file_action = 'mod.open:file-search'
conflicts = [section for section, values in keys.items() if 'cmd-p' in values
             and values['cmd-p'] != file_action
             and not (section == 'global' and values['cmd-p'] == 'mod.open:picker')]
if conflicts:
    print('Shortcut skipped: cmd-p already customized in', conflicts)
else:
    bindings['cmd-p'] = file_action
picker_action = 'mod.open:picker'
conflicts = [section for section, values in keys.items()
             if 'cmd-alt-p' in values and values['cmd-alt-p'] != picker_action]
if conflicts:
    print('Shortcut skipped: cmd-alt-p already customized in', conflicts)
else:
    bindings['cmd-alt-p'] = picker_action
panel_action = 'mod.open:files-panel'
conflicts = [section for section, values in keys.items()
             if 'cmd-shift-e' in values and values['cmd-shift-e'] != panel_action]
if conflicts:
    print('Shortcut skipped: cmd-shift-e already customized in', conflicts)
else:
    bindings['cmd-shift-e'] = panel_action
git_action = 'mod.open:git-changes'
for key in ('cmd-shift-g', 'ctrl-shift-g'):
    conflicts = [section for section, values in keys.items()
                 if key in values and values[key] != git_action]
    if conflicts:
        print('Shortcut skipped:', key, 'already customized in', conflicts)
    else:
        bindings[key] = git_action
notes_action = 'mod.open:sticky-notes'
if bindings.get('cmd-shift-m') == notes_action:
    del bindings['cmd-shift-m']
conflicts = [section for section, values in keys.items()
             if 'cmd-shift-n' in values and values['cmd-shift-n'] != notes_action]
if conflicts:
    print('Shortcut skipped: cmd-shift-n already customized in', conflicts)
else:
    bindings['cmd-shift-n'] = notes_action
# Inside the notepad, ⌘N / ⌘W / Esc act on notes instead of spaces/tabs/closing immediately.
notes_keys = keys.setdefault('mod:sticky-notes', {})
for key, value in (('cmd-n', 'sticky-notes.new'), ('cmd-w', 'sticky-notes.close-note'), ('escape', 'sticky-notes.escape')):
    if notes_keys.get(key, value) != value:
        print('Shortcut skipped:', key, 'already customized in mod:sticky-notes')
    else:
        notes_keys[key] = value
# Floating scratch terminal: ⌘⇧\ to open/focus, ⌘W inside terminal/titlebar to destroy.
scratch_action = 'mod.open:scratch-terminal'
conflicts = [section for section, values in keys.items()
             if 'cmd-shift-\\' in values and values['cmd-shift-\\'] != scratch_action]
if conflicts:
    print('Shortcut skipped: cmd-shift-\\ already customized in', conflicts)
else:
    bindings['cmd-shift-\\'] = scratch_action
terminal_keys = keys.setdefault('terminal', {})
scratch_close_action = 'mod.open:scratch-close'
if terminal_keys.get('cmd-w', scratch_close_action) != scratch_close_action:
    print('Shortcut skipped: cmd-w already customized in terminal')
else:
    terminal_keys['cmd-w'] = scratch_close_action
scratch_mod_keys = keys.setdefault('mod:scratch-terminal', {})
if scratch_mod_keys.get('cmd-w', 'scratch-terminal.close') != 'scratch-terminal.close':
    print('Shortcut skipped: cmd-w already customized in mod:scratch-terminal')
else:
    scratch_mod_keys['cmd-w'] = 'scratch-terminal.close'
if keys_file.exists():
    shutil.copy2(keys_file, backup / "keys.json")
temporary = home / "keys.code-search.tmp"
temporary.write_text(json.dumps(keys, indent=2, ensure_ascii=False) + "\n")
temporary.replace(keys_file)
subprocess.run(["herdr-app", "check", str(destination)], check=True)
sync_cli(hopen_source, include_remote=not cli_args.skip_remote_cli, backup_dir=backup)
sync_cli(hget_source, include_remote=not cli_args.skip_remote_cli, backup_dir=backup)
print("Installed:", destination)
print("Backup:", backup)
