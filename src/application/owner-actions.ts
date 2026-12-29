import { z } from "zod";
import { v5 as uuidv5 } from "uuid";
import { earlierRequest, earlierTools } from "./earlier-requests";

/**
 * The one path for whatever an employee wants to do outside AI Cafe in the owner's name (docs/owner-requests.md). An employee
 * makes one request: which service, which action and its details. The card draws that saved request, and the owner's yes
 * carries out that same request. A new service is its entry here and its connection (`placeFor` in workforce.ts).
 */
export const services = {
  gmail: { name: "Gmail", connection: "Google" },
  instagram: { name: "Instagram", connection: "Instagram" },
  facebook: { name: "Facebook", connection: "Facebook" },
  aicafe: { name: "AI Cafe", connection: undefined },
} as const;
export type ServiceId = keyof typeof services;
/** Joined through Composio, all in the same way. */
export const socialServices = ["instagram", "facebook"] as const satisfies readonly ServiceId[];
export type SocialService = typeof socialServices[number];
export const isSocial = (id: unknown): id is SocialService => (socialServices as readonly unknown[]).includes(id);
export const isService = (id: unknown): id is ServiceId => typeof id === "string" && Object.hasOwn(services, id);
const list = (names: readonly string[], word = "and") => names.length < 2 ? names.join() : names.slice(0, -1).join(", ") + " " + word + " " + names.at(-1);
/** Services in words, such as "Instagram and Facebook". */
export const serviceNames = (ids: readonly string[], word?: string) => list(ids.map(id => isService(id) ? services[id].name : sentence(id)), word);

const line = z.string().trim().min(1).regex(/^[^\r\n]+$/);
const text = z.string().trim().min(1);
export const emailPurpose = z.discriminatedUnion("type", [
  z.object({ type: z.literal("order"), item: line, packs: z.int().positive(), packSize: line,
    price: z.number().positive(), currency: z.string().regex(/^[A-Z]{3}$/), expiresAt: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ type: z.enum(["event", "outreach"]), source: line, reason: line, previousContact: line, asOf: z.iso.date() }).strict(),
]);
export type EmailPurpose = z.infer<typeof emailPurpose>;
export function orderTerms(terms: Extract<EmailPurpose, { type: "order" }>) {
  if (!Intl.supportedValuesOf("currency").includes(terms.currency)) return;
  const digits = new Intl.NumberFormat("en", { style: "currency", currency: terms.currency }).resolvedOptions().maximumFractionDigits!;
  const minor = Math.round(terms.price * 10 ** digits);
  if (minor / 10 ** digits !== terms.price || !Number.isSafeInteger(terms.packs * minor)) return;
  return { packs: terms.packs, currency: terms.currency, total: terms.packs * minor / 10 ** digits };
}
/** The message as it is sent: an order's terms are part of it. */
export function approvedText(body: string, purpose?: EmailPurpose) {
  if (purpose?.type !== "order") return body.trim();
  const terms = orderTerms(purpose);
  if (!terms) return;
  return body.trim() + "\n\nPurchase order · " + purpose.item + "\n" + purpose.packs + " packs (" + purpose.packSize + ") × " +
    purpose.price + " " + purpose.currency + " per pack. Maximum total " + terms.total + " " + terms.currency + ". Valid until " + purpose.expiresAt + ".";
}

type Details = Record<string, unknown>;
/** What the owner reads about one action, beside what goes out. */
export type ActionWords = {
  /** What it is, such as "Email", and what became of it once done, such as "sent". */
  name: string; done: string;
  question: string; yes: string;
  /** After the tap, while it is under way, and when it did not happen. */
  said: readonly [string, string, string];
  /** Which one it was, for its one line afterwards, and what more to say when it was done. */
  about: string; detail?: string;
  /** Everyone can see the result. */
  open?: boolean;
  /** When it repeats. */
  schedule?: { expression: string; timezone: string };
  /** What the owner confirms with a tick before the yes. */
  confirm?: string;
};
/** How the details of a known action are laid out. Whatever a layout does not mention is drawn as a row or a text. */
type Layout = { title?: string; pictures?: string; texts?: readonly string[]; labels?: Readonly<Record<string, string>>;
  /** Already on the card in other words: in the question, the line under it, or the customer's comment. */
  said?: readonly string[] };
