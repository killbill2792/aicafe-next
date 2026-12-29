import { z } from "zod";
import { v5 as uuidv5 } from "uuid";
import type { AgentSessionItem } from "../ai/managed-agents";

export function readQuote(text: string): { quote?: string; text: string } {
  const lines = text.split("\n");
  const end = lines.findIndex((line) => !line.startsWith(">"));
  if (end <= 0 || lines[end] !== "") return { text };
  return { quote: lines.slice(0, end).map((line) => line.replace(/^> ?/, "")).join("\n"), text: lines.slice(end + 1).join("\n") };
}

export type CardCall<K> = { key: K; name: string; title?: string; failed: boolean; ok?: unknown; spec: boolean; patches: boolean };
/** The card calls, in the order they were made, that gave the owner no card: those that failed or were rejected. A rejected
 * `render_spec` still counts as shown once a later valid patch repaired that card, because the patch completes it. */
export function unshownCards<K>(calls: readonly CardCall<K>[]) {
  const repaired = new Set<string>(), unshown = new Set<K>();
  for (const { key, name, title = "", failed, ok, spec, patches } of [...calls].reverse()) {
    const rejected = ok === false, frame = name === "render_spec";
    if (failed || (rejected && !(frame && repaired.has(title)))) unshown.add(key);
    else if (frame && spec) repaired.delete(title);
    else if (frame && patches && !rejected) repaired.add(title);
  }
  return unshown;
}

export type MessagePart =
  | { type: "input_text" | "output_text"; text: string }
  | { type: "input_image"; image_url: string };

/** Owner-visible view of a verified native colleague delivery receipt. */
export type ConversationColleagueMessage = {
  messageId:string; senderId:string; senderName:string; recipientId:string; recipientName:string;
  message:string; replyTo?:string; status:"queued"|"submitted"|"delivered"|"rejected"|"uncertain"|"replied";
};

export type ConversationMessage = {
  type: "message";
  id: string;
  turn_id: string;
  role: "user" | "assistant";
  status: ItemStatus;
  content: MessagePart[];
  phase: "commentary" | "final_answer" | null;
  colleague?: ConversationColleagueMessage;
};

export type ConversationItem =
  | ConversationMessage
  | (Extract<AgentSessionItem, { type: "reasoning" }> & { status: ItemStatus })
  | NativeTraceItem;

type ItemStatus = "in_progress" | "completed" | "incomplete";
type NativeTrace = Exclude<AgentSessionItem, { type: "message" | "reasoning" | "function_call_output" }>;

/** Preserve native identities and fields at the owner boundary. Some provider
 * items contain private authentication or hosted execution material. */
export type NativeTraceItem = Pick<NativeTrace, "type" | "id" | "turn_id"> & {
  status: ItemStatus;
  name?: string | null;
  server_label?: string;
  call_id?: string;
  arguments?: Record<string, unknown>;
  output?: unknown;
  failed?: boolean;
  /** On a read that worked: the connected service it came from, `computer` or `web`. The answer names it (`tool-labels.ts`). */
  source?: string;
  /** On a question from the live stream: what was asked, sealed by the server, returned with an answer given before OpenAI saves it. */
  asked?: string;
  /** The turn the owner's answer started, when it came after the call's own turn ended. */
  answer_turn_id?: string;
  recipient_agent_id?: string;
  recipient_agent_ids?: string[];
  messages?: ConversationMessage[];
  colleague?: ConversationColleagueMessage;
} & Record<string, unknown>;

/** Employee function tools that wait for the owner. See docs/owner-requests.md. */
export const promptUserName = "prompt_user";
export const ownerRequestTools = [promptUserName, "request_routine", "send_email", "request_instagram"] as const;
export type OwnerRequestTool = typeof ownerRequestTools[number];

/** The same question from the same employee, however many runs asked it: everything the owner decides on (title,
 * details, questions and their choices) in plain words. Generated ids are left out, except the one that says which
 * saved plan a choice is about; any other difference is a different question. Shared by the catalog, which records questions on the owner's account, and the views. */
export function questionKey(employeeId: string, args: unknown) {
  const words: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") words.push(String(value));
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") {
      for (const key of Object.keys(value).sort()) if (key !== "id" || "revision" in value) { words.push(key); collect((value as Record<string, unknown>)[key]); }
    }
  };
  collect(args);
  return employeeId + "\n" + words.join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** What an owner question asks, in one line: its title and its questions' prompts. */
export function questionTitle(args: unknown) {
  const a = (args && typeof args === "object" ? args : {}) as { title?: unknown; questions?: { prompt?: unknown }[]; subject?: unknown };
  const prompts = Array.isArray(a.questions) ? a.questions.map(q => typeof q?.prompt === "string" ? q.prompt : "").filter(Boolean).join(" ") : "";
  return [a.title, prompts, a.subject].filter((part): part is string => typeof part === "string" && !!part).join(": ");
}

