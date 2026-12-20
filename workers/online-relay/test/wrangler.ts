/**
 * wrangler.toml's settings, as the tests read them (so the tests run with the
 * file's numbers and cannot drift from it): the variables, the compatibility
 * date, and every per-address limit (`[[ratelimits]]`) by its binding's name.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The relay's folder (tests run from the repository's root, as `pnpm relay:test` does). */
export const ROOT = join(process.cwd(), "workers", "online-relay");

export interface RateLimitSetting {
  namespace: string;
  limit: number;
  period: number;
}

export function wranglerSettings() {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  const vars: Record<string, string> = {};
  const block = /\[vars\]\n([\s\S]*?)\n\[/.exec(toml)?.[1] ?? "";
  for (const line of block.split("\n")) {
    const m = /^(\w+)\s*=\s*"([^"]*)"/.exec(line);
    if (m?.[1] && m[2] !== undefined) vars[m[1]] = m[2];
  }
  const settings = toml.replace(/#.*$/gm, "");
  const rateLimits: Record<string, RateLimitSetting> = {};
  for (const part of settings.split(/^\[\[ratelimits\]\]$/m).slice(1)) {
    const name = /^name = "(\w+)"$/m.exec(part)?.[1];
    if (!name) continue;
    rateLimits[name] = {
      namespace: /^namespace_id = "(\d+)"$/m.exec(part)?.[1] ?? "",
      limit: Number(/^\s*limit = (\d+)$/m.exec(part)?.[1]),
      period: Number(/^\s*period = (\d+)$/m.exec(part)?.[1]),
    };
  }
  const missing = { namespace: "", limit: Number.NaN, period: Number.NaN };
  return {
    toml,
    compatibilityDate: /^compatibility_date = "([\d-]+)"/m.exec(toml)?.[1] ?? "",
    vars,
    rateLimits,
    /** /create and /join (RATE_LIMITER). */
    rateLimit: rateLimits.RATE_LIMITER ?? missing,
    /** /resume (RESUME_LIMITER). */
    resumeLimit: rateLimits.RESUME_LIMITER ?? missing,
    /** Joins to a class the Worker already found (SESSION_LIMITER). */
    sessionLimit: rateLimits.SESSION_LIMITER ?? missing,
  };
}
