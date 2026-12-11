/**
 * GitHub, as the GitHub App "8th Rank error reports": a JWT signed with the
 * App's key (RS256) is exchanged for an installation token, which may only
 * read and write this repository's issues.
 * https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app
 */

const API = "https://api.github.com";
const USER_AGENT = "eighth-rank-error-reports";
/** A token is renewed this long before GitHub says it expires. */
const RENEW_BEFORE_MS = 5 * 60 * 1000;

/** GitHub could not be reached, or answered with an error: the report is not filed (503). */
export class GitHubError extends Error {}

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface Issue {
  number: number;
  html_url: string;
  state: "open" | "closed";
  body: string | null;
}

export interface GitHubSettings {
  appId: string;
  installationId: string;
  /** "owner/name". */
  repo: string;
  /** The App's private key (PEM, PKCS#1 as GitHub gives it, or PKCS#8). */
  key: string;
}

/** The installation token, kept between requests until shortly before it expires. */
export interface TokenCache {
  token?: string;
  renewAt?: number;
}

// --- The key ----------------------------------------------------------------

/** DER length octets (X.690, 8.1.3: short form below 128, long form above). */
function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const octets: number[] = [];
  for (let n = length; n > 0; n = Math.floor(n / 256)) octets.unshift(n % 256);
  return [0x80 | octets.length, ...octets];
}

function der(tag: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const head = [tag, ...derLength(length)];
  const out = new Uint8Array(head.length + length);
  out.set(head);
  let at = head.length;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** AlgorithmIdentifier { rsaEncryption (1.2.840.113549.1.1.1), NULL } (RFC 8017, A.1). */
const RSA_ENCRYPTION = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);
/** INTEGER 0: PrivateKeyInfo's version. */
const VERSION_0 = new Uint8Array([0x02, 0x01, 0x00]);

/**
 * A PKCS#1 RSAPrivateKey (DER) as the PKCS#8 PrivateKeyInfo WebCrypto imports
 * (RFC 5208, 5): SEQUENCE { version 0, rsaEncryption, OCTET STRING pkcs1 }.
 */
export function pkcs1ToPkcs8(pkcs1: Uint8Array): Uint8Array<ArrayBuffer> {
  return der(0x30, VERSION_0, RSA_ENCRYPTION, der(0x04, pkcs1));
}

/** The PKCS#8 DER of a PEM key: "RSA PRIVATE KEY" (PKCS#1) is wrapped, "PRIVATE KEY" (PKCS#8) is kept. */
export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  // A key pasted with "\n" written out instead of new lines still reads.
  const text = pem.replace(/\\n/g, "\n");
  const found = /-----BEGIN (RSA )?PRIVATE KEY-----([^-]+)-----END (RSA )?PRIVATE KEY-----/.exec(text);
  if (!found || found[1] !== found[3]) throw new GitHubError("the GitHub App key is not a PEM private key");
  const bytes = Uint8Array.from(atob((found[2] ?? "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  return found[1] ? pkcs1ToPkcs8(bytes) : bytes;
}

// --- The JWT ------------------------------------------------------------------

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * The App's JWT (RFC 7519, signed as RFC 7515 with RS256): issued 60 s in the
 * past against clock drift, expiring 9 min from now (GitHub allows 10).
 */
export async function appJwt(appId: string, pem: string, nowMs: number): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToPkcs8(pem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch (cause) {
    throw cause instanceof GitHubError ? cause : new GitHubError("the GitHub App key could not be read");
  }
  const now = Math.floor(nowMs / 1000);
  const header = base64url(utf8(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64url(utf8(JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: appId })));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(`${header}.${claims}`));
  return `${header}.${claims}.${base64url(new Uint8Array(signature))}`;
}

// --- The REST API -------------------------------------------------------------

export class GitHub {
  constructor(
    private readonly settings: GitHubSettings,
    private readonly cache: TokenCache,
    private readonly fetch: Fetch,
    private readonly now: () => number,
  ) {}

  private async request(method: string, path: string, authorization: string, body?: unknown) {
    let response: Response;
    try {
      response = await this.fetch(`${API}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": USER_AGENT,
          Authorization: authorization,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new GitHubError(`GitHub could not be reached (${method} ${path})`);
    }
    return response;
  }

  private async expect<T>(response: Response, ok: number, what: string): Promise<T> {
    if (response.status !== ok) throw new GitHubError(`${what}: GitHub answered ${response.status}`);
    return (await response.json()) as T;
  }

  /** The installation token: cached, renewed shortly before it expires. */
  private async token(): Promise<string> {
    if (this.cache.token && this.cache.renewAt !== undefined && this.now() < this.cache.renewAt) {
      return this.cache.token;
    }
    const { appId, installationId, repo, key } = this.settings;
    const jwt = await appJwt(appId, key, this.now());
    const response = await this.request(
      "POST",
      `/app/installations/${installationId}/access_tokens`,
      `Bearer ${jwt}`,
      {
        // Only what the relay needs, even if the App could do more.
        repositories: [repo.split("/")[1]],
        permissions: { issues: "write" },
      },
    );
    const { token, expires_at } = await this.expect<{ token: string; expires_at: string }>(
      response,
      201,
      "installation token",
    );
    this.cache.token = token;
    this.cache.renewAt = Date.parse(expires_at) - RENEW_BEFORE_MS;
    return token;
  }

  private async api(method: string, path: string, body?: unknown): Promise<Response> {
    return this.request(method, `/repos/${this.settings.repo}${path}`, `Bearer ${await this.token()}`, body);
  }

  async createIssue(title: string, body: string, labels: string[]): Promise<Issue> {
    return this.expect<Issue>(await this.api("POST", "/issues", { title, body, labels }), 201, "new issue");
  }

  /** The issue, or null if it is gone (deleted or moved to another repository). */
  async getIssue(number: number): Promise<Issue | null> {
    const response = await this.api("GET", `/issues/${number}`);
    if ([301, 404, 410].includes(response.status)) return null;
    return this.expect<Issue>(response, 200, "issue");
  }

  async setIssueBody(number: number, body: string): Promise<void> {
    await this.expect(await this.api("PATCH", `/issues/${number}`, { body }), 200, "issue edit");
  }
}