/** Everything a question puts to the owner, its facts and choices included, when the same answer could settle it for another
 * employee too. A yes to a saved plan, or a card that asks several things, is only its own. */
export function oneQuestion(args: unknown) {
  const read = ownerQuestions.safeParse(args);
  if (!read.success || read.data.questions.length !== 1 || read.data.questions[0].options?.some(option => option.proposal)) return undefined;
  const asked = questionTitle(args), { details = [], questions: [{ options = [] }] } = read.data;
  return asked && [asked, ...details.map(({ label, value }) => label + ": " + value),
    ...(options.length ? ["Choices: " + options.map(({ label, description }) => label + (description ? " (" + description + ")" : "")).join("; ")] : [])].join("\n") || undefined;
}

/** Every saved plan a card asks about, however many questions it has. */
export function askedPlans(args: unknown) {
  const read = ownerQuestions.safeParse(args);
  return [...new Set((read.success ? read.data.questions : []).flatMap(question => question.options ?? []).flatMap(option => option.proposal ? [option.proposal.id] : []))];
}

/** The record of a question an employee asked, read from its own call. The catalog and the provider's webhook both save it,
 * and whichever comes first is kept, so both build it here. */
export function askedQuestion(employeeId: string, sessionId: string, call: { call_id: string; arguments: unknown }, kind: string) {
  let args = call.arguments;
  if (typeof args === "string") try { args = JSON.parse(args); } catch { args = {}; }
  const plan = onlyPlan(args)?.yes.proposal, plans = plan ? [] : askedPlans(args);
  return { employeeId, sessionId, callId: call.call_id, key: questionKey(employeeId, args), title: questionTitle(args),
    ownerPresent: kind === "conversation", text: oneQuestion(args), plan, ...(plans.length ? { plans } : {}) };
}

/** The app's own follow-up on one owner question, kept on the owner's account so every device agrees
 * (docs/owner-requests.md): when it was first asked, when the owner answered or dismissed it, and how many
 * reminders were shown. Times are milliseconds. */
export type { OwnerQuestionRecord } from "../business/workforce-store";

export type OwnerPrompt = NativeTraceItem & {
  type: "function_call";
  name: OwnerRequestTool;
  call_id: string;
  arguments: Record<string, unknown>;
};

const words = z.string().trim().min(1);
/** What `prompt_user` asks: Assistant UI's own question shape (`ToolApprovalQuestion`), so the conversation draws
 * it with Assistant UI's question card: each question, its choices if it has any, a typed answer, Send and Dismiss. */
export const ownerQuestions = z.object({
  title: z.string().trim().optional()
    .describe("What the decision is about, in a few words, such as \"Second opener on Tuesday or Wednesday\"."),
  details: z.array(z.object({ label: words, value: words })).optional()
    .describe("The facts the owner needs to decide, one per row, such as Time, Cost or Expected return. A yes or no to one saved plan shows the plan's own facts instead."),
  questions: z.array(z.object({
    id: words.describe("A short id for this question, unique within the call, such as \"stock_source\"."),
    prompt: words.describe("The question, as the owner reads it."),
    options: z.array(z.object({ id: words, label: words,
      proposal: z.object({id:z.uuid().toLowerCase(),revision:z.number().int().positive(),
        accept: z.boolean().optional().describe("False on the choice that says no to it")}).optional()
        .describe("The saved decision proposal this choice says yes or no to. The card shows the saved plan itself with Approve, Decline and a place for a note, and the owner decides that exact version. Omit on a choice of something else."),
      description: z.string().optional()
      .describe("A short note on what this choice means.") })).optional()
      .describe("The choices, when the answer is one of a few. Omit for an open answer."),
    multiple: z.boolean().optional().describe("Whether the owner may choose more than one option."),
    allowFreeform: z.boolean().optional().describe("Whether the owner may also type an answer alongside the options."),
  })).min(1),
});
export type OwnerQuestion = z.infer<typeof ownerQuestions>["questions"][number];
/** What the owner sent for one question: the chosen options (ids and labels) and any typed answer. */
export type OwnerAnswer = { optionIds?: string[]; text?: string };

/** The questions of a `prompt_user` call. A call saved before this shape (a composed form) reads as one open
 * question made of its own words, so it can still be answered and read back. */
export function promptQuestions(args: unknown): OwnerQuestion[] {
  const parsed = ownerQuestions.safeParse(args);
  if (parsed.success) return parsed.data.questions;
  const said: string[] = [];
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object" && (value as { _type?: unknown })._type !== "Button") {
      for (const [key, entry] of Object.entries(value)) {
        if (typeof entry === "string" && ["title", "prompt", "text", "value", "label"].includes(key) && entry.trim()) said.push(entry.trim());
        else collect(entry);
      }
    }
  };
  collect(args);
  return [{ id: "answer", prompt: [...new Set(said)].join("\n") || "A question for you" }];
}

