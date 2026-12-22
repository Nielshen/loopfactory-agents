/**
 * The language modules (`src/toolchains/toolchain.ts`). A new language adds
 * one module and one entry here, and a shape under `shapes/`; nothing else
 * changes. `bun` joins in step 22 (docs/plan/build/step-22-toolchains.md).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isShapeName, shapeDefinition } from '../shape.ts';
import { cargo, rustNative } from './cargo.ts';
import type { Toolchain, ToolchainId } from './toolchain.ts';

const TOOLCHAINS: readonly Toolchain[] = [cargo, rustNative];
/** The toolchain of a marker file that no shape of the project claims. */
const DEFAULT_TOOLCHAINS: readonly Toolchain[] = [cargo];

/**
 * The toolchains whose marker files the project at `dir` holds. A shape's
 * own toolchain takes the place of the default for the same marker file, so
 * `rust-native` is not checked as `rust-wasm`; every other default stays: a
 * `Cargo.toml` in a `bun-web` project is still checked.
 */
export function toolchainsAt(dir: string, shape?: string): Toolchain[] {
  const own =
    shape !== undefined && isShapeName(shape)
      ? shapeDefinition(shape)
          .toolchains.map((id) => toolchainById(id))
          .filter((toolchain) => toolchain !== undefined)
      : [];
  const taken = new Set(own.flatMap((toolchain) => toolchain.markers));
  const defaults = DEFAULT_TOOLCHAINS.filter(
    (toolchain) => !toolchain.markers.some((marker) => taken.has(marker)),
  );
  return [...own, ...defaults].filter((toolchain) =>
    toolchain.markers.some((marker) => existsSync(join(dir, marker))),
  );
}

/** The module of a toolchain id; undefined for one not moved here yet. */
export function toolchainById(id: ToolchainId): Toolchain | undefined {
  return TOOLCHAINS.find((toolchain) => toolchain.id === id);
}
