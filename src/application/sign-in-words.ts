/** What Supabase Auth says about a step it did not do, as the owner or a staff member reads it. The service names a refusal
 * by its code (https://supabase.com/docs/guides/auth/debugging/error-codes). Only a code that is about what was entered blames
 * it. Without an answer, or with a fault in the service, nothing is known about the email or the password. */
const newPassword = "That password couldn't be saved. Use at least 8 characters.";
const checkAccount = "We couldn't create the account. Check the email address and use at least 8 characters for the password.";
const checkReset = "We couldn't send a reset link. Check the email address and try again.";
const signInAgain = "Your sign-in has ended, so the password wasn't changed. Sign in again, or ask for a new reset link.";
const hasAccount = "There is already an account with this email address. Sign in, or reset your password.";
const refusals = {
  signIn: { invalid_credentials: "That email and password didn't match. Try again.",
    email_not_confirmed: "Confirm your email address first. The link is in the email we sent you." },
  signUp: { validation_failed: checkAccount, email_address_invalid: checkAccount, weak_password: checkAccount, email_exists: hasAccount, user_already_exists: hasAccount },
  reset: { validation_failed: checkReset, email_address_invalid: checkReset },
  password: { validation_failed: newPassword, weak_password: newPassword, same_password: "That is already your password. Choose a new one.",
    session_expired: signInAgain, session_not_found: signInAgain, reauthentication_needed: signInAgain },
} satisfies Record<string, Record<string, string>>;

type Refused = { name?: string; code?: string; status?: number };

/** Runs one step with the sign-in service. Null when it was done, otherwise what to tell the person. */
export async function signInStep(step: keyof typeof refusals, run: () => Promise<{ error: Refused | null } | undefined>) {
  let error: Refused | null | undefined;
  try { error = (await run())?.error; } catch (thrown) { error = thrown && typeof thrown === "object" ? thrown : {}; }
  if (!error) return null;
  const { name, code, status } = error, refused: Partial<Record<string, string>> = refusals[step];
  if (code && refused[code]) return refused[code];
  if (name === "AuthSessionMissingError" && step === "password") return signInAgain;
  if (status === 429) return "Too many tries in a short time. Wait a few minutes, then try again.";
  if (!status || status >= 500) return "AI Cafe can't be reached right now, so nothing was checked or changed. Check your connection, or try again in a few minutes.";
  return "That didn't work, and we can't say why. Try again in a few minutes.";
}
