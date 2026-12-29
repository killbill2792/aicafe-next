import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const workforce = { siteLogins: vi.fn(async () => ({ logins: [] })), replaceSiteLogin: vi.fn(async () => ({ logins: [] })), deleteSiteLogin: vi.fn(async () => ({ logins: [] })) };
const owner = { businessId: "b", userId: "u" };
let signedIn = true;
vi.mock("./http", async original => ({ ...await original<typeof import("./http")>(), authorized: async () => {
  if (!signedIn) throw new (await import("./workforce")).AccessError(401, "Sign in to continue.");
  return { workforce, owner };
} }));
import * as cipher from "../integration/pos/security/tokenCrypto";
import { siteLoginsRequest } from "./site-logins-http";
import { lockLogin, openLogin, signInInput } from "./site-logins";

const id = "00000000-0000-4000-8000-0000000000a1", login = { username: "owner@cafe.test", password: " made-up pass+word 1 " };
const send = (method: string, body?: unknown) => siteLoginsRequest(new Request("https://cafe.test/api/workspace/logins", { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
beforeEach(() => { signedIn = true; vi.clearAllMocks(); vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64")); });

it("opens a login only for its owner, café and website, with the server's key", () => {
  const site = "https://shop.example", login_enc = lockLogin(cipher, owner, site, login);
  expect(login_enc).not.toContain("owner@");
  expect(openLogin(cipher, owner, { site, login_enc })).toEqual(login);
  // Locked twice, the same login does not look the same.
  expect(lockLogin(cipher, owner, site, login)).not.toBe(login_enc);
  for (const [whose, at] of [[{ ...owner, userId: "other" }, site], [{ ...owner, businessId: "other" }, site], [owner, "https://shop.example.evil.test"]] as const)
    expect(openLogin(cipher, whose, { site: at, login_enc })).toBeUndefined();
  expect(openLogin(cipher, owner, { site, login_enc: login_enc.slice(0, -4) + "AAAA" })).toBeUndefined();
  vi.stubEnv("TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64"));
  expect(openLogin(cipher, owner, { site, login_enc })).toBeUndefined();
});

it("takes a password exactly as it was typed, and a saved login without one", () => {
  expect(signInInput.parse({ type: "signin", save: true, ...login, username: " owner@cafe.test " })).toMatchObject(login);
  expect(signInInput.parse({ type: "signin", saved: true, password: "ignored" })).toEqual({ type: "signin", saved: true });
  for (const wrong of [{}, { username: "", password: "x", save: true }, { ...login, password: "", save: true }, { ...login, save: true, site: "http://shop.example" }])
    expect(signInInput.safeParse({ type: "signin", ...wrong }).success).toBe(false);
});

it("lists, replaces and deletes saved logins for the signed-in owner only, and never repeats a password", async () => {
  expect(await (await send("GET")).json()).toEqual({ logins: [] });
  expect((await send("POST", { id, ...login })).status).toBe(200);
  expect(workforce.replaceSiteLogin).toHaveBeenCalledExactlyOnceWith(owner, { id, ...login });
  expect((await send("DELETE", { id })).status).toBe(200);
  expect(workforce.deleteSiteLogin).toHaveBeenCalledExactlyOnceWith(owner, id);
  const wrong = await send("POST", { id: "1", ...login });
  expect(wrong.status).toBe(400);
  expect(JSON.stringify(await wrong.json())).not.toContain("made-up");
  expect((await send("DELETE", {})).status).toBe(400);
  expect((await send("PUT", { id })).status).toBe(405);
  signedIn = false;
  for (const [method, body] of [["GET"], ["POST", { id, ...login }], ["DELETE", { id }]] as const) expect((await send(method, body)).status).toBe(401);
  expect([workforce.siteLogins, workforce.replaceSiteLogin, workforce.deleteSiteLogin].map(call => call.mock.calls.length)).toEqual([1, 1, 1]);
});
