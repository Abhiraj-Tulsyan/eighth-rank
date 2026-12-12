/** Types for build.mjs, for the TypeScript that uses it (e2e-app/online.ts). */

export const FEATURE: string;
export const TARGET_DIR: string;
export const ONLINE_APP_BINARY: string;
export function onlineEngineOf(binary: string): string;
export function hasOnlineTestFeature(): boolean;
export function buildOnlineApp(): string;
