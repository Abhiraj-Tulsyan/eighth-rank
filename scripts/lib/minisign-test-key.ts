/**
 * A throwaway minisign key pair for tests (never the release key), as
 * tauri.conf.json's `plugins.updater.pubkey` holds a public key and as
 * `tauri signer sign` writes a `.sig` file: base64 of minisign's text, the
 * file prehashed with BLAKE2b-512 ("ED"), or the older unhashed form ("Ed").
 */
import { createHash, generateKeyPairSync, sign } from "node:crypto";

export function testKey(keyNum = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x as string, "base64url");
  const pubkey = Buffer.from(
    `untrusted comment: minisign public key\n${Buffer.concat([Buffer.from("Ed"), keyNum, raw]).toString("base64")}\n`,
  ).toString("base64");
  const signFile = (bytes: Buffer, comment: string, algorithm: "ED" | "Ed" = "ED") => {
    const message = algorithm === "ED" ? createHash("blake2b512").update(bytes).digest() : bytes;
    const signature = sign(null, message, privateKey);
    const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
    const box = `untrusted comment: signature\n${Buffer.concat([Buffer.from(algorithm), keyNum, signature]).toString("base64")}\ntrusted comment: ${comment}\n${global.toString("base64")}\n`;
    return Buffer.from(box).toString("base64");
  };
  return { pubkey, signFile };
}
