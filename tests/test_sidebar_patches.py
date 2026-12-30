import os
from pathlib import Path
import sys
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from agents_patch import patch_agents
from chrome_patch import patch_chrome
from picker_patch import patch_picker
from sheet_side_patch import (
    patch_sheet_side_agents,
    patch_sheet_side_main,
    patch_sheet_side_menus,
    patch_sheet_side_spaces,
)
from spaces_patch import patch_spaces
from status_patch import patch_status
from tabs_patch import patch_tabs


HERDR_HOME = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))


class SidebarPatchTests(unittest.TestCase):
    def test_patch_spaces_removes_colored_avatar_arrows_and_adds_machine_dividers(self):
        upstream = HERDR_HOME / "mods/spaces/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr spaces mod not found")
        patched = patch_spaces(upstream.read_text())
        self.assertIn("spaceIconSpec(w, g, tree)", patched)
        self.assertIn("resolveSpaceColor(w, spaceColors", patched)
        self.assertIn("spaceRowStyle(color, t, on)", patched)
        self.assertNotIn("bg(fill).items_center().justify_center().text_size(10.5).font_bold()", patched)
        self.assertIn("machineIndex > 0", patched)
        self.assertIn('bg(t.border + "66")', patched)
        self.assertIn(".text_size(12.5)", patched)
        self.assertNotIn("g.ahead > 0", patched)
        self.assertNotIn("g.behind > 0", patched)
        self.assertIn("compactSpacesHeight(list.length, collapsed, this.machineDividers ?? 0)", patched)
        self.assertIn("renameMachineDialog", patched)
        self.assertIn("machineDisplayName(m, aliases)", patched)
        self.assertIn("machineTooltipName(m, aliases)", patched)
        self.assertIn("applyOrder([null, ...remote], savedMachineOrder, machineOrderKey)", patched)
        self.assertIn("finishMachineDrag", patched)
        self.assertIn("on_window_mouse_up", patched)
        self.assertIn("buildTabCwds", patched)
        self.assertIn("this.armTimers(cx);", patched)
        self.assertIn("if (changed) cx.notify();", patched)
        self.assertIn("timeout: 5000", patched)
        self.assertIn("this.machineBackoff", patched)
        self.assertIn("this.inFlightByMachine", patched)
        self.assertIn("150000", patched)
        self.assertIn("45000", patched)
        self.assertIn("machine-reconnect-", patched)
        self.assertIn("machines-reconnect-all", patched)
        self.assertIn("dialMachine(", patched)
        self.assertIn("dialAllOffline(", patched)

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
        self.assertIn("resolveSpaceColor({ id: a.space, name: a.space_name }, spaceColors, t)", patched)
        self.assertIn("resolveAgentColor(a.program, t, spaceColor)", patched)
        self.assertIn("agentBadgeStyle(agentColor, t", patched)
        self.assertIn("icon(a.program, 13.5, agentColor)", patched)
        self.assertIn("const groupColor = g.space ? resolveSpaceColor", patched)
        self.assertIn('const machineAliases = shared("machine.aliases");', patched)
        self.assertIn("machineDisplayName(machine, machineAliases)", patched)
        self.assertIn("applyOrder(bodyGroups, savedSpaceOrder, (g) => g.space)", patched)
        self.assertIn("finishGroupDrag", patched)
        self.assertIn("on_window_mouse_up", patched)
        self.assertIn("const liveKidsByParent = new Map();", patched)
        self.assertIn("this.tree(liveKidsByParent, addr)", patched)
        self.assertIn("getTree(a.address)", patched)
        self.assertIn('localStorage.getItem("agents.folded")', patched)
        self.assertIn('localStorage.setItem("agents.folded"', patched)
        self.assertIn("createLfuTracker(localStorage, !checking())", patched)
        self.assertIn("selectLfuTopN(list", patched)
        self.assertIn('id("ag-lfu-toggle")', patched)
        self.assertIn('id("ag-lfu-more")', patched)
        self.assertIn('const nextSort = sort.id === "grouped" ? "priority" : "grouped";', patched)
        self.assertIn('setShared("agents.sort", nextSort);', patched)
        self.assertIn('id("ag-sort")', patched)
        self.assertIn("renderSortMenu(this.sortMenuState, t)", patched)
        self.assertIn("releaseSortMenuState(this.sortMenuState)", patched)

    def test_patch_chrome_refines_sidebar_brand_and_footer(self):
        upstream = HERDR_HOME / "mods/workspace-chrome/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr workspace-chrome mod not found")
        source = upstream.read_text().replace("mods/workspace-chrome/", "mods/sidebar-chrome/")
        patched = patch_chrome(source)
        self.assertIn(".text_size(12.5)", patched)
        self.assertIn(".text_size(13)", patched)
        self.assertIn(".size(26)", patched)
        self.assertIn(".size(5.5).rounded_full().bg(t.accent)", patched)
        if "const { app, mode } = updates();" in source:
            self.assertIn("const { app, mode } = updates();", patched)

    def test_patch_chrome_supports_legacy_0118_and_rejects_unknown_drift(self):
        legacy = '''
return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      const ready = div().size(6).rounded_full().bg(t.accent);
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)
    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/sidebar-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" }))))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), el => el.child(this.button("sidebar-toggle", svg("mods/sidebar-chrome/sidebar.svg").size(15), toggleSidebar)));
'''
        patched = patch_chrome(legacy)
        self.assertIn("const ready = div().size(5.5).rounded_full().bg(t.accent);", patched)
        self.assertIn(".text_size(12.5)", patched)
        with self.assertRaises(ValueError):
            patch_chrome(legacy.replace("const ready = div().size(6)", "const unknown = div().size(6)"))

    def test_patch_chrome_supports_legacy_and_0_1_21_footer_variants(self):
        button_line = 'return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))'
        header_block = '''    return h_flex().size_full().bg(t.chrome).pl(collapsed ? 6 : 14).pr(10).gap(4).items_center().text_size(13.5)
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(76))
      .when(!collapsed, el => el.child(h_flex().flex_1().gap(8).items_center().child(image("frame/welcome/herdr.png").size(20).rounded(5)).child(div().font_semibold().text_color(t.foreground).child("Herdr"))))
      .when(!collapsed, el => el.child(this.button("search", svg("mods/sidebar-chrome/search.svg").size(15), () => run("mod.open", { name: "picker" }))))
      // On the macOS rail the traffic lights fill the row; the agents list's » unfolds it.
      .when(!(collapsed && window()?.platform === "macos"), el => el.child(this.button("sidebar-toggle", svg("mods/sidebar-chrome/sidebar.svg").size(15), toggleSidebar)));'''
        row_block = '''      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .when(collapsed, el => el.relative().w(32).px(0).justify_center().tooltip(label))
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/sidebar-chrome/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));'''
        footer_tail = '      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(13)'

        legacy_source = "\n".join([
            button_line,
            row_block,
            "      const ready = div().size(6).rounded_full().bg(t.accent);",
            footer_tail,
            header_block,
        ])
        patched_legacy = patch_chrome(legacy_source)
        self.assertIn("const ready = div().size(5.5).rounded_full().bg(t.accent);", patched_legacy)
        self.assertIn(".py(5).gap(2).text_size(12.5)", patched_legacy)

        v0121_source = "\n".join([
            button_line,
            row_block,
            "      const { app, mode } = updates();",
            "      const dot = div().size(6).rounded_full().bg(t.accent);",
            footer_tail,
            header_block,
        ])
        patched_v0121 = patch_chrome(v0121_source)
        self.assertIn("const { app, mode } = updates();", patched_v0121)
        self.assertIn("const dot = div().size(5.5).rounded_full().bg(t.accent);", patched_v0121)
        self.assertIn(".py(5).gap(2).text_size(12.5)", patched_v0121)

        with self.assertRaises(ValueError):
            patch_chrome(button_line + "\n" + header_block)

    def test_patch_status_removes_branch_agents_and_adds_shortcuts_button(self):
        upstream = HERDR_HOME / "mods/workspace-status/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr workspace-status mod not found")
        patched = patch_status(upstream.read_text())
        self.assertNotIn('label("branch", space.branch)', patched)
        self.assertNotIn('${list.length} ${list.length === 1 ? "agent" : "agents"}', patched)
        self.assertNotIn('this.hint(t)', patched)
        self.assertIn('id("cloud-sync-open")', patched)
        self.assertIn('.child("Cloud Sync")', patched)
        self.assertIn('mod: "cloud-sync"', patched)
        self.assertIn('id("mods-update-check")', patched)
        self.assertLess(patched.index('id("cloud-sync-open")'), patched.index('id("mods-update-check")'))
        self.assertIn('.child("Mods Updates")', patched)
        self.assertIn('mod: "mods-updater"', patched)
        self.assertIn('id("shortcuts-help")', patched)
        self.assertIn('.child("Shortcuts")', patched)
        self.assertIn("shortcutsHelp: true", patched)
        self.assertIn("renderShortcutsDialog", patched)
        self.assertIn('const machineAliases = shared("machine.aliases");', patched)
        self.assertIn("machineDisplayName(space?.machine, machineAliases)", patched)
        self.assertIn("status-machine-reconnect", patched)
        self.assertIn("dialActiveMachine(", patched)
        self.assertNotIn("const list = agents();", patched)

    def test_patch_tabs_snapshots_panes_once_per_render(self):
        upstream = HERDR_HOME / "mods/tabs/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr tabs mod not found")
        patched = patch_tabs(upstream.read_text())
        self.assertIn("const allPanes = panes();", patched)
        self.assertIn("const lead = leadByTab.get(c.id);", patched)
        self.assertIn("const filesActive = isFilesPaneActive(selected, allPanes);", patched)
        self.assertIn("const changesActive = isChangesTabActive(selected, allPanes);", patched)
        self.assertIn("activeTabAccentStyle(spaceColor, t)", patched)
        self.assertIn("resolveAgentColor(program, t, spaceColor)", patched)
        self.assertNotIn("panes().find(p => p.tab === c.id", patched)

    def test_patch_picker_displays_machine_aliases(self):
        upstream = HERDR_HOME / "mods/picker/main.js"
        if not upstream.is_file():
            self.skipTest("Installed Herdr picker mod not found")
        patched = patch_picker(upstream.read_text())
        self.assertIn('const machineAliases = shared("machine.aliases");', patched)
        self.assertIn('machineDisplayName(r.machine, machineAliases)', patched)

    def test_patch_sheet_side_supports_machine_aliases(self):
        sheet_side = HERDR_HOME / "mods/sheet-side"
        if not (sheet_side / "main.js").is_file():
            self.skipTest("Installed Herdr sheet-side mod not found")
        patched_main = patch_sheet_side_main((sheet_side / "main.js").read_text())
        patched_spaces = patch_sheet_side_spaces((sheet_side / "spaces.js").read_text())
        patched_menus = patch_sheet_side_menus((sheet_side / "menus.js").read_text())
        patched_agents = patch_sheet_side_agents((sheet_side / "agents.js").read_text())
        self.assertIn("renameMachineDialog", patched_main)
        self.assertIn("renderMachineAliasDialog", patched_main)
        self.assertIn('mod: "sheet-side-aliases"', patched_main)
        self.assertIn("renameMachineDialog", patched_spaces)
        self.assertIn("machineDisplayName(m, aliases)", patched_spaces)
        self.assertIn("machineDisplayName(name, aliases)", patched_menus)
        self.assertIn("machineDisplayName(machine, aliases ?? readMachineAliases())", patched_agents)
        self.assertIn("applyOrder([null, ...remote], savedMachineOrder, machineOrderKey)", patched_spaces)
        self.assertIn("finishMachineDrag", patched_spaces)
        self.assertIn("timeout: 5000", patched_spaces)
        self.assertIn("this.machineBackoff", patched_spaces)
        self.assertIn("this.inFlightByMachine", patched_spaces)
        self.assertIn("machine-reconnect-", patched_spaces)
        self.assertIn("dialMachine(", patched_spaces)
        self.assertIn("machines-reconnect-all", patched_main)
        self.assertIn("applyOrder(bodyGroups, savedSpaceOrder, g => g.space)", patched_agents)
        self.assertIn("finishGroupDrag", patched_agents)
        self.assertIn('localStorage.getItem("agents.folded")', patched_agents)
        self.assertIn("selectLfuTopN([...pinned, ...rest]", patched_agents)
        self.assertIn('id("sheet-lfu-more")', patched_agents)
        self.assertIn('id("sheet-agent-lfu")', patched_main)
        self.assertIn('const nextSort = grouped ? "priority" : "grouped";', patched_main)
        self.assertIn('setShared("agents.sort", nextSort);', patched_main)
        self.assertIn('.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openSortMenu(); });', patched_main)
        self.assertIn("renderSortMenu(this.sortMenuState, t)", patched_main)
        self.assertIn("releaseSortMenuState(this.sortMenuState)", patched_main)


if __name__ == "__main__":
    unittest.main()
