/**
 * Fakes for the relay's tests: Workers KV (with expiry), the Rate Limiting
 * binding, a clock and GitHub. Each test makes its own with `setUp()`; nothing
 * here is shared between tests except the throwaway key, which never changes.
 */

import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import type { Env, KvNamespace, RateLimit } from "../src/env";
import type { Fetch } from "../src/github";
import { createRelay } from "../src/index";

export const SETTINGS = {
  appId: "123456",
  installationId: "7890",
  owner: "example-owner",
  name: "example-repo",
};
export const REPO = `${SETTINGS.owner}/${SETTINGS.name}`;
export const SALT = "test-salt";
/** A documentation address (RFC 5737). */
export const IP = "203.0.113.7";

/** A throwaway RSA key made for these tests, in the form GitHub gives an App's key (PKCS#1 PEM). */
export const TEST_KEY = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});

/** The example report of docs/error-reports.md. */
export function exampleReport() {
  return {
    schema: 1,
    app: {
      version: "0.3.1",
      os: "windows",
      osVersion: "10.0.22631",
      arch: "x86_64",
      installKind: "windowsSetup",
    },
    error: {
      kind: "js",
      module: "analysis",
      message: "TypeError: Cannot read properties of undefined (reading 'score')",
      stack: "at EvalBar (src/features/analysis/EvalBar.tsx:42:13)\nat …",
      fingerprint: "3f9a1c0b7d2e4a68",
    },
    test: false,
  };
}

/** A report from "Report an issue" (docs/error-reports.md, "Report an issue"). */
export function exampleUserReport() {
  return {
    schema: 1,
    app: { version: "0.6.0", os: "windows", arch: "x86_64" },
    title: "The clock does not stop after checkmate",
    description: "I played a friend here. After the mate the clock kept running.\nIt stopped when I left.",
    test: false,
  };
}

/** A feature request from "Request a feature" (docs/error-reports.md, "Request a feature"). */
export function exampleFeatureRequest() {
  return {
    schema: 1,
    kind: "feature",
    app: { version: "0.7.0", os: "linux", arch: "x86_64" },
    title: "Practise endgames against the clock",
    description: "I lose won endgames when my time runs low.\nI want to practise them with a clock.",
    test: false,
  };
}

export class Clock {
  ms = Date.UTC(2026, 11, 11, 12, 0, 0);
  now = () => this.ms;
  advance(ms: number) {
    this.ms += ms;
  }
}

/** Workers KV in memory, with expirationTtl (at least 60 s, as KV requires). */
export class FakeKv implements KvNamespace {
  readonly entries = new Map<string, { value: string; ttl?: number; expiresAt?: number }>();
  /** Makes KV fail an operation, as it can (e.g. more than one write a second to a key). */
  fail: (operation: "get" | "put", key: string) => boolean = () => false;
  constructor(private readonly clock: Clock) {}

  async get(key: string) {
    if (this.fail("get", key)) throw new Error("KV GET failed");
    const entry = this.entries.get(key);
    if (entry?.expiresAt !== undefined && this.clock.now() >= entry.expiresAt) this.entries.delete(key);
    return this.entries.get(key)?.value ?? null;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    if (this.fail("put", key)) throw new Error("KV PUT failed");
    const ttl = options?.expirationTtl;
    if (ttl !== undefined && ttl < 60) throw new Error("KV: expirationTtl must be at least 60");
    this.entries.set(
      key,
      ttl === undefined ? { value } : { value, ttl, expiresAt: this.clock.now() + ttl * 1000 },
    );
  }
}

/** The Rate Limiting binding: `limit` calls per key; a refused call does not count (as Cloudflare documents). */
export class FakeRateLimiter implements RateLimit {
  readonly keys: string[] = [];
  private readonly counts = new Map<string, number>();
  constructor(private readonly perKey: number) {}

  async limit({ key }: { key: string }) {
    this.keys.push(key);
    const count = this.counts.get(key) ?? 0;
    if (count >= this.perKey) return { success: false };
    this.counts.set(key, count + 1);
    return { success: true };
  }
}

/** A JWT's parts, and whether its RS256 signature verifies with `publicKey` (RFC 7515, RFC 7518 3.3). */
export function readJwt(jwt: string, publicKey: string) {
  const [header = "", claims = "", signature = ""] = jwt.split(".");
  const json = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  return {
    header: json(header),
    claims: json(claims),
    verifies: verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      createPublicKey(publicKey),
      Buffer.from(signature, "base64url"),
    ),
  };
}

export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: "open" | "closed";
}

