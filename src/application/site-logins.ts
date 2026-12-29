import { z } from "zod";
import type { Owner, SiteLogin } from "../business/workforce-store";

/** A website login of the owner's, as it is typed. It exists in the clear only on its way to the café computer. */
export type Login = { username: string; password: string };
type Cipher = { encryptToken(plaintext: string): string; decryptToken(stored: string): string };
const sealed = z.object({ business: z.string(), owner: z.string(), site: z.string(), username: z.string(), password: z.string() });

/** Locks a login together with whose it is and the website it is for, so one moved to another row opens for nobody. */
export const lockLogin = (cipher: Cipher, owner: Owner, site: string, { username, password }: Login) =>
  cipher.encryptToken(JSON.stringify({ business: owner.businessId, owner: owner.userId, site, username, password }));
/** Nothing for one that is locked for somebody or something else, or with a key the server no longer has. */
export function openLogin(cipher: Cipher, owner: Owner, saved: Pick<SiteLogin, "site" | "login_enc">): Login | undefined {
  try {
    const { business, owner: whose, site, username, password } = sealed.parse(JSON.parse(cipher.decryptToken(saved.login_enc)));
    return business === owner.businessId && whose === owner.userId && site === saved.site ? { username, password } : undefined;
  } catch { return undefined; }
}

/** What the owner sends from a sign-in card. Without a password it is the login already saved for that website. `site` is the
 * website they agreed to when the one they were asked for sends its visitors to another to sign in. */
export const signInInput = z.union([
  z.object({ type: z.literal("signin"), saved: z.literal(true) }),
  z.object({ type: z.literal("signin"), site: z.url({ protocol: /^https$/ }).optional(), save: z.boolean(),
    username: z.string().trim().min(1).max(320), password: z.string().min(1).max(1000) }),
]);
export type SignInInput = z.infer<typeof signInInput>;
export const loginInput = z.strictObject({ id: z.uuid(), username: z.string().trim().min(1).max(320), password: z.string().min(1).max(1000) });
