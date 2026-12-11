"""Merge owned shortcuts before loading mods that register native input bindings."""
import json
import shutil


def install_keys(home, backup):
    """Back up and atomically merge keys; return whether the file changed."""
    keys_file = home / "keys.json"
    original = keys_file.read_text() if keys_file.exists() else None
    keys = json.loads(original) if original is not None else {}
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
    picker_action = 'mod.open:smart-picker'
    conflicts = [section for section, values in keys.items()
                 if 'cmd-alt-p' in values
                 and values['cmd-alt-p'] != picker_action
                 and not (section == 'global' and values['cmd-alt-p'] == 'mod.open:picker')]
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
    # Retire our old focus-guessing popup. GPUI now dispatches Files shortcuts
    # on the actual Files/Input focus path, and terminals keep their own search.
    # Only migrate bindings that this installer previously owned.
    if terminal_keys.get('cmd-f') == 'mod.open:files-find':
        terminal_keys['cmd-f'] = 'terminal.search'
    if bindings.get('cmd-f') == 'mod.open:files-find':
        del bindings['cmd-f']
    scratch_mod_keys = keys.setdefault('mod:scratch-terminal', {})
    if scratch_mod_keys.get('cmd-w', 'scratch-terminal.close') != 'scratch-terminal.close':
        print('Shortcut skipped: cmd-w already customized in mod:scratch-terminal')
    else:
        scratch_mod_keys['cmd-w'] = 'scratch-terminal.close'
    # Inside the standalone editor mod, route ⌘F / ⌘G / F3 / Esc / ⌘S / ⌘W / ⌘L / ⌘E directly to code-search-files.
    files_mod_keys = keys.setdefault('mod:code-search-files', {})
    for key, value in (
        ('cmd-f', 'code-search-files.find'),
        ('ctrl-f', 'code-search-files.find'),
        ('cmd-g', 'code-search-files.find-next'),
        ('f3', 'code-search-files.find-next'),
        ('shift-f3', 'code-search-files.find-prev'),
        ('escape', 'code-search-files.escape'),
        ('cmd-s', 'code-search-files.save'),
        ('ctrl-s', 'code-search-files.save'),
        ('cmd-w', 'code-search-files.close-panel'),
        ('cmd-l', 'code-search-files.copy-path'),
        ('cmd-e', 'code-search-files.toggle-explorer'),
    ):
        if files_mod_keys.get(key, value) != value:
            print('Shortcut skipped:', key, 'already customized in mod:code-search-files')
        else:
            files_mod_keys[key] = value
    # A keys.json reload clears all cx.bind_keys registrations in Herdr 0.1.18.
    # Preserve the file (including formatting/mtime) when the bindings did not change.
    if original is not None and keys == json.loads(original):
        return False
    if keys_file.exists():
        shutil.copy2(keys_file, backup / "keys.json")
    temporary = home / "keys.code-search.tmp"
    temporary.write_text(json.dumps(keys, indent=2, ensure_ascii=False) + "\n")
    temporary.replace(keys_file)
    return True
