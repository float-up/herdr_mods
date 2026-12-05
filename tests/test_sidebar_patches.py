import os
from pathlib import Path
import sys
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from agents_patch import patch_agents
from chrome_patch import patch_chrome
from spaces_patch import patch_spaces
from status_patch import patch_status


HERDR_HOME = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))


class SidebarPatchTests(unittest.TestCase):
    def test_patch_spaces_removes_colored_avatar_arrows_and_adds_machine_dividers(self):
        upstream = HERDR_HOME / "mods/spaces/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr spaces mod not found")
        patched = patch_spaces(upstream.read_text())
        self.assertIn("spaceIconSpec(w, g, tree)", patched)
        self.assertNotIn("bg(fill).items_center().justify_center().text_size(10.5).font_bold()", patched)
        self.assertIn("machineIndex > 0", patched)
        self.assertIn('bg(t.border + "66")', patched)
        self.assertIn(".text_size(12.5)", patched)
        self.assertNotIn("g.ahead > 0", patched)
        self.assertNotIn("g.behind > 0", patched)
        self.assertIn("compactSpacesHeight(list.length, collapsed, this.machineDividers ?? 0)", patched)

    def test_patch_agents_adds_space_group_dividers_and_aligns_font_size(self):
        upstream = HERDR_HOME / "mods/session-agents/upstream.js"
        if not upstream.is_file():
            upstream = HERDR_HOME / "mods/agents/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr agents mod not found")
        source = upstream.read_text().replace('mod: "agents"', 'mod: "session-agents"')
        patched = patch_agents(source)
        self.assertIn("const header = (g, gi = 0) =>", patched)
        self.assertIn("gi > 0", patched)
        self.assertIn('bg(t.border + "66")', patched)
        self.assertIn('bg(t.dim + "48")', patched)
        self.assertIn(".text_size(12.5)", patched)
        self.assertIn("icon(a.program, 15, t.foreground)", patched)

    def test_patch_chrome_refines_sidebar_brand_and_footer(self):
        upstream = HERDR_HOME / "mods/workspace-chrome/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr workspace-chrome mod not found")
        source = upstream.read_text().replace("mods/workspace-chrome/", "mods/sidebar-chrome/")
        patched = patch_chrome(source)
        self.assertIn(".text_size(12.5)", patched)
        self.assertIn(".text_size(13)", patched)
        self.assertIn(".size(26)", patched)

    def test_patch_status_removes_branch_agents_and_adds_shortcuts_button(self):
        upstream = HERDR_HOME / "mods/workspace-status/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr workspace-status mod not found")
        patched = patch_status(upstream.read_text())
        self.assertNotIn('label("branch", space.branch)', patched)
        self.assertNotIn('${list.length} ${list.length === 1 ? "agent" : "agents"}', patched)
        self.assertNotIn('this.hint(t)', patched)
        self.assertIn('id("shortcuts-help")', patched)
        self.assertIn('.child("Shortcuts")', patched)
        self.assertIn("shortcutsHelp: true", patched)
        self.assertIn("renderShortcutsDialog", patched)


if __name__ == "__main__":
    unittest.main()
