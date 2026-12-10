// Adapted from Herdr 0.1.21, crates/herdr-shell/src/syntax.rs (Apache-2.0).
// Upstream 68723d07aba8ce0413e67e716d6a81e73c5e4e39; keep the grammar and
// semantic scope precedence identical to the installed EditorState.
use std::{collections::HashMap, sync::LazyLock};
use syntect::{
    parsing::{ParseState, Scope, ScopeStack, SyntaxSet},
    util::LinesWithEndings,
};
static SYNTAX_SET: LazyLock<SyntaxSet> = LazyLock::new(SyntaxSet::load_defaults_newlines);
pub fn highlight(language: &str, text: &str) -> Vec<(usize, usize, &'static str)> {
    let mut spans: Vec<(usize, usize, &str)> = Vec::new();
    if let Some(syntax) = SYNTAX_SET
        .find_syntax_by_token(&language)
        .or_else(|| SYNTAX_SET.find_syntax_by_extension(&language))
    {
        let mut parser = ParseState::new(syntax);
        let mut scopes = ScopeStack::new();
        let mut names = HashMap::new();
        let mut offset = 0;
        for line in LinesWithEndings::from(&text) {
            if let Ok(operations) = parser.parse_line(line, &SYNTAX_SET) {
                let mut cursor = 0;
                for (index, operation) in operations {
                    let width = line[cursor..index].encode_utf16().count();
                    if width > 0 {
                        let kind = scopes.scopes.iter().rev().find_map(|scope| {
                            *names
                                .entry(*scope)
                                .or_insert_with(|| semantic_name(*scope, syntax.name == "Markdown"))
                        });
                        if let Some(kind) = kind {
                            if spans.len() < 60_000 {
                                spans.push((offset, offset + width, kind));
                            }
                        }
                    }
                    offset += width;
                    let _ = scopes.apply(&operation);
                    cursor = index;
                }
                let width = line[cursor..].encode_utf16().count();
                let kind = scopes.scopes.iter().rev().find_map(|scope| {
                    *names
                        .entry(*scope)
                        .or_insert_with(|| semantic_name(*scope, syntax.name == "Markdown"))
                });
                if width > 0 {
                    if let Some(kind) = kind {
                        if spans.len() < 60_000 {
                            spans.push((offset, offset + width, kind));
                        }
                    }
                }
                offset += width;
            } else {
                offset += line.encode_utf16().count();
            }
        }
    }

    spans
}
fn semantic_name(scope: Scope, markdown: bool) -> Option<&'static str> {
    let scope = scope.build_string();
    // Other grammars, including reStructuredText, use the same markup prefixes.
    if markdown && let Some(name) = markup_name(&scope) {
        return Some(name);
    }
    let name = if scope.starts_with("comment") {
        "comment"
    } else if scope.starts_with("constant.character.escape") {
        "string.escape"
    } else if scope.starts_with("string") {
        "string"
    } else if scope.starts_with("constant.numeric") {
        "number"
    } else if scope.starts_with("constant.language.boolean") {
        "boolean"
    } else if scope.starts_with("keyword.operator") {
        "operator"
    } else if scope.starts_with("keyword") || scope.starts_with("storage") {
        "keyword"
    } else if scope.starts_with("entity.name.function") || scope.starts_with("support.function") {
        "function"
    } else if scope.starts_with("entity.name.type")
        || scope.starts_with("entity.name.class")
        || scope.starts_with("support.type")
    {
        "type"
    } else if scope.starts_with("variable") {
        "variable"
    } else if scope.starts_with("constant") {
        "constant"
    } else if scope.starts_with("punctuation") {
        "punctuation"
    } else {
        return None;
    };
    Some(name)
}

/// HERDR: Markdown's scopes, so a Markdown editor shows its structure. A marker
/// (`#`, `**`, a list bullet) takes its construct's name rather than
/// `punctuation`, the way VS Code colors it. Lists and links name only their
/// marker and URL: the list item's own text stays plain.
fn markup_name(scope: &str) -> Option<&'static str> {
    const NAMES: &[(&[&str], &str)] = &[
        (
            &["markup.heading", "punctuation.definition.heading"],
            "heading",
        ),
        (&["markup.bold", "punctuation.definition.bold"], "strong"),
        (
            &["markup.italic", "punctuation.definition.italic"],
            "emphasis",
        ),
        (&["markup.raw", "punctuation.definition.raw"], "code"),
        (
            &["markup.quote", "punctuation.definition.blockquote"],
            "quote",
        ),
        (
            &[
                "markup.list.numbered.bullet",
                "markup.list.unnumbered.bullet",
                "punctuation.definition.list_item",
            ],
            "list",
        ),
        (&["markup.underline.link"], "link"),
    ];
    NAMES
        .iter()
        .find(|(prefixes, _)| prefixes.iter().any(|prefix| scope.starts_with(prefix)))
        .map(|(_, name)| *name)
}
