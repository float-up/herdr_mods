"""Minimal Freehand recognition using its user-level session-start hook."""
import copy
import json
import os
from pathlib import Path
import shutil
import tempfile


# Hook stdout is captured by Freehand; the report must go to its controlling TTY.
# No status guessing, polling, wrapper process, or changes to the Freehand package.
SESSION_HOOK = {
    'command': 'if [ -n "${HC_TERMINAL_ID:-}" ]; then '
               "printf '\\033]7501;app=freehand:state=idle\\007' "
               '> /dev/tty 2>/dev/null || :; fi',
    'timeout_s': 2,
}
PROGRAM = {'name': 'Freehand', 'run': ['freehand']}
ICON_PATH = 'assets/freehand/freehand.svg'
ICON_STYLE = {'icon': ICON_PATH, 'tint': False, 'tile': '#1c1d21', 'color': '#ffffff'}
ASSET_SOURCE = Path(__file__).resolve().parents[1] / 'assets/freehand'
OWNED_MARKER = '.herdr-code-search-owned'


def install_icon(app_home, backup):
    destination = Path(app_home) / 'assets/freehand'
    if destination.exists() and not (destination / OWNED_MARKER).is_file():
        raise ValueError(f'{destination}: refusing to overwrite unowned assets')
    files = [file for file in ASSET_SOURCE.iterdir() if file.is_file()]
    changed = [file for file in files if not (destination / file.name).is_file()
               or (destination / file.name).read_bytes() != file.read_bytes()]
    if not changed:
        return False
    if destination.exists():
        shutil.copytree(destination, backup / 'freehand-assets')
    destination.mkdir(parents=True, exist_ok=True)
    for source in changed:
        shutil.copy2(source, destination / source.name)
    (destination / OWNED_MARKER).write_text('herdr-code-search\n')
    return True


def read_object(path):
    data = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(data, dict):
        raise ValueError(f'{path}: expected a JSON object')
    return data


def write_config(path, data, original, backup):
    if data == original:
        return False
    if path.exists():
        backup.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, backup)
        backup.chmod(0o600)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(data, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return True


def install_freehand(app_home, backup_dir, user_home=None):
    user_home = Path(user_home) if user_home is not None else Path.home()
    programs_path = Path(app_home) / 'programs.json'
    config_path = user_home / '.freehand/config.json'
    # Validate both before writing either; preserve unrelated and custom entries.
    original_programs = read_object(programs_path)
    original_config = read_object(config_path)
    programs = copy.deepcopy(original_programs)
    config = copy.deepcopy(original_config)
    table = programs.setdefault('programs', {})
    hooks = config.setdefault('hooks', {})
    if not isinstance(table, dict) or not isinstance(hooks, dict):
        raise ValueError('programs and hooks must be JSON objects')
    entry = table.setdefault('freehand', {})
    if not isinstance(entry, dict):
        raise ValueError('programs.freehand must be a JSON object')
    for key, value in PROGRAM.items():
        entry.setdefault(key, value)
    # A personal icon keeps its own tint/tile settings.
    if 'icon' not in entry or entry['icon'] == ICON_PATH:
        for key, value in ICON_STYLE.items():
            entry.setdefault(key, value)
    entries = hooks.get('on_session_start', [])
    if isinstance(entries, (str, dict)):
        entries = [entries]
    if not isinstance(entries, list):
        raise ValueError('hooks.on_session_start must be a string, object or list')
    if not any(item == SESSION_HOOK['command'] or
               isinstance(item, dict) and item.get('command') == SESSION_HOOK['command']
               for item in entries):
        hooks['on_session_start'] = entries + [SESSION_HOOK]
    backup = Path(backup_dir)
    # Publish the image before programs.json points at it; refuse third-party files.
    changed = install_icon(app_home, backup) if entry.get('icon') == ICON_PATH else False
    changed |= write_config(config_path, config, original_config, backup / 'freehand-config.json')
    changed |= write_config(programs_path, programs, original_programs, backup / 'programs.json')
    return changed
