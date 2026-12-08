import json
from pathlib import Path
import tempfile
import unittest

from scripts.freehand_installer import ICON_STYLE, install_freehand


class FreehandInstallerTests(unittest.TestCase):
    def test_merge_backup_and_repeat_preserve_user_configuration(self):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            app = home / 'app'
            app.mkdir()
            (home / '.freehand').mkdir()
            config = home / '.freehand/config.json'
            programs = app / 'programs.json'
            original = {'model': 'custom', 'hooks': {'on_session_start': 'echo user', 'post_turn': ['echo done']}}
            config.write_text(json.dumps(original))
            programs.write_text(json.dumps({'programs': {'freehand': {'name': 'My Freehand', 'run': ['my-freehand']}, 'custom': {'name': 'Custom'}}, 'shells': ['nu']}))
            self.assertTrue(install_freehand(app, home / 'backup'))
            result = json.loads(config.read_text())
            self.assertEqual(result, original)
            self.assertEqual(result['hooks']['post_turn'], original['hooks']['post_turn'])
            self.assertEqual(result['model'], 'custom')
            self.assertFalse((home / 'backup/freehand-config.json').exists())
            self.assertEqual(json.loads(programs.read_text())['programs']['freehand']['run'], ['my-freehand'])
            before = config.stat().st_mtime_ns, programs.stat().st_mtime_ns
            self.assertFalse(install_freehand(app, home / 'backup2'))
            self.assertEqual(before, (config.stat().st_mtime_ns, programs.stat().st_mtime_ns))
            self.assertFalse((home / 'backup2').exists())

    def test_invalid_programs_do_not_partially_install(self):
        for value in ['[]', '{bad', '{"programs": []}', '{"programs":{"freehand":false}}']:
            with self.subTest(value=value), tempfile.TemporaryDirectory() as temporary:
                home = Path(temporary)
                app = home / 'app'
                app.mkdir()
                config = app / 'programs.json'
                config.write_text(value)
                with self.assertRaises(ValueError):
                    install_freehand(app, home / 'backup')
                self.assertEqual(config.read_text(), value)
                self.assertFalse((app / 'assets').exists())

    def test_new_install_preserves_freehand_config(self):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            (home / '.freehand').mkdir()
            config = home / '.freehand/config.json'
            user_hook = {'command': 'echo user', 'timeout_s': 5}
            config.write_text(json.dumps({'hooks': {'on_session_start': user_hook}}))
            install_freehand(home / 'app', home / 'backup')
            self.assertEqual(json.loads(config.read_text())['hooks']['on_session_start'], user_hook)
            self.assertEqual(json.loads((home / 'app/programs.json').read_text())['programs']['freehand'], {'name': 'Freehand', 'run': ['freehand'], **ICON_STYLE})
            self.assertTrue((home / 'app' / ICON_STYLE['icon']).is_file())

    def test_custom_icon_is_preserved_and_unowned_assets_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            home = Path(temporary)
            app = home / 'app'
            assets = app / 'assets/freehand'
            assets.mkdir(parents=True)
            (assets / 'freehand.svg').write_text('third-party')
            with self.assertRaisesRegex(ValueError, 'unowned assets'):
                install_freehand(app, home / 'backup')
            self.assertFalse((home / '.freehand/config.json').exists())
            self.assertFalse((app / 'programs.json').exists())
            custom = {'name': 'Freehand', 'run': ['freehand'], 'icon': 'my.svg', 'tint': True}
            (app / 'programs.json').write_text(json.dumps({'programs': {'freehand': custom}}))
            install_freehand(app, home / 'backup')
            self.assertEqual(json.loads((app / 'programs.json').read_text())['programs']['freehand'], custom)
            self.assertEqual((assets / 'freehand.svg').read_text(), 'third-party')


if __name__ == '__main__':
    unittest.main()
