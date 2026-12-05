import copy
import json
from pathlib import Path
import re
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from themes_installer import (  # noqa: E402
    THEME_FILES,
    THEME_PAIR,
    apply_cupertino_layout,
    install_themes,
)

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
REQUIRED_COLOR_KEYS = (
    "background",
    "foreground",
    "surface",
    "canvas",
    "chrome",
    "popover",
    "raised",
    "hover",
    "selected",
    "border",
    "input",
    "muted",
    "dim",
    "accent",
    "accent_foreground",
    "solid",
    "solid_foreground",
    "ring",
    "working",
    "blocked",
    "done",
    "idle",
    "unknown",
)


def _luminance(hex_color):
    value = hex_color.lstrip("#")
    r, g, b = (int(value[i : i + 2], 16) / 255.0 for i in (0, 2, 4))
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in (r, g, b)]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def _contrast(a, b):
    l1, l2 = _luminance(a), _luminance(b)
    if l1 < l2:
        l1, l2 = l2, l1
    return (l1 + 0.05) / (l2 + 0.05)


class CupertinoThemesTests(unittest.TestCase):
    def test_theme_files_schema_and_wcag_aa_contrast(self):
        for filename in THEME_FILES:
            path = REPO_ROOT / "themes" / filename
            self.assertTrue(path.is_file(), f"Missing {path}")
            data = json.loads(path.read_text())

            for top_key in ("background", "foreground", "selection", "cursor"):
                self.assertRegex(data[top_key], HEX_RE, f"{filename}.{top_key}")
            self.assertEqual(len(data["ansi"]), 16, f"{filename}.ansi length")
            for idx, color in enumerate(data["ansi"]):
                self.assertRegex(color, HEX_RE, f"{filename}.ansi[{idx}]")

            colors = data["colors"]
            for key in REQUIRED_COLOR_KEYS:
                self.assertIn(key, colors, f"{filename}.colors.{key}")
                self.assertRegex(colors[key], HEX_RE, f"{filename}.colors.{key}")

            if "dark" in filename:
                self.assertLess(_luminance(data["background"]), 0.05)
            else:
                self.assertGreater(_luminance(data["background"]), 0.85)

            pairs = [
                ("foreground", "background", 7.0),
                ("foreground", "chrome", 7.0),
                ("foreground", "selected", 7.0),
                ("foreground", "raised", 7.0),
                ("muted", "background", 4.5),
                ("muted", "chrome", 4.5),
                ("muted", "selected", 4.5),
                ("dim", "background", 4.5),
                ("dim", "chrome", 4.5),
                ("dim", "raised", 4.5),
                ("dim", "selected", 4.5),
                ("accent", "background", 4.5),
                ("accent", "chrome", 4.5),
                ("accent", "selected", 4.5),
                ("accent_foreground", "accent", 4.5),
                ("solid_foreground", "solid", 7.0),
                ("working", "chrome", 4.5),
                ("blocked", "chrome", 4.5),
                ("done", "chrome", 4.5),
            ]
            for fg, bg, minimum in pairs:
                ratio = _contrast(colors[fg], colors[bg])
                self.assertGreaterEqual(
                    ratio,
                    minimum,
                    f"{filename}: {fg} ({colors[fg]}) on {bg} ({colors[bg]}) = {ratio:.2f}:1 < {minimum}:1",
                )

            for idx in range(1, 16):
                ratio = _contrast(data["ansi"][idx], data["background"])
                self.assertGreaterEqual(
                    ratio,
                    4.5,
                    f"{filename}: ansi[{idx}] ({data['ansi'][idx]}) on background ({data['background']}) = {ratio:.2f}:1",
                )

    def test_install_themes_ownership_and_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "herdr-home"
            backup = Path(tmp) / "backup"
            installed = install_themes(REPO_ROOT, home, backup_dir=backup)
            self.assertEqual(len(installed), 2)
            for name in THEME_FILES:
                self.assertTrue((home / "themes" / name).is_file())

            # Updating owned themes succeeds and backs up previous copies.
            install_themes(REPO_ROOT, home, backup_dir=backup)
            for name in THEME_FILES:
                self.assertTrue((backup / "themes" / name).is_file())

            # Unowned conflicting theme refuses to overwrite.
            foreign_home = Path(tmp) / "foreign-home"
            (foreign_home / "themes").mkdir(parents=True)
            (foreign_home / "themes" / THEME_FILES[0]).write_text('{"background":"#000000"}\n')
            with self.assertRaises(SystemExit):
                install_themes(REPO_ROOT, foreign_home)

    def test_apply_cupertino_layout_polishes_sheet_and_preserves_ids(self):
        sample = {
            "id": "root",
            "type": "row",
            "background": "canvas",
            "divider": {"width": 1, "color": "border"},
            "children": [
                {
                    "id": "sidebar",
                    "type": "column",
                    "children": [
                        {"id": "sidebar-lists", "type": "column", "children": []},
                    ],
                },
                {
                    "id": "work",
                    "type": "column",
                    "children": [
                        {"id": "tabs", "type": "block", "size": {"px": 42}, "content": {"mod": "git-tabs"}},
                        {
                            "id": "work-body",
                            "type": "row",
                            "padding": 8,
                            "gap": 8,
                            "children": [
                                {
                                    "id": "main",
                                    "type": "block",
                                    "content": {
                                        "tab": "active",
                                        "pane": {
                                            "header": {"content": {"mod": "pane"}, "height": 30, "reveal": "always", "position": "top"},
                                            "background": "background",
                                            "border": {"width": 1, "color": "border"},
                                            "focus": {"width": 1, "color": "accent"},
                                            "radius": 10,
                                            "gap": 8,
                                            "lone": True,
                                        },
                                    },
                                },
                                {
                                    "id": "panel",
                                    "type": "column",
                                    "hidden": True,
                                    "children": [
                                        {
                                            "id": "panel-body",
                                            "type": "stack",
                                            "children": [{"id": "files", "type": "block", "content": {"mod": "code-search-files"}}],
                                        }
                                    ],
                                },
                            ],
                        },
                        {"id": "status", "type": "block", "size": {"px": 28}, "content": {"mod": "remote-status"}},
                    ],
                },
            ],
        }
        changed = apply_cupertino_layout(sample)
        self.assertTrue(changed)
        self.assertEqual(sample["theme"], THEME_PAIR)
        self.assertEqual(sample["background"], "chrome")
        self.assertNotIn("divider", sample)
        sidebar_lists = sample["children"][0]["children"][0]
        self.assertEqual(
            sidebar_lists["divider"],
            {"width": 1, "color": "border", "hover": "accent", "active": "accent"},
        )
        work_children = sample["children"][1]["children"]
        self.assertEqual(work_children[0]["size"]["px"], 46)
        self.assertEqual(work_children[1]["padding"], [0, 10])
        pane = work_children[1]["children"][0]["content"]["pane"]
        self.assertNotIn("radius", pane)
        self.assertEqual(pane["corners"], {"radii": [11, 11, 11, 11], "outside": "chrome"})
        self.assertFalse(pane["focus_lone"])
        self.assertEqual(pane["header"]["content"]["mod"], "sheet-pane")
        self.assertTrue(pane["header"]["program_background"])
        panel = work_children[1]["children"][1]
        self.assertEqual(panel["corners"], {"radii": [11, 11, 11, 11], "outside": "chrome"})
        self.assertEqual(panel["children"][0]["id"], "panel-body")
        self.assertEqual(panel["children"][0]["children"][0]["id"], "files")

        # Second call is idempotent.
        self.assertFalse(apply_cupertino_layout(sample))

        # Respect explicit user theme choice unless force_theme=True.
        custom = copy.deepcopy(sample)
        custom["theme"] = "atom-one-dark"
        apply_cupertino_layout(custom, force_theme=False)
        self.assertEqual(custom["theme"], "atom-one-dark")
        apply_cupertino_layout(custom, force_theme=True)
        self.assertEqual(custom["theme"], THEME_PAIR)


if __name__ == "__main__":
    unittest.main()
