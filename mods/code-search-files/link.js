// Terminal Cmd/Ctrl-click file link handler for local and SSH terminals.
import { spaces, panes, focused, run, setShared, exec } from 'herdr';
import { openInEditor, editorToken, parentDirOf } from './editor-router.js';
import { resolveLinkClick, isNonTextFile } from './link-model.js';

const PROBE_SH = [
  'p=$1',
  'case "$p" in',
  '  "~") p="$HOME" ;;',
  '  "~/"*) p="$HOME/${p#~/}" ;;',
  'esac',
  'if [ -d "$p" ]; then',
  '  printf "d\\n%s" "$(cd "$p" 2>/dev/null && pwd -P || printf "%s" "$p")"',
  'elif [ -f "$p" ] || [ -L "$p" ]; then',
  '  d=$(dirname "$p"); b=$(basename "$p")',
  '  printf "f\\n%s/%s" "$(cd "$d" 2>/dev/null && pwd -P || printf "%s" "$d")" "$b"',
  'else',
  '  exit 1',
  'fi',
].join('\n');

async function probePath(path, machine, cwd) {
  try {
    const res = await exec('sh', ['-c', PROBE_SH, 'herdr-link', path], {
      on: machine,
      cwd: cwd || undefined,
      timeout: 3000,
    });
    if (res.code !== 0 || !res.stdout) return null;
    const nl = res.stdout.indexOf('\n');
    if (nl <= 0) return null;
    const kind = res.stdout.slice(0, nl) === 'd' ? 'dir' : 'file';
    const resolved = res.stdout.slice(nl + 1).replace(/\/+$/, '') || '/';
    return { kind, path: resolved };
  } catch {
    return null;
  }
}

export async function handleLink(click) {
  const parsed = resolveLinkClick(click);
  if (!parsed) return 'pass';

  let targetPath = parsed.path;
  let kind = 'file';

  if (parsed.needsRemoteResolve) {
    const probed = await probePath(parsed.path, parsed.machine, parsed.cwd);
    if (!probed) return 'pass';
    targetPath = probed.path;
    kind = probed.kind;
    if (kind === 'file' && isNonTextFile(targetPath)) return 'pass';
  } else {
    const probed = await probePath(parsed.path, null, parsed.cwd);
    if (probed) {
      targetPath = probed.path;
      kind = probed.kind;
    }
  }

  const result = openInEditor({
    id: editorToken(),
    action: 'open',
    kind,
    path: targetPath,
    cwd: kind === 'dir' ? targetPath : (parsed.cwd || parentDirOf(targetPath) || '/'),
    on: parsed.machine,
    space: parsed.space,
    tab: parsed.tab,
    pane: parsed.pane,
    line: kind === 'file' ? parsed.line : null,
    column: kind === 'file' ? parsed.column : null,
    focus: true,
    showTree: kind === 'dir',
  }, { spaces, panes, focused, run, setShared });

  return result.ok ? 'handled' : 'pass';
}