export interface Call {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

/**
 * GitHub's REST API as the relay uses it: installation tokens (checking the
 * JWT as GitHub does), and creating, reading and editing issues. Every request
 * is recorded; anything else is answered 404, like GitHub.
 */
export class FakeGitHub {
  readonly issues = new Map<number, FakeIssue>();
  readonly calls: Call[] = [];
  /** Makes GitHub fail a request: a status to answer, or "unreachable". */
  fail: (call: Call) => number | "unreachable" | null = () => null;
  private readonly tokens = new Map<string, number>();
  private next = 1;

  constructor(private readonly clock: Clock) {}

  addIssue(issue: Omit<FakeIssue, "title" | "labels"> & Partial<FakeIssue>) {
    this.issues.set(issue.number, { title: "an older error", labels: ["error report"], ...issue });
    this.next = Math.max(this.next, issue.number + 1);
  }

  fetch: Fetch = async (input, init) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? "GET",
      path: url.pathname,
      headers: new Headers(init.headers),
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    this.calls.push(call);
    const failure = this.fail(call);
    if (failure === "unreachable") throw new TypeError("fetch failed");
    if (failure !== null) return reply(failure, { message: "Server Error" });
    if (url.origin !== "https://api.github.com") return reply(404, { message: "Not Found" });
    return this.route(call);
  };

  private route(call: Call): Response {
    const auth = call.headers.get("Authorization") ?? "";
    if (
      call.method === "POST" &&
      call.path === `/app/installations/${SETTINGS.installationId}/access_tokens`
    ) {
      if (!this.jwtAccepted(auth.replace(/^Bearer /, "")))
        return reply(401, { message: "A JSON web token could not be decoded" });
      const token = `ghs_fake${this.tokens.size + 1}`;
      const expires = this.clock.now() + 60 * 60 * 1000;
      this.tokens.set(token, expires);
      return reply(201, { token, expires_at: new Date(expires).toISOString() });
    }
    const expires = this.tokens.get(auth.replace(/^Bearer /, ""));
    if (expires === undefined || this.clock.now() >= expires)
      return reply(401, { message: "Bad credentials" });

    const issues = `/repos/${REPO}/issues`;
    if (call.method === "POST" && call.path === issues) {
      const { title, body, labels } = call.body as { title: string; body: string; labels: string[] };
      const issue: FakeIssue = { number: this.next++, title, body, labels, state: "open" };
      this.issues.set(issue.number, issue);
      return reply(201, this.view(issue));
    }
    const one = new RegExp(`^${issues}/(\\d+)$`).exec(call.path);
    const issue = one ? this.issues.get(Number(one[1])) : undefined;
    if (issue && call.method === "GET") return reply(200, this.view(issue));
    if (issue && call.method === "PATCH") {
      issue.body = (call.body as { body: string }).body;
      return reply(200, this.view(issue));
    }
    return reply(404, { message: "Not Found" });
  }

  /** GitHub's checks: RS256 by the App's key, iss the App, iat not in the future, exp at most 10 min ahead. */
  private jwtAccepted(jwt: string): boolean {
    try {
      const { header, claims, verifies } = readJwt(jwt, TEST_KEY.publicKey);
      const now = Math.floor(this.clock.now() / 1000);
      return (
        verifies &&
        header.alg === "RS256" &&
        claims.iss === SETTINGS.appId &&
        claims.iat <= now &&
        claims.exp > now &&
        claims.exp <= now + 600
      );
    } catch {
      return false;
    }
  }

  private view(issue: FakeIssue) {
    return {
      number: issue.number,
      html_url: `https://github.com/${REPO}/issues/${issue.number}`,
      state: issue.state,
      title: issue.title,
      body: issue.body,
      labels: issue.labels.map((name) => ({ name })),
    };
  }
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** A request to the relay, from the documentation address unless `headers` say otherwise. */
export function post(body: unknown, headers: Record<string, string> = {}, path = "/report"): Request {
  return new Request(`https://relay.example${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP, ...headers },
    body: typeof body === "string" || body instanceof Uint8Array ? (body as BodyInit) : JSON.stringify(body),
  });
}

/** A new relay with its own clock, KV, rate limiter and GitHub. */
export function setUp(options: { env?: Partial<Env>; perSender?: number } = {}) {
  const clock = new Clock();
  const kv = new FakeKv(clock);
  const limiter = new FakeRateLimiter(options.perSender ?? 5);
  const github = new FakeGitHub(clock);
  const env: Env = {
    REPORTS: kv,
    RATE_LIMITER: limiter,
    RATE_SALT: SALT,
    GITHUB_APP_ID: SETTINGS.appId,
    GITHUB_INSTALLATION_ID: SETTINGS.installationId,
    GITHUB_REPO: REPO,
    GITHUB_APP_KEY: TEST_KEY.privateKey,
    ...options.env,
  };
  const relay = createRelay({ fetch: github.fetch, now: clock.now });
  const send = async (request: Request) => {
    const response = await relay.fetch(request, env);
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
  return { clock, kv, limiter, github, env, relay, send };
}