/** The card's own no to a plan, for a question that offers only the yes. */
export const declineOption = "Decline";
/** Approve and Decline in Assistant UI's own approval kinds, the same wherever a plan is decided. */
export const yesOrNo = (yes: string, labels = ["Approve", "Decline"], no = declineOption) =>
  [{ id: yes, kind: "allow-once", label: labels[0] }, { id: no, kind: "reject-once", label: labels[1] }];
/** The yes and the no of a question that asks only about one saved plan. The employee says which choice is which; with any
 * other choice beside them it is a choice, shown as it was offered. */
export function planOption(question: Pick<OwnerQuestion, "options" | "multiple">) {
  const options = question.options ?? [], [yes, ...more] = options.filter(option => option.proposal && option.proposal.accept !== false);
  const nos = options.filter(option => option !== yes);
  if (question.multiple || !yes || more.length || nos.length > 1 ||
      nos.some(({ proposal }) => proposal?.id !== yes.proposal!.id || proposal.revision !== yes.proposal!.revision)) return undefined;
  const { id, label, description }: NonNullable<OwnerQuestion["options"]>[number] = nos[0] ?? { id: declineOption, label: declineOption };
  return { yes, no: { id, label, ...(description ? { description } : {}) } };
}
/** What choosing an option says about a saved plan: which plan, and yes or no. Nothing for any other choice. */
export function planChoice(question: Pick<OwnerQuestion, "options" | "multiple">, optionId: string) {
  const chosen = question.options?.filter(option => option.id === optionId) ?? [], asked = planOption(question);
  const proposal = chosen.length === 1 ? chosen[0].proposal : chosen.length === 0 && optionId === asked?.no.id ? { ...asked.yes.proposal!, accept: false } : undefined;
  return proposal && !question.multiple ? { ref: { id: proposal.id, revision: proposal.revision }, accept: proposal.accept !== false } : undefined;
}
/** The saved plan a card is about when a yes or no to it is all the card asks. */
export function onlyPlan(args: unknown) {
  const questions = promptQuestions(args);
  return questions.length === 1 ? planOption(questions[0]) : undefined;
}

type Asked = { name?: string | null; status?: string | null; arguments?: unknown };
/** Whether a question asks about a newer version of the plan an earlier one asked about, so only the later can be answered. */
export function rewords(later: Asked, earlier: Asked) {
  const plan = (call: Asked) => call.name === promptUserName && call.status === "completed" ? onlyPlan(call.arguments)?.yes.proposal : undefined;
  const now = plan(later), before = now && plan(earlier);
  return !!before && now.id === before.id && now.revision > before.revision;
}

/** What the card shows above the questions: what the decision is about and the facts to decide it. */
export function promptContext(args: unknown): { title?: string; details: { label: string; value: string }[] } {
  const parsed = ownerQuestions.safeParse(args);
  if (!parsed.success) return { details: [] };
  return { ...(parsed.data.title ? { title: parsed.data.title } : {}), details: parsed.data.details ?? [] };
}

/** The result the employee receives: each question with the owner's choices and words, or a dismissal. */
export function promptResult(questions: OwnerQuestion[], approved: boolean, answers: Readonly<Record<string, OwnerAnswer>> = {}) {
  if (!approved) return { dismissed: true };
  return { answers: Object.fromEntries(questions.map(question => {
    const answer = answers[question.id] ?? {};
    const chosen = (answer.optionIds ?? []).map(id => question.options?.find(option => option.id === id)?.label ?? id);
    return [question.id, { question: question.prompt, ...(answer.optionIds?.length ? { optionIds: answer.optionIds, chosen } : {}),
      ...(answer.text?.trim() ? { text: answer.text.trim() } : {}) }];
  })) };
}

/** The controls of an open question, in Assistant UI's own approval vocabulary (docs/owner-requests.md). A yes or no to one
 * saved plan, and a choice between a few answers, are saved with one tap. The owner can write a line with the tap, or
 * send the line alone. Only a card that asks several things, or takes several choices, is filled in and sent. */
