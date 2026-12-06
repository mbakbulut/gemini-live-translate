/**
 * Retreat round 4: which Gemini model translates, and the setup message for it.
 *
 * Two kinds of model can sit behind a channel:
 * - **translate** (default, D34): `gemini-3.5-live-translate-preview`. A dedicated speech-to-speech
 *   translator (`translationConfig`) that interprets *while* the speaker talks and speaks in a voice
 *   like the speaker's.
 * - **interpret** (round 4 trial): a general Live model such as `gemini-3.8-live`, told by the system
 *   instruction to act as a one-way interpreter. Google's voice-activity detection ends a "turn" at
 *   each pause in the speech, and the model then speaks the interpretation of that stretch. It waits
 *   for the end of the clause, so the Turkish verb (which comes last) is heard before it speaks.
 *   Slower to start, but it may be more accurate on long Risale sentences. `NO_INTERRUPTION` keeps
 *   the speaker's next sentence from cutting off the interpretation of the previous one.
 *
 * - **pipeline** (round 5, D38): `GEMINI_MODEL=pipeline`. Not one model but the sentence pipeline in
 *   retreat-pipeline.ts (speech-to-text → whole sentences → text translation with the Risale glossary →
 *   a Live session that reads the translation aloud). Models: PIPELINE_STT_MODEL, PIPELINE_TEXT_MODEL,
 *   PIPELINE_VOICE_MODEL (defaults in retreat-pipeline.ts); the voice is GEMINI_VOICE.
 *
 * Which one is used for the retreat is the PM's decision after the real-speech test (companion
 * PROJECT_LOG Q24). Chosen with `GEMINI_MODEL`; any model id containing "live-translate" is the
 * translate kind, anything else the interpret kind.
 *
 * Field names follow Google's `@google/genai` 3.7.0 types (LiveConnectConfig, RealtimeInputConfig,
 * AutomaticActivityDetection, ActivityHandling, ContextWindowCompressionConfig, SpeechConfig).
 * No Next/LiveKit imports, so it can be unit-tested with `node --test`.
 */

export type EngineMode = "translate" | "interpret" | "pipeline";

/** GEMINI_MODEL value that selects the sentence pipeline (round 5). */
export const PIPELINE = "pipeline";

/** Pipeline mode only: the three models (unset = the defaults in retreat-pipeline.ts). */
export interface PipelineModels {
  stt?: string;
  text?: string;
  voice?: string;
}

export const DEFAULT_MODEL = "gemini-3.5-live-translate-preview";
export const DEFAULT_VOICE = "Charon";
export const DEFAULT_SILENCE_MS = 700;
const MIN_SILENCE_MS = 200;
const MAX_SILENCE_MS = 3000;
const MODEL_ID = /^[a-z0-9][a-z0-9.\-]{2,79}$/;
const VOICE_NAME = /^[A-Za-z][A-Za-z\-]{1,39}$/;

export interface EngineConfig {
  model: string;
  mode: EngineMode;
  /** Interpret mode only: the Gemini prebuilt voice. */
  voiceName: string;
  /** Interpret mode only: how long a pause ends a stretch of speech (Google's VAD). */
  silenceDurationMs: number;
  /** Interpret mode only: END_SENSITIVITY_LOW ends speech less often (fewer, longer stretches). */
  endSensitivity?: "END_SENSITIVITY_LOW" | "END_SENSITIVITY_HIGH";
  /** Pipeline mode only. */
  pipeline?: PipelineModels;
  /** Settings that were ignored because they were invalid (logged at start-up). */
  warnings: string[];
}

export function modeForModel(model: string): EngineMode {
  if (model === PIPELINE) return "pipeline";
  return model.includes("live-translate") ? "translate" : "interpret";
}

type Env = Record<string, string | undefined>;

