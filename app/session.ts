"use client";

import { createClient, type Session } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Supabase Auth owns sign-in, sessions and account recovery. */
const client = url && key ? createClient(url, key) : null;
export const auth = client?.auth ?? null;

export function watchWorkspace(userId: string, wake: () => void) {
  if (!client) return;
  const channel = client.channel("workspace:" + userId, { config: { private: true } })
    .on("broadcast", { event: "changed" }, wake)
    .subscribe(status => { if (status === "SUBSCRIBED") wake(); });
  return () => { void client.removeChannel(channel); };
}

export async function authorizedFetch(input: string, init: RequestInit | undefined, userId: string | undefined, current: Session | null) {
  // Start the selected GET inside the click. The existing Supabase Auth
  // listener delivers sign-out and token changes. Let Auth refresh near expiry.
  const session = input.endsWith("/events") && !init?.method && current?.expires_at && current.expires_at * 1000 > Date.now() + 60_000
    ? current : (await auth?.getSession())?.data.session;
  const token = session?.access_token;
  if (!token || session?.user.id !== userId) throw new Error("Sign in to continue.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", "Bearer " + token);
  const response = await fetch(input, { ...init, headers, cache: "no-store" });
  // AI Cafe always refuses in JSON. Any other 403 is the host's browser check in front of the site: the request never
  // reached the app, so it says nothing about this account's access. Callers handle it as a lost connection.
  if (response.status === 403 && !response.headers.get("Content-Type")?.includes("json")) throw new TypeError("The request did not reach AI Cafe.");
  return response;
}
