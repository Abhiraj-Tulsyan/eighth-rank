/**
 * The relay's bindings and settings (wrangler.toml), and the few Cloudflare
 * Workers interfaces it uses, declared here so the relay needs no
 * @cloudflare/workers-types package.
 */

/** Workers KV, as the relay uses it (https://developers.cloudflare.com/kv/api/). */
export interface KvNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** The Rate Limiting binding (https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  /**
   * "fp:<fingerprint>" → the issue of that error; "day:<YYYY-MM-DD>" → new issues that day (UTC);
   * "user-day:<YYYY-MM-DD>" and "user-sender:<YYYY-MM-DD>:<salted hash>" → user reports that day.
   */
  REPORTS: KvNamespace;
  /** Reports (of either kind) per sender per minute. */
  RATE_LIMITER: RateLimit;
  /** Secret: mixed into the hash of the sender's address, which is the rate limit's key. */
  RATE_SALT?: string;
  GITHUB_APP_ID?: string;
  GITHUB_INSTALLATION_ID?: string;
  /** "owner/name" of the repository that gets the issues. */
  GITHUB_REPO?: string;
  /** Secret: the GitHub App's private key, as GitHub gives it (PEM). */
  GITHUB_APP_KEY?: string;
}
