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
/** Marker-based defaults for an unshaped project directory. */
const DEFAULT_TOOLCHAINS: readonly Toolchain[] = [cargo];

/**
 * The toolchains whose marker files the project at `dir` holds. When the
 * project names a shape, only that shape's toolchains are considered so
 * shapes sharing `Cargo.toml` (`rust-wasm` and `rust-native`) stay disjoint.
 */
export function toolchainsAt(dir: string, shape?: string): Toolchain[] {
  const candidates =
    shape !== undefined && isShapeName(shape)
      ? shapeDefinition(shape)
          .toolchains.map((id) => toolchainById(id))
          .filter(
            (toolchain): toolchain is Toolchain => toolchain !== undefined,
          )
      : DEFAULT_TOOLCHAINS;
  return candidates.filter((toolchain) =>
    toolchain.markers.some((marker) => existsSync(join(dir, marker))),
  );
}

/** The module of a toolchain id; undefined for one not moved here yet. */
export function toolchainById(id: ToolchainId): Toolchain | undefined {
  return TOOLCHAINS.find((toolchain) => toolchain.id === id);
}
