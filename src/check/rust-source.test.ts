import { describe, expect, test } from 'bun:test';
import { blank, cfgTestRanges, rustViews, stringValue } from './rust-source.ts';

describe('rust source', () => {
  test('views: comments go from both, literal contents from the masked one; lifetimes stay', () => {
    const text = 'let s = "a // b"; // c\nfn f<\'a>(x: &\'a str) {} /* d */';
    const { code, masked } = rustViews(text);
    expect(code).toBe(
      'let s = "a // b";     \nfn f<\'a>(x: &\'a str) {}        ',
    );
    expect(masked).toBe(
      `let s = ${' '.repeat(8)};     \nfn f<'a>(x: &'a str) {}        `,
    );
    expect(code).toHaveLength(text.length);
  });

  test('cfg(test) ranges cover the item: a module to its brace, a const to its semicolon', () => {
    const text =
      'const A: u8 = 1;\n#[cfg(test)]\nmod tests {\n    fn f() { let s = "}"; }\n}\n#[cfg(test)] const B: &str = "b";\nconst C: u8 = 3;\n';
    const { masked } = rustViews(text);
    const kept = blank(text, cfgTestRanges(masked));
    expect(kept).toContain('const A');
    expect(kept).toContain('const C');
    expect(kept).not.toContain('mod tests');
    expect(kept).not.toContain('const B');
  });

  test('string values: plain with escapes, raw; anything else is undefined', () => {
    expect(stringValue('"a\\"b\\n\\u{41}\\x42"')).toBe('a"b\nAB');
    expect(stringValue('r#"a "b" c"#')).toBe('a "b" c');
    expect(stringValue('concat!("a")')).toBeUndefined();
    expect(stringValue('A_CONST')).toBeUndefined();
  });

  test('a file that starts with #![cfg(test)] is one test range', () => {
    const text =
      '//! Doc.\n#![allow(dead_code)]\n#![cfg(test)]\nconst A: u8 = 1;\n';
    expect(cfgTestRanges(rustViews(text).masked)).toEqual([[0, text.length]]);
    expect(
      cfgTestRanges(rustViews('const A: u8 = 1;\n#![cfg(test)]\n').masked),
    ).toEqual([]);
  });
});