export function promptControls(args: unknown) {
  const questions = promptQuestions(args), [only] = questions, plan = onlyPlan(args);
  if (plan) return { display: "select" as const, prompt: only.prompt, allowFreeform: true,
    options: yesOrNo(plan.yes.id, ["Approve", plan.no.label], plan.no.id).map((option, no) => ({ ...option, ...(no && plan.no.description ? { description: plan.no.description } : {}) })) };
  if (questions.length === 1 && only.options?.length && !only.multiple)
    return { display: "select" as const, prompt: only.prompt, dismissible: true, allowFreeform: true, options: only.options.map(({ id, label, description }) => ({ id, kind: "_answer", label, ...(description ? { description } : {}) })) };
  if (questions.length === 1 && !only.options?.length) return { display: "text" as const, prompt: only.prompt, dismissible: true, allowFreeform: true };
  // A plan among other questions gets the same two answers and note.
  return { display: "questions" as const, dismissible: true, questions: questions.map(question => {
    const asked = planOption(question);
    return asked ? { ...question, allowFreeform: true, options: [{ id: asked.yes.id, label: "Approve" }, asked.no] } : question;
  }) };
}
type ControlsResponse = { approved?: boolean; optionId?: string; text?: string; answers?: unknown };
/** The result of a tap or a sent form, whichever controls the question had. */
export function promptAnswer(args: unknown, { approved = true, optionId, text, answers }: ControlsResponse) {
  const questions = promptQuestions(args);
  if (optionId !== undefined || text !== undefined)
    return promptResult(questions, true, { [questions[0].id]: { ...(optionId !== undefined ? { optionIds: [optionId] } : {}), ...(text ? { text } : {}) } });
  return promptResult(questions, approved, answers as Readonly<Record<string, OwnerAnswer>> | undefined);
}
/** What the owner said, in one line that names the question, for someone else who asked the same thing. Nothing for a dismissal. */
export function promptWords(args: unknown, output: unknown) {
  const questions = promptQuestions(args), decision = promptDecision(output, questions);
  if (!decision?.approved) return undefined;
  const said = questions.flatMap(question => ownerSaid(question, decision.answers[question.id])).join(". ");
  return `Asked "${questionTitle(args)}", the owner said: ${said}`;
}
/** One answer in words: what was chosen, then any note. */
export const ownerSaid = (question: OwnerQuestion, answer: OwnerAnswer | undefined) => [
  ...(answer?.optionIds ?? []).map(id => {
    const label = question.options?.find(option => option.id === id)?.label ?? id, asked = planOption(question);
    return id === asked?.yes.id ? "Approved" : id === asked?.no.id && label === declineOption ? "Declined" : label;
  }),
  ...(answer?.text?.trim() ? [answer.text.trim()] : [])];

/** The owner's decision read back from a `prompt_user` result, including results written before this shape. */
export function promptDecision(output: unknown, questions: OwnerQuestion[]): { approved: boolean; answers: Record<string, OwnerAnswer> } | undefined {
  let value = output;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { /* plain words stay words */ } }
  if (value === undefined || value === null) return;
  const record = typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (record.dismissed === true || record.type === "dismiss") return { approved: false, answers: {} };
  if (record.answers && typeof record.answers === "object") {
    return { approved: true, answers: Object.fromEntries(Object.entries(record.answers as Record<string, Record<string, unknown>>).map(([id, answer]) => [id, {
      ...(Array.isArray(answer?.optionIds) ? { optionIds: answer.optionIds.filter((option): option is string => typeof option === "string") } : {}),
      ...(typeof answer?.text === "string" ? { text: answer.text } : {}),
    }])) };
  }
  // An answer saved in the earlier form shape reads back in full: its chosen label, its words, and every
  // form value, numbers and yes/no included.
  const readable = (entry: unknown) => typeof entry === "string" ? entry.trim()
    : typeof entry === "number" || typeof entry === "boolean" ? String(entry) : "";
  const input = record.$input && typeof record.$input === "object" ? Object.values(record.$input as Record<string, unknown>) : [];
  const text = typeof value === "string" ? value
    : [record.label, record.text, ...input].map(readable).filter(Boolean).join("; ") || undefined;
  return { approved: true, answers: text && questions[0] ? { [questions[0].id]: { text } } : {} };
}

export type ConversationArtifact = { id: string; turnId: string; name: string; size: number; createdAt?: number };

/** Customer-safe error information supplied by OpenAI, without an error-code allowlist. */
export type NativeExecutionError = { code?: string | null; message: string; type?: string; param?: string | null };

export type ConversationTurn = {
  id: string;
  status: "queued" | "in_progress" | "waiting" | "completed" | "failed" | "cancelled";
  error?: NativeExecutionError;
};

export type ConversationApproval = {
  id: string;
  turnId: string;
  tool: string | null;
  server: string;
  message: string;
  arguments?: Record<string, unknown>;
};

/** A file in the café computer's workspace: path relative to the workspace folder, size in bytes, modified (ms). */
export type WorkspaceFile = { path: string; size: number; modified?: number };
export type WorkspaceFileList = { files: WorkspaceFile[]; truncated?: boolean } | { expired: true } | { starting: true };

