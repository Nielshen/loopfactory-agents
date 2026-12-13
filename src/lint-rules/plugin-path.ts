/** The entry of the own rules' Oxlint JS plugin, for configs and tools that load it. */
import { fileURLToPath } from 'node:url';

export const PLUGIN_PATH = fileURLToPath(new URL('index.ts', import.meta.url));
