/**
 * The GitHub App's JWT and key, checked with Node.js's own crypto (OpenSSL) as
 * the reference: RFC 7519 / RFC 7518 (RS256) and GitHub's rules for App JWTs
 * (iat 60 s in the past, exp at most 10 minutes ahead, iss the App).
 */

import { createPrivateKey } from "node:crypto";
import { describe, expect, test } from "vitest";
import { readJwt, TEST_KEY } from "../test/fakes";
import { appJwt, GitHubError, pemToPkcs8 } from "./github";

const NOW_MS = Date.UTC(2026, 11, 11, 12, 0, 0);
const NOW = NOW_MS / 1000;
const pkcs8Pem = createPrivateKey(TEST_KEY.privateKey).export({ type: "pkcs8", format: "pem" }).toString();

describe("the App's JWT", () => {
  test.each([
    ["PKCS#1 key, as GitHub gives it", TEST_KEY.privateKey],
    ["PKCS#8 key", pkcs8Pem],
    ["key pasted with \\n written out", TEST_KEY.privateKey.replace(/\n/g, "\\n")],
  ])(
    "from a %s: RS256, verifies with the public key, iat 60 s ago, exp within 10 min, iss the App",
    async (_, key) => {
      const { header, claims, verifies } = readJwt(await appJwt("123456", key, NOW_MS), TEST_KEY.publicKey);
      expect(verifies).toBe(true);
      expect(header).toEqual({ alg: "RS256", typ: "JWT" });
      expect(claims.iss).toBe("123456");
      expect(claims.iat).toBe(NOW - 60);
      expect(claims.exp).toBeGreaterThan(NOW);
      expect(claims.exp).toBeLessThanOrEqual(NOW + 600);
    },
  );

  test("a PKCS#1 key is wrapped into exactly the PKCS#8 bytes OpenSSL writes", () => {
    const openssl = createPrivateKey(TEST_KEY.privateKey).export({ type: "pkcs8", format: "der" });
    expect(Buffer.from(pemToPkcs8(TEST_KEY.privateKey)).equals(openssl)).toBe(true);
  });

  test.each([
    ["not a key", "not a key"],
    ["a public key", TEST_KEY.publicKey],
    ["mismatched armour", TEST_KEY.privateKey.replace("END RSA PRIVATE KEY", "END PRIVATE KEY")],
    ["broken base64", "-----BEGIN RSA PRIVATE KEY-----\n@@@@\n-----END RSA PRIVATE KEY-----"],
  ])("%s is refused as a GitHub error (the relay answers 503)", async (_, key) => {
    await expect(appJwt("123456", key, NOW_MS)).rejects.toBeInstanceOf(GitHubError);
  });
});