type Spec<D extends Details = Details> = {
  on: readonly ServiceId[];
  details: z.ZodType<D>;
  words(details: D, places: string): ActionWords;
  layout: Layout;
  /** Exactly what goes out, when that is more than the details as they were given. */
  outgoing?(details: D): Details;
  /** Must name the period it is good for. Any other action may. */
  timed?: true;
  /** The owner may tie it to an approved plan on its card. */
  plan?: true;
  /** Only while the owner is in the conversation. */
  chat?: true;
  problem?(details: D, asked: { services: readonly string[]; linked: boolean; now: number }): string | undefined;
};
const action = <D extends Details>(spec: Spec<D>) => spec as unknown as Spec;
const nativeId = z.string().regex(/^\d+(_\d+)*$/);
/** The most photos one post holds. Instagram's own limit is the lower one. */
export const photoLimit = 10;
const photoIds = (most: number) => z.array(z.uuid().toLowerCase()).max(most);
const start = (words: string, length = 60) => { const [first] = words.trim().split("\n"); return first.length > length ? first.slice(0, length - 1).trimEnd() + "…" : first; };

const email = z.object({
  purpose: emailPurpose.optional().describe("Only for a supplier order (order), or for writing to someone about an event (event) or an offer (outreach)."),
  to: z.array(z.email()).min(1).describe("Recipient email addresses."),
  cc: z.array(z.email()).optional().describe("Copied email addresses, if any."),
  subject: text, body: text.describe("The full message as plain text, signed as the owner wants it signed."),
}).strict();
const post = z.object({
  photos: photoIds(photoLimit).default([]).describe("imageIds in the order they are shown: photos the owner attached, from owner_photos, or pictures from create_image. Instagram needs at least one, and takes shapes from 4:5 portrait to 1.91:1 wide."),
  text: text.describe("The full words of the post, with its hashtags."),
}).strict();
const reply = z.object({
  postId: nativeId.describe("The post the comment is on, as the service gives it."),
  commentId: nativeId, text: text.describe("The full reply."),
}).strict();
const routine = z.object({
  name: text.max(256), expression: text.describe("When it runs, as a five-field cron expression."), timezone: text, instructions: text,
}).strict();

export const actions: Readonly<Record<string, Spec>> = {
  send_email: action({
    on: ["gmail"], details: email, plan: true,
    outgoing: ({ purpose, body, ...rest }) => {
      const { type: _type, ...basis } = purpose && purpose.type !== "order" ? purpose : { type: undefined };
      return { ...rest, ...basis, body: approvedText(body, purpose) ?? body };
    },
    layout: { title: "subject", texts: ["body"] },
    words: ({ purpose, to, subject }) => ({
      name: "Email", done: "sent", about: subject, detail: to.join(", "), said: ["Sent", "Sending…", "Not sent"],
      ...(purpose?.type === "order" ? { question: "Can I place this order?", yes: "Place order" } : { question: "Can I send this email?", yes: "Send" }),
      ...(purpose ? { confirm: purpose.type === "order" ? "I verified the supplier and authorize this purchase at the stated maximum."
        : purpose.type === "event" ? "I checked the lead, prior contact and permission to send." : "I selected this recipient and verified marketing permission." } : {}),
    }),
    problem: ({ purpose, to, cc }, { linked, now }) => !purpose ? undefined
      : to.length !== 1 || cc?.length ? "This can go to one recipient only, with nobody copied. Ask for a change."
      : !linked ? "This needs an approved plan behind it. Choose the plan here, or ask for a change."
      : purpose.type === "order" ? !orderTerms(purpose) ? "The price or currency of this order can’t be added up. Ask for a change."
        : Date.parse(purpose.expiresAt) <= now ? "The terms of this order have run out. Ask for new ones." : undefined
      : Date.parse(purpose.asOf) > now ? "The date this was checked is in the future. Ask for a change." : undefined,
  }),
  post: action({
    on: ["instagram", "facebook"], details: post, timed: true, plan: true,
    layout: { pictures: "photos", texts: ["text"] },
    words: ({ text }, places) => ({ name: "Post", done: "published", question: "Can I post this on " + places + "?", yes: "Publish",
      said: ["Published", "Publishing…", "Not posted"], about: start(text), open: true }),
    problem: ({ photos }, { services }) => services.includes("instagram") && !photos.length ? "Instagram needs at least one photo. Ask for a change." : undefined,
  }),
  reply: action({
    on: ["instagram", "facebook"], details: reply, timed: true, plan: true,
    layout: { texts: ["text"], said: ["postId", "commentId"] },
    words: ({ text }) => ({ name: "Reply", done: "sent", question: "Can I post this reply?", yes: "Reply",
      said: ["Replied", "Sending…", "Not posted"], about: start(text), open: true }),
    problem: (_details, { services }) => services.length > 1 ? "A reply belongs to one comment, on one service. Ask for a change." : undefined,
  }),
  add_routine: action({
    on: ["aicafe"], details: routine, chat: true,
    layout: { texts: ["instructions"], said: ["name", "expression", "timezone"], labels: { instructions: "What I’ll do" } },
    words: ({ name, expression, timezone }) => ({ name: "Routine", done: "added", question: "Can I do this regularly: " + name + "?", yes: "Add it",
      said: ["Added", "Adding…", "Not added"], about: name, schedule: { expression, timezone } }),
  }),
};