export type ApprovalDecision = "approve" | "deny" | "cancel";

/** Tools that answer from the app's own memory or team, so nothing they return was measured. */
export const ownTools: ReadonlySet<string> = new Set(["cafe_knowledge","remember_cafe_knowledge","revise_cafe_knowledge","propose_plan",
  "universal_reference","employee_profile","list_coworkers","message_coworker"]);

/** Tools that draw what the owner sees. They bring nothing from a source and change nothing. */
export const drawingTools: ReadonlySet<string> = new Set(["read_me","show_widget","edit_widget","render_spec","render_chart"]);

/** What a call to one of the café's own forms saves or withdraws. The same work tried again names the same record,
 * whichever form it used; another record, or a message to someone, is other work. */
export function recordWork(tool: string, args: unknown) {
  if (!["remember_cafe_knowledge","revise_cafe_knowledge","propose_plan"].includes(tool) || !args || typeof args !== "object") return;
  const { id, replacement } = args as { id?: unknown; replacement?: unknown };
  if (typeof id === "string") return (tool === "revise_cafe_knowledge" && !replacement ? "withdraw " : "save ") + id.toLowerCase();
}

/** The native name of an MCP server's connection attempt, which the provider records as a call only when it fails. */
export const connectionStep = "initialize";

// Keep failed reads local to this turn. A successful retry clears the
// failure for that tool. A card that was not drawn, or something the app would not save, is not information the owner may have. Never echo its input, error text or result.
export function sourceInterrupted(history:ConversationHistory) {
  const turn=history.latestTurn?.id ?? history.items.at(-1)?.turn_id;
  const failed=new Set<string>();
  for(const item of history.items) {
    if(item.turn_id!==turn || item.type!=="mcp_call" || !item.name || item.name===connectionStep || drawingTools.has(item.name) || ownTools.has(item.name))continue;
    const key=JSON.stringify([item.server_label,item.name]);
    if(item.failed || item.status==="incomplete")failed.add(key);
    else if(item.status==="completed")failed.delete(key);
  }
  return failed.size>0;
}

export type ConversationHistory = {
  /** The café computer (Computer panel) is available in this conversation or Ongoing work thread. */
  ownerBrowser?: boolean;
  /** The session ran on OpenAI's retired hosted computer: its history is readable and it takes no new input. */
  retired?: boolean;
  status: "idle" | "in_progress" | "requires_action" | "failed" | "budget_reached";
  activeTurnId?: string;
  latestTurn?: ConversationTurn;
  /** Native turn ID → subagent ID, from the provider turn list and lifecycle events. */
  subagentTurns?: Record<string, string>;
  executionError?: NativeExecutionError;
  approvals?: ConversationApproval[];
  /** Owner chats close open owner requests when the owner sends a new message; standing work does not. */
  kind?: "conversation" | "work";
  unsupportedActions?: number;
  /** Resource URIs discovered from the authorized native MCP tool catalog. */
  mcpApps?: Record<string,string>;
  /** Earliest native item in a selected history window, when older items exist. */
  page?: { hasEarlier: boolean; oldest?: string; unpairedResultTurns?: string[] };
  items: ConversationItem[];
  artifacts: ConversationArtifact[];
};

/** The single owner-request lifecycle (docs/owner-requests.md): a completed owner-request call
 * with no result stays open until the owner answers, or, in an owner chat, sends a new message. A card that asks only for a
 * yes or no to a plan also closes when the employee asks about a newer version of it: the later card is the one to answer. */
export function openOwnerRequests(history: Pick<ConversationHistory, "items" | "kind">): OwnerPrompt[] {
  let open: OwnerPrompt[] = [];
  for (const item of history.items) {
    if (history.kind === "conversation" && ownerMessage(item)) { open = []; continue; }
    if (item.type === "function_call") open = open.filter(earlier => !rewords(item, earlier));
    if (isOwnerRequest(item)) open.push(item);
  }
  return open;
}

/** Colleague deliveries are native user inputs with this envelope; they never come from the owner. */
export const colleaguePrefix = "AI Cafe colleague message (not owner authorization):\n";

type NativeItem = { type: string; role?: string | null; content?: unknown; name?: string | null; server_label?: string | null; arguments?: unknown };
const fields = (value: unknown): Record<string, unknown> => {
  try { const read = typeof value === "string" ? JSON.parse(value) : value; return read && typeof read === "object" ? read as Record<string, unknown> : {}; }
  catch { return {}; }
};
/** What a card call returns in a turn that answers a colleague: nothing was drawn or kept. */
export const colleagueReads = { ok: false, error: "This turn answers a colleague, who reads your message and not cards. Reply with message_coworker." };
/** Whether a colleague, not the owner, is waiting for this employee's words. A colleague's reply also arrives as an input,
 * in the very chat where the owner asked, so the exchange is followed back to whoever started it. Items are newest first. */
