"use client";

import { useCallback, useEffect, useMemo, useOptimistic, useRef, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { Workspace, type Account, type AuthActions, type OwnerSession } from "../src/presentation/workspace";
import type { CafeOpening } from "../src/application/workspace-contract";
import { auth, authorizedFetch, watchWorkspace } from "./session";

type Preferences = Account["preferences"];
const preferenceKey = "aicafe";

function preferencesOf(user: User | null): Preferences {
  const stored = user?.user_metadata?.[preferenceKey];
  return stored && typeof stored === "object" ? stored as Preferences : {};
}

/** Connects Supabase Auth to the owner workspace presentation. */
export function OwnerApp({ admin }: { admin?: boolean }) {
  const [user, setUser] = useState<User | null>(null);
  const current = useRef<Session | null>(null);
  const accountId = user?.id;
  const fetch = useCallback((input: string, init?: RequestInit) =>
    authorizedFetch(input, init, accountId, current.current), [accountId]);
  // Supabase owns saved metadata; React supplies only the pending visual preference.
  const [preferences, showPreferences] = useOptimistic(preferencesOf(user), (current, change: Preferences) => ({ ...current, ...change }));
  const [status, setStatus] = useState<"loading" | "signed-out" | "recovery" | "signed-in" | "unconfigured">(auth ? "loading" : "unconfigured");

  useEffect(() => {
    if (!auth) return;
    // Native INITIAL_SESSION and subsequent Auth events are the single account projection.
    const { data } = auth.onAuthStateChange((event, session) => {
      current.current = session;
      setUser(session?.user ?? null);
      if (event === "PASSWORD_RECOVERY") setStatus("recovery");
      else if (event === "SIGNED_OUT" || (event === "INITIAL_SESSION" && !session)) setStatus("signed-out");
      else if (session) setStatus((current) => current === "recovery" && event !== "USER_UPDATED" ? current : "signed-in");
    });
    return () => { current.current = null; data.subscription.unsubscribe(); };
  }, []);

  const actions: AuthActions = useMemo(() => ({
    signIn: async (email, password) => {
      const result = await auth?.signInWithPassword({ email, password });
      if (result?.error?.code === "email_not_confirmed") return "Confirm your email address first. The link is in the email we sent you.";
      return result?.error ? "That email and password didn't match. Try again." : null;
    },
    signUp: async (email, password, cafe) => {
      // The café's details travel with the account until its owner confirms the address (OpenCafe).
      const result = await auth?.signUp({ email, password, options: { data: { cafe }, emailRedirectTo: location.origin } });
      return result?.error ? "We couldn't create the account. Check the email address and use at least 8 characters for the password." : null;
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
      cafe: user.user_metadata?.cafe as Partial<CafeOpening> | undefined,
      admin: user.app_metadata?.aicafe_admin === true,
      preferences,
      savePreferences: async (change) => {
        showPreferences(change);
        const { error } = await client.updateUser({ data: { [preferenceKey]: { ...preferencesOf(user), ...change } } });
        if (error) throw error;
        // USER_UPDATED is delivered through the existing Auth subscription.
      },
      updatePassword: async (password) => {
        const { error } = await client.updateUser({ password });
        if (error) throw new Error("That password couldn't be saved. Use at least 8 characters.");
      },
      signOut: async () => { await client.signOut(); },
      fetch,
      userId: user.id, watchWorkspace,
    };
    return { status: "signed-in", account };
  }, [status, user, preferences, showPreferences, fetch]);

  // A direct account switch must also abandon any in-flight thread selection.
  return <Workspace key={user?.id} admin={admin} session={session} auth={actions} />;
}