export const actionKnown = (name: string) => Object.hasOwn(actions, name);
const decision = z.object({ id: z.uuid().toLowerCase(), revision: z.number().int().positive() }).strict().optional()
  .describe("The approved plan this carries out, if there is one.");
const period = { validFrom: z.iso.datetime({ offset: true }), expiresAt: z.iso.datetime({ offset: true }) };
/** One action, complete. */
const form = (name: string, { on, details, timed }: Spec) => z.object({
  action: z.literal(name), services: z.array(z.enum(on as [ServiceId, ...ServiceId[]])).min(1), details, decision,
  validFrom: timed ? period.validFrom : period.validFrom.optional(), expiresAt: timed ? period.expiresAt : period.expiresAt.optional(),
}).strict();

export const requestActionName = "request_action";
/** The employee's one tool for all of it. `offered` are the services this deployment can connect. What every action has in
 * common is asked for once, so another action adds only its own details. */
export function actionFunctions(metadata: Record<string, string>, offered: readonly ServiceId[]) {
  if (metadata.kind !== "conversation" && metadata.kind !== "work") return [];
  const open = Object.entries(actions).filter(([, spec]) => !spec.chat || metadata.kind === "conversation")
    .map(([name, spec]) => ({ name, ...spec, on: spec.on.filter(id => offered.includes(id)) })).filter(({ on }) => on.length);
  if (!open.length) return [];
  const timed = open.filter(spec => spec.timed).map(({ name }) => name), needed = timed.length ? " Always say it for " + list(timed) + "." : "";
  const places = Map.groupBy(open, ({ on }) => list(on, "or"));
  return [{
    type: "function" as const, name: requestActionName, async: true, defer_loading: true,
    description: "Ask the owner to let you do one thing in their name: send an email from their Gmail, publish a post, answer a public comment"
      + (metadata.kind === "conversation" ? ", or add a recurring routine" : "") + ". The owner sees every detail on a card and says yes or no. The card stays open until they decide; you can "
      + "finish your reply meanwhile. The answer arrives later as this tool's result: it happened only where the result says done, for each service on its own. "
      + "Use only services employee_profile shows as connected; for another, ask the owner to connect it in Connections.",
    parameters: plainForm(z.toJSONSchema(z.object({
      request: z.union(open.map(({ name, details }) => z.object({ action: z.literal(name), details }).strict())),
      services: z.array(z.enum(open.flatMap(({ on }) => on) as [ServiceId, ...ServiceId[]])).min(1)
        .describe("Every place it goes to, in one request. " + [...places].map(([on, specs]) => list(specs.map(({ name }) => name)) + ": " + on).join("; ") + "."),
      validFrom: period.validFrom.optional().describe("From when it may go out." + needed),
      expiresAt: period.expiresAt.optional().describe("After this it is out of date and must not go out." + needed),
      decision,
    }).strict(), { io: "input" })) as Record<string, unknown>,
  }];
}
/** The form in the keywords OpenAI shows the model: it drops the others, such as `oneOf` and `const`, without a word. */
function plainForm(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(plainForm);
  if (!schema || typeof schema !== "object") return schema;
  return Object.fromEntries(Object.entries(schema).flatMap(([key, value]) => key === "oneOf" ? [["anyOf", plainForm(value)]] : key === "const" ? [["enum", [value]]]
    : key === "pattern" || key === "$schema" || key === "maximum" && value === Number.MAX_SAFE_INTEGER ? [] : [[key, plainForm(value)]]));
}

export type ActionRequest = { action: string; services: string[]; details: Details; validFrom?: string; expiresAt?: string;
  decision?: { id: string; revision: number } };
/** A request that can be carried out: a known action whose details are complete. */
export type KnownAction = ActionRequest & { services: ServiceId[]; spec: Spec };
type Call = { name?: string | null; turn_id: string; call_id: string; arguments: Record<string, unknown> };

