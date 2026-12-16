import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from update_meta import META_REL_PATH, collect_install_meta, write_install_meta  # noqa: E402


class UpdateMetaTest(unittest.TestCase):
    def test_collect_and_write_install_meta(self):
        with tempfile.TemporaryDirectory(prefix="herdr-update-meta-") as tmp:
            root = Path(tmp) / "repo"
            home = Path(tmp) / "home"
            root.mkdir()
            subprocess.run(["git", "-C", str(root), "init", "-b", "main"], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(root), "config", "user.email", "test@example.com"], check=True)
            subprocess.run(["git", "-C", str(root), "config", "user.name", "Tester"], check=True)
            (root / "README.md").write_text("hello\n", encoding="utf-8")
            subprocess.run(["git", "-C", str(root), "add", "README.md"], check=True)
            subprocess.run(["git", "-C", str(root), "commit", "-m", "feat: initial commit"], check=True, capture_output=True)

            meta = collect_install_meta(root, now_ms=1700000000000)
            self.assertIsNotNone(meta)
            self.assertEqual(meta["repo_path"], str(root.resolve()))
            self.assertEqual(meta["branch"], "main")
            self.assertEqual(meta["remote"], "origin")
            self.assertEqual(meta["subject"], "feat: initial commit")
            self.assertEqual(meta["installed_at"], 1700000000000)
            self.assertEqual(len(meta["commit"]), 40)

            out_path = write_install_meta(root, home, now_ms=1700000000000)
            self.assertEqual(out_path, home / META_REL_PATH)
            saved = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["commit"], meta["commit"])

    def test_non_git_directory_returns_none(self):
        with tempfile.TemporaryDirectory(prefix="herdr-update-meta-nogit-") as tmp:
            self.assertIsNone(collect_install_meta(Path(tmp)))


if __name__ == "__main__":
    unittest.main()
