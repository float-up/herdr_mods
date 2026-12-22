"""Install Cupertino Studio themes and apply floating-sheet layout polish safely."""
import json
from pathlib import Path
import shutil

THEME_FILES = ("cupertino-dark.json", "cupertino-light.json")
THEME_PAIR = {"light": "cupertino-light", "dark": "cupertino-dark"}
OWNED_MARKER = ".herdr-code-search-themes.json"
CORNERS_11 = {"radii": [11, 11, 11, 11], "outside": "chrome"}

PREVIEW_SVG = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">'
    '<rect width="640" height="400" rx="14" fill="#141518"/>'
    '<circle cx="24" cy="24" r="5" fill="#ff5f57"/>'
    '<circle cx="40" cy="24" r="5" fill="#febc2e"/>'
    '<circle cx="56" cy="24" r="5" fill="#28c840"/>'
    '<rect x="14" y="48" width="122" height="24" rx="6" fill="#1f2d28"/>'
    '<rect x="14" y="53" width="3" height="14" rx="1.5" fill="#45cc84"/>'
    '<rect x="24" y="53" width="14" height="14" rx="4" fill="#45cc84" opacity="0.28"/>'
    '<rect x="24" y="80" width="14" height="14" rx="4" fill="#5b9dff" opacity="0.28"/>'
    '<rect x="44" y="83" width="82" height="8" rx="4" fill="#2d3039"/>'
    '<rect x="24" y="102" width="14" height="14" rx="4" fill="#f0a356" opacity="0.28"/>'
    '<rect x="44" y="105" width="72" height="8" rx="4" fill="#272a31"/>'
    '<rect x="24" y="124" width="14" height="14" rx="4" fill="#a58bff" opacity="0.28"/>'
    '<rect x="44" y="127" width="64" height="8" rx="4" fill="#272a31"/>'
    '<rect x="150" y="14" width="104" height="24" rx="7" fill="#272a31" stroke="#45cc84" stroke-opacity="0.45"/>'
    '<rect x="160" y="36" width="84" height="2" rx="1" fill="#45cc84"/>'
    '<rect x="262" y="18" width="64" height="16" rx="5" fill="#202227"/>'
    '<rect x="150" y="48" width="322" height="328" rx="11" fill="#1b1c20" stroke="#2d3039"/>'
    '<rect x="480" y="48" width="146" height="328" rx="11" fill="#1b1c20" stroke="#2d3039"/>'
    '<rect x="168" y="72" width="140" height="9" rx="4" fill="#f0f2f5" opacity="0.85"/>'
    '<rect x="168" y="92" width="212" height="8" rx="4" fill="#969dab" opacity="0.55"/>'
    '<rect x="168" y="110" width="176" height="8" rx="4" fill="#5b9dff" opacity="0.65"/>'
    '<rect x="168" y="128" width="244" height="8" rx="4" fill="#45cc84" opacity="0.55"/>'
    '</svg>'
)


def _find(node, node_id):
    if not isinstance(node, dict):
        return None
    if node.get("id") == node_id:
        return node
    for child in node.get("children", []):
        found = _find(child, node_id)
        if found is not None:
            return found
    return None


def _load_owned(marker_path):
    if not marker_path.is_file():
        return set()
    try:
        data = json.loads(marker_path.read_text())
        if isinstance(data, list):
            return {item for item in data if isinstance(item, str)}
    except Exception:
        pass
    return set()


