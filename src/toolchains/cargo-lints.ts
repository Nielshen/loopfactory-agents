/**
 * The lints Rust and Clippy deny by default, and the lint groups, at the
 * pinned toolchain (`RUST_CHANNEL`) in an edition 2024 crate, read from
 * `cargo clippy -- -W help`.
 * The `loosened` rule needs them to tell a lowered lint from a raised one;
 * the rust-wasm fixture test compares them with the toolchain in use, so a
 * toolchain bump that changes them fails there until this file follows. Names as `Cargo.toml` spells them:
 * `<tool>.<lint>`, `rust` for rustc's own.
 */

/** Lints whose default level is `deny` or `forbid`. */
export const DENY_BY_DEFAULT: ReadonlySet<string> = new Set([
  'clippy.absurd_extreme_comparisons',
  'clippy.almost_swapped',
  'clippy.approx_constant',
  'clippy.async_yields_async',
  'clippy.bad_bit_mask',
  'clippy.cast_slice_different_sizes',
  'clippy.char_indices_as_byte_indices',
  'clippy.deprecated_semver',
  'clippy.derive_ord_xor_partial_ord',
  'clippy.derived_hash_with_manual_eq',
  'clippy.eager_transmute',
  'clippy.enum_clike_unportable_variant',
  'clippy.eq_op',
  'clippy.erasing_op',
  'clippy.if_let_mutex',
  'clippy.ifs_same_cond',
  'clippy.impl_hash_borrow_with_str_and_bytes',
  'clippy.impossible_comparisons',
  'clippy.ineffective_bit_mask',
  'clippy.infinite_iter',
  'clippy.inherent_to_string_shadow_display',
  'clippy.inline_fn_without_body',
  'clippy.invalid_regex',
  'clippy.inverted_saturating_sub',
  'clippy.invisible_characters',
  'clippy.iter_next_loop',
  'clippy.iter_skip_zero',
  'clippy.iterator_step_by_zero',
  'clippy.let_underscore_lock',
  'clippy.lint_groups_priority',
  'clippy.match_str_case_mismatch',
  'clippy.mem_replace_with_uninit',
  'clippy.min_max',
  'clippy.mistyped_literal_suffixes',
  'clippy.modulo_one',
  'clippy.mut_from_ref',
  'clippy.never_loop',
  'clippy.non_octal_unix_permissions',
  'clippy.nonsensical_open_options',
  'clippy.not_unsafe_ptr_arg_deref',
  'clippy.option_env_unwrap',
  'clippy.out_of_bounds_indexing',
  'clippy.panicking_overflow_checks',
  'clippy.panicking_unwrap',
  'clippy.possible_missing_comma',
  'clippy.read_line_without_trim',
  'clippy.recursive_format_impl',
  'clippy.redundant_comparisons',
  'clippy.reversed_empty_ranges',
  'clippy.self_assignment',
  'clippy.serde_api_misuse',
  'clippy.size_of_in_element_count',
  'clippy.suspicious_splitn',
  'clippy.transmute_null_to_fn',
  'clippy.transmuting_null',
  'clippy.uninit_assumed_init',
  'clippy.uninit_vec',
  'clippy.unit_cmp',
  'clippy.unit_hash',
  'clippy.unit_return_expecting_ord',
  'clippy.unsound_collection_transmute',
  'clippy.unused_io_amount',
  'clippy.useless_attribute',
  'clippy.vec_resize_to_zero',
  'clippy.while_immutable_condition',
  'clippy.wrong_transmute',
  'clippy.zst_offset',
  'rust.aarch64_softfloat_neon',
  'rust.aligned_fields_in_packed',
  'rust.ambiguous_associated_items',
  'rust.ambiguous_glob_imports',
  'rust.arithmetic_overflow',
  'rust.binary_asm_labels',
  'rust.bindings_with_variant_name',
  'rust.conflicting_repr_hints',
  'rust.dangerous_implicit_autorefs',
  'rust.default_overrides_default_fields',
  'rust.deref_nullptr',
  'rust.duplicate_features',
  'rust.duplicate_tools',
  'rust.enum_intrinsics_non_enums',
  'rust.explicit_builtin_cfgs_in_flags',
  'rust.ill_formed_attribute_input',
  'rust.incomplete_include',
  'rust.ineffective_unstable_reexports',
  'rust.ineffective_unstable_trait_impl',
  'rust.invalid_atomic_ordering',
  'rust.invalid_from_utf8_unchecked',
  'rust.invalid_macro_export_arguments',
  'rust.invalid_null_arguments',
  'rust.invalid_reference_casting',
  'rust.invalid_runtime_symbol_definitions',
  'rust.invalid_type_param_default',
  'rust.legacy_derive_helpers',
  'rust.let_underscore_lock',
  'rust.long_running_const_eval',
  'rust.macro_expanded_macro_exports_accessed_by_absolute_paths',
  'rust.mutable_transmutes',
  'rust.named_asm_labels',
  'rust.never_type_fallback_flowing_into_unsafe',
  'rust.no_mangle_const_items',
  'rust.out_of_scope_macro_calls',
  'rust.overflowing_literals',
  'rust.patterns_in_fns_without_body',
  'rust.proc_macro_derive_resolution_fallback',
  'rust.pub_use_of_private_extern_crate',
  'rust.semicolon_in_expressions_from_macros',
  'rust.static_mut_refs',
  'rust.test_unstable_lint',
  'rust.text_direction_codepoint_in_comment',
  'rust.text_direction_codepoint_in_literal',
  'rust.unconditional_panic',
  'rust.undropped_manually_drops',
  'rust.uninhabited_static',
  'rust.unknown_crate_types',
  'rust.useless_deprecated',
  'rust.varargs_without_pattern',
  'rust.x86_softfloat_sse',
]);

