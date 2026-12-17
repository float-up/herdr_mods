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

    def test_prepare_target_path_creates_missing_file_and_guards_edge_cases(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # Existing file is not recreated
            existing = root / "exist.txt"
            existing.write_text("keep\n", encoding="utf-8")
            self.assertEqual(hopen.prepare_target_path(str(existing), raw_target="exist.txt"), ("file", False))
            self.assertEqual(existing.read_text(encoding="utf-8"), "keep\n")

            # Missing file in existing directory is created empty
            new_file = root / "brand_new.py"
            self.assertEqual(hopen.prepare_target_path(str(new_file), raw_target="brand_new.py"), ("file", True))
            self.assertTrue(new_file.is_file())
            self.assertEqual(new_file.read_bytes(), b"")

            # Missing file inside nested non-existent parent directories creates parents + file
            nested = root / "a" / "b" / "note.md"
            self.assertEqual(hopen.prepare_target_path(str(nested), raw_target="a/b/note.md"), ("file", True))
            self.assertTrue(nested.is_file())
            self.assertEqual(nested.read_bytes(), b"")

            # Trailing slash indicates a missing directory, must NOT create a regular file
            missing_dir = root / "no_such_dir"
            with self.assertRaises(FileNotFoundError):
                hopen.prepare_target_path(str(missing_dir), raw_target="no_such_dir/")
            self.assertFalse(missing_dir.exists())

            # Parent path that is an existing file must fail cleanly
            under_file = existing / "child.txt"
            with self.assertRaises(ValueError):
                hopen.prepare_target_path(str(under_file), raw_target="exist.txt/child.txt")

            # Broken symlink must fail instead of clobbering or creating target
            broken_link = root / "dangling.txt"
            os.symlink(str(root / "nonexistent_target.txt"), str(broken_link))
            with self.assertRaises(ValueError):
                hopen.prepare_target_path(str(broken_link), raw_target="dangling.txt")
            self.assertTrue(os.path.islink(str(broken_link)))
            self.assertFalse((root / "nonexistent_target.txt").exists())

    def test_main_creates_missing_file_and_sends_open_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            orig_cwd = os.getcwd()
            orig_find_hc = hopen.find_hc
            orig_send_label = hopen.send_label
            sent = []
            try:
                os.chdir(root)
                hopen.find_hc = lambda env=None: "/usr/bin/hc"
                hopen.send_label = lambda hc_bin, tid, payload: sent.append((hc_bin, tid, json.loads(payload)))

                # Without HC_TERMINAL_ID: fails early and must NOT create the file
                rc_no_env = hopen.main(["should_not_exist.txt"], env={})
                self.assertEqual(rc_no_env, 1)
                self.assertFalse((root / "should_not_exist.txt").exists())

                # With HC_TERMINAL_ID: creates file and sends open payload
                rc_ok = hopen.main(["-q", "docs/new_file.md"], env={"HC_TERMINAL_ID": "t-1"})
                self.assertEqual(rc_ok, 0)
                created_path = (root / "docs" / "new_file.md").resolve()
                self.assertTrue(created_path.is_file())
                self.assertEqual(created_path.read_bytes(), b"")
                self.assertEqual(len(sent), 1)
                hc_bin, tid, payload = sent[0]
                self.assertEqual(hc_bin, "/usr/bin/hc")
                self.assertEqual(tid, "t-1")
                self.assertEqual(payload["action"], "open")
                self.assertEqual(payload["kind"], "file")
                self.assertEqual(Path(payload["path"]).resolve(), created_path)
            finally:
                os.chdir(orig_cwd)
                hopen.find_hc = orig_find_hc
                hopen.send_label = orig_send_label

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

    def test_remote_bundle_script_installs_clis_hooks_codex_and_guards_ownership(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            bin_dir = home / ".local" / "bin"
            bin_dir.mkdir(parents=True)
            # Pre-seed a third-party hget that must NOT be overwritten
            third_party = bin_dir / "hget"
            third_party.write_text("#!/bin/sh\necho third-party\n", encoding="utf-8")

            gemini_cfg = home / ".gemini" / "config"
            gemini_cfg.mkdir(parents=True)
            (gemini_cfg / "hooks.json").write_text(json.dumps({"other": {"Stop": []}}), encoding="utf-8")

            codex_dir = home / ".codex"
            codex_dir.mkdir(parents=True)
            (codex_dir / "config.toml").write_text('[tui]\n# keep\ncopy_on_select = "auto"\n', encoding="utf-8")

            payload = {
                "clis": [
                    {"name": "hopen", "content": "#!/usr/bin/env python3\n# herdr-code-search-owned\nprint('ok')\n"},
                    {"name": "hget", "content": "#!/usr/bin/env python3\n# herdr-code-search-owned\nprint('hget')\n"},
                ],
                "hook_name": "herdr-session-title",
                "hook_spec": {"Stop": [{"type": "command", "command": "~/.local/bin/herdr-agy-title-sync", "timeout": 5}]},
                "patch_codex": True,
            }
            env = dict(os.environ, HOME=str(home), PATH=str(bin_dir))
            p1 = subprocess.run(
                [sys.executable, "-S", "-c", cli_installer.REMOTE_BUNDLE_SCRIPT],
                input=json.dumps(payload),
                text=True,
                capture_output=True,
                env=env,
                check=True,
            )
            out1 = json.loads(p1.stdout.strip())
            self.assertEqual(out1["clis"]["hopen"]["status"], "installed")
            self.assertEqual(out1["clis"]["hget"]["status"], "skipped")
            self.assertIn("third-party", third_party.read_text(encoding="utf-8"))
            self.assertEqual(out1["agy_hook"]["status"], "installed")
            self.assertEqual(out1["codex_copy"]["status"], "updated")
            self.assertIn('copy_on_select = "always"', (codex_dir / "config.toml").read_text(encoding="utf-8"))

            # Second run is idempotent
            p2 = subprocess.run(
                [sys.executable, "-S", "-c", cli_installer.REMOTE_BUNDLE_SCRIPT],
                input=json.dumps(payload),
                text=True,
                capture_output=True,
                env=env,
                check=True,
            )
            out2 = json.loads(p2.stdout.strip())
            self.assertEqual(out2["clis"]["hopen"]["status"], "installed")
            self.assertEqual(out2["agy_hook"]["status"], "unchanged")
            self.assertEqual(out2["codex_copy"]["status"], "unchanged")

    def test_sync_all_remote_tools_discovers_once_and_isolates_failed_host(self):
        import threading
        ls_calls = 0
        exec_machines = []
        lock = threading.Lock()

        def fake_runner(cmd, **kwargs):
            nonlocal ls_calls
            if len(cmd) >= 3 and cmd[1] == "machine" and cmd[2] == "ls":
                with lock:
                    ls_calls += 1
                return types.SimpleNamespace(
                    returncode=0,
                    stdout=json.dumps({
                        "machines": [
                            {"name": "box-1", "state": "connected", "temporary": False},
                            {"name": "box-bad", "state": "connected", "temporary": False},
                            {"name": "box-2", "state": "connected", "temporary": False},
                        ]
                    }),
                    stderr="",
                )
            machine = cmd[cmd.index("--on") + 1]
            with lock:
                exec_machines.append(machine)
            if machine == "box-bad":
                return types.SimpleNamespace(returncode=1, stdout="", stderr="ssh timeout")
            payload = json.loads(kwargs.get("input") or "{}")
            return types.SimpleNamespace(
                returncode=0,
                stdout=json.dumps({
                    "clis": {c["name"]: {"status": "installed", "path": f"/home/u/.local/bin/{c['name']}", "in_path": True} for c in payload["clis"]},
                    "agy_hook": {"status": "unchanged"},
                    "codex_copy": {"status": "unchanged"},
                }) + "\n",
                stderr="",
            )

        orig_find_hc = cli_installer.find_hc
        orig_local_cli = cli_installer.install_local_cli
        import agy_hooks_installer
        import codex_copy_installer
        orig_local_agy = agy_hooks_installer.install_local_agy_hook
        orig_local_codex = codex_copy_installer.install_local_codex_copy
        try:
            cli_installer.find_hc = lambda env=None: "/usr/bin/hc"
            cli_installer.install_local_cli = lambda *a, **kw: {"status": "installed", "path": "/tmp/x", "in_path": True}
            agy_hooks_installer.install_local_agy_hook = lambda *a, **kw: {"status": "unchanged", "path": "/tmp/h"}
            codex_copy_installer.install_local_codex_copy = lambda *a, **kw: {"status": "unchanged", "path": "/tmp/c"}
            logs = []
            res = cli_installer.sync_all_remote_tools(
                [REPO_ROOT / "bin" / "hopen", REPO_ROOT / "bin" / "hget"],
                include_remote=True,
                print_fn=logs.append,
                runner=fake_runner,
                max_workers=3,
            )
        finally:
            cli_installer.find_hc = orig_find_hc
            cli_installer.install_local_cli = orig_local_cli
            agy_hooks_installer.install_local_agy_hook = orig_local_agy
            codex_copy_installer.install_local_codex_copy = orig_local_codex

        self.assertEqual(ls_calls, 1)
        self.assertEqual(set(exec_machines), {"box-1", "box-bad", "box-2"})
        self.assertEqual([r["machine"] for r in res["remotes"]], ["box-1", "box-bad", "box-2"])
        self.assertEqual(res["remotes"][0]["status"], "ok")
        self.assertEqual(res["remotes"][1]["status"], "failed")
        self.assertEqual(res["remotes"][2]["status"], "ok")


if __name__ == "__main__":
    unittest.main()
