import json
from pathlib import Path
import tempfile
import unittest

from scripts.agy_hooks_installer import HOOK_NAME, HOOK_SPEC, install_local_agy_hook
from scripts.picker_patch import patch_picker
from scripts.spaces_patch import patch_spaces


class AgyHooksAndPatchesTests(unittest.TestCase):
    def test_install_local_agy_hook_merges_without_overwriting_other_hooks(self):
        with tempfile.TemporaryDirectory() as tmp:
            config_dir = Path(tmp) / '.gemini' / 'config'
            config_dir.mkdir(parents=True)
            backup_dir = Path(tmp) / 'backup'
            backup_dir.mkdir()
            hooks_file = config_dir / 'hooks.json'
            hooks_file.write_text(json.dumps({'other-hook': {'Stop': []}}))

            res = install_local_agy_hook(config_dir=config_dir, backup_dir=backup_dir)
            self.assertEqual(res['status'], 'installed')
            merged = json.loads(hooks_file.read_text())
            self.assertIn('other-hook', merged)
            self.assertEqual(merged[HOOK_NAME], HOOK_SPEC)
            self.assertTrue((backup_dir / 'agy-hooks.json').is_file())

            res2 = install_local_agy_hook(config_dir=config_dir, backup_dir=backup_dir)
            self.assertEqual(res2['status'], 'unchanged')

    def test_spaces_and_picker_patches_apply_cleanly_to_installed_upstream(self):
        home = Path.home() / '.config' / 'herdr-app'
        spaces_src = home / 'mods' / 'spaces' / 'main.js'
        picker_src = home / 'mods' / 'picker' / 'main.js'
        if spaces_src.is_file():
            out = patch_spaces(spaces_src.read_text())
            self.assertIn('compactSpacesHeight', out)
            self.assertIn('layout.resize', out)
        if picker_src.is_file():
            out = patch_picker(picker_src.read_text())
            self.assertIn('describeTab', out)
            self.assertIn('sessionLabel', out)


if __name__ == '__main__':
    unittest.main()
