"use client";

import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/** Supabase Auth owns sign-in, sessions and account recovery. */
export const auth = url && key ? createClient(url, key).auth : null;

export async function authorizedFetch(input: string, init?: RequestInit) {
  const session = await auth?.getSession();
  const token = session?.data.session?.access_token;
  if (!token) throw new Error("Sign in to continue.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", "Bearer " + token);
  return fetch(input, { ...init, headers, cache: "no-store" });
}
