"""Build the local Syntect tokenizer. Rust/Cargo is needed only at install/build time."""
from pathlib import Path
import argparse
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def build_syntax():
    cargo = shutil.which('cargo')
    if not cargo:
        raise SystemExit('Building the native file-find tokenizer requires Rust/Cargo on this computer.')
    subprocess.run([cargo, 'build', '--release', '--locked', '--manifest-path',
                    str(ROOT / 'tools/syntax/Cargo.toml')], check=True)
    return ROOT / 'tools/syntax/target/release/herdr-syntax'


def install_syntax(home, backup):
    # Validate ownership before compiling or touching the running installation.
    destination = home / 'bin/herdr-syntax'
    marker = home / 'bin/.herdr-syntax-owned'
    if destination.exists() and not marker.exists():
        raise SystemExit('herdr-syntax name already taken; refusing to overwrite')
    binary = build_syntax()
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        (backup / 'bin').mkdir(parents=True, exist_ok=True)
        shutil.copy2(destination, backup / 'bin/herdr-syntax')
    staged = destination.with_name('.herdr-syntax.install')
    shutil.copy2(binary, staged)
    staged.chmod(0o755)
    staged.replace(destination)
    marker.write_text('herdr-code-search\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    print(build_syntax())