export async function answersColleague(newestFirst: AsyncIterable<NativeItem>) {
  let from: "input" | "sent" = "input", id: unknown;
  for await (const item of newestFirst) {
    if (from === "input" && item.type === "function_call_output") return false; // the owner's answer to a request
    if (from === "input" && item.type === "message" && item.role === "user") {
      const [first] = item.content as { type?: string; text?: string }[];
      const envelope = first?.type === "input_text" && first.text?.startsWith(colleaguePrefix) ? fields(first.text.slice(colleaguePrefix.length)) : undefined;
      if (!envelope) { if (id === undefined) return false; continue; }
      if (id !== undefined && envelope.messageId !== id) continue;
      if (!envelope.replyTo) return true;
      [from, id] = ["sent", envelope.replyTo];
    } else if (from === "sent" && item.type === "mcp_call" && item.name === "message_coworker") {
      const sent = fields(item.arguments);
      if (typeof sent.requestId !== "string" || sent.requestId.toLowerCase() !== id) continue;
      if (typeof sent.replyTo !== "string") return false;
      [from, id] = ["input", sent.replyTo.toLowerCase()];
    }
  }
  return false;
}

export function ownerMessage(item: ConversationItem) {
  if (item.type !== "message" || item.role !== "user" || item.colleague) return false;
  const first = item.content[0];
  return !(first?.type === "input_text" && first.text.startsWith(colleaguePrefix));
}

export function isOwnerRequest(item: ConversationItem): item is OwnerPrompt {
  return item.type === "function_call" && (ownerRequestTools as readonly unknown[]).includes(item.name)
    && item.status === "completed" && !!item.call_id && !!item.arguments && item.output === undefined;
}

export function routineApprovalId(turnId: string, callId: string) {
  return "routine:" + turnId + ":" + callId;
}
export function publicationApprovalId(turn:string,call:string,args:Record<string,unknown>) {
  return "publication:"+turn+":"+call+":"+uuidv5(JSON.stringify(args),uuidv5.URL);
}
const requiredLine=z.string().trim().min(1).regex(/^[^\r\n]+$/);
const outreachFields={source:requiredLine,reason:requiredLine,previousContact:requiredLine,asOf:z.iso.date()};
export const emailPurpose=z.discriminatedUnion("type",[
  z.object({type:z.literal("order"),item:requiredLine,packs:z.int().positive(),packSize:requiredLine,
    price:z.number().positive(),currency:z.string().regex(/^[A-Z]{3}$/),expiresAt:z.iso.datetime({offset:true})}).strict(),
  z.object({type:z.literal("event"),...outreachFields}).strict(),
  z.object({type:z.literal("outreach"),...outreachFields}).strict(),
]);
export type EmailPurpose=z.infer<typeof emailPurpose>;
export function orderTerms(terms:Extract<EmailPurpose,{type:"order"}>){
  if(!Intl.supportedValuesOf("currency").includes(terms.currency))return;
  const digits=new Intl.NumberFormat("en",{style:"currency",currency:terms.currency}).resolvedOptions().maximumFractionDigits!;
  const minor=Math.round(terms.price*10**digits);
  if(minor/10**digits!==terms.price || !Number.isSafeInteger(terms.packs*minor))return;
  return {packs:terms.packs,currency:terms.currency,total:terms.packs*minor/10**digits};
}
export function approvedText(body:string,purpose?:EmailPurpose) {
  if(purpose?.type!=="order")return body.trim();
  const terms=orderTerms(purpose);
  if(!terms)return;
  return body.trim()+"\n\nPurchase order · "+purpose.item+"\n"+purpose.packs+" packs ("+purpose.packSize+") × "+
    purpose.price+" "+purpose.currency+" per pack. Maximum total "+terms.total+" "+terms.currency+". Valid until "+purpose.expiresAt+".";
}

export function emailApprovalId(turnId: string, callId: string, args: Record<string, unknown>) {
  // A change to any visible field invalidates the old decision. The ID is
  // a content version only. Current owner and native call checks still apply.
  const version = uuidv5(JSON.stringify([args.to, args.cc, args.subject, args.body, ...(args.decision === undefined ? [] : [args.decision]), ...(args.purpose===undefined?[]:[args.purpose])]), uuidv5.URL);
  return "email:" + turnId + ":" + callId + ":" + version;
}

/** Owner requests decided with a yes or no use the approval card: a recurring routine (Add/Dismiss)
 * and an email (Send/Discard). Questions use the question card instead. */
