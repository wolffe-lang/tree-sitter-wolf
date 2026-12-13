// tree-sitter-wolf — grammar for the wolf language (`.lu`, lupus).
//
// This is an independent reading of wolf-lang's spec/01-grammar.md
// (grammar/1, the [gram.*] anchors). The spec is the authority; the
// compiler's parser was deliberately not consulted (wolf-interp doctrine).
//
// Design notes, tied to spec anchors:
//
// [gram.lex.newline] — Go-adapted, last-token-only terminator insertion.
//   Modelled with an explicit newline token that is only *valid* where a
//   statement can end, while /\s/ stays in extras. Where the parser is
//   mid-rule (after a binary operator, `.`, `,`, `=`, an open delimiter)
//   no terminator token is valid, so the newline is consumed as trivia —
//   which reproduces the spec's insertion rule: trailing-style
//   continuations parse, leading-operator continuations do not, and the
//   innermost `(`/`[`/interpolation suppresses termination.
//   The one exception a token cannot see is wolf-lang#276's: no
//   terminator is inserted when the next token is `else`, past any
//   trivia. That lookahead is the external scanner's
//   (`_newline_before_else`); `newlineThenElse()` below is where the
//   grammar spends it. The terminator newline itself is external too
//   (`_newline`, tree-sitter-wolf#27): as an internal token beside `/\s/`
//   it made a comment right after a newline start at the previous line's
//   end (src/scanner.c, the newlines section).
//
// [gram.lex.str] — every plain string literal is an f-string. The string
//   rules re-enter full expression mode inside `{…}` (the lexer mode
//   stack falls out of tree-sitter's context-sensitive lexing), so
//   interpolations are real expression nodes and nest arbitrarily.
//   `{{`/`}}` are escape tokens; the first top-level `:` after the
//   interpolated expression begins the format spec ([gram.amb.fmtcolon]),
//   and format specs may themselves contain interpolations (`{n:>{w}}`).
//
// [gram.lex.str.multi] / [gram.lex.str.raw] — triple-quoted content and
//   raw-string fences need unbounded lookahead ("" is content, """ ends;
//   r##"…"## fences balance), so both live in the external scanner
//   (src/scanner.c) and terminate exactly.
//
// [gram.amb.structlit] — no-struct-literal positions (if/while condition,
//   match/for scrutinee, `in` headers) are resolved by GLR: the
//   struct-literal branch dies unless a body block still follows, and
//   `prec.dynamic` prefers the struct literal when both survive (the
//   same-line `Point { x }` case).
//
// [gram.amb.brackets] — `e[…]` is one postfix shape; indexing vs generic
//   application is not distinguished (that is sema's job, D29). The
//   index argument list also admits the type-only forms no expression
//   can spell (`List[handle Node]`, `channel[region]`, `fn(int) -> int`).
//
// Deliberate supersets (a highlighting grammar may be permissive, never
// narrower): comparison operators chain here (spec: parse error E0003);
// `;;` empty statements parse (E0002); comma rules in variant/arm lists
// are relaxed; `(mut x)` receivers parse detached from a `.` (E0210).

const PREC = {
  ELSE: 1,      // `expr else fallback` defaulting (tier 15, loosest)
  IF_BARE: 2,   // `if c then a else b`: the if's own else binds first
  IF_BRACED: 3, // `if c then { … }`: braces make the branch a block
  RANGE: 2,     // `..` `..=`, `^n` from-end endpoints (tier 14)
  OR: 3,        // `||`
  AND: 4,       // `&&`
  COMPARE: 5,   // `==` `!=` `<` `>` `<=` `>=` `<=>`
  BITOR: 6,     // `|`
  BITXOR: 7,    // `^`
  BITAND: 8,    // `&`
  SHIFT: 9,     // `<<` `>>`
  ADD: 10,
  MUL: 11,
  CAST: 12,     // `as`
  UNARY: 13,    // `!` `-` `&` `&mut` `*` `move` `copy` `shared` `freeze`
  POSTFIX: 15,  // call, index/generic-apply, member, postfix `?`
};

function commaSep1(rule) {
  return seq(rule, repeat(seq(',', rule)), optional(','));
}

function commaSep(rule) {
  return optional(commaSep1(rule));
}

// [gram.lex.newline] + wolf-lang#276 (ruled 2026-09-09, retiring E0005):
// no terminator is inserted at a newline when the next token is `else`.
// `}` newline `else {` is `} else {`, `f()` newline `else 0` is
// `f() else 0`, and `if c then a` newline `else b` is the bare two-way
// `if`. Which `else` it is, the binding decides ([gram.amb.else]); the
// line never does.
//
// The lookahead is one token but reaches past trivia (blank lines,
// comments), which no regex token can do, so the newline in this
// position is the external scanner's `_newline_before_else`. The scanner
// lexes the terminator `_newline` too, and decides between the two at the
// newline: `_newline_before_else` exactly when `else` follows, `_newline`
// otherwise — one reading, no GLR fork on every line in the file.
function newlineThenElse($) {
  return seq(optional($._newline_before_else), 'else');
}

