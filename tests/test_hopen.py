import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import types
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import cli_installer  # noqa: E402
from tabs_patch import patch_tabs  # noqa: E402


def load_hopen_module():
    path = str(REPO_ROOT / "bin" / "hopen")
    loader = importlib.machinery.SourceFileLoader("herdr_hopen_cli", path)
    spec = importlib.util.spec_from_loader("herdr_hopen_cli", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


hopen = load_hopen_module()


class HopenCliTests(unittest.TestCase):
    def test_parse_target_spec_variants(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src").mkdir()
            (root / "src" / "main.cc").write_text("int main() {}\n")
            (root / "foo:12").write_text("literal colon filename\n")
            (root / "中文 名称.txt").write_text("hello\n")

            # Relative path with :line:col and trailing compiler colon
            res = hopen.parse_target_spec("src/main.cc:42:7:", cwd=str(root))
            self.assertEqual(res, {"path": str(root / "src" / "main.cc"), "line": 42, "col": 7})

            # Range syntax :line-end
            res = hopen.parse_target_spec("src/main.cc:10-20", cwd=str(root))
            self.assertEqual(res, {"path": str(root / "src" / "main.cc"), "line": 10, "col": None})

            # GitHub/GitLab #L syntax
            res = hopen.parse_target_spec("src/main.cc#L18-L25", cwd=str(root))
            self.assertEqual(res, {"path": str(root / "src" / "main.cc"), "line": 18, "col": None})

            # Literal filename containing a colon must win when file exists
            res = hopen.parse_target_spec("foo:12", cwd=str(root))
            self.assertEqual(res, {"path": str(root / "foo:12"), "line": None, "col": None})

            # file:// URI with percent-encoded Chinese & spaces
            uri = "file://" + str(root) + "/%E4%B8%AD%E6%96%87%20%E5%90%8D%E7%A7%B0.txt"
            res = hopen.parse_target_spec(uri, cwd=str(root))
            self.assertEqual(res["path"], str(root / "中文 名称.txt"))
            self.assertIsNone(res["line"])

    def test_parse_cli_args(self):
        opts = hopen.parse_cli_args(["-bk", "+42", "src/a.cc"])
        self.assertEqual(opts["action"], "open")
        self.assertEqual(opts["target"], "src/a.cc")
        self.assertEqual(opts["plus_line"], 42)
        self.assertTrue(opts["blame"])
        self.assertTrue(opts["keep_focus"])

        opts2 = hopen.parse_cli_args(["--", "-dash-file.txt"])
        self.assertEqual(opts2["target"], "-dash-file.txt")

        opts3 = hopen.parse_cli_args(["-c"])
        self.assertEqual(opts3["action"], "close")

        with self.assertRaises(ValueError):
            hopen.parse_cli_args(["--unknown"])
        with self.assertRaises(ValueError):
            hopen.parse_cli_args([])
        with self.assertRaises(ValueError):
            hopen.parse_cli_args(["a.txt", "b.txt"])

    def test_inspect_path_limits_and_binary(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            text_file = root / "ok.txt"
            text_file.write_text("hello\n")
            self.assertEqual(hopen.inspect_path(str(text_file)), "file")
            self.assertEqual(hopen.inspect_path(str(root)), "dir")

            with self.assertRaises(FileNotFoundError):
                hopen.inspect_path(str(root / "missing.txt"))

            bin_file = root / "bin.dat"
            bin_file.write_bytes(b"ELF\x00\x01\x02")
            with self.assertRaises(ValueError):
                hopen.inspect_path(str(bin_file))
            self.assertEqual(hopen.inspect_path(str(bin_file), force=True), "file")

            big_file = root / "big.log"
            big_file.write_bytes(b"a" * (hopen.MAX_PREVIEW_BYTES + 1))
            with self.assertRaises(ValueError):
                hopen.inspect_path(str(big_file))
            self.assertEqual(hopen.inspect_path(str(big_file), force=True), "file")

    def test_build_payload_open_and_close(self):
        raw = hopen.build_payload(
            action="open",
            kind="file",
            path="/repo/src/a.cc",
            cwd="/repo",
            line=15,
            col=3,
            blame=True,
            focus=False,
            req_id="deadbeef",
        )
        data = json.loads(raw)
        self.assertEqual(data, {
            "v": 1,
            "id": "deadbeef",
            "action": "open",
            "kind": "file",
            "path": "/repo/src/a.cc",
            "cwd": "/repo",
            "line": 15,
            "col": 3,
            "blame": True,
            "focus": False,
        })

        close_data = json.loads(hopen.build_payload(action="close", req_id="c1"))
        self.assertEqual(close_data, {"v": 1, "id": "c1", "action": "close"})

    def test_tabs_patch_injects_open_file_listener(self):
        sample = (
            'import { View } from "gpui-kit";\n'
            'export default class Tabs extends View {\n'
            '  init() {\n'
            '    this.x = 1;\n'
            '  }\n'
            '  render() {\n'
            '    return div()\n'
            '      .on_mouse_up("left", () => { this.pressed = null; })\n'
            '.when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))'
            '.when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))'
            '.when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")));\n'
            '  }\n'
            '}\n'
        )
        patched = patch_tabs(sample)
        self.assertIn('import { toggleFilesPane, isFilesPaneActive } from "./files-tab.js";', patched)
        self.assertIn('import { consumeTerminalOpenRequests, startTerminalOpenWatcher } from "./open-file-listener.js";', patched)
        self.assertIn('import { createCopyToastWatcher } from "./copy-toast-watcher.js";', patched)
        self.assertIn('import { startModsUpdateWatcher } from "./mods-updater-watcher.js";', patched)
        self.assertIn('  init(_props, cx) {\n    this._openWatcher = startTerminalOpenWatcher(cx);\n    this._updateWatcher = startModsUpdateWatcher(cx);\n    this.copyToast = createCopyToastWatcher();\n', patched)
        self.assertIn('  close() {\n    this._openWatcher?.cancel();\n', patched)
        self.assertIn('consumeTerminalOpenRequests(cx, { force: true })', patched)
        self.assertIn('.on_mouse_down_out((e, cx) => this.copyToast?.onMouseDownOut(e, cx))', patched)
        self.assertIn('.on_window_mouse_move((e, cx) => this.copyToast?.onWindowMouseMove(e, cx))', patched)
        self.assertIn('.on_window_mouse_up("left", (e, cx) => this.copyToast?.onWindowMouseUp(e, cx))', patched)
        self.assertIn('toggleFilesPane()', patched)
        self.assertIn('isFilesPaneActive()', patched)
        self.assertIn('openChangesTab()', patched)
        self.assertIn('mods/session-agents/codex.svg', patched)

        with self.assertRaises(ValueError):
            patch_tabs('export default class Tabs { draw() {} }')

    def test_local_cli_install_and_ownership_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bin_dir = root / "bin"
            backup_dir = root / "backup"
            res = cli_installer.install_local_cli(
                REPO_ROOT / "bin" / "hopen",
                bin_dir=bin_dir,
                backup_dir=backup_dir,
                env={"PATH": str(bin_dir)},
            )
            self.assertEqual(res["status"], "installed")
            self.assertTrue(res["in_path"])
            installed = bin_dir / "hopen"
            self.assertTrue(installed.is_file())
            self.assertTrue(bool(installed.stat().st_mode & stat.S_IXUSR))

            # Re-install backs up owned copy
            res2 = cli_installer.install_local_cli(
                REPO_ROOT / "bin" / "hopen",
                bin_dir=bin_dir,
                backup_dir=backup_dir,
                env={"PATH": ""},
            )
            self.assertEqual(res2["status"], "installed")
            self.assertFalse(res2["in_path"])
            self.assertTrue((backup_dir / "hopen").is_file())

            # Third-party file must NOT be overwritten
            installed.write_text("#!/bin/sh\necho custom\n")
            res3 = cli_installer.install_local_cli(
                REPO_ROOT / "bin" / "hopen",
                bin_dir=bin_dir,
                backup_dir=backup_dir,
                env={"PATH": str(bin_dir)},
            )
            self.assertEqual(res3["status"], "skipped")
            self.assertIn("echo custom", installed.read_text())

    def test_remote_machine_discovery_and_install(self):
        fake_ls = types.SimpleNamespace(
            returncode=0,
            stdout=json.dumps({
                "machines": [
                    {"name": "box-a", "state": "connected", "temporary": False},
                    {"name": "box-offline", "state": "disconnected", "temporary": False},
                    {"name": "box-temp", "state": "connected", "temporary": True},
                ]
            }),
            stderr="",
        )
        machines, warn = cli_installer.list_connected_remote_machines(
            hc_bin="/usr/bin/hc",
            runner=lambda *a, **kw: fake_ls,
        )
        self.assertIsNone(warn)
        self.assertEqual(machines, ["box-a"])

        captured = {}

        def fake_exec(cmd, **kwargs):
            captured["cmd"] = cmd
            captured["input"] = kwargs.get("input")
            return types.SimpleNamespace(
                returncode=0,
                stdout='{"status":"installed","path":"/home/u/.local/bin/hopen","in_path":true}\n',
                stderr="",
            )

        res = cli_installer.install_remote_cli("box-a", "# herdr-code-search-owned\n", hc_bin="/usr/bin/hc", runner=fake_exec)
        self.assertEqual(res["status"], "installed")
        self.assertEqual(res["machine"], "box-a")
        self.assertIn("--on", captured["cmd"])
        self.assertIn("box-a", captured["cmd"])
        self.assertIn("# herdr-code-search-owned", captured["input"])


if __name__ == "__main__":
    unittest.main()