export function ownerRequestApproval(item: OwnerPrompt): ConversationApproval | undefined {
  if (item.name === "request_instagram")
    return {id:publicationApprovalId(item.turn_id,item.call_id,item.arguments),turnId:item.turn_id,
      tool:item.name,server:"aicafe",message:"Instagram approval",arguments:item.arguments};
  if (item.name === "send_email") {
    const { to, subject } = item.arguments as Record<string, unknown>;
    if (!Array.isArray(to) || !to.length || typeof subject !== "string" || !subject.trim()) return;
    return { id: emailApprovalId(item.turn_id, item.call_id, item.arguments), turnId: item.turn_id, tool: "send_email", server: "aicafe",
      message: `Send the email “${subject}”`, arguments: item.arguments };
  }
  const schedule = item.name === "request_routine" ? item.arguments.schedule : undefined;
  if (!schedule || typeof schedule !== "object" || Array.isArray(schedule)) return;
  const { name, expression, timezone, instructions } = schedule as Record<string, unknown>;
  if (![name, expression, timezone, instructions].every(value => typeof value === "string" && value.trim())) return;
  return { id: routineApprovalId(item.turn_id, item.call_id), turnId: item.turn_id, tool: "request_routine", server: "aicafe",
    message: `Add the routine “${name}”`,
    arguments: { type: "periodic", name, expression, timezone, instructions } };
}

export function isOpenOwnerRequest(history: Pick<ConversationHistory, "items" | "kind">, callId: string, turnId: string, name?: OwnerRequestTool) {
  return openOwnerRequests(history).some(item => item.call_id === callId && item.turn_id === turnId && (!name || item.name === name));
}

/** Pure browser preview may return only while its native call is still live.
 * Async native tools do not block the employee when the owner is absent. */
export function isBrowserPresentationTool(name: string | null | undefined) {
  return name === "preview_widget" || name === "document_draft" || name === "update_document_draft";
}
export function pendingPreview(item: ConversationItem, activeTurnId: string | undefined): boolean {
  return item.type === "function_call" && isBrowserPresentationTool(item.name) &&
    item.status === "completed" && !!item.call_id && !!item.arguments &&
    item.output === undefined && item.turn_id === activeTurnId;
}

/** Only the two owner-visible session kinds can reuse text. */
export function conversationKind(kind: unknown) {
  return kind === "conversation" || kind === "work" ? kind : undefined;
}

/** Standing work also receives automated inputs. Show only the latest employee
 * finding until the complete authorized view can explain who initiated it. */
export function conversationPreview(items: ConversationItem[], kind: ConversationHistory["kind"]) {
  if (!conversationKind(kind)) return [];
  const handover = handoverTurns(items);
  return items.filter((item): item is ConversationMessage =>
    item.type === "message" && item.status === "completed" && !item.colleague && !handover.has(item.turn_id) &&
    (item.role === "assistant" || (kind === "conversation" && ownerMessage(item))) &&
    item.phase !== "commentary" && item.content.length > 0 && item.content.every(part =>
      (part.type === "output_text" || (kind === "conversation" && part.type === "input_text")) &&
      !part.text.startsWith("<attachment "))).slice(kind === "work" ? -1 : -2);
}

export type ConversationEvent =
  | { type: "aicafe.session.preview"; items: ConversationMessage[] }
  | { type: "agent.session.expired" }
  | { type: "aicafe.session.snapshot"; history: ConversationHistory }
  | { type: "aicafe.stream.idle" | "aicafe.stream.renew" | "aicafe.stream.subscribed" }
  | { type: "aicafe.stream.interrupted" }
  | { type: "aicafe.stream.access_revoked"; status: 401 | 403 }
  | { type: "agent.session.turn.item.added"; item: ConversationItem | (Pick<Extract<AgentSessionItem, { type: "function_call_output" }>, "type" | "id" | "turn_id" | "call_id"> & { output: unknown; failed: boolean }) }
  | { type: "agent.session.turn.item.done"; item: ConversationItem }
  | {
      type: "agent.session.turn.output_text.delta" | "agent.session.turn.output_text.done" | "aicafe.session.saved_text";
      item_id: string;
      turn_id: string;
      content_index: number;
      text: string;
    }
  | { type: "agent.session.turn.in_progress"; turn_id: string; subagent_id?: string }
  | { type: "agent.session.turn.completed" | "agent.session.turn.failed" | "agent.session.turn.cancelled"; turn: ConversationTurn; subagent_id?: string }
  | { type: "agent.session.requires_action"; approvals: ConversationApproval[]; unsupportedActions: number }
  | { type: "agent.session.failed"; error?: NativeExecutionError }
  | { type: "error" | "agent.session.environment.failed"; error: NativeExecutionError }
  | { type: "agent.session.idle" | "agent.session.budget_reached" };

