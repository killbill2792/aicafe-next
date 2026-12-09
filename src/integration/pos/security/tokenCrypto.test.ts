import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { decryptToken, encryptToken } from "./tokenCrypto";

describe("tokenCrypto", () => {
  const originalKey = process.env.TOKEN_ENCRYPTION_KEY;
  afterAll(() => {
    if (originalKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = originalKey;
  });
  beforeAll(() => {
    process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
  });

  it("round-trips a token", () => {
    const plaintext = "sq0atp-example-access-token";
    const encrypted = encryptToken(plaintext);
    expect(encrypted).not.toContain(plaintext);
    expect(decryptToken(encrypted)).toBe(plaintext);
  });

  it("produces a different ciphertext each time (random IV)", () => {
    const a = encryptToken("same-token");
    const b = encryptToken("same-token");
    expect(a).not.toBe(b);
  });

  it("throws on a tampered ciphertext instead of silently returning garbage", () => {
    const encrypted = encryptToken("secret");
    const [iv, tag, ciphertext] = encrypted.split(":");
    const changed = Buffer.from(ciphertext, "base64");
    changed[0] ^= 1;
    const tampered = [iv, tag, changed.toString("base64")].join(":");
    expect(tampered).not.toBe(encrypted);
    expect(() => decryptToken(tampered)).toThrow();
  });
});