def install_themes(repo_root, home, backup_dir=None):
    """Install repo themes into HERDR_APP_HOME/themes with ownership and backup guards."""
    src_dir = Path(repo_root) / "themes"
    dest_dir = Path(home) / "themes"
    dest_dir.mkdir(parents=True, exist_ok=True)
    marker_path = dest_dir / OWNED_MARKER
    owned = _load_owned(marker_path)
    installed = []

    for filename in THEME_FILES:
        src = src_dir / filename
        if not src.is_file():
            raise FileNotFoundError(f"Missing theme source file: {src}")
        # Validate JSON before touching HERDR_APP_HOME.
        json.loads(src.read_text())
        dest = dest_dir / filename
        if dest.exists() and filename not in owned:
            if dest.read_text() != src.read_text():
                raise SystemExit(
                    f"Theme {filename} already exists and is not owned by herdr-mods; refusing to overwrite"
                )
        if dest.exists() and backup_dir is not None:
            theme_backup = Path(backup_dir) / "themes"
            theme_backup.mkdir(parents=True, exist_ok=True)
            shutil.copy2(dest, theme_backup / filename)
        shutil.copy2(src, dest)
        owned.add(filename)
        installed.append(dest)

    marker_path.write_text(json.dumps(sorted(owned), indent=2) + "\n")
    return installed


def _is_cupertino_theme(value):
    if value in ("cupertino-dark", "cupertino-light"):
        return True
    if isinstance(value, dict):
        return value.get("light") == "cupertino-light" and value.get("dark") == "cupertino-dark"
    return False


def apply_cupertino_layout(tree, *, home=None, force_theme=False):
    """Refine a main-code-search layout tree to the macOS floating-sheet Cupertino Studio look.

    Preserves `files`, `panel-body`, `panel`, `sidebar`, `tabs`, `work-body`, `main`, `status` IDs.
    Returns True if the layout tree was modified.
    """
    before = json.dumps(tree, sort_keys=True)

    current_theme = tree.get("theme")
    if force_theme or current_theme in (None, "") or _is_cupertino_theme(current_theme):
        tree["theme"] = dict(THEME_PAIR)

    # Unify window frame chrome and remove redundant vertical divider between sidebar & sheet.
    tree["background"] = "chrome"
    tree.pop("divider", None)

    # Give the major SPACES / AGENTS split an interactive full-bleed divider.
    sidebar_lists = _find(tree, "sidebar-lists")
    if sidebar_lists is not None:
        sidebar_lists["divider"] = {
            "width": 1,
            "color": "border",
            "hover": "accent",
            "active": "accent",
        }

    # Align top chrome horizon: brand (46px) and tabs (46px).
    tabs_node = _find(tree, "tabs")
    if tabs_node and isinstance(tabs_node.get("size"), dict):
        tabs_node["size"]["px"] = 46

    # Floating inset sheet geometry for work-body, main panes, and Files/Changes panel.
    work_body = _find(tree, "work-body")
    if work_body is not None:
        work_body["padding"] = [0, 10]
        work_body["gap"] = 8

    main_node = _find(tree, "main")
    if main_node is not None:
        main_node["background"] = "chrome"
        pane = main_node.get("content", {}).get("pane")
        if isinstance(pane, dict):
            pane.pop("radius", None)
            pane["corners"] = dict(CORNERS_11)
            pane["background"] = "background"
            pane["border"] = {"width": 1, "color": "border"}
            pane["focus"] = {"width": 1, "color": "accent"}
            pane["focus_lone"] = False
            pane["veil"] = 0.14
            pane["gap"] = 8
            pane["lone"] = True
            header = pane.get("header")
            if isinstance(header, dict):
                use_sheet_pane = home is None or (Path(home) / "mods" / "sheet-pane" / "main.js").is_file()
                if use_sheet_pane and header.get("content", {}).get("mod") in ("pane", "sheet-pane"):
                    header["content"] = {"mod": "sheet-pane"}
                    header["program_background"] = True
                    header["height"] = 32
                    header["reveal"] = "always"
                    header["position"] = "top"

    panel_node = _find(tree, "panel")
    if panel_node is not None:
        panel_node["background"] = "background"
        panel_node["corners"] = dict(CORNERS_11)

    status_node = _find(tree, "status")
    if status_node and isinstance(status_node.get("size"), dict):
        status_node["size"]["px"] = 26

    after = json.dumps(tree, sort_keys=True)
    return after != before
