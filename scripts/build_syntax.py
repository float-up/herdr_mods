"""Rebuild the vendored GPUI syntax tokenizer (development only; requires npm)."""
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

VERSION = '11.11.1'
BUNDLER = '0.25.0'
LANGUAGES = (
    'c', 'cpp', 'python', 'javascript', 'typescript', 'json', 'yaml', 'bash',
    'go', 'rust', 'java', 'sql', 'xml', 'css', 'markdown', 'diff', 'ini',
    'makefile', 'csharp', 'swift', 'dockerfile',
)
DEST = Path(__file__).resolve().parents[1] / 'mods/code-search-files'


def main():
    with tempfile.TemporaryDirectory(prefix='herdr-syntax-') as temporary:
        work = Path(temporary)
        subprocess.run(['npm', 'pack', f'highlight.js@{VERSION}', '--pack-destination', str(work), '--silent'], check=True)
        with tarfile.open(work / f'highlight.js-{VERSION}.tgz') as archive:
            for member in archive.getmembers():
                if not member.isfile() or not member.name.startswith('package/') or '..' in Path(member.name).parts:
                    continue
                target = work / member.name
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.extractfile(member) as source, target.open('wb') as output:
                    shutil.copyfileobj(source, output)
        entry = ["import hljs from './package/lib/core.js';"]
        for i, language in enumerate(LANGUAGES):
            entry += [f"import lang{i} from './package/lib/languages/{language}.js';",
                      f"hljs.registerLanguage('{language}', lang{i});"]
        entry.append('export default hljs;')
        (work / 'entry.js').write_text('\n'.join(entry))
        subprocess.run(['npx', '--yes', f'esbuild@{BUNDLER}', str(work / 'entry.js'), '--bundle', '--minify',
                        '--platform=neutral', '--format=esm', '--target=es2020',
                        f'--banner:js=// highlight.js {VERSION}; BSD-3-Clause. See syntax-LICENSE.txt. Rebuild: python3 scripts/build_syntax.py',
                        f'--outfile={DEST / "syntax-vendor.js"}'], check=True)
        shutil.copy2(work / 'package/LICENSE', DEST / 'syntax-LICENSE.txt')


if __name__ == '__main__':
    main()