const record = (value: unknown): Details => {
  if (typeof value === "string") try { value = JSON.parse(value); } catch { return {}; }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Details : {};
};
/** A saved call as the request it holds. One the app does not know, or that is incomplete, is read too, so its card can show
 * everything in it; `known` is set only when a yes can carry it out. */
export function readAction(tool: string | null | undefined, args: unknown) {
  const earlier = earlierRequest(tool), saved = record(args);
  const { request: asked, ...shared } = saved;
  const { action: name, services: places, details, ...rest } = earlier ? earlier.request(saved) : { ...shared, ...record(asked) };
  // What does not have the form's shape is kept as a detail, so the card shows it.
  const inside = record(details), loose = (key: string, value: unknown, fits: boolean) => fits || value === undefined ? {} : { [key]: value };
  const request: ActionRequest = { ...rest, action: typeof name === "string" ? name : "", services: Array.isArray(places) ? [...new Set(places.map(String))] : [],
    details: { ...inside, ...loose("details", details, typeof details === "object" || Object.keys(inside).length > 0), ...loose("services", places, Array.isArray(places)), ...loose("action", name, typeof name === "string") } };
  const spec = Object.hasOwn(actions, request.action) ? actions[request.action] : undefined;
  const parsed = spec && form(request.action, spec).safeParse(request);
  const account = earlier?.account?.(saved);
  return { request, words: earlier?.words ?? { done: "done", declined: "declined" }, ...(typeof account === "string" ? { account } : {}),
    known: parsed?.success ? { ...parsed.data as unknown as ActionRequest & { services: ServiceId[] }, spec: spec! } satisfies KnownAction : undefined };
}

/** An approval the platform itself waits for, read the same way: `toolName` is the tool, after its service when it has one. */
export function nativeAction(toolName: string, args: unknown) {
  const [service, name] = toolName.includes("/") ? toolName.split("/", 2) : [undefined, toolName];
  return { request: { action: name, services: service ? [service] : [], details: record(args) } satisfies ActionRequest, known: undefined };
}

/** The approval ID names the exact content, so a yes never reaches anything but what was on the card. */
export const actionId = (call: Call) => earlierRequest(call.name)?.id(call)
  ?? ["action", call.turn_id, call.call_id, uuidv5(JSON.stringify(call.arguments), uuidv5.URL)].join(":");
export const isActionId = (id: string) => /^(action|email|publication|routine):/.test(id);
/** What its receipts are kept under. */
export const actionKey = (call: Call, sessionId: string) => earlierRequest(call.name)?.key(call, sessionId) ?? ["action", call.turn_id, call.call_id].join(":");

/** Why a known request cannot be carried out as it is, in the owner's words. */
export function actionProblem(known: KnownAction, { linked = false, now = Date.now() } = {}) {
  if (known.validFrom && Date.parse(known.validFrom) > now) return "It isn’t time for this yet.";
  if (known.expiresAt && !(now < Date.parse(known.expiresAt))) return "The time for this has passed. Ask for a new one.";
  return known.spec.problem?.(known.details, { services: known.services, linked: linked || !!known.decision, now });
}

/** What a yes on the card still waits for: the owner must have seen where it goes and everything that goes out. Once nothing is
 * left to do anywhere, it waits for nothing, because it only tells the employee what became of it. */
export function yesWaitsFor({ places, problem, confirm }: { places: readonly ActionPlace[]; problem?: string | undefined; confirm?: string | undefined }, card: { photos: boolean; ticked: boolean }) {
  const open = places.filter(place => !place.state);
  if (places.length && !open.length) return undefined;
  return problem ?? open.find(place => place.problem)?.problem ?? (!open.length || open.some(place => !place.binding) ? "Wait a moment, so you can see exactly where this goes."
    : !card.photos ? "Wait for the photos, so you can see exactly what goes out." : confirm && !card.ticked ? "Tick the box above first." : undefined);
}

/** A name from code in plain words, such as "Opening hours" for `opening_hours`. */
export function sentence(name: string) {
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_\-./]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Details";
}
/** The words on the card. An action the app has no words for is asked by its own name. */
export function actionWords({ request, known }: Pick<ReturnType<typeof readAction>, "request" | "known">): ActionWords {
  const places = serviceNames(request.services);
  if (known) return known.spec.words(known.details, places);
  const what = sentence(request.action || "do this");
  return { name: what, done: "approved", question: "Can I do this" + (places ? " in " + places : "") + ": " + what.toLowerCase() + "?", yes: "Approve",
    said: ["Approved", "Working on it…", "Not done"], about: places || "Your approval" };
}

