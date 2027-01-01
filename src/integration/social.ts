import type { SocialService } from "../application/owner-actions";
import type { Composio } from "./composio";
import { facebookToolkit } from "./composio-facebook";
import { instagramToolkit } from "./composio-instagram";

/** Every social service the café can connect. */
export const socialToolkits = { instagram: instagramToolkit, facebook: facebookToolkit } satisfies Record<SocialService, Composio["toolkit"]>;
export const socialReads = Object.values(socialToolkits).flatMap(({ reads }) => reads);
