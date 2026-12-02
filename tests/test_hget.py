import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
HGET_PATH = REPO_ROOT / "bin" / "hget"
sys.path.insert(0, str(REPO_ROOT / "scripts"))
import cli_installer  # noqa: E402


def load_hget():
    loader = importlib.machinery.SourceFileLoader("hget_mod", str(HGET_PATH))
    spec = importlib.util.spec_from_loader("hget_mod", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


hget = load_hget()


class HgetCliTests(unittest.TestCase):
    def test_parse_cli_args_variants(self):
        self.assertEqual(hget.parse_cli_args(["-h"])["action"], "help")
        self.assertEqual(hget.parse_cli_args(["--check"])["action"], "doctor")
        opts = hget.parse_cli_args(["-o", "report.txt", "-q", "a.txt"])
        self.assertEqual(opts["action"], "download")
        self.assertEqual(opts["targets"], ["a.txt"])
        self.assertEqual(opts["save_name"], "report.txt")
        self.assertTrue(opts["quiet"])

        multi = hget.parse_cli_args(["a.txt", "b.bin"])
        self.assertEqual(multi["targets"], ["a.txt", "b.bin"])

        with self.assertRaises(ValueError):
            hget.parse_cli_args([])
        with self.assertRaises(ValueError):
            hget.parse_cli_args(["-o", "out.txt", "a.txt", "b.txt"])
        with self.assertRaises(ValueError):
            hget.parse_cli_args(["-o", "../evil.txt", "a.txt"])

    def test_inspect_targets_file_and_dir_and_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            f = Path(tmp) / "hello.bin"
            f.write_bytes(b"\x00\x01\x02hello")
            d = Path(tmp) / "logs"
            d.mkdir()
            (d / "a.log").write_text("ok\n", encoding="utf-8")

            items = hget.inspect_targets(["hello.bin", "logs"], cwd=tmp)
            self.assertEqual(len(items), 2)
            self.assertEqual(items[0]["kind"], "file")
            self.assertEqual(items[0]["name"], "hello.bin")
            self.assertEqual(items[0]["size"], 8)
            self.assertEqual(items[1]["kind"], "dir")
            self.assertEqual(items[1]["name"], "logs.tar.gz")
            self.assertIsNone(items[1]["size"])

            payload = json.loads(hget.build_payload(items, cwd=tmp, req_id="dl01"))
            self.assertEqual(payload["id"], "dl01")
            self.assertEqual(payload["action"], "download")
            self.assertEqual(len(payload["items"]), 2)

    def test_install_local_and_remote_hget(self):
        with tempfile.TemporaryDirectory() as tmp:
            bin_dir = Path(tmp) / "bin"
            res = cli_installer.install_local_cli(HGET_PATH, bin_dir=bin_dir)
            self.assertEqual(res["status"], "installed")
            installed = bin_dir / "hget"
            self.assertTrue(installed.is_file())
            self.assertTrue(os.access(installed, os.X_OK))

            # Ownership guard refuses to overwrite third-party hget
            installed.write_text("#!/bin/sh\necho third-party\n", encoding="utf-8")
            skipped = cli_installer.install_local_cli(HGET_PATH, bin_dir=bin_dir)
            self.assertEqual(skipped["status"], "skipped")

        calls = []

        def fake_runner(cmd, **kwargs):
            calls.append((cmd, kwargs))

            class Result:
                returncode = 0
                stdout = json.dumps({"status": "installed", "path": "/home/u/.local/bin/hget", "in_path": True}) + "\n"
                stderr = ""

            return Result()

        remote = cli_installer.install_remote_cli(
            "dev-box",
            HGET_PATH.read_text(encoding="utf-8"),
            hc_bin="/usr/local/bin/hc",
            runner=fake_runner,
            cli_name="hget",
        )
        self.assertEqual(remote["status"], "installed")
        self.assertEqual(calls[0][0][-1], "hget")


if __name__ == "__main__":
    unittest.main()
