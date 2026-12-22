/**
 * The shared docs linter, `@nielshen/loopfactory/remark` (docs/plan/layout.md, section 3): frontmatter
 * parsing, links that resolve, and the two OKF rules. No Markdown style rule
 * is on; the formatter handles style. `loopfactory check` runs it on `docs/`
 * with every warning fatal.
 */
import { remark } from 'remark';
import remarkFrontmatter from 'remark-frontmatter';
import { okfIndex, okfType } from '../src/remark-okf/index.ts';
import { okfLink } from '../src/remark-okf/links.ts';

/** The docs processor; `bundle` is the docs root relative to the working directory. */
export function base(bundle = 'docs') {
  return remark()
    .use(remarkFrontmatter, ['yaml'])
    .use(okfLink)
    .use(okfType, { bundle })
    .use(okfIndex, { bundle });
}
