import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

try:
    import tomllib
except ImportError:
    tomllib = None

from scripts.codex_copy_installer import (
    REMOTE_CODEX_COPY_SCRIPT,
    install_local_codex_copy,
    patch_codex_config,
)


SAMPLE_CONFIG = """# keep top comment
model = "gpt-6-astra"

[features]
hooks = true

[tui]
screen_reader_detection_done = true
status_line_use_colors = true

[tui.model_availability_nux]
"gpt-6.1-sol" = 4
"""


class CodexCopyInstallerTests(unittest.TestCase):
    def test_inserts_copy_on_select_into_existing_tui_section(self):
        updated, status = patch_codex_config(SAMPLE_CONFIG)
        self.assertEqual(status, "updated")
        self.assertIn("# keep top comment", updated)
        self.assertIn('[tui]\nscreen_reader_detection_done = true\nstatus_line_use_colors = true\ncopy_on_select = "always"\n', updated)
        self.assertIn("[tui.model_availability_nux]", updated)
        if tomllib is not None:
            parsed = tomllib.loads(updated)
            self.assertEqual(parsed["tui"]["copy_on_select"], "always")
            self.assertEqual(parsed["tui"]["model_availability_nux"]["gpt-6.1-sol"], 4)

        again, status2 = patch_codex_config(updated)
        self.assertEqual(status2, "unchanged")
        self.assertEqual(again, updated)

    def test_replaces_auto_and_preserves_inline_comment(self):
        raw = '[tui]\ncopy_on_select = "auto" # follow terminal\n'
        updated, status = patch_codex_config(raw)
        self.assertEqual(status, "updated")
        self.assertEqual(updated, '[tui]\ncopy_on_select = "always" # follow terminal\n')

    def test_respects_explicit_never(self):
        raw = '[tui]\ncopy_on_select = "never"\n'
        updated, status = patch_codex_config(raw)
        self.assertEqual(status, "skipped_never")
        self.assertEqual(updated, raw)

    def test_appends_tui_section_when_missing(self):
        raw = 'model = "gpt-6"\n'
        updated, status = patch_codex_config(raw)
        self.assertEqual(status, "updated")
        self.assertEqual(updated, 'model = "gpt-6"\n\n[tui]\ncopy_on_select = "always"\n')

    def test_does_not_match_tui_subtable_as_tui(self):
        raw = '[tui.model_availability_nux]\n"gpt-6.1-sol" = 4\n'
        updated, status = patch_codex_config(raw)
        self.assertEqual(status, "updated")
        self.assertIn('\n[tui]\ncopy_on_select = "always"\n', updated)
        if tomllib is not None:
            parsed = tomllib.loads(updated)
            self.assertEqual(parsed["tui"]["copy_on_select"], "always")

    def test_install_local_creates_backup_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(SAMPLE_CONFIG, encoding="utf-8")
            backup = Path(tmp) / "backup"

            res = install_local_codex_copy(config_path=config, backup_dir=backup)
            self.assertEqual(res["status"], "updated")
            self.assertEqual((backup / "codex-config.toml").read_text(encoding="utf-8"), SAMPLE_CONFIG)
            self.assertIn('copy_on_select = "always"', config.read_text(encoding="utf-8"))

            res2 = install_local_codex_copy(config_path=config, backup_dir=backup)
            self.assertEqual(res2["status"], "unchanged")

    def test_install_local_skips_when_config_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / ".codex" / "config.toml"
            res = install_local_codex_copy(config_path=missing)
            self.assertEqual(res["status"], "skipped")
            self.assertFalse(missing.exists())

    def test_remote_inline_script_updates_and_stays_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / ".codex" / "config.toml"
            config.parent.mkdir(parents=True)
            config.write_text(SAMPLE_CONFIG, encoding="utf-8")
            env = dict(os.environ, HOME=tmp)

            p1 = subprocess.run(
                [sys.executable, "-c", REMOTE_CODEX_COPY_SCRIPT],
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(json.loads(p1.stdout.strip())["status"], "updated")
            self.assertIn('copy_on_select = "always"', config.read_text(encoding="utf-8"))

            p2 = subprocess.run(
                [sys.executable, "-c", REMOTE_CODEX_COPY_SCRIPT],
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertEqual(json.loads(p2.stdout.strip())["status"], "unchanged")


if __name__ == "__main__":
    unittest.main()