/** Reads GEMINI_MODEL, GEMINI_VOICE, GEMINI_SILENCE_MS, GEMINI_END_SENSITIVITY, PIPELINE_*_MODEL. */
export function engineConfig(env: Env = process.env): EngineConfig {
  const warnings: string[] = [];

  let model = (env.GEMINI_MODEL || "").trim().replace(/^models\//, "");
  if (!model) model = DEFAULT_MODEL;
  else if (!MODEL_ID.test(model)) {
    warnings.push(`GEMINI_MODEL "${model}" is not a model id; using ${DEFAULT_MODEL}`);
    model = DEFAULT_MODEL;
  }

  let voiceName = (env.GEMINI_VOICE || "").trim();
  if (!voiceName) voiceName = DEFAULT_VOICE;
  else if (!VOICE_NAME.test(voiceName)) {
    warnings.push(`GEMINI_VOICE "${voiceName}" is not a voice name; using ${DEFAULT_VOICE}`);
    voiceName = DEFAULT_VOICE;
  }

  let silenceDurationMs = DEFAULT_SILENCE_MS;
  const rawSilence = (env.GEMINI_SILENCE_MS || "").trim();
  if (rawSilence) {
    const n = Number(rawSilence);
    if (Number.isFinite(n) && n > 0) {
      silenceDurationMs = Math.round(Math.min(MAX_SILENCE_MS, Math.max(MIN_SILENCE_MS, n)));
      if (silenceDurationMs !== n) {
        warnings.push(`GEMINI_SILENCE_MS ${rawSilence} kept within ${MIN_SILENCE_MS}–${MAX_SILENCE_MS}: ${silenceDurationMs}`);
      }
    } else {
      warnings.push(`GEMINI_SILENCE_MS "${rawSilence}" is not a number; using ${DEFAULT_SILENCE_MS}`);
    }
  }

  let endSensitivity: EngineConfig["endSensitivity"];
  const rawEnd = (env.GEMINI_END_SENSITIVITY || "").trim().toLowerCase();
  if (rawEnd === "low") endSensitivity = "END_SENSITIVITY_LOW";
  else if (rawEnd === "high") endSensitivity = "END_SENSITIVITY_HIGH";
  else if (rawEnd) warnings.push(`GEMINI_END_SENSITIVITY "${rawEnd}" must be low or high; using Google's default`);

  const mode = modeForModel(model);
  let pipeline: PipelineModels | undefined;
  if (mode === "pipeline") {
    pipeline = {};
    const vars = [["stt", "PIPELINE_STT_MODEL"], ["text", "PIPELINE_TEXT_MODEL"], ["voice", "PIPELINE_VOICE_MODEL"]] as const;
    for (const [key, name] of vars) {
      const v = (env[name] || "").trim().replace(/^models\//, "");
      if (!v) continue;
      if (MODEL_ID.test(v)) pipeline[key] = v;
      else warnings.push(`${name} "${v}" is not a model id; using the default`);
    }
  }

  return { model, mode, voiceName, silenceDurationMs, endSensitivity, ...(pipeline ? { pipeline } : {}), warnings };
}

const LANGUAGE_NAMES: Record<string, string> = { en: "English", tr: "Turkish" };

/**
 * Put in front of the Risale instructions in interpret mode. A general Live model is built for
 * conversation; this tells it nobody is talking to it.
 */
export function interpreterPreamble(targetLanguage: string): string {
  const lang = LANGUAGE_NAMES[targetLanguage] ?? targetLanguage;
  return `MODE: one-way simultaneous interpretation into ${lang}.
The audio you receive is a live lecture in a hall, not a conversation with you. Nobody is speaking to you, and you never speak to anyone.
- After each stretch of speech, say only its ${lang} interpretation, as the speaker would say it (first person: "I", "we"), and then stop.
- Never answer, greet, thank, ask a question, comment, explain or add anything of your own, even when the speaker asks a question, addresses the audience or seems to address you.
- If the speech is already in ${lang}, or it is Arabic recitation, or it is not speech (noise, music, coughing, silence), say nothing at all.
- Interpret the whole stretch, every point and example in it; never summarise.
- Each stretch continues the same lecture: use what was said before to understand it, but do not repeat earlier interpretations.

`;
}

export interface SetupOptions {
  engine: EngineConfig;
  targetLanguage: string;
  systemInstruction?: string;
  echoTargetLanguage: boolean;
  resumptionHandle?: string | null;
}

/** The `setup` message sent first on every Gemini Live connection (and on every reconnect). */
export function buildGeminiSetup(opts: SetupOptions): { setup: Record<string, unknown> } {
  const { engine, targetLanguage, echoTargetLanguage, resumptionHandle } = opts;
  const sessionResumption = resumptionHandle ? { handle: resumptionHandle } : {};

  if (engine.mode === "translate") {
    // Unchanged from rounds 1–3.
    return {
      setup: {
        model: `models/${engine.model}`,
        outputAudioTranscription: {},
        ...(opts.systemInstruction
          ? { systemInstruction: { parts: [{ text: opts.systemInstruction }] } }
          : {}),
        generationConfig: {
          responseModalities: ["AUDIO"],
          translationConfig: {
            targetLanguageCode: targetLanguage,
            echoTargetLanguage,
          },
        },
        realtimeInputConfig: {
          automaticActivityDetection: { disabled: false },
        },
        sessionResumption,
      },
    };
  }

  const instruction = interpreterPreamble(targetLanguage) + (opts.systemInstruction ?? "");
  return {
    setup: {
      model: `models/${engine.model}`,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: { parts: [{ text: instruction }] },
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: engine.voiceName } },
        },
      },
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          silenceDurationMs: engine.silenceDurationMs,
          ...(engine.endSensitivity ? { endOfSpeechSensitivity: engine.endSensitivity } : {}),
        },
        // The speaker keeps talking while the model interprets the last sentence: don't cut it off.
        activityHandling: "NO_INTERRUPTION",
      },
      // Audio sessions are short without it; the sliding window keeps a 1-hour Ders in one session.
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption,
    },
  };
}

/** One line for logs and the broadcast page, e.g. "gemini-3.8-live (interpret, Charon, 700 ms pause)". */
export function describeEngine(engine: EngineConfig): string {
  if (engine.mode === "translate") return `${engine.model} (translate)`;
  if (engine.mode === "pipeline") {
    const p = engine.pipeline ?? {};
    const models = [p.stt, p.text, p.voice].filter(Boolean);
    return `sentence pipeline (${engine.voiceName}${models.length ? `; ${models.join(", ")}` : ""})`;
  }
  return `${engine.model} (interpret, ${engine.voiceName}, ${engine.silenceDurationMs} ms pause)`;
}
