type ChatterboxModel = "chatterbox-turbo" | "chatterbox-multilingual";

type Voice =
  | { provider: "magpie"; endpoint: string; key: string }
  | { provider: "deepinfra"; model: ChatterboxModel; key: string; voices: string[] };

export function meetingVoice(): Voice | undefined {
  const model = process.env.MEETING_VOICE_MODEL;
  if (model && model !== "magpie") {
    const key = process.env.DEEPINFRA_API_KEY;
    const voices = process.env.MEETING_CHATTERBOX_VOICES?.split(",").map(id => id.trim()).filter(Boolean) ?? [];
    if (!key || !voices.length) return;
    if (model === "chatterbox-turbo" || model === "chatterbox-multilingual")
      return { provider: "deepinfra", model, key, voices };
    return;
  }
  const key = process.env.NVIDIA_API_KEY;
  if (!key) return;
  try {
    const endpoint = new URL(process.env.NVIDIA_TTS_ENDPOINT ?? "");
    if (endpoint.protocol === "https:" && !endpoint.username && !endpoint.password)
      return { provider: "magpie", endpoint: endpoint.href, key };
  } catch { /* Voice is unavailable when it has no valid endpoint. */ }
}

// Only use timing for tokens we can match to the employee's original words.
// The provider can expand a number or abbreviation. In that case keep the
// existing phrase caption, without guessing at which original words played.
function wordEnds(text: string, words: unknown) {
  const tokens = text.match(/\S+/gu) ?? [];
  if (!Array.isArray(words) || words.length !== tokens.length || tokens.length > 300) return;
  const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/^\p{P}+|\p{P}+$/gu, "");
  let prior = 0;
  const ends: number[] = [];
  for (const [i, word] of words.entries()) {
    if (typeof word?.text !== "string" || plain(word.text) !== plain(tokens[i]) ||
      typeof word.end !== "number" || !Number.isFinite(word.end) || word.end < prior || word.end > 180) return;
    prior = word.end;
    ends.push(Math.round(word.end * 1000));
  }
  return ends;
}

export async function chatterboxSpeech(voice: Extract<Voice, { provider: "deepinfra" }>, index: number,
  text: string, signal: AbortSignal, mark: (phase: string, values?: Record<string, number>) => void) {
  const response = await fetch("https://api.deepinfra.com/v1/inference/ResembleAI/" + voice.model, {
    method: "POST", signal,
    headers: { Authorization: "Bearer " + voice.key, "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice_id: voice.voices[index % voice.voices.length], response_format: "wav",
      ...(voice.model === "chatterbox-multilingual" && { language_id: "en" }) }),
  });
  mark("voice.headers", { status: response.status });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const binary = /^(audio\/(wav|x-wav)|application\/octet-stream)\b/i.test(response.headers.get("content-type") ?? "");
  const result = binary ? undefined : await response.json();
  if (!binary && (typeof result?.audio !== "string" || result.audio.length > 4_000_000)) return;
  const bytes = binary ? Buffer.from(await response.arrayBuffer())
    : Buffer.from(result.audio.replace(/^data:[^,]*,/, ""), "base64");
  if (bytes.length <= 44 || bytes.length > 3_000_000 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") return;
  const ends = wordEnds(text, result?.words);
  return { audio: new Uint8Array(bytes), ends };
}