/** Every lint group (`clippy.all` is the old name of `clippy.default`). */
export const LINT_GROUPS: ReadonlySet<string> = new Set([
  'clippy.all',
  'clippy.cargo',
  'clippy.complexity',
  'clippy.correctness',
  'clippy.default',
  'clippy.nursery',
  'clippy.pedantic',
  'clippy.perf',
  'clippy.restriction',
  'clippy.style',
  'clippy.suspicious',
  'rust.deprecated_safe',
  'rust.future_incompatible',
  'rust.keyword_idents',
  'rust.let_underscore',
  'rust.nonstandard_style',
  'rust.refining_impl_trait',
  'rust.rust_2018_compatibility',
  'rust.rust_2018_idioms',
  'rust.rust_2021_compatibility',
  'rust.rust_2024_compatibility',
  'rust.unknown_or_malformed_diagnostic_attributes',
  'rust.unused',
  'rust.warnings',
]);

/** The groups that hold a lint of `DENY_BY_DEFAULT`. */
export const GROUPS_WITH_DENY: ReadonlySet<string> = new Set([
  'clippy.all',
  'clippy.correctness',
  'clippy.default',
  'rust.future_incompatible',
  'rust.let_underscore',
  'rust.rust_2024_compatibility',
]);

/**
 * The lints the rust-wasm shape denies in `[workspace.lints]`, by rustc's
 * name, except those of `SHAPE_DENIED_EXPECTED`. A test compares both lists
 * with the shape's `Cargo.toml`.
 */
export const SHAPE_DENIED: readonly string[] = [
  'unsafe_op_in_unsafe_fn',
  'clippy::allow_attributes',
  'clippy::allow_attributes_without_reason',
];

/**
 * The lints the shape denies that one place may expect, so a forbid would
 * refuse what the architecture allows: `unsafe_code` for the wit-bindgen
 * bindings module, and the `disallowed_*` lists for the one module that
 * may use an item (`host.rs` reads the clock, `log.rs` writes stderr).
 * Deny still fails them at both lint levels; each `#[expect]` has its
 * reason, and the `loosened` rule lists it.
 */
export const SHAPE_DENIED_EXPECTED: readonly string[] = [
  'unsafe_code',
  'clippy::disallowed_methods',
  'clippy::disallowed_types',
  'clippy::disallowed_macros',
];

/**
 * Lints `-W help` lists as deny by default that the stable channel does
 * not know: `-F` of one prints "unknown lint … is unstable" for every
 * crate. The fixture test checks that clippy prints no such warning.
 */
const UNSTABLE: ReadonlySet<string> = new Set([
  'rust.default_overrides_default_fields',
  'rust.duplicate_tools',
  'rust.ineffective_unstable_reexports',
  'rust.test_unstable_lint',
]);

/**
 * Lints denied by default that a common derive macro allows in the code it
 * writes into the crate: serde's derives put `#[allow(clippy::useless_attribute)]`
 * on their `extern crate`, so forbidding it refuses every crate that derives
 * `Serialize` (E0453; found on the kit's wasm-app template with serde
 * 1.0.230). Deny still fails a use of it, and `loosened` lists an `allow`.
 */
const ALLOWED_BY_MACROS: ReadonlySet<string> = new Set([
  'clippy.useless_attribute',
]);

/**
 * What clippy runs with `-F` (forbid), at both lint levels: the lints
 * denied by default (the stable ones, less `ALLOWED_BY_MACROS`) and the
 * shape's denied lints. rustc then refuses any
 * `allow`, `warn` or `expect` of them (E0453), however the attribute is
 * spelled or built (`r#allow`, a macro, `cfg_attr`, `include!`), and an
 * `allow` of a group that holds one of them too.
 */
export const FORBIDDEN_LINTS: readonly string[] = [
  ...[...DENY_BY_DEFAULT]
    .filter((name) => !UNSTABLE.has(name) && !ALLOWED_BY_MACROS.has(name))
    .map((name) =>
      name.startsWith('rust.')
        ? name.slice('rust.'.length)
        : name.replace('.', '::'),
    ),
  ...SHAPE_DENIED,
];

/**
 * The Clippy lints of `FORBIDDEN_LINTS` by Cargo's name (`clippy.eq_op`),
 * those of `ALLOWED_BY_MACROS`, and the groups that hold one: the
 * deny-by-default ones are in `clippy.correctness`, the shape's in
 * `clippy.restriction`. The `wasm32` step only denies these, and the macro
 * ones are only denied, so `loosened` refuses any attribute the source
 * writes (not a macro) that lowers one.
 */
export const FORBIDDEN_CLIPPY: ReadonlySet<string> = new Set([
  ...FORBIDDEN_LINTS.filter((name) => name.startsWith('clippy::')).map((name) =>
    name.replace('::', '.'),
  ),
  ...ALLOWED_BY_MACROS,
  ...[...GROUPS_WITH_DENY].filter((name) => name.startsWith('clippy.')),
  'clippy.restriction',
]);