export type ActionView = { title?: string; pictures: string[]; rows: { label: string; value: string }[]; texts: { label?: string; text: string }[] };
/** What waits, in one line for a list: the question, and which one it is about. */
export function actionTitle(read: Pick<ReturnType<typeof readAction>, "request" | "known">) {
  const { question, about } = actionWords(read);
  return !read.known || question.includes(about) ? question : question + " " + about;
}
/** Whatever the details hold, as something to draw: pictures, short facts, and texts in full. Nothing in them is left out, whether
 * or not the app knows the action. `named` turns an ID the owner cannot read into its name. */
export function drawDetails(details: Details, layout: Layout = {}, named: (value: string) => string | undefined = () => undefined): ActionView {
  const view: ActionView = { pictures: [], rows: [], texts: [] };
  const words = (value: unknown) => value === null || value === undefined || value === "" ? "None" : typeof value === "boolean" ? value ? "Yes" : "No"
    : typeof value === "string" ? named(value) ?? value : String(value);
  const plain = (value: unknown) => value === null || typeof value !== "object";
  const add = (label: string, value: string, key: string) => layout.texts?.includes(key) ? view.texts.push({ text: value, ...(layout.labels?.[key] ? { label } : {}) })
    : value.length > 80 || value.includes("\n") ? view.texts.push({ label, text: value }) : view.rows.push({ label, value });
  const walk = (value: unknown, label: string, key: string) => {
    if (Array.isArray(value) && value.length && value.every(plain)) {
      const each = value.map(words);
      add(label, each.join(each.some(entry => entry.includes(",")) ? "\n" : ", "), key);
    } else if (Array.isArray(value) && value.length) value.forEach((entry, i) => walk(entry, label + " " + (i + 1), key));
    else if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length)
      for (const [name, entry] of Object.entries(value)) walk(entry, label + " · " + sentence(name).toLowerCase(), name);
    else add(label, plain(value) ? words(value) : "None", key);
  };
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined || layout.said?.includes(key)) continue;
    if (key === layout.title && typeof value === "string") view.title = value;
    else if (key === layout.pictures && Array.isArray(value)) view.pictures.push(...value.map(String));
    else walk(value, layout.labels?.[key] ?? sentence(key.replace(/Ids?$/, "")), key);
  }
  return view;
}
/** The platform's own approvals carry the tool's raw arguments. What only the app uses in them says nothing to the owner. */
const nativeLayouts: Readonly<Record<string, Layout>> = { message_coworker: { texts: ["message"], said: ["requestId", "replyTo"], labels: { employeeId: "To" } } };
/** What goes out, drawn from the request itself. */
export function actionView({ request, known }: Pick<ReturnType<typeof readAction>, "request" | "known">, named?: (value: string) => string | undefined): ActionView {
  if (known) return drawDetails(known.spec.outgoing?.(known.details) ?? known.details, known.spec.layout, named);
  const { action: name, services: _services, details, ...rest } = request;
  // A name used in both places is two details, not one.
  return drawDetails({ ...details, ...Object.fromEntries(Object.entries(rest).map(([key, value]) => [Object.hasOwn(details, key) ? "request_" + key : key, value])) }, Object.hasOwn(nativeLayouts, name) ? nativeLayouts[name] : {}, named);
}

export type ActionOutcome = "done" | "partly" | "unconfirmed" | "declined" | "rejected";
const outcomes: Readonly<Record<string, ActionOutcome>> = { done: "done", sent: "done", created: "done", partly: "partly", unconfirmed: "unconfirmed",
  declined: "declined", discarded: "declined", rejected: "rejected" };
/** What a saved result says happened. */
export const actionOutcome = (status: unknown) => typeof status === "string" && Object.hasOwn(outcomes, status) ? outcomes[status] : undefined;

/** One place of a request as the owner's card needs it before a yes. */
export type ActionPlace = { service: ServiceId;
  /** Whose account it goes out from: an address, a user name or a page. */
  account?: string;
  /** The customer's words a reply answers. */
  original?: string;
  /** Already carried out there, or sent without a confirmation. */
  state?: "done" | "unconfirmed";
  /** Why it cannot go out there now. */
  problem?: string;
  /** Returned with the yes, so that it counts only for this account and these words. */
  binding?: string };

export const actionTools: readonly string[] = [requestActionName, ...earlierTools];
/** What the page returns with a yes. */
export type ActionAnswer = { bindings?: Record<string, string> | undefined; linkedPlan?: { id: string; revision: number } | undefined; confirmed?: boolean | undefined };
