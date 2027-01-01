import { createClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { signInStep } from "./sign-in-words";

/** Supabase's own client, so its answers have the shape the page gets. Only the network is a fixture. */
const answering = (answer: () => Response) => createClient("https://fixture.test", "fixture", { global: { fetch: async () => answer() }, auth: { persistSession: false, autoRefreshToken: false } }).auth;
const refused = (status: number, error_code?: string, more = {}) => () => Response.json({ code: status, error_code, msg: "Fixture", ...more }, { status });
const email = "owner@example.test", password = "long enough";
const signIn = (answer: () => Response) => signInStep("signIn", () => answering(answer).signInWithPassword({ email, password }));
const signUp = (answer: () => Response) => signInStep("signUp", () => answering(answer).signUp({ email, password }));
const reset = (answer: () => Response) => signInStep("reset", () => answering(answer).resetPasswordForEmail(email));

it("blames the email and password only when the sign-in service refused them", async () => {
  expect(await signIn(refused(400, "invalid_credentials"))).toBe("That email and password didn't match. Try again.");
  expect(await signIn(refused(400, "email_not_confirmed"))).toMatch(/^Confirm your email address first/);
  expect(await signUp(refused(422, "weak_password", { weak_password: { reasons: ["length"] } }))).toMatch(/at least 8 characters/);
  expect(await signUp(refused(400, "email_address_invalid"))).toMatch(/Check the email address/);
  expect(await signUp(refused(422, "user_already_exists"))).toMatch(/already an account/);
  expect(await reset(refused(400, "validation_failed"))).toMatch(/Check the email address/);
});

it("says it can't be reached, is limiting tries, or can't say why, at every step and without blaming what was typed", async () => {
  const offline = () => { throw new TypeError("Failed to fetch"); };
  // Down, behind a gateway's own page, paused, or no connection at all.
  const down = [refused(500, "unexpected_failure"), refused(504, "request_timeout"), () => new Response("<html>Bad gateway</html>", { status: 502 }), refused(540), offline];
  for (const step of [signIn, signUp, reset]) {
    for (const answer of down) {
      const words = await step(answer);
      expect(words).toMatch(/^AI Cafe can't be reached right now/);
      expect(words).not.toMatch(/password|email address/i);
    }
    expect(await step(refused(429, "over_request_rate_limit"))).toMatch(/^Too many tries/);
    expect(await step(refused(403, "user_banned"))).toMatch(/can't say why/);
  }
});

it("says why a new password wasn't saved, and nothing when a step worked", async () => {
  const change = (error: { name?: string; code?: string; status?: number } | null) => signInStep("password", async () => ({ error }));
  expect(await change({ code: "weak_password", status: 422 })).toMatch(/at least 8 characters/);
  expect(await change({ code: "same_password", status: 422 })).toMatch(/already your password/);
  // Supabase's client itself notices that nobody is signed in any more, as with a reset link that was used before.
  expect(await signInStep("password", () => answering(refused(500)).updateUser({ password }))).toMatch(/^Your sign-in has ended/);
  expect(await change({ status: 503 })).toMatch(/can't be reached/);
  expect(await change(null)).toBeNull();
});
