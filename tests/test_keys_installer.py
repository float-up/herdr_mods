import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

from scripts.keys_installer import install_keys


class KeysInstallerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.backup = self.home / 'backup'
        self.backup.mkdir()
        self.keys_file = self.home / 'keys.json'

    def test_installs_files_shortcuts_and_preserves_original_backup(self):
        original = '{"terminal":{"cmd-f":"terminal.search"}}\n'
        self.keys_file.write_text(original)
        self.assertTrue(install_keys(self.home, self.backup))
        keys = json.loads(self.keys_file.read_text())
        self.assertEqual(keys['terminal']['cmd-f'], 'terminal.search')
        self.assertNotIn('cmd-f', keys['global'])
        self.assertEqual(keys['mod:code-search-files']['cmd-f'], 'code-search-files.find')
        self.assertEqual(keys['mod:code-search-files']['ctrl-f'], 'code-search-files.find')
        self.assertEqual(keys['mod:code-search-files']['escape'], 'code-search-files.escape')
        self.assertEqual(keys['mod:code-search-files']['cmd-w'], 'code-search-files.close-panel')
        self.assertEqual(keys['mod:code-search-files']['cmd-l'], 'code-search-files.copy-path')
        self.assertEqual(keys['mod:code-search-files']['cmd-e'], 'code-search-files.toggle-explorer')
        self.assertEqual((self.backup / 'keys.json').read_text(), original)

    def test_migrates_old_router_to_focus_scoped_search(self):
        original = json.dumps({
            'global': {'cmd-f': 'mod.open:files-find'},
            'terminal': {'cmd-f': 'mod.open:files-find'},
        })
        self.keys_file.write_text(original)
        self.assertTrue(install_keys(self.home, self.backup))
        keys = json.loads(self.keys_file.read_text())
        # A terminal key never opens a popup that can steal focus or guess
        # from a recently blurred Files editor (even within the old 400ms gap).
        self.assertEqual(keys['terminal']['cmd-f'], 'terminal.search')
        self.assertNotIn('cmd-f', keys['global'])
        self.assertEqual(keys['mod:code-search-files']['cmd-f'], 'code-search-files.find')
        self.assertEqual((self.backup / 'keys.json').read_text(), original)
        self.assertFalse(install_keys(self.home, self.backup))

    def test_does_not_introduce_search_shortcuts_outside_files(self):
        install_keys(self.home, self.backup)
        keys = json.loads(self.keys_file.read_text())
        for section in ('global', 'terminal'):
            self.assertNotIn('cmd-f', keys[section])
            self.assertNotIn('ctrl-f', keys[section])
            self.assertNotIn('cmd-l', keys[section])
            self.assertNotIn('cmd-e', keys[section])

    def test_reinstall_does_not_replace_keys_or_trigger_native_keymap_reset(self):
        install_keys(self.home, self.backup)
        # Semantic equality must preserve even a differently formatted file.
        original = json.dumps(json.loads(self.keys_file.read_text()), separators=(',', ':'))
        self.keys_file.write_text(original)
        before = self.keys_file.stat()
        self.assertFalse(install_keys(self.home, self.backup))
        after = self.keys_file.stat()
        self.assertEqual(self.keys_file.read_text(), original)
        self.assertEqual(after.st_ino, before.st_ino)
        self.assertEqual(after.st_mtime_ns, before.st_mtime_ns)
        self.assertFalse((self.backup / 'keys.json').exists())

    def test_preserves_custom_search_bindings(self):
        custom = {
            'global': {'cmd-f': 'app.help', 'cmd-alt-p': 'mod.open:picker'},
            'terminal': {'cmd-f': 'send:custom'},
            'mod:code-search-files': {'cmd-f': 'custom.find'},
        }
        self.keys_file.write_text(json.dumps(custom))
        with contextlib.redirect_stdout(io.StringIO()):
            install_keys(self.home, self.backup)
        keys = json.loads(self.keys_file.read_text())
        for section, bindings in custom.items():
            self.assertEqual(keys[section]['cmd-f'], bindings['cmd-f'])
        self.assertEqual(keys['global']['cmd-alt-p'], 'mod.open:smart-picker')


if __name__ == '__main__':
    unittest.main()
