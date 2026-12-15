import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const randomId = (bytes = 32): string => randomBytes(bytes).toString("base64url");

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("base64url");

/** Constant-time string comparison that does not leak length. */
export const safeEqual = (a: string, b: string): boolean =>
  timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

const deriveKey = (secret: string, purpose: string): Buffer =>
  Buffer.from(hkdfSync("sha256", secret, "pekkinen-health", purpose, 32));

export const sign = (secret: string, payload: string): string =>
  createHmac("sha256", deriveKey(secret, "session")).update(payload).digest("base64url");

/** AES-256-GCM. Output: base64url(iv | tag | ciphertext). */
export const encrypt = (secret: string, plaintext: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret, "storage"), iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
};

export const decrypt = (secret: string, encoded: string): string | null => {
  try {
    const raw = Buffer.from(encoded, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(secret, "storage"), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
};

export const pkceChallenge = (verifier: string): string => sha256(verifier);
