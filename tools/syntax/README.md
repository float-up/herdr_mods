# Native file-find syntax

This local, one-request helper uses **Syntect 5.3.0**, its default newline grammars,
and the semantic scope precedence from Herdr App **0.1.21**
(`herdrdev/herdr-app@68723d07aba8ce0413e67e716d6a81e73c5e4e39`,
`crates/herdr-shell/src/syntax.rs`, Apache-2.0). `src/highlight.rs` is adapted
from that implementation. Dependencies and grammar version are pinned in
`Cargo.lock`; Syntect includes its grammar licenses in the crate distribution.

Build with `python3 scripts/build_syntax.py` (Rust/Cargo on the local development
machine). The installer publishes the executable to `HERDR_APP_HOME/bin` with
ownership checks and a backup; remote machines need no changes. No Node, Wasm
runtime, package downloads or build tools are used during search.

The helper accepts one authenticated loopback HTTP request containing the editor's
in-memory text and language, and exits after replying. It never reads the source
path, writes source text, or starts a persistent service. Start/connection timeout
is 4 seconds, I/O timeout 3 seconds, and Herdr's process timeout 15 seconds.
Inputs are limited to 1 MiB UTF-8 text and results to 60,000 ordered UTF-16 spans.
`--stdio` is the equivalent bounded test interface.

Use the same language alias function and retained palette as EditorState. Do not
add language-specific corrections to approximate another parser. When Herdr
changes its Syntect version, grammars or scope resolver, update this pinned
adapter and compare real editor/search screenshots before publishing it.
