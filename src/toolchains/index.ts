/**
 * The language modules (`src/toolchains/toolchain.ts`). A new language adds
 * one module and one entry here, and a shape under `shapes/`; nothing else
 * changes. `bun` joins in step 22 (docs/plan/build/step-22-toolchains.md).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cargo } from './cargo.ts';
import type { Toolchain, ToolchainId } from './toolchain.ts';

const TOOLCHAINS: readonly Toolchain[] = [cargo];

/** The toolchains whose marker files the project at `dir` holds. */
export function toolchainsAt(dir: string): Toolchain[] {
  return TOOLCHAINS.filter((toolchain) =>
    toolchain.markers.some((marker) => existsSync(join(dir, marker))),
  );
}

/** The module of a toolchain id; undefined for one not moved here yet. */
export function toolchainById(id: ToolchainId): Toolchain | undefined {
  return TOOLCHAINS.find((toolchain) => toolchain.id === id);
}