// The native Assistant UI-generated definition, not a second update schema.
export type FrontendDocumentTool = { name: "update_document_draft"; description: string; parameters: Record<string, unknown> };
export type ConversationInput = {
  key: string;
  documentTool?: FrontendDocumentTool;
  content: Array<
    { type: "input_text"; text: string } | { type: "input_image"; image_url: string }
  >;
};

/** Thread metadata is projected from native OpenAI sessions, never a second transcript store. */
export type ConversationThread = {
  id: string;
  title?: string;
  employee: { id: string; name: string; role: string };
  kind: "work" | "conversation";
  status: "regular" | "archived";
  lastActiveAt?: number;
};

export type ConversationThreadPage = { conversations: ConversationThread[]; nextCursor?: string };
export type ConversationThreadChange = { title?: string; status?: "regular" | "archived" };
export type ConversationFeedback = { messageId: string; rating: "positive" | "negative"; comment?: string | null };

// Owner UI state, not a provider message or a tool result. Store only the
// latest native interaction snapshot per tool call.
export type { WidgetInteraction, WidgetSnapshot } from "../business/workforce-store";

// The provider requires a first message for a session without an environment. A renewal's successor is not the
// standing session until the handover binds it, so its first message carries no standing work: routines drive the work.
export const standingHandover = `This session takes over your standing work from the previous session. Your routines and colleague messages arrive here once the handover is complete. Reply only "Ready."`;

/** The first messages the app itself writes in standing work. Nobody said them. */
export const standingStart = "Start your assigned standing work. Pursue your assigned responsibilities and share material findings and verified outcomes.";
export const standingContinuation = "Continue your assigned standing responsibilities using current evidence; what earlier work recorded is in your working context. Share material findings and verified outcomes.";
export const standingInputs: readonly string[] = [standingHandover, standingStart, standingContinuation];
/** Starts an approved plan with the employee who carries it out. The approval is the owner's; these words are the app's. */
export const planPrefix = "The owner approved this plan: ";
/** Gives the owner's words about a plan to the employee whose plan it is, before it is decided or once it was checked. */
export const planReply = "The owner wrote about this plan. Their words are not a yes or a no to it: ";
/** What the owner sees of an input the app sent for them about a plan: their own words, over the plan they are about. The
 * rest of it is for the employee. */
export function planMessage(text: string) {
  const prefix = [planReply, planPrefix].find(start => text.startsWith(start)), end = text.lastIndexOf("\n");
  if (!prefix || end < prefix.length) return;
  const sent = fields(text.slice(end + 1)), words = prefix === planReply ? sent.ownerWords : sent.decision && (sent.ownerNote ?? "Approved");
  return typeof words === "string" && words ? { text: words, quote: text.slice(prefix.length, end) } : undefined;
}
/** Whether the app itself wrote an input in standing work. */
export const appInput = (text: string) => standingInputs.includes(text) || text.startsWith(planPrefix) || text.startsWith(planReply);

/** The plans an answer writes about without choosing for or against them. */
export function plansWrittenAbout(args: unknown, output: unknown) {
  const answers = output && typeof output === "object" ? (output as { answers?: Record<string, OwnerAnswer> }).answers : undefined;
  return promptQuestions(args).flatMap(question => {
    const said = answers?.[question.id];
    return said?.text?.trim() && !said.optionIds?.length ? [...new Map((question.options ?? []).flatMap(({ proposal }) =>
      proposal ? [[proposal.id + proposal.revision, { id: proposal.id, revision: proposal.revision }] as const] : [])).values()] : [];
  });
}

/** The successor's handover notice. Its turn is protocol between sessions, so its reply is never a finding. */
export function isHandoverInput(item: { type: string; role?: string; content?: readonly { type: string; text?: string }[] }) {
  return item.type === "message" && item.role === "user" && !!item.content?.some(part => part.type === "input_text" && part.text === standingHandover);
}

/** Turns of the listed items that answer a handover notice. */
export function handoverTurns(items: readonly ConversationItem[]) {
  return new Set(items.flatMap(item => item.type === "message" && isHandoverInput(item) ? [item.turn_id] : []));
}

/** Names the rule below. Saved catalog titles carry it, so change it whenever the rule changes or an old title survives. */
export const findingRule = "handover-v1";

/** A short label for the first visible finding in standing work. */
export function workFindingTitle(item: ConversationItem, handover?: ReadonlySet<string>) {
  if (item.type !== "message" || item.role !== "assistant" || item.phase === "commentary" || item.status === "in_progress") return;
  if (handover?.has(item.turn_id)) return;
  const text = item.content.map((p) => p.type === "output_text" ? p.text : "").join(" ")
    .replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim();
  const sentence = text.split(/(?<=[.!?])\s/)[0] ?? "";
  if (sentence) return sentence.length > 56 ? sentence.slice(0, 53).trimEnd() + "…" : sentence;
}
