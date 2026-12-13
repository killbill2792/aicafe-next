import OpenAI from "openai";
import { z } from "zod";
import { authorized, failure, json, noCache } from "./http";
import { AccessError, employeeDisplay, ready, type EvidenceDelivery } from "./workforce";

// Hosted Magpie is an evaluation service. Require an explicitly designated
// disposable business even on a preview sharing the production database.
export function meetingAvailable(businessId: string) {
  return process.env.VERCEL_ENV !== "production" &&
    process.env.AICAFE_SYNTHETIC_MEETING_BUSINESS_ID === businessId &&
    !!(process.env.DOTWAVE_API_KEY && process.env.NVIDIA_API_KEY && process.env.OPENAI_API_KEY);
}

const voices = ["Aria", "Jason", "Mia", "Leo", "Sofia", "Ray"];
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("listen") }),
  z.object({ operation: z.literal("floor"), text: z.string().trim().min(1), previous: z.string().optional() }),
  z.object({ operation: z.literal("voice"), employee: z.uuid() }),
  z.object({ operation: z.literal("speak"), employee: z.uuid(), text: z.string().min(1) }),
]);

async function listen(signal: AbortSignal, customPause = true) {
  const response = await fetch("https://api.dotwave.ai/v1/realtime/client_secrets", {
    method: "POST", signal,
    headers: { Authorization: "Bearer " + process.env.DOTWAVE_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ session: { type: "transcription", audio: { input: {
      format: { type: "audio/pcm", rate: 24000 }, transcription: { model: "nemotron-asr-streaming" },
      ...(customPause && { turn_detection: { type: "server_vad", silence_duration_ms: 600 } }),
    } } } }),
  });
  // Some .wave deployments accept only their default segmentation.
  if (response.status === 400 && customPause) return listen(signal, false);
  if (!response.ok) throw new AccessError(503, "Live transcription is unavailable.");
  const { value } = await response.json();
  if (!value || typeof value !== "string") throw new AccessError(503, "Live transcription is unavailable.");
  return value;
}

async function speech(text: string, voice: string, signal: AbortSignal, deliver: EvidenceDelivery) {
  const form = new FormData();
  form.set("text", text);
  form.set("language", "en-US");
  form.set("voice", "Magpie-Multilingual.EN-US." + voice);
  form.set("encoding", "LINEAR_PCM");
  form.set("sample_rate_hz", "22050");
  const upstream = await fetch("https://877104f7-e885-42b9-8de8-f6e4c6303969.invocation.api.nvcf.nvidia.com/v1/audio/synthesize_online", {
    method: "POST", signal, body: form, headers: { Authorization: "Bearer " + process.env.NVIDIA_API_KEY },
  });
  if (!upstream.ok || !upstream.body) throw new AccessError(503, "Voice playback is unavailable.");
  const reader = upstream.body.getReader();
  // No database connection is held while waiting for the provider or client.
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) return controller.close();
        await deliver(() => controller.enqueue(chunk.value));
      } catch {
        controller.error(new Error("Voice stream interrupted."));
        await reader.cancel().catch(() => {});
      }
    },
    cancel: () => reader.cancel(),
  }, { highWaterMark: 0 });
  return new Response(stream, { headers: { ...noCache, "Content-Type": "application/octet-stream" } });
}

/** Audio only. No meeting endpoint can submit business input, grant tools or approve work. */
export async function meetingRequest(request: Request) {
  try {
    const { owner, workforce } = await authorized(request);
    if (!meetingAvailable(owner.businessId)) throw new AccessError(403, "Meetings are unavailable for this workspace.");
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AccessError(400, "Invalid meeting request.");
    const data = parsed.data;
    const roster = () => workforce.withOwnerRead(owner, async connection =>
      (await workforce.store.employees(owner, connection, true)).filter(ready).map(employeeDisplay));
    const team = await roster();
    if (!team.length) throw new AccessError(409, "No active participants.");
    const { signal } = request;
    if (data.operation === "listen") {
      const value = await listen(signal);
      const participants = await roster();
      if (!participants.length) throw new AccessError(409, "No active participants.");
      return json({ value, participants });
    }
    if (data.operation === "floor") {
      const decision = await new OpenAI().decisions.create({
        model: "gpt-6-luna", input: JSON.stringify({ previousSpeaker: team.find(person => person.id === data.previous)?.name, owner: data.text }),
        questions: [{ type: "choice", instructions: "Who has the conversational floor in this team meeting? Distinguish addressing someone from mentioning them.",
          choices: [
            { value: "hold", description: "The owner is still speaking or paused mid-thought." },
            { value: "quiet", description: "No response called for." },
            ...team.map(person => ({ value: person.id, description: person.name + ", " + person.role })),
          ] }],
      }, { signal });
      const answer = decision.answers[0];
      if (answer?.type !== "choice") throw new AccessError(503, "Unable to choose a speaker.");
      const current = await roster();
      if (answer.choice === "hold" || answer.choice === "quiet") return json({ floor: answer.choice });
      const person = current.find(p => p.id === answer.choice);
      if (!person) throw new AccessError(409, "That employee is unavailable.");
      return json({ floor: person.id, participants: current });
    }
    const index = team.findIndex(p => p.id === data.employee);
    if (index < 0) throw new AccessError(403, "That employee is unavailable.");
    return await workforce.withEmployeeEvidence(owner, data.employee, async (employee, _, deliver) => {
      if (!ready(employee)) throw new AccessError(409, "That employee is unavailable.");
      if (data.operation === "voice") {
        const secret = await new OpenAI().realtime.clientSecrets.create({
          session: { type: "realtime", model: "gpt-realtime-2.1-mini", output_modalities: ["text"],
            instructions: "Prepare the supplied words for natural spoken delivery. Adjust only pauses and punctuation. Preserve all words and numbers exactly." },
        }, { signal });
        return json({ value: secret.value });
      }
      return speech(data.text, voices[index % voices.length], signal, deliver);
    });
  } catch (error) {
    return failure(error);
  }
}
