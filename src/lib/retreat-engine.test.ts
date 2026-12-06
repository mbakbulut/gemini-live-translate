// Round 4: the engine switch (GEMINI_MODEL) and the setup message for each kind of model.
// Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildGeminiSetup,
  DEFAULT_MODEL,
  describeEngine,
  engineConfig,
  interpreterPreamble,
  modeForModel,
} from "./retreat-engine.ts";

test("default engine is 3.5 Live Translate, and its setup is exactly the rounds 1–3 setup", () => {
  const engine = engineConfig({});
  assert.equal(engine.model, DEFAULT_MODEL);
  assert.equal(engine.mode, "translate");
  assert.deepEqual(engine.warnings, []);
  const msg = buildGeminiSetup({
    engine,
    targetLanguage: "en",
    systemInstruction: "Risale glossary",
    echoTargetLanguage: false,
  });
  assert.deepEqual(msg, {
    setup: {
      model: "models/gemini-3.5-live-translate-preview",
      outputAudioTranscription: {},
      systemInstruction: { parts: [{ text: "Risale glossary" }] },
      generationConfig: {
        responseModalities: ["AUDIO"],
        translationConfig: { targetLanguageCode: "en", echoTargetLanguage: false },
      },
      realtimeInputConfig: { automaticActivityDetection: { disabled: false } },
      sessionResumption: {},
    },
  });
});

test("translate setup carries the resumption handle and omits an empty instruction", () => {
  const msg = buildGeminiSetup({
    engine: engineConfig({}),
    targetLanguage: "tr",
    echoTargetLanguage: true,
    resumptionHandle: "h-123",
  });
  assert.deepEqual(msg.setup.sessionResumption, { handle: "h-123" });
  assert.equal("systemInstruction" in msg.setup, false);
});

test("GEMINI_MODEL picks the kind: live-translate models translate, others interpret", () => {
  assert.equal(modeForModel("gemini-3.5-live-translate-preview"), "translate");
  assert.equal(modeForModel("gemini-3.8-live"), "interpret");
  assert.equal(modeForModel("gemini-4-live"), "interpret");
  const engine = engineConfig({ GEMINI_MODEL: "models/gemini-3.8-live" });
  assert.equal(engine.model, "gemini-3.8-live");
  assert.equal(engine.mode, "interpret");
});

test("interpret setup: voice, pause detection, no barge-in, sliding window, interpreter preamble", () => {
  const engine = engineConfig({
    GEMINI_MODEL: "gemini-3.8-live",
    GEMINI_VOICE: "Orus",
    GEMINI_SILENCE_MS: "900",
    GEMINI_END_SENSITIVITY: "low",
  });
  const { setup } = buildGeminiSetup({
    engine,
    targetLanguage: "en",
    systemInstruction: "RISALE",
    echoTargetLanguage: false,
    resumptionHandle: "h-9",
  });
  assert.equal(setup.model, "models/gemini-3.8-live");
  assert.deepEqual(setup.generationConfig, {
    responseModalities: ["AUDIO"],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Orus" } } },
  });
  assert.equal("translationConfig" in (setup.generationConfig as object), false);
  assert.deepEqual(setup.realtimeInputConfig, {
    automaticActivityDetection: {
      disabled: false,
      silenceDurationMs: 900,
      endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
    },
    activityHandling: "NO_INTERRUPTION",
  });
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} });
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});
  assert.deepEqual(setup.sessionResumption, { handle: "h-9" });
  const text = (setup.systemInstruction as { parts: { text: string }[] }).parts[0].text;
  assert.ok(text.startsWith("MODE: one-way simultaneous interpretation into English."));
  assert.ok(text.endsWith("RISALE"));
  assert.match(text, /Never answer/);
  assert.match(text, /already in English, or it is Arabic recitation/);
});

test("interpret preamble names the target language (Turkish channel)", () => {
  assert.match(interpreterPreamble("tr"), /into Turkish\./);
  assert.match(interpreterPreamble("tr"), /already in Turkish/);
});

test("interpret setup always has an instruction, even with none configured", () => {
  const { setup } = buildGeminiSetup({
    engine: engineConfig({ GEMINI_MODEL: "gemini-3.8-live" }),
    targetLanguage: "en",
    echoTargetLanguage: false,
  });
  const text = (setup.systemInstruction as { parts: { text: string }[] }).parts[0].text;
  assert.match(text, /^MODE: one-way/);
});

test("bad settings fall back to safe defaults with a warning", () => {
  const e = engineConfig({
    GEMINI_MODEL: "gemini 3.8 live; rm -rf",
    GEMINI_VOICE: "<script>",
    GEMINI_SILENCE_MS: "abc",
    GEMINI_END_SENSITIVITY: "medium",
  });
  assert.equal(e.model, DEFAULT_MODEL);
  assert.equal(e.voiceName, "Charon");
  assert.equal(e.silenceDurationMs, 700);
  assert.equal(e.endSensitivity, undefined);
  assert.equal(e.warnings.length, 4);
});

test("pause length is kept between 200 and 3000 ms", () => {
  assert.equal(engineConfig({ GEMINI_SILENCE_MS: "50" }).silenceDurationMs, 200);
  assert.equal(engineConfig({ GEMINI_SILENCE_MS: "10000" }).silenceDurationMs, 3000);
  assert.equal(engineConfig({ GEMINI_SILENCE_MS: "650" }).silenceDurationMs, 650);
  assert.deepEqual(engineConfig({ GEMINI_SILENCE_MS: "650" }).warnings, []);
});

test("describeEngine is a short line for logs and the broadcast page", () => {
  assert.equal(describeEngine(engineConfig({})), "gemini-3.5-live-translate-preview (translate)");
  assert.equal(
    describeEngine(engineConfig({ GEMINI_MODEL: "gemini-3.8-live" })),
    "gemini-3.8-live (interpret, Charon, 700 ms pause)"
  );
});

test("round 5: GEMINI_MODEL=pipeline selects the sentence pipeline, with optional model overrides", () => {
  const plain = engineConfig({ GEMINI_MODEL: "pipeline" });
  assert.equal(plain.mode, "pipeline");
  assert.equal(plain.model, "pipeline");
  assert.deepEqual(plain.pipeline, {});
  assert.deepEqual(plain.warnings, []);
  assert.equal(describeEngine(plain), "sentence pipeline (Charon)");

  const custom = engineConfig({
    GEMINI_MODEL: "pipeline",
    GEMINI_VOICE: "Puck",
    PIPELINE_TEXT_MODEL: "models/gemini-3.8-flash",
    PIPELINE_VOICE_MODEL: "not a model!",
  });
  assert.deepEqual(custom.pipeline, { text: "gemini-3.8-flash" });
  assert.equal(custom.voiceName, "Puck");
  assert.equal(custom.warnings.length, 1);
  assert.match(custom.warnings[0], /PIPELINE_VOICE_MODEL/);
  assert.equal(describeEngine(custom), "sentence pipeline (Puck; gemini-3.8-flash)");

  assert.equal(modeForModel("pipeline"), "pipeline");
  assert.equal(engineConfig({ GEMINI_MODEL: "gemini-3.8-live", PIPELINE_TEXT_MODEL: "x-y" }).pipeline, undefined);
});