module.exports = grammar({
  name: 'wolf',

  word: $ => $.identifier,

  // [gram.inv.kw] + [gram.lex.ident] ("Identifiers that collide with
  // reserved keywords do not parse") — tree-sitter-wolf#20. Keywords
  // extracted through `word` are CONTEXTUAL by default: a keyword lexes
  // as `identifier` in any state that does not expect it. For the two
  // mode keywords that was wrong in a way a reader can see: `take` and
  // `mut` are keywords to the compiler in every position, but here
  // `x = take (v)` parsed as a call to a function named `take`, and
  // `let take = 1` bound it. Reserving them makes the lexer return the
  // keyword in every state, so a spelling outside a mode position is an
  // ERROR, as it is E0201 in the compiler.
  //
  // The one position a reserved word IS a name is member position
  // (`member ::= IDENT | INT | reserved_kw`, "keyword-transparent"):
  // `xs.take(2)`, `p.mut`. `field_expression` opts out with the empty
  // `member` set.
  //
  // Only the two MODE keywords are reserved here (#20's scope). The other
  // 48 words of `reserved_kw` stay contextual as before: permissive, which
  // the header allows, and widening the set is its own measured change.
  reserved: {
    global: _ => ['take', 'mut'],
    member: _ => [],
  },

  extras: $ => [/\s/, $.line_comment, $.doc_comment],

  externals: $ => [
    $._multiline_string_content,
    $._raw_string_start,
    $._raw_string_content,
    $._raw_string_end,
    $._newline_before_else,
    $._error_item_keyword,
    // [gram.lex.newline]'s terminator (tree-sitter-wolf#27): lexed by the
    // scanner, so where no terminator is valid a newline is plain trivia.
    $._newline,
    $._error_sentinel,
  ],

  conflicts: $ => [
    // `fn (` opens both a closure (expression) and a fn type where both
    // are admitted (index/type argument lists) — GLR forks, the branch
    // that cannot complete dies.
    [$.path, $.closure_parameter],
    [$.function_type, $.closure_parameters],
    // `ident` alone is a path (type/pattern/struct-literal name — the
    // [gram.amb.structlit] fork rides this) or a plain expression.
    [$.path, $._expression],
    // `()` in an argument-list position: unit expression vs unit type.
    [$.unit_type, $.unit_expression],
    // `xs[i] =` — the moded store's place (s182, [gram.expr.assign]) or
    // an ordinary place reduced to `_expression`. The token after `=`
    // decides: `take` keeps only the moded arm, anything else only the
    // plain one. The one conflict the arm adds.
    [$._expression, $.assignment_statement],
  ],

  rules: {
    // ================================================== unit [gram.item.unit]

    // The shebang rides the statement repeat: the spec confines it to
    // byte offset 0 ([gram.lex.shebang]), a constraint LR cannot see —
    // a mid-file `#!` line parses here (permissive; stray-byte tier).
    source_file: $ => repeat(
      choice($._terminator, $.shebang, $.inner_attribute, $._statement),
    ),

    // [gram.lex.shebang] — trivia line; only meaningful at offset 0,
    // and never when `[` follows the `#!`: `#![…]` is the file-wide
    // attribute opener ([gram.attr.index]).
    shebang: _ => token(/#!([^\[\r\n][^\r\n]*)?/),

    // ============================================ trivia [gram.lex.comment]

    line_comment: _ => token(prec(1, /\/\/[^\r\n]*/)),
    // `//!` inner doc (file/module header), `///` outer doc.
    doc_comment: _ => token(prec(2, /\/\/[\/!][^\r\n]*/)),

    // ======================================= terminators [gram.lex.newline]

    // `_newline` is external (the `externals` list; src/scanner.c's
    // newlines section): until tree-sitter-wolf#27 it was
    // `token(prec(1, /\r?\n/))` here.
    _terminator: $ => choice(';', $._newline),

    // ============================================ statements [gram.expr.block]

    _statement: $ => choice(
      $.function_item,
      $.struct_item,
      $.enum_item,
      $.type_item,
      $.trait_item,
      $.impl_item,
      $.use_declaration,
      $.import_c_declaration,
      $.let_declaration,
      $.var_declaration,
      $.const_declaration,
      $.extern_let_declaration,
      $.error_item,
      $.assignment_statement,
      $.defer_statement,
      $.assume_statement,
      $.expression_statement,
    ),

    expression_statement: $ => seq(repeat($.attribute), $._expression),

    // Assignment is a statement, not an expression [gram.expr.assign].
    // `place` is any expression; place-ness is sema's check, not grammar's.
    //
    // The second arm is the one moded store (s182, wolf-lang#438, v0.2.17):
    // a plain `=` whose place is a container element may spell `take` on
    // its right-hand side — `xs[i] = take v`, `m[k] = take v` — and
    // nowhere else in an assignment may a mode appear. `x = take v`,
    // `s.f = take v`, `xs[0].f = take v` and every compound operator's
    // right-hand side stay ERROR nodes, as they stay E0201 in the
    // compiler. The left is `index_expression` because that is exactly
    // the compiler's test (`crates/wolf_parse/src/exprs.rs`: plain `=`,
    // a `BracketApply` head, then `Kw(Take)`) — the one postfix bracket
    // shape of [gram.amb.brackets]; whether the bracket is a container is
    // sema's. `take` is a token of the statement, not an expression and
    // not a `parameter_mode` (which would admit `mut`), so it is an
    // anonymous token under a `mode` field: no new node type, and
    // highlights.scm already paints `"take"`.
    assignment_statement: $ => choice(
      seq(
        repeat($.attribute),
        field('left', $._expression),
        field('operator', choice(
          '=', '+=', '-=', '*=', '/=', '%=',
          '&=', '|=', '^=', '<<=', '>>=',
        )),
        field('right', $._expression),
      ),
      // No dynamic precedence: tl13 needed `prec.dynamic(1, …)` here while
      // `take` was contextual, because `xs[0] = take (v)` also read as a
      // call `take(v)` and GLR picked the call inside a block. With `take`
      // reserved (#20, the `reserved` sets above) the call reading cannot
      // start, so the moded arm is the only one.
      seq(
        repeat($.attribute),
        field('left', $.index_expression),
        field('operator', '='),
        field('mode', 'take'),
        field('right', $._expression),
      ),
    ),

    defer_statement: $ => seq(
      repeat($.attribute),
      choice('defer', 'errdefer'),
      $._expression,
    ),

    // Unsafe-tier statement; legal anywhere in the grammar for recovery
    // quality (D22) — sema confines it to `unsafe`.
    assume_statement: $ => seq(
      'assume',
      'noalias',
      $._expression,
      repeat1(seq(',', $._expression)),
    ),

    // ================================================== items [gram.item]

    visibility_modifier: _ => seq('pub', optional(seq('(', 'pkg', ')'))),

    // -------------------------------------------- imports [gram.item.use]

    use_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'use',
      $.use_path,
      optional(seq('as', field('alias', $.identifier))),
    ),

    use_path: $ => seq(
      $.identifier,
      repeat(seq('.', $.identifier)),
      optional(seq('.', $.use_group)),
    ),

    use_group: $ => seq('{', commaSep1($.identifier), '}'),

    import_c_declaration: $ => seq(
      repeat($.attribute),
      'import',
      'c',
      field('header', $.string_literal),
    ),

    // ------------------------------------------ functions [gram.item.fn]

    function_item: $ => prec.right(seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      repeat($.function_qualifier),
      'fn',
      field('name', $.identifier),
      optional(field('type_parameters', $.generic_parameters)),
      field('parameters', $.parameters),
      optional(seq('->', field('return_type', $._type))),
      optional(field('body', $.block)),   // bodyless: extern / trait member
    )),

    function_qualifier: $ => choice(
      'comptime',
      seq('extern', $.string_literal),
      'export',
    ),

    generic_parameters: $ => seq('[', commaSep1($.generic_parameter), ']'),

    generic_parameter: $ => seq(
      field('name', $.identifier),
      optional(seq(':', field('bound', $._generic_bound))),
    ),

    _generic_bound: $ => choice(
      alias('type', $.type_keyword),   // `T: type` — comptime type param
      $.trait_bound,
    ),

    trait_bound: $ => seq($.path, repeat(seq('+', $.path))),

    parameters: $ => seq('(', commaSep($._parameter), ')'),

    _parameter: $ => choice($.parameter, $.self_parameter, $.variadic_parameter),

    // `extern "c" fn printf(fmt: *u8, ...) -> i32` (s263, wolf-lang
    // `5adf3d91`, v0.2.36; [abi.c.variadic.syntax]): a C membrane's list may
    // end in `, ...`. The EBNF's production is
    // `params ::= param (',' param)* (',' '...' | ','?)`, and the clause puts
    // every other placement — `(n: i32, ..., last: i32)`, a lone `(...)`, an
    // ordinary `fn` with one — at E0822, a membrane-tier refusal, not a
    // parse-tier one. So, as with comparison chains, the grammar takes the
    // superset: the ellipsis is a member of any parameter list at any
    // position, with the list's trailing comma. "The ellipsis has no name,
    // type or passing mode", so a typed or moded one (`...: i32`, `mut ...`)
    // is no spelling here and stays an ERROR. One token, `...`, valid only
    // where a parameter may stand, where `..` and `..=` never are.
    variadic_parameter: _ => '...',

    parameter: $ => seq(
      optional($.parameter_mode),
      field('name', $.identifier),
      ':',
      field('type', $._type),
    ),

    // `self` is contextual: a keyword only in receiver position.
    self_parameter: $ => seq(
      optional($.parameter_mode),
      alias('self', $.self),
      optional($.view_set),
    ),

    // `mut self.{x, y}` — field-granular exclusivity.
    view_set: $ => seq('.', '{', commaSep1($.identifier), '}'),

    parameter_mode: _ => choice('mut', 'take'),

    // ------------------------------- bindings & constants [gram.item.let]

    // D63 comma groups: one keyword, several *complete* binders — each
    // with its own pattern, optional ascription, and initializer
    // (`var i = 0, c = 1`). Unambiguous by construction: every binder
    // has its own `=`, and wolf has no unparenthesized tuple
    // expressions, so a comma at statement depth begins the next binder.
    let_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'let',
      $.binder,
      repeat(seq(',', $.binder)),
    ),

    var_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'var',
      $.binder,
      repeat(seq(',', $.binder)),
    ),

    binder: $ => seq(
      field('pattern', $._pattern),
      optional(seq(':', field('type', $._type))),
      '=',
      field('value', $._expression),
    ),

    const_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'const',
      field('name', $.identifier),
      optional(seq(':', field('type', $._type))),
      '=',
      field('value', $._expression),
    ),

    // `extern "c" let NAME: T` (kw09, wolf-lang `231219b6`, v0.2.23;
    // [abi.link.extern]): a bodyless binding the link defines — its value
    // is the symbol's address, so sema wants a raw pointer type (E0821
    // otherwise; not the grammar's business). The EBNF's whole production:
    // `extern_let_item ::= 'extern' STRING 'let' IDENT ':' type TERM`,
    // reached through `item ::= attribute* visibility? bare_item`. It
    // shares the `extern STRING` prefix with `function_qualifier`; one
    // token of lookahead (`let` against `fn`/`comptime`/`export`/`extern`)
    // decides, so no conflict is declared.
    extern_let_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'extern',
      field('abi', $.string_literal),
      'let',
      field('name', $.identifier),
      ':',
      field('type', $._type),
    ),

    // ---------------------------------------------- types [gram.item.type]

    type_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'type',
      field('name', $.identifier),
      optional(field('type_parameters', $.generic_parameters)),
      '=',
      field('body', choice(
        $.struct_definition,
        $.enum_definition,
        $._type,               // includes `distinct T` via prefixed_type
      )),
    ),

    // `error IoErrors = {none, parse}` — s158 (wolf-lang#36),
    // [gram.item.error]. The name is TRANSPARENT: it is not a type and
    // has no identity a program can observe, so `-> int ! IoErrors` and
    // `-> int ! {none, parse}` are the same type. That is sema's; the
    // grammar just names a row.
    //
    // `error` is CONTEXTUAL, never reserved ([gram.inv.ctx]) — the
    // keyword only in item position with an IDENT and an `=` after it.
    // It rides `word: $ => $.identifier` the way `then` does, but it is
    // NOT the same situation and the difference is the whole risk here:
    // `then`'s admitting state (after a complete `if` condition) admits
    // no identifier at all, whereas statement start admits both this
    // keyword and `expression_statement`'s leading identifier. See the
    // `error` stays an identifier test in items.txt for what that
    // actually costs.
    error_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      alias($._error_item_keyword, 'error'),
      field('name', $.identifier),
      '=',
      field('row', $.error_row),
    ),

    struct_definition: $ => seq('struct', $.field_declaration_list),
    enum_definition: $ => seq('enum', $.enum_variant_list),

    // Item-level sugar: `struct Name { … }`, `enum Name { … }`.
    struct_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'struct',
      field('name', $.identifier),
      optional(field('type_parameters', $.generic_parameters)),
      field('body', $.field_declaration_list),
    ),

    enum_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'enum',
      field('name', $.identifier),
      optional(field('type_parameters', $.generic_parameters)),
      field('body', $.enum_variant_list),
    ),

    // Fields are newline-separated declarations, per-field `','?`.
    field_declaration_list: $ => seq('{', repeat($.field_declaration), '}'),

    field_declaration: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      field('name', $.identifier),
      ':',
      field('type', $._type),
      optional(','),
    ),

    // Variants are comma-punctuated alternatives (commas relaxed here).
    enum_variant_list: $ => seq(
      '{',
      repeat(seq($.enum_variant, optional(','))),
      '}',
    ),

    enum_variant: $ => seq(
      field('name', $.identifier),
      optional(seq('(', commaSep1($._type), ')')),
    ),

    // -------------------------------------- traits & impls [gram.item.trait]

    // s155 gave `trait` a second shape, the alias bound:
    //
    //   trait_item ::= 'trait' IDENT generics?
    //                  ('{' trait_member* '}' | '=' bound TERM?)
    //
    // `trait Num = Add + Sub + Mul` names every trait in its list. The
    // right-hand side is the same `bound ::= path ('+' path)*` a generic
    // parameter takes, so it is the same node; the optional TERM rides
    // the enclosing statement repeat, as every other `TERM?` item does.
    trait_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'trait',
      field('name', $.identifier),
      optional(field('type_parameters', $.generic_parameters)),
      choice(
        field('body', $.declaration_list),
        seq('=', field('bound', $.trait_bound)),
      ),
    ),

    impl_item: $ => seq(
      repeat($.attribute),
      optional($.visibility_modifier),
      'impl',
      optional(field('type_parameters', $.generic_parameters)),
      field('type', $._type),
      optional(seq('for', field('for_type', $._type))),
      field('body', $.declaration_list),
    ),

    declaration_list: $ => seq(
      '{',
      repeat(choice(
        $.function_item,
        $.type_item,
        $.const_declaration,
        $._terminator,
      )),
      '}',
    ),

    // --------------------------------------- attributes [gram.item.attr]

    attribute: $ => seq('#[', commaSep1($.attr_item), ']'),

    // [gram.attr.index] — the file-wide form (`#![index(1)]`). The
    // spec confines it to the top of the file (E0211 elsewhere), a
    // position this superset grammar does not enforce.
    inner_attribute: $ => seq('#![', commaSep1($.attr_item), ']'),

    attr_item: $ => seq(
      $.path,
      optional(choice(
        seq('(', commaSep($._attr_arg), ')'),
        seq('=', $._literal),
      )),
    ),

    _attr_arg: $ => choice($.attr_item, $._literal),

    // ================================================== types [gram.type]

    _type: $ => choice(
      $.type_path,
      $.error_union_type,
      $.rowed_type,
      $.aliased_error_type,
      $.prefixed_type,
      $.pointer_type,
      $.dyn_type,
      $.tuple_type,
      $.unit_type,
      $.function_type,
      alias('type', $.type_keyword),      // the type of types (comptime)
      alias('region', $.region_type),     // first-class regions (X4)
    ),

    type_path: $ => prec.right(seq($.path, optional(field('type_arguments', $.type_arguments)))),

    path: $ => prec.right(seq($.identifier, repeat(seq('.', $.identifier)))),

    // `!T` — error union with inferred private row (D30).
    error_union_type: $ => prec.right(1, seq('!', $._type)),

    // `T ! {row}` — postfix row, first-class in every type position;
    // nested rows flatten ([gram.type.row.flatten], D51).
    rowed_type: $ => prec.left(2, seq($._type, '!', $.error_row)),

    // `T ! IoErrors` — s158 (wolf-lang#36), the brace-less tail that
    // names an error set declared by an `error_item`. The ebnf gives it
    // its own alternative (`type '!' path`) beside `type '!' error_row`,
    // and this grammar mirrors the ebnf rather than wolfc's tree, which
    // lowers both to one `ErrorRow`. A distinct node is also what the
    // highlighter needs: the path here is a TYPE reference in type
    // position, not one of the tags a bare `! {…}` row entry spells.
    aliased_error_type: $ => prec.left(2, seq($._type, '!', $.path)),

    error_row: $ => seq(
      '{',
      optional(commaSep1(choice($.row_entry, alias('..', $.open_row)))),
      '}',
    ),

    row_entry: $ => seq(
      $.path,
      optional(seq('(', commaSep1($._type), ')')),
    ),

    // `shared Config`, `handle Node`, `weak Parent`, `distinct Song`.
    prefixed_type: $ => prec.right(seq(
      field('modifier', choice('shared', 'handle', 'weak', 'distinct')),
      $._type,
    )),

    pointer_type: $ => prec.right(seq('*', $._type)),   // raw pointer, unsafe tier

    dyn_type: $ => seq('dyn', $.path),

    tuple_type: $ => seq('(', $._type, repeat(seq(',', $._type)), optional(','), ')'),

    // `()` — the unit type. The corpus spells `fn main() -> !()`, but the
    // spec's [gram.type] production cannot derive an empty tuple type;
    // admitted here permissively (spec silence filed upstream).
    unit_type: _ => seq('(', ')'),

    function_type: $ => prec.right(seq(
      'fn',
      '(',
      commaSep($._type),
      ')',
      optional(seq('->', $._type)),
    )),

    type_arguments: $ => seq('[', commaSep1($._type_arg), ']'),

    // Const generics: `type | expr`, disambiguated in sema [gram.type].
    _type_arg: $ => choice($._type, $._expression),

    // ================================================ patterns [gram.pat]

    _pattern: $ => choice($._closed_pattern, $.or_pattern),

    or_pattern: $ => prec.left(seq($._pattern, '|', $._pattern)),

    _closed_pattern: $ => choice(
      alias('_', $.wildcard_pattern),
      $._literal_pattern,
      $.range_pattern,
      $.identifier,
      $.path_pattern,
      $.tuple_pattern,
      $.constructor_pattern,
      $.struct_pattern,
      $.at_pattern,
    ),

    // [gram.pat.range] (s147, wolf-lang#287) — `match` in statement
    // position is wolf's switch, and the range arm is what the pattern
    // grammar lacked. `lo..hi` stops before `hi`, `lo..=hi` includes it.
    //
    //   closed_pattern ::= ... | literal ('..' | '..=') literal
    //
    // The production requires BOTH ends: `..hi` and `lo..` are the slice
    // spellings of [gram.expr.primary], not patterns, and the compiler
    // refuses them here (E0201) with a note naming the range form — so
    // nothing admits an open end. Whether the two endpoints agree on a
    // type (E0401), carry an order (E0808), or describe an empty range
    // (`5..5`, `9..=3`, E0815) is sema's; the grammar sees two literals.
    range_pattern: $ => seq(
      field('start', $._literal_pattern),
      choice('..', '..='),
      field('end', $._literal_pattern),
    ),

    _literal_pattern: $ => choice(
      $._literal,
      $.negative_literal,
    ),

    negative_literal: $ => seq('-', choice($.integer_literal, $.float_literal)),

    // `Color.Red` — s157 (wolf-lang#162), [gram.pat.nullary]: a bare
    // dotted path is a pattern. Until that pin the parser demanded the
    // parens, so a `match` over a CLOSED SET OF NAMES — the thing an
    // enum is reached for — could not be spelled at all, and
    // exhaustiveness had nothing to be exhaustive over. Payload-less
    // ROW tags take the same bare form. Arity stays the checker's
    // question either way (E0808 for a payload-carrying variant
    // spelled bare), exactly as it is for `constructor_pattern`.
    //
    // Not s158's, and not what tree-sitter-wolf#7 asked for — but the
    // wolf-lang corpus gate reaches this repo's trunk through
    // wolf-lang's DEFAULT BRANCH, so s157's witness is already failing
    // here and no s158 work could go green around it.
    //
    // A lone identifier is `$.identifier` above; this rule requires the
    // dot, which separates the two on one token of lookahead with no
    // conflict declared.
    path_pattern: $ => field('type', alias($._dotted_path, $.path)),

    _dotted_path: $ => seq($.identifier, repeat1(seq('.', $.identifier))),

    tuple_pattern: $ => seq('(', commaSep1($._pattern), ')'),

    constructor_pattern: $ => seq(
      field('type', $.path),
      '(',
      commaSep1($._pattern),
      ')',
    ),

    // [gram.pat.struct] (s129, #179): `Point { x, y: (a, b), .. }`.
    // Shorthand `x` binds the field's value under the field's own name;
    // a trailing `..` ignores every unnamed field. The production
    // requires at least one field_pat — a pattern that would ignore
    // every field is spelled `_` (the spec's word, not an omission).
    //
    // D67 (v0.2.2): the separator is REQUIRED throughout the pattern
    // family, and `..` follows a separator like one more member — the
    // production's tail is exactly `(',' '..'?)?`, so `Point { x, .. }`
    // parses, `Point { x, }` parses, and `Point { x .. }` does not.
    // That last spelling was le04's known gap: wolfgang accepted it as
    // an unlicensed recovery-loop accident, D67 ruled the production
    // the law, and s131 landed the tightening. `Point { x y }` and
    // `(a b)` — D67's other two named laxities — already ERRORed here.
    struct_pattern: $ => seq(
      field('type', $.path),
      '{',
      $.field_pattern,
      repeat(seq(',', $.field_pattern)),
      optional(seq(',', optional(alias('..', $.rest_pattern)))),
      '}',
    ),

    field_pattern: $ => seq(
      field('name', $.identifier),
      optional(seq(':', field('pattern', $._pattern))),
    ),

    at_pattern: $ => seq(
      field('binding', $.identifier),
      '@',
      $._closed_pattern,
    ),

    // ========================================== expressions [gram.expr]

    _expression: $ => choice(
      $.identifier,
      $._literal,
      $.unary_expression,
      $.reference_expression,
      $.binary_expression,
      $.cast_expression,
      $.range_expression,
      $.from_end_expression,
      $.else_expression,
      $.call_expression,
      $.index_expression,
      $.field_expression,
      $.try_expression,
      $.list_expression,
      $.parenthesized_expression,
      $.tuple_expression,
      $.unit_expression,
      $.moded_receiver,
      $.struct_expression,
      $.block,
      $.if_expression,
      $.match_expression,
      $.for_expression,
      $.while_expression,
      $.loop_expression,
      $.closure_expression,
      $.region_expression,
      $.in_expression,
      $.scope_expression,
      $.select_expression,
      $.when_expression,
      $.unsafe_expression,
      $.spawn_expression,
      $.asm_expression,
      $.borrow_expression,
      $.return_expression,
      $.break_expression,
      $.continue_expression,
    ),

    // ------------------------------------------ blocks [gram.expr.block]

    // `block ::= '{' stmt* expr? '}'` with every stmt production ending
    // in TERM (`expr_stmt ::= expr TERM`, `let_item ::= … TERM`, …):
    // a statement is terminated, the block's trailing expression is not.
    //
    // le05 takes the TERM literally, because without it D69's struct
    // literal has an escape hatch. `let p = Point { x y }` cannot be a
    // struct_expression — `field_initializer_list` has always demanded
    // the separator — but GLR would re-read it as `let p = Point`
    // followed by a bare block statement `{ x y }` holding two
    // unterminated expression statements, and hand back a clean tree
    // where wolfc reports E0201. Requiring the TERM kills that reading
    // at its second statement, and the ERROR lands on the missing
    // separator. Measured: 104/104 corpus cases, 463 corpus files at
    // zero ERRORs, and a 21-spelling battery of legal one-liners,
    // tail expressions, nested items and comments all still parse.
    block: $ => seq(
      '{',
      repeat(choice($._terminator, seq($._statement, $._terminator))),
      optional($._statement),
      '}',
    ),

    // --------------------------------- operators & climb [gram.expr.prec]

    unary_expression: $ => prec(PREC.UNARY, seq(
      field('operator', choice('!', '-', '*', 'move', 'copy', 'shared', 'freeze')),
      field('operand', $._expression),
    )),

    // Tier-0 local borrows: `&x`, `&mut x` (second-class at boundaries).
    reference_expression: $ => prec(PREC.UNARY, seq(
      '&',
      optional('mut'),
      field('operand', $._expression),
    )),

    binary_expression: $ => {
      const table = [
        [PREC.MUL, choice('*', '/', '%')],
        [PREC.ADD, choice('+', '-')],
        [PREC.SHIFT, choice('<<', '>>')],
        [PREC.BITAND, '&'],
        [PREC.BITXOR, '^'],
        [PREC.BITOR, '|'],
        [PREC.COMPARE, choice('==', '!=', '<', '>', '<=', '>=', '<=>')],
        [PREC.AND, '&&'],
        [PREC.OR, '||'],
      ];
      return choice(...table.map(([p, op]) => prec.left(p, seq(
        field('left', $._expression),
        field('operator', op),
        field('right', $._expression),
      ))));
    },

    cast_expression: $ => prec.left(PREC.CAST, seq(
      field('value', $._expression),
      'as',
      field('type', $._type),
    )),

    range_expression: $ => choice(
      prec.left(PREC.RANGE, seq(
        field('start', $._expression),
        field('operator', choice('..', '..=')),
        optional(field('end', $._expression)),
      )),
      prec.left(PREC.RANGE, seq(
        field('operator', choice('..', '..=')),
        field('end', $._expression),
      )),
    ),

    // `^n` — from-end endpoint (D25): `s[^1]`, `s[^13..]`, `s[..^1]`.
    // Binds tighter than the range operator: `^13..` is `(^13)..`.
    from_end_expression: $ => prec.left(PREC.RANGE + 1, seq('^', $._expression)),

    // `expr else fallback` — defaulting operator, loosest tier;
    // `expr else |pat| handler` binds the error ([gram.expr.primary]).
    else_expression: $ => prec.right(PREC.ELSE, seq(
      field('value', $._expression),
      newlineThenElse($),
      field('fallback', choice(
        $.else_handler,
        $._expression,
      )),
    )),

    else_handler: $ => prec.right(seq(
      '|',
      field('binding', $._closed_pattern),
      '|',
      field('body', $._expression),
    )),

    // ------------------------------------- postfix [gram.expr.primary]

    call_expression: $ => prec(PREC.POSTFIX, seq(
      field('function', $._expression),
      field('arguments', $.arguments),
    )),

    // Call-site modes (X1): `f(mut x)`, `f(take conn)`.
    arguments: $ => seq('(', commaSep($.argument), ')'),

    argument: $ => seq(optional($.parameter_mode), $._expression),

    // `e[…]` — one postfix shape for indexing AND generic application
    // [gram.amb.brackets]; admits type-only argument forms.
    index_expression: $ => prec(PREC.POSTFIX, seq(
      field('value', $._expression),
      '[',
      commaSep($._index_arg),
      ']',
    )),

    _index_arg: $ => choice(
      seq(optional($.parameter_mode), $._expression),
      $.prefixed_type,
      $.function_type,
      $.pointer_type,
      $.dyn_type,
      $.error_union_type,
      alias('region', $.region_type),
    ),

    // Member position is keyword-transparent; tuple access is `.0`.
    field_expression: $ => prec(PREC.POSTFIX, seq(
      field('value', $._expression),
      '.',
      field('field', reserved('member', choice($.identifier, $.integer_literal))),
    )),

    try_expression: $ => prec(PREC.POSTFIX, seq(
      field('value', $._expression),
      '?',
    )),

    // ------------------------------------- primaries [gram.expr.primary]

    // `[a, b, c]` — s158 (wolf-lang#154), [gram.expr.list].
    //
    // The bracket clash with `index_expression` is settled by POSITION
    // and nothing else ([gram.amb.brackets]): a `[` that BEGINS an
    // operand opens a literal, a `[` that CONTINUES one is the postfix
    // subscript. `[10, 20, 30][1]` is both, in that order.
    //
    // No conflict is declared and none is needed, but not for the
    // reason the upstream issue gives — it argues the two rules are
    // separated by living in `primary` and the postfix chain, and this
    // grammar has no `primary` node at all (`_expression` is flat, and
    // `index_expression` takes `field('value', $._expression)`). What
    // actually separates them is the TERMINATOR: `index_expression`
    // can only shift its `[` in a state that has an expression on the
    // stack, and `block`/`source_file` admit a following statement
    // only after a `_terminator`, so `xs\n[1]` is two statements and
    // `xs[1]` is one subscript. The newline carries the distinction,
    // which is why `_newline` is a real token here and not just extra.
    list_expression: $ => seq('[', commaSep($._expression), ']'),

    parenthesized_expression: $ => seq('(', $._expression, ')'),

    tuple_expression: $ => seq(
      '(',
      $._expression,
      ',',
      optional(seq($._expression, repeat(seq(',', $._expression)), optional(','))),
      ')',
    ),

    unit_expression: _ => seq('(', ')'),

    // Receiver modes (X1): `(mut p).norm()`, `(take conn).close()`.
    // The `.`-must-follow rule (E0210) is sema-tier here.
    moded_receiver: $ => seq(
      '(',
      $.parameter_mode,
      $._expression,
      ')',
    ),

    // `Point { x: 0, y }` — struct literal; illegal in condition/scrutinee
    // position, which GLR + dynamic precedence resolves [gram.amb.structlit].
    struct_expression: $ => prec.dynamic(1, seq(
      field('name', $.type_path),
      field('body', $.field_initializer_list),
    )),

    field_initializer_list: $ => seq(
      '{',
      commaSep(choice($.field_initializer, $.shorthand_field_initializer)),
      '}',
    ),

    field_initializer: $ => seq(
      field('name', $.identifier),
      ':',
      field('value', $._expression),
    ),

    shorthand_field_initializer: $ => $.identifier,

    // ------------------------------------ control flow [gram.expr.flow]

    // [gram.expr.if.head]: one existing binder, not a declaration group.
    // Only a literal semicolon ends the initializer; implicit newlines
    // cannot replace it. The initializer keeps the full expression grammar.
    binding_header: $ => seq(choice('let', 'var'), $.binder, ';'),

    // [gram.expr.if] — s151 (wolf-lang#307) gave `if` a second spelling:
    //
    //   if_expr ::= 'if' binding_header? expr 'then'? block ('else' (if_expr | block))?
    //             | 'if' expr 'then' expr  ('else' (if_expr | expr))?
    //
    // `then` is CONTEXTUAL, never reserved (it is absent from the ebnf's
    // `reserved_kw`). It is the keyword in exactly one position: after a
    // complete `if` condition. Everywhere else the word lexes as
    // `identifier` — `let then = true`, `if then { … }`, and
    // `less.then(greater)` after a `.`. Nothing here enforces that; it
    // falls out of `word: $ => $.identifier` plus LR state. Keyword
    // extraction only hands back the `then` token in the states that
    // admit it, and no other state does: member position takes
    // `identifier` (field_expression), and the condition's own
    // expression position has not reached the post-condition state yet,
    // which is why `if then then 1 else 0` reads the identifier first
    // and the keyword second.
    //
    // The braced branch outranks the bare one on `if c then { … }` (a
    // block is also an expression): that is the ebnf's own order, and it
    // keeps `consequence` a `block` node wherever braces are written.
    //
    // The bare form sits above PREC.ELSE so the `if`'s own `else` binds
    // before `else_expression`'s defaulting `else` ([gram.amb.else]) —
    // `if c then (parse(a) else 0) else 1` is why those parens are
    // load-bearing and the formatter keeps them.
    if_expression: $ => choice(
      prec.right(PREC.IF_BRACED, seq(
        'if',
        optional(field('header', $.binding_header)),
        field('condition', $._expression),
        optional('then'),
        field('consequence', $.block),
        optional(seq(
          newlineThenElse($),
          field('alternative', choice($.if_expression, $.block)),
        )),
      )),
      prec.right(PREC.IF_BARE, seq(
        'if',
        field('condition', $._expression),
        'then',
        field('consequence', $._expression),
        optional(seq(
          newlineThenElse($),
          field('alternative', $._expression),
        )),
      )),
    ),

    match_expression: $ => seq(
      'match',
      field('value', $._expression),
      field('body', $.match_body),
    ),

    match_body: $ => seq(
      '{',
      repeat(choice($.match_arm, ',', $._terminator)),
      '}',
    ),

    match_arm: $ => prec.right(seq(
      field('pattern', $._pattern),
      optional(seq('if', field('guard', $._expression))),
      '=>',
      field('body', $._expression),
    )),

    for_expression: $ => seq(
      'for',
      field('pattern', $._pattern),
      'in',
      field('value', $._expression),
      field('body', $.block),
    ),

    while_expression: $ => seq(
      'while',
      optional(field('header', $.binding_header)),
      field('condition', $._expression),
      field('body', $.block),
    ),

    loop_expression: $ => seq('loop', field('body', $.block)),

    return_expression: $ => prec.right(seq('return', optional($._expression))),
    break_expression: $ => prec.right(seq('break', optional($._expression))),
    continue_expression: _ => 'continue',

    // ---------------------------------------- closures [gram.expr.closure]

    // Expression bodies extend maximally rightward [gram.amb.closure].
    closure_expression: $ => prec.right(seq(
      'fn',
      field('parameters', $.closure_parameters),
      field('body', $._expression),
    )),

    closure_parameters: $ => seq('(', commaSep($.closure_parameter), ')'),

    closure_parameter: $ => seq(
      optional($.parameter_mode),
      field('name', $.identifier),
      optional(seq(':', field('type', $._type))),
    ),

    // ------------------------------------------ regions [gram.expr.region]

    // v0.2.2 splits the sugar in two and adds the creation-time byte
    // budget (`region_cap`, s132, `[mem.region.cap.1]`). The split is
    // the grammar's OWN disambiguation, not an accident: on the sugar
    // form the cap parenthesis follows the NAME, so an anonymous sugar
    // block takes no cap — `region (cap: n)` is already the value form.
    region_expression: $ => choice(
      // sugar, named: `region tmp { … }`, `region r(cap: 4096): pool(Node) { … }`
      seq(
        'region',
        field('name', $.identifier),
        optional(seq('(', field('cap', $.region_cap), ')')),
        optional(seq(':', field('strategy', $.region_strategy))),
        field('body', $.block),
      ),
      // sugar, anonymous: `region { … }`, `region: rc { … }` — no cap
      seq(
        'region',
        optional(seq(':', field('strategy', $.region_strategy))),
        field('body', $.block),
      ),
      // value: `region()`, `region(rc)`, `region(cap: n)`, `region(rc, cap: n)`
      seq('region', '(', optional(choice(
        seq(
          field('strategy', $.region_strategy),
          optional(seq(',', field('cap', $.region_cap))),
        ),
        field('cap', $.region_cap),
      )), ')'),
    ),

    // `rc`, `pool` and `cap` are contextual keywords [gram.inv.ctx].
    region_strategy: $ => choice(
      'rc',
      seq('pool', '(', $._type, ')'),
    ),

    region_cap: $ => seq('cap', ':', field('value', $._expression)),

    // `in r { … }` — allocations land in r.
    in_expression: $ => seq(
      'in',
      field('region', $._expression),
      field('body', $.block),
    ),

    // ------------------------------------- concurrency [gram.expr.conc]

    scope_expression: $ => seq(
      'scope',
      optional(field('name', $.identifier)),
      field('body', $.block),
    ),

    spawn_expression: $ => seq(
      'spawn',
      'proc',
      field('function', $.path),
      field('arguments', $.arguments),
    ),

    select_expression: $ => seq(
      'select',
      '{',
      repeat(choice($.select_arm, ',', $._terminator)),
      '}',
    ),

    // `from` and `timeout` are contextual [gram.inv.ctx].
    select_arm: $ => prec.right(choice(
      seq(
        field('pattern', $._pattern),
        'from',
        field('channel', $._expression),
        '=>',
        field('body', $._expression),
      ),
      seq(
        'timeout',
        '(',
        field('duration', $._expression),
        ')',
        '=>',
        field('body', $._expression),
      ),
    )),

    when_expression: $ => seq(
      'when',
      '(',
      $._expression,
      repeat1(seq(',', $._expression)),
      optional(','),
      ')',
      field('body', $.block),
    ),

    // ------------------------------------- unsafe tier [gram.expr.unsafe]

    unsafe_expression: $ => choice(
      seq('unsafe', field('body', $.block)),
      seq('unsafe', 'c', optional($.capture_list), field('body', $.c_block)),
    ),

    capture_list: $ => seq('[', commaSep1($.identifier), ']'),

    // Inline-C bodies are opaque token text (brace-balanced scan; c10).
    c_block: $ => seq(
      '{',
      repeat(choice(alias(token(prec(-1, /[^{}]+/)), $.c_code), $.c_block)),
      '}',
    ),

    asm_expression: $ => seq(
      'asm',
      '{',
      $.string_literal,
      repeat(seq(',', $.asm_operand)),
      optional(','),
      '}',
    ),

    asm_operand: $ => seq(
      optional(seq(field('name', $.identifier), '=')),
      field('direction', choice('in', 'out', 'inout', 'lateout')),
      '(',
      field('constraint', $.identifier),
      ')',
      $._expression,
    ),

    borrow_expression: $ => prec.right(seq(
      'borrow',
      field('value', $._expression),
      'from',
      field('source', $._expression),
    )),

    // ================================== literals & strings [gram.lex.str]

    _literal: $ => choice(
      $.integer_literal,
      $.float_literal,
      $.char_literal,
      $.string_literal,
      $.multiline_string_literal,
      $.raw_string_literal,
      $.generalized_string_literal,
      $.boolean_literal,
    ),

    boolean_literal: _ => choice('true', 'false'),

    integer_literal: _ => token(choice(
      /[0-9][0-9_]*/,
      /0x[0-9a-fA-F][0-9a-fA-F_]*/,
      /0o[0-7][0-7_]*/,
      /0b[01][01_]*/,
    )),

    // [gram.lex.char] (s121, D58) — one Unicode scalar between single
    // quotes: `'a'`, `'🐺'`, `'\n'`, `'\''`, `'\x41'`, `'\u{1F43A}'`.
    // The escape set is the string set plus `\'`.
    //
    // `\u{…}` takes ONE TO SIX hex digits — wolf-lang r04 settled the
    // le03 finding (#189) at v0.2.1: the prose was the letter and the
    // production amended to `UNI_ESC`, so `HEX_DIGIT+` is gone. The
    // bound is on the escape's SHAPE, not on the value it names —
    // leading zeros count, so `'\u{000041}'` is `'A'` and
    // `'\u{0000041}'` is refused before anything asks what it names
    // (E0101). A tree-sitter grammar has no refusal, but here it has
    // the next best thing: no other token starts with `'`, so an
    // out-of-bounds digit count leaves an ERROR node exactly where
    // wolfc reports — see test/corpus/chars.txt. The zero-digit half
    // (`'\u{}'`) was already outside the token and already ERRORs.
    //
    // Still sema's, not the grammar's: the non-scalar refusals —
    // surrogates, > 0x10FFFF, E0110.
    char_literal: _ => token(seq(
      "'",
      choice(
        /[^'\\\r\n]/,
        /\\[ntr0\\'"]/,
        /\\x[0-9a-fA-F]{2}/,
        /\\u\{[0-9a-fA-F]{1,6}\}/,
      ),
      "'",
    )),

    // Digits on BOTH sides of the dot ([gram.lex.number]); `1.e5` is
    // member access, `1e5` is a float.
    float_literal: _ => token(choice(
      /[0-9][0-9_]*\.[0-9][0-9_]*([eE][+-]?[0-9][0-9_]*)?/,
      /[0-9][0-9_]*[eE][+-]?[0-9][0-9_]*/,
    )),

    // Every plain string literal is an f-string (X9/D26): `{expr}` is a
    // real expression node, and nests via the mode stack.
    string_literal: $ => seq(
      '"',
      repeat(choice(
        $._string_content,
        $.escape_sequence,
        $.invalid_escape,
        $.brace_escape,
        $.interpolation,
      )),
      '"',
    ),

    _string_content: _ => token.immediate(prec(1, /[^"\\{\r\n]+/)),

    // `{{` and `}}` are literal braces [gram.lex.str.escape].
    brace_escape: _ => token.immediate(prec(2, /\{\{|\}\}/)),

    // `STR_ESC` (v0.2.2, spec/grammar.ebnf) — the string escape finally
    // has a production of its own, which is le04's wolf-lang#198 closed:
    // `STR_PART ::= STR_TEXT | STR_ESC | '{{' | '}}' | INTERP`, and
    // `CHAR_ESC ::= STR_ESC | '\' "'"` reads the char set off it instead
    // of restating it. The set is `\n \t \r \0 \\ \"`, `\xHH`, and
    // `UNI_ESC`'s one-to-six-digit `\u{…}` — "and nothing else; any
    // other `\` is E0101 at the escape". `\'` is a char literal's
    // escape ONLY: inside `"…"` the prose names it E0101 like any other
    // unknown escape, so it lands in `invalid_escape` below.
    escape_sequence: _ => token.immediate(prec(3,
      /\\([ntr0\\"]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\})/,
    )),

    // Everything `STR_ESC` does NOT derive, as a node of its own. This
    // is le04's flagged-not-taken half, taken at le05 now that v0.2.2
    // makes the string escape set a production rather than a prose
    // bullet — and it is taken THIS way because le04 measured the two
    // alternatives and both lie:
    //
    //   * bounding `escape_sequence` alone yields no ERROR — the old
    //     token's last alternative was a `.` catch-all, so
    //     `"\u{0000041}"` lexed as `\u` and `{0000041}` re-entered
    //     interpolation mode, growing a plausible-looking
    //     `(interpolation (integer_literal))` where an escape stood;
    //   * an ERROR node would throw away the rest of an otherwise fine
    //     literal, and `locals.scm`/`injections.scm` read tree SHAPE.
    //
    // `invalid_escape` keeps the shape — one escape token exactly where
    // one escape stands — and names the refusal, painted `@error` in
    // `queries/highlights.scm`. It is a NEW node in the public surface;
    // wolf-lsp's node inventory takes it at this same pin.
    //
    // The `u\{…\}` alternative is listed first on purpose: it must eat
    // the whole over-long escape (seven digits and up, and the
    // zero-digit `\u{}`) so nothing re-enters interpolation mode.
    invalid_escape: _ => token.immediate(prec(2,
      /\\(u\{[0-9a-fA-F]*\}|x[0-9a-fA-F]?|.)/,
    )),

    // Inside the braces the lexer re-enters normal token mode; the first
    // top-level `:` starts the format spec [gram.amb.fmtcolon].
    interpolation: $ => seq(
      token.immediate('{'),
      $._expression,
      optional($.format_spec),
      '}',
    ),

    // Format specs may interpolate their own parameters: `{n:>{w}}`.
    format_spec: $ => seq(
      ':',
      repeat1(choice(
        token.immediate(prec(1, /[^{}"\\\r\n]+/)),
        $.interpolation,
      )),
    ),

    // `"""` — content lives in the external scanner so the literal ends
    // exactly at the next `"""` ([gram.lex.str.multi]): lone `"` and `""`
    // are content, and interpolation still works inside.
    multiline_string_literal: $ => seq(
      '"""',
      repeat(choice(
        alias($._multiline_string_content, $.string_content),
        $.escape_sequence,
        $.invalid_escape,
        $.brace_escape,
        $.interpolation,
      )),
      '"""',
    ),

    // `r"…"`, `r#"…"#`, `r##"…"##` — no escapes, no interpolation,
    // `#`-fences balance (external scanner) [gram.lex.str.raw].
    raw_string_literal: $ => seq(
      $._raw_string_start,
      optional(alias($._raw_string_content, $.string_content)),
      $._raw_string_end,
    ),

    // `re"[a-z]+"`, `path"/etc/hosts"` — raw-mode body, desugars to a
    // comptime call [gram.lex.str.gen].
    generalized_string_literal: $ => seq(
      field('prefix', $.identifier),
      token.immediate('"'),
      optional(alias(token.immediate(/[^"\r\n]+/), $.string_content)),
      token.immediate('"'),
    ),

    // ================================================== identifiers

    identifier: _ => /[_\p{XID_Start}][\p{XID_Continue}]*/,
  },
});
