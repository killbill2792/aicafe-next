"use client";

import { useEffect, useMemo, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { Workspace, type Account, type AuthActions, type OwnerSession } from "../src/presentation/workspace";
import { auth, authorizedFetch } from "./session";

type Preferences = Account["preferences"];
const preferenceKey = "aicafe";

function preferencesOf(user: User | null): Preferences {
  const stored = user?.user_metadata?.[preferenceKey];
  return stored && typeof stored === "object" ? stored as Preferences : {};
}

/** Connects Supabase Auth to the owner workspace presentation. */
export function OwnerApp() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<"loading" | "signed-out" | "recovery" | "signed-in" | "unconfigured">(auth ? "loading" : "unconfigured");

  useEffect(() => {
    if (!auth) return;
    let live = true;
    auth.getSession().then(({ data }) => {
      if (!live) return;
      setUser(data.session?.user ?? null);
      setStatus((current) => current === "recovery" ? current : data.session ? "signed-in" : "signed-out");
    });
    const { data } = auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      if (event === "PASSWORD_RECOVERY") setStatus("recovery");
      else if (event === "SIGNED_OUT") setStatus("signed-out");
      else if (session) setStatus((current) => current === "recovery" && event !== "USER_UPDATED" ? current : "signed-in");
    });
    return () => { live = false; data.subscription.unsubscribe(); };
  }, []);

  const actions: AuthActions = useMemo(() => ({
    signIn: async (email, password) => {
      const result = await auth?.signInWithPassword({ email, password });
      return result?.error ? "That email and password didn't match. Try again." : null;
    },
    requestReset: async (email) => {
      const result = await auth?.resetPasswordForEmail(email, { redirectTo: location.origin });
      return result?.error ? "We couldn't send a reset link. Check the email address and try again." : null;
    },
    completeRecovery: async (password) => {
      const result = await auth?.updateUser({ password });
      if (result?.error) return "That password couldn't be saved. Use at least 8 characters.";
      setStatus("signed-in");
      return null;
    },
  }), []);

  const session: OwnerSession = useMemo(() => {
    if (status !== "signed-in" || !user || !auth) return { status: status === "signed-in" ? "loading" : status };
    const client = auth;
    const account: Account = {
      email: user.email ?? null,
      preferences: preferencesOf(user),
      savePreferences: async (change) => {
        const { data, error } = await client.updateUser({ data: { [preferenceKey]: { ...preferencesOf(user), ...change } } });
        if (error) throw error;
        if (data.user) setUser(data.user);
      },
      updatePassword: async (password) => {
        const { error } = await client.updateUser({ password });
        if (error) throw new Error("That password couldn't be saved. Use at least 8 characters.");
      },
      signOut: async () => { await client.signOut(); },
      fetch: authorizedFetch,
    };
    return { status: "signed-in", account };
  }, [status, user]);

  return <Workspace session={session} auth={actions} />;
}
