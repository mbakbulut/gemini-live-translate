/**
 * Retreat round 5: the sentence pipeline (GEMINI_MODEL=pipeline).
 *
 * Design credit: Halit's 2025 retreat translator, RealtimeTranslator (https://github.com/vesvis/RealtimeTranslator):
 * wait for whole sentences, translate each one with the Risale prompt and glossary and the previous
 * sentences as context, then speak it. His comparison (and our round-4b test, ROUND4B_ENGINE_TEST.md)
 * showed that simultaneous models commit before the Turkish verb and turn questions into statements.
 *
 * This file is new code on one Google key (PM, D38: Google only):
 *
 *   organizer audio (48 kHz) ─▶ SpeechToText: gemini-3.5-transcribe-live (streaming, punctuated)
 *     ─▶ SentenceCutter (whole sentences; a run-on is cut at a comma after ~20 s)
 *     ─▶ translate: gemini-3.5-flash text, Risale instruction + previous 3 pairs + the glossary entries
 *        found in the sentence (src/lib/retreat-glossary.tr-en.json, the PM's, from M. Tuna's open material)
 *     ─▶ ReaderVoice: one Live API session used as a reader (reads the text word for word; no per-request
 *        quota, unlike the TTS models: 10 requests/min and 100/day on Tier 1)
 *     ─▶ the bridge publishes the 24 kHz audio to LiveKit and the text as captions.
 *
 * No Next/LiveKit imports, so it can be unit-tested with `node --test` (see retreat-pipeline.test.ts).
 */

import WebSocket from "ws";
import GLOSSARY_JSON from "./retreat-glossary.tr-en.json" with { type: "json" };

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────────────────────────────────────

export const PIPELINE_DEFAULTS = {
  sttModel: "gemini-3.5-transcribe-live",
  textModel: "gemini-3.5-flash",
  voiceModel: "gemini-3.1-flash-live-preview",
} as const;

const LANGUAGE_NAMES: Record<string, string> = { en: "English", tr: "Turkish" };
const languageName = (code: string) => LANGUAGE_NAMES[code] ?? code;

/** The pipeline translates between the retreat's two languages: the source is the other one. */
export function sourceLanguageFor(target: string): string {
  return target === "tr" ? "en" : "tr";
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Sentence cutter
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CutSentence {
  text: string;
  /** When its first words were heard (clock ms). */
  startedAt: number;
  /** Why it was cut: "" (end mark), "pause", "cap" (run-on), or the flush reason. */
  why: string;
}

/** Sentence ends: . ? ! … (and closing quotes), followed by a space, the end, or a capital. */
const END_MARK = /[.?!…]+["”’)]*(?=\s|$|[A-ZÇĞİÖŞÜ])/g;
const normLetters = (s: string) => s.toLocaleLowerCase("tr").replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Turns the speech-to-text stream into whole sentences.
 *
 * transcribe-live works in blocks (its own voice detection): ACTIVITY_START → a growing interim text that
 * it revises as words come in → the final text. A sentence often runs across blocks ("… demiş ki" |
 * "Hakaik-i …"), so the unfinished tail of a block is carried into the next one. Text already sent is
 * never sent twice, even when the final text rewords the interim text.
 */
export class SentenceCutter {
  private blockText = "";
  private blockCommitted = 0;
  private blockStartAt: number | null = null;
  /** When the words of the sentence now being spoken first appeared. */
  private sentStartAt: number | null = null;
  private lastFinalAt = 0;
  private carry = "";
  private carrySince: number | null = null;
  private readonly now: () => number;
  private readonly onSentence: (s: CutSentence) => void;
  readonly maxSentenceMs: number;
  readonly pauseFlushMs: number;
  /** The speech is Turkish: "21." before any word is an ordinal (see sentenceEnds). */
  readonly turkishOrdinals: boolean;

  constructor(
    onSentence: (s: CutSentence) => void,
    opts: { now?: () => number; maxSentenceMs?: number; pauseFlushMs?: number; turkishOrdinals?: boolean } = {},
  ) {
    this.onSentence = onSentence;
    this.now = opts.now ?? Date.now;
    this.turkishOrdinals = opts.turkishOrdinals ?? false;
    this.maxSentenceMs = opts.maxSentenceMs ?? 20_000;
    this.pauseFlushMs = opts.pauseFlushMs ?? 2_500;
  }

  private addCarry(text: string, since: number | null): void {
    if (!text.trim()) return;
    this.carry = `${this.carry} ${text}`.trim();
    if (this.carrySince === null) this.carrySince = since ?? this.now();
  }

  /** The speech-to-text started a new block (voiceActivity ACTIVITY_START). */
  blockStart(): void {
    // A block that ended without a final: keep its tail. Round 5 fix: the tail started when the last
    // sentence of that block ended (sentStartAt), not when the block began.
    this.addCarry(this.blockText.slice(this.blockCommitted), this.sentStartAt ?? this.blockStartAt);
    const t = this.now();
    this.blockText = "";
    this.blockCommitted = 0;
    this.blockStartAt = t;
    this.sentStartAt = t;
  }

  /** serverContent.interimInputTranscription.text: the block's whole text so far. */
  interim(text: string): void {
    if (this.blockStartAt === null) this.blockStart();
    // Round 5b (Antigravity R5-2): the speech-to-text may revise words it already gave us, also in an
    // interim. Find where the text already sent ends in the revised text, as final() does.
    const sent = this.blockText.slice(0, this.blockCommitted);
    if (this.blockCommitted > 0 && !text.startsWith(sent)) this.blockCommitted = anchorIn(text, sent, this.turkishOrdinals);
    this.blockText = text;
    this.commit(false); // sentences followed by more text in the same block are finished
  }

  /** serverContent.inputTranscription.text: the block's final text. */
  final(text: string): void {
    if (this.blockStartAt === null) this.blockStart();
    if (this.blockCommitted > 0) this.blockCommitted = anchorIn(text, this.blockText.slice(0, this.blockCommitted), this.turkishOrdinals);
    this.blockText = text;
    this.lastFinalAt = this.now();
    this.commit(true);
  }

  /** Call every ~200 ms: flushes an unfinished sentence after a pause, and cuts run-ons. */
  tick(): void {
    const t = this.now();
    const live = this.blockText.slice(this.blockCommitted);
    // The speaker paused after an unfinished sentence: say what we have.
    if (this.carry && !live && t - this.lastFinalAt > this.pauseFlushMs) {
      this.emitCarry("pause");
      return;
    }
    const since = this.carrySince ?? this.sentStartAt ?? this.blockStartAt;
    const pending = `${this.carry} ${live}`.trim();
    if (!pending || since === null || t - since <= this.maxSentenceMs) return;
    // A long run-on without an end mark: cut at the last comma.
    const c = Math.max(live.lastIndexOf(", "), live.lastIndexOf("; "));
    if (c > 20) {
      const text = `${this.carry} ${live.slice(0, c + 1)}`.trim();
      this.carry = "";
      this.carrySince = null;
      this.blockCommitted += c + 1;
      this.sentStartAt = t;
      this.emit(text, since, "cap");
    } else if (this.carry && t - since > this.maxSentenceMs + 5_000) {
      this.emitCarry("cap");
    }
  }

  /** Send whatever is pending (speech-to-text reconnect, or the end of the broadcast). */
  flush(why: string): void {
    const text = `${this.carry} ${this.blockText.slice(this.blockCommitted)}`.trim();
    const since = this.carrySince ?? this.sentStartAt ?? this.blockStartAt ?? this.now();
    this.carry = "";
    this.carrySince = null;
    this.blockCommitted = this.blockText.length;
    if (text) this.emit(text, since, why);
  }

  private emitCarry(why: string): void {
    const text = this.carry;
    const since = this.carrySince ?? this.now();
    this.carry = "";
    this.carrySince = null;
    this.emit(text, since, why);
  }

  private commit(blockFinal: boolean): void {
    const rest = this.blockText.slice(this.blockCommitted);
    let end = -1;
    for (const e of sentenceEnds(rest, this.turkishOrdinals)) {
      if (blockFinal || rest.slice(e).trim()) end = e;
    }
    if (end > 0) {
      const startedAt = this.carrySince ?? this.sentStartAt ?? this.blockStartAt ?? this.now();
      const text = `${this.carry} ${rest.slice(0, end)}`.trim();
      this.carry = "";
      this.carrySince = null;
      this.blockCommitted += end;
      this.sentStartAt = this.now();
      this.emit(text, startedAt, "");
    }
    if (blockFinal) {
      this.addCarry(this.blockText.slice(this.blockCommitted), this.sentStartAt ?? this.blockStartAt);
      this.blockCommitted = this.blockText.length;
    }
  }

  private emit(text: string, startedAt: number, why: string): void {
    const parts = splitSentences(text, this.turkishOrdinals);
    // Merge very short pieces ("5.", "Evet.") into the next one so the voice isn't choppy.
    for (let i = 0; i + 1 < parts.length; i++) {
      if (parts[i].split(/\s+/).length < 3) {
        parts[i + 1] = `${parts[i]} ${parts[i + 1]}`;
        parts[i] = "";
      }
    }
    for (const p of parts) if (p) this.onSentence({ text: p, startedAt, why });
  }
}

/**
 * Where sentences end in the text (index after each end mark). A number with a period is an ordinal,
 * not an end, when a lower-case word follows ("24. mektubun 2. zeylin"); in Turkish speech also before a
 * capital ("21. Söz'de 1. Makam'da 2. Pencere"), which Turkish writes for every ordinal. Cut there, the
 * Ders became fragments, and "21. Söz" came out as "the First Word".
 */
export function sentenceEnds(text: string, turkishOrdinals = false): number[] {
  const ends: number[] = [];
  END_MARK.lastIndex = 0;
  for (let m = END_MARK.exec(text); m; m = END_MARK.exec(text)) {
    const e = m.index + m[0].length;
    if (m[0] === "." && /\d$/.test(text.slice(0, m.index))) {
      const next = text.slice(e);
      if (/^\s+[a-zçğıöşü]/.test(next) || (turkishOrdinals && next.trim())) continue;
    }
    ends.push(e);
  }
  return ends;
}

export function splitSentences(text: string, turkishOrdinals = false): string[] {
  const out: string[] = [];
  let from = 0;
  for (const e of sentenceEnds(text, turkishOrdinals)) {
    out.push(text.slice(from, e).trim());
    from = e;
  }
  out.push(text.slice(from).trim());
  return out.filter(Boolean);
}

/**
 * Where does the already-sent text end inside the (possibly reworded) newer text? First by its last
 * letters; if the speech-to-text reworded those too, after as many sentence ends as were sent; failing
 * that, at a word boundary (round 5b, Antigravity R5-2: never in the middle of a word).
 */
export function anchorIn(finalText: string, committedText: string, turkishOrdinals = false): number {
  const tail = normLetters(committedText).slice(-14);
  if (!tail) return 0;
  const skipMarks = (j: number) => {
    while (j < finalText.length && /[.?!…,;:"”’)\s]/.test(finalText[j])) j++;
    return j;
  };
  let acc = "";
  for (let i = 0; i < finalText.length; i++) {
    acc += normLetters(finalText[i]);
    if (acc.endsWith(tail)) return skipMarks(i + 1);
  }
  const sentEnds = sentenceEnds(committedText, turkishOrdinals).length;
  const ends = sentenceEnds(finalText, turkishOrdinals);
  if (sentEnds > 0 && ends.length >= sentEnds) return skipMarks(ends[sentEnds - 1]);
  // Back to the start of the word: repeating a word is better than losing one.
  let j = Math.min(committedText.length, finalText.length);
  while (j > 0 && !/\s/.test(finalText[j - 1])) j--;
  return j;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Glossary
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface GlossaryEntry {
  tr: string;
  tr_variants?: string[];
  en: string;
  en_alternatives?: string[];
  en_tuna?: string;
  keep_transliterated?: boolean;
  category?: string;
  note?: string;
  arabic?: string;
}

export const GLOSSARY: GlossaryEntry[] = GLOSSARY_JSON as GlossaryEntry[];

/** Lower-case Turkish, no circumflexes/apostrophes/hyphens/parentheses: "Mana-yı Harfî" → "mana yı harfi". */
export function normalizeTurkish(text: string): string {
  return text
    .toLocaleLowerCase("tr")
    .replace(/\(.*?\)/g, " ")
    .replace(/[âà]/g, "a")
    .replace(/[îì]/g, "i")
    .replace(/[ûù]/g, "u")
    .replace(/['’‘ʼ`]/g, "")
    .replace(/[^a-zçğıöşü0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

interface GlossaryKey {
  key: string;
  entry: GlossaryEntry;
}

export function buildGlossaryIndex(entries: GlossaryEntry[] = GLOSSARY): GlossaryKey[] {
  return entries
    .flatMap((entry) => [entry.tr, ...(entry.tr_variants ?? [])].map((v) => ({ key: normalizeTurkish(v), entry })))
    .filter((k) => k.key.length >= 2);
}

const DEFAULT_INDEX = buildGlossaryIndex();

/**
 * The glossary entries that occur in a Turkish sentence. Whole words; Turkish suffixes are allowed on
 * the last word for terms of 5+ letters ("velayetin", "münacata"), so "ene" does not match "enerji".
 */
export function glossaryFor(sentence: string, index: GlossaryKey[] = DEFAULT_INDEX): GlossaryEntry[] {
  const text = ` ${normalizeTurkish(sentence)} `;
  const hits = new Set<GlossaryEntry>();
  for (const { key, entry } of index) {
    if (text.includes(` ${key} `) || (key.length >= 5 && text.includes(` ${key}`))) hits.add(entry);
  }
  return [...hits];
}

export function glossaryLine(e: GlossaryEntry): string {
  const also = e.en_alternatives?.length ? ` (also: ${e.en_alternatives.join("; ")})` : "";
  return `${e.tr} → ${e.en}${also}${e.note ? ` — ${e.note}` : ""}`;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Translation request
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Put in front of the Risale instruction (retreat.ts): the text model translates one sentence at a time. */
export function translatorPreamble(source: string, target: string): string {
  const src = languageName(source);
  const tgt = languageName(target);
  const questions =
    source === "tr"
      ? `- The speech-to-text may miss question marks: text starting with "Neden", "Niçin", "Nasıl", "Acaba", or with mı/mi/mu/mü, is often a question; translate it as one when the meaning requires.\n`
      : "";
  return `You translate a live ${src} Risale-i Nur lecture (Ders) into ${tgt}, one sentence at a time. A voice reads your output aloud to the audience in real time.
Output ONLY the ${tgt} translation of the NEW text: no notes, quotes, labels or formatting. Keep it faithful and complete, in natural spoken ${tgt}, no longer than needed.
- If the NEW text is Arabic recitation (a verse, hadith, dua) or is already in ${tgt}, output exactly: <skip>
${questions}- The NEW text may be an unfinished fragment of a long sentence; translate what is there so it can be spoken, and do not invent the rest.
- Use the previous sentences only to resolve references; never repeat their content.

`;
}

export interface TranslatePair {
  source: string;
  target: string;
}

export interface TranslateRequestOptions {
  sentence: string;
  history: TranslatePair[];
  glossary: GlossaryEntry[];
  systemInstruction: string;
  /** false after the model refused thinkingLevel "minimal" (gemini-3.8-flash does). */
  minimalThinking: boolean;
}

/** generateContent body for one sentence. */
export function buildTranslateRequest(o: TranslateRequestOptions): Record<string, unknown> {
  const ctx = o.history
    .slice(-3)
    .map((h) => `SOURCE: ${h.source}\nTRANSLATION: ${h.target}`)
    .join("\n");
  const gl = o.glossary.length
    ? `Risale glossary for this text (use these renderings; the speech-to-text may misspell a term):\n${o.glossary.map(glossaryLine).join("\n")}\n\n`
    : "";
  const prompt = `${gl}${ctx ? `Previous sentences (context only):\n${ctx}\n\n` : ""}NEW text:\n${o.sentence}`;
  return {
    systemInstruction: { parts: [{ text: o.systemInstruction }] },
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.2,
      ...(o.minimalThinking ? { thinkingConfig: { thinkingLevel: "minimal" } } : {}),
    },
  };
}

/** The model's text, without thoughts; "" for <skip>. */
export function parseTranslation(response: unknown): string {
  const parts =
    (response as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] })?.candidates?.[0]
      ?.content?.parts ?? [];
  const text = parts
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("")
    .trim();
  return /^<skip>\.?$/i.test(text) ? "" : text;
}

// Round 5b (Antigravity R5-3): no words that are also English ("her", "o", "on", "at"), and no â/î/û,
// which English Risale texts keep in names and terms (Nursî, ihlâs, Kur'ân).
const TURKISH_WORDS = new Set(
  "ve bir bu şu da de ki ne için ile gibi çok daha mi mı mu mü var yok olan olarak diye ama fakat yani şimdi burada değil biz siz onlar ben sen çünkü işte ey ona onu onun bunu bunun bana sana kendi neden evet hem hep belki sonra kadar".split(" "),
);
const ENGLISH_WORDS = new Set(
  // Not "his" (Turkish: feeling, common in the Risale), "can" (soul) or "has" (pure).
  "the and of is are was were to that this it we you he she they with for not but what why how who which from by have be will would there all a in".split(" "),
);

function wordsOf(text: string): string[] {
  // Round 5c: not Turkish lower-casing, which turns "In", "It", "Is" into "ın", "ıt", "ıs" (counted as
  // Turkish, and missed as English). Only the Turkish capital İ is mapped by hand.
  return text.replace(/İ/g, "i").toLowerCase().match(/[\p{L}']+/gu) ?? [];
}

/** Share of words that are clearly Turkish (Turkish letters or common Turkish words); 0..1. */
export function turkishShare(text: string): number {
  const words = wordsOf(text);
  if (!words.length) return 0;
  const tr = words.filter((w) => /[çğışöü]/.test(w) || TURKISH_WORDS.has(w)).length;
  return tr / words.length;
}

/** Share of words that are common English words; 0..1. */
export function englishShare(text: string): number {
  const words = wordsOf(text);
  if (!words.length) return 0;
  return words.filter((w) => ENGLISH_WORDS.has(w)).length / words.length;
}

/**
 * The speaker is speaking Turkish. Turkish names and terms in an English talk ("In Sözler, Bediüzzaman
 * explains şefkat and ihlâs.") don't count: English sentences are full of the, and, of, is, in.
 */
export function looksTurkish(text: string): boolean {
  return turkishShare(text) >= 0.5 && englishShare(text) < 0.15;
}

/**
 * The speaker is speaking English (an English talk on a channel that translates Turkish into English).
 * Stricter than looksTurkish: a wrong "English" here would silence the English channel during a Ders.
 * At least two English function words (Antigravity, round 5c: one homograph such as "a", "not", "he",
 * "in" made "Yere in." or "He tamam." look English).
 */
export function looksEnglish(text: string): boolean {
  const hits = wordsOf(text).filter((w) => ENGLISH_WORDS.has(w)).length;
  return hits >= 2 && englishShare(text) >= 0.2 && turkishShare(text) < 0.5;
}

/**
 * True when the text model gave the speaker's own words back instead of a translation (it did on the
 * Turkish channel during a Turkish Ders: "Beşinci.", "Bir ayna bırakır."). Most output words are in the input.
 */
export function isEcho(source: string, output: string): boolean {
  const norm = (s: string) => normalizeTurkish(s).split(" ").filter(Boolean);
  const out = norm(output);
  if (!out.length) return false;
  const src = new Set(norm(source));
  return out.filter((w) => src.has(w)).length / out.length >= 0.8;
}

/** What the voice reads: no markdown marks, no <skip>, no stray tags. */
export function cleanForSpeech(text: string): string {
  return text
    .replace(/<skip>/gi, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/[*_`#]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Errors and backoff
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** 1 s, 2 s, 4 s … up to 30 s. */
export function backoffMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
}

/**
 * Errors a retry won't fix soon (billing, quota, key, permission). The bridge keeps retrying slowly but
 * shows the error on the broadcast page so an organizer can act.
 */
/** What the broadcast page shows (the status API is public: the kind of problem only, details in the log). */
export const ACCOUNT_PROBLEM = "Gemini account problem (billing, quota or API key). Details in the server log.";
export const CONNECTION_PROBLEM = "Gemini connection problem; reconnecting. Details in the server log.";
export const START_FAILED = "Gemini did not start; it tries again when a guest asks. Details in the server log.";

export function isAccountProblem(text: string): boolean {
  return /billing|credit|prepay|quota|exceeded|RESOURCE_EXHAUSTED|PERMISSION_DENIED|API key|api_key|unauthori[sz]ed|forbidden|\b40[123]\b|\b429\b/i.test(
    text,
  );
}

/** Never put the key in a log line or on the broadcast page. */
export function scrubKey(text: string): string {
  return text.replace(/([?&]key=)[^&\s"']+/gi, "$1***").replace(/AIza[0-9A-Za-z_\-]{20,}/g, "***");
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Audio helpers
// ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * 48 kHz → 16 kHz for the speech-to-text: averages each 3 samples (a simple low-pass). Speech
 * recognition needs nothing above 8 kHz, and a third of the bytes go over the socket.
 */
export function downsample48to16(input: Int16Array): Int16Array {
  const n = Math.floor(input.length / 3);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round((input[3 * i] + input[3 * i + 1] + input[3 * i + 2]) / 3);
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The pipeline
// ─────────────────────────────────────────────────────────────────────────────────────────────

export interface PipelineOptions {
  apiKey: string;
  targetLanguage: string;
  /** The Risale instruction for the target language (retreat.ts systemInstructionFor). */
  systemInstruction?: string;
  sttModel?: string;
  textModel?: string;
  voiceModel?: string;
  voiceName?: string;
  /** Translated audio, 24 kHz 16-bit mono PCM, base64 (as the Live API sends it). */
  onAudio: (base64Pcm24: string) => void;
  /** Text of what is about to be spoken (sent once its first audio arrives). */
  onCaption: (text: string) => void;
  /** accountProblem = billing/quota/key: shown on the broadcast page. */
  onError?: (message: string, accountProblem: boolean) => void;
  /**
   * A speech-to-text or voice session came up (start, resume, reconnect). Round 5b (Antigravity R5-4):
   * lets the bridge clear a connection error on a channel that is silent and so never gets audio.
   */
  onHealthy?: () => void;
  log?: (message: string) => void;
  /** Tests: stand-ins for the Live API WebSocket and the REST endpoint. */
  wsUrl?: string;
  restUrl?: string;
}

interface SentenceJob {
  id: number;
  source: string;
  startedAt: number;
  target?: string;
}

/** staleMs: unspoken text older than this is dropped. turnChars: ~30 s of English speech per voice turn. */
export const PipelineLimits = { staleMs: 60_000, turnChars: 450 };

/** The fields of Live API server messages the pipeline reads. */
interface LiveMessage {
  setupComplete?: unknown;
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  goAway?: { timeLeft?: string };
  voiceActivity?: { type?: string };
  usageMetadata?: Usage;
  serverContent?: {
    interimInputTranscription?: { text?: string };
    inputTranscription?: { text?: string };
    modelTurn?: { parts?: { inlineData?: { data?: string } }[] };
    turnComplete?: boolean;
  };
}

interface RestResponse {
  error?: unknown;
  usageMetadata?: Usage;
}

/** Token counts as Google reports them. Output = total − prompt (includes thinking for the text model). */
interface Usage {
  promptTokenCount?: number;
  totalTokenCount?: number;
}

const LIVE_WS =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const REST = "https://generativelanguage.googleapis.com/v1beta/models";

export class SentencePipeline {
  readonly source: string;
  readonly target: string;
  readonly sttModel: string;
  readonly textModel: string;
  readonly voiceModel: string;
  readonly voiceName: string;
  private readonly opts: PipelineOptions;
  private readonly systemInstruction: string;
  private readonly cutter: SentenceCutter;
  private readonly glossaryOn: boolean;
  private stopped = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private readonly aborter = new AbortController();

  // speech-to-text
  private stt: WebSocket | null = null;
  private sttHandle: string | null = null;
  private sttRotating = false;
  private sttAttempt = 0;

  // translation (in order, one at a time, so the context is right)
  private translateChain: Promise<void> = Promise.resolve();
  private readonly history: TranslatePair[] = [];
  private minimalThinking = true;
  /** The speaker was last heard in this channel's own language (Turkish on the tr channel). */
  private speakerInTarget = false;
  private sentenceCount = 0;

  // voice
  private voice: WebSocket | null = null;
  private voiceHandle: string | null = null;
  private voiceOpening: Promise<WebSocket> | null = null;
  private voiceRetireAfterTurn = false;
  private readonly voiceQueue: SentenceJob[] = [];
  private voiceBusy = false;
  private voiceAttempt = 0;
  private turn: { done: (err?: Error) => void; gotAudio: boolean; caption: string } | null = null;

  /** Counters for logs and the review (tokens as Google reports them). */
  readonly stats = {
    sentences: 0, spoken: 0, skipped: 0, sameLanguage: 0, translateErrors: 0, voiceTurns: 0, voiceErrors: 0,
    // Round 5b (Antigravity R5-5): input and output apart, because they are priced differently
    // (speech-to-text: audio in, text out; text model: text both ways; voice: text in, audio out).
    sttIn: 0, sttOut: 0, textIn: 0, textOut: 0, voiceIn: 0, voiceOut: 0,
    // Round 5c: transcribe-live reports 0 tokens (Antigravity's live runs); it is billed per audio minute.
    sttAudioSeconds: 0,
  };

  private addUsage(kind: "stt" | "text" | "voice", u: Usage | undefined): void {
    if (!u?.totalTokenCount) return;
    const input = u.promptTokenCount ?? 0;
    this.stats[`${kind}In`] += input;
    this.stats[`${kind}Out`] += Math.max(0, u.totalTokenCount - input);
  }

  constructor(opts: PipelineOptions) {
    this.opts = opts;
    this.target = opts.targetLanguage;
    this.source = sourceLanguageFor(this.target);
    this.sttModel = opts.sttModel || PIPELINE_DEFAULTS.sttModel;
    this.textModel = opts.textModel || PIPELINE_DEFAULTS.textModel;
    this.voiceModel = opts.voiceModel || PIPELINE_DEFAULTS.voiceModel;
    this.voiceName = opts.voiceName || "Charon";
    this.systemInstruction = translatorPreamble(this.source, this.target) + (opts.systemInstruction ?? "");
    // The glossary is Turkish → English.
    this.glossaryOn = this.source === "tr" && this.target === "en";
    this.cutter = new SentenceCutter((s) => this.enqueue(s), { turkishOrdinals: this.source === "tr" });
  }

  private log(msg: string): void {
    (this.opts.log ?? console.log)(scrubKey(msg));
  }

  private error(msg: string): void {
    const clean = scrubKey(msg);
    this.log(`error: ${clean}`);
    this.opts.onError?.(clean, isAccountProblem(clean));
  }

  private wsUrl(): string {
    const base = this.opts.wsUrl || LIVE_WS;
    return `${base}${base.includes("?") ? "&" : "?"}key=${encodeURIComponent(this.opts.apiKey)}`;
  }

  /** Opens the speech-to-text and the voice sessions. Rejects if either fails to start. */
  async start(): Promise<void> {
    const stt = await this.openStt(null);
    if (this.stopped) {
      stt.close();
      throw new Error("stopped");
    }
    this.stt = stt;
    await this.openVoice();
    this.tickTimer = setInterval(() => this.cutter.tick(), 200);
    this.log(`started: ${this.source} → ${this.target}; stt ${this.sttModel}, text ${this.textModel}, voice ${this.voiceModel}/${this.voiceName}`);
  }

  /** Organizer audio, 48 kHz 16-bit mono. */
  pushAudio(pcm48: Int16Array): void {
    // During a goAway rotation the old session still takes audio until the new one is up.
    if (this.stopped || this.stt?.readyState !== WebSocket.OPEN) return;
    const pcm16 = downsample48to16(pcm48);
    this.stats.sttAudioSeconds = Math.round((this.stats.sttAudioSeconds + pcm16.length / 16_000) * 1000) / 1000;
    const data = Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString("base64");
    this.stt.send(JSON.stringify({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data } } }));
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.aborter.abort();
    for (const ws of [this.stt, this.voice]) {
      if (!ws) continue;
      ws.removeAllListeners();
      ws.on("error", () => {});
      ws.close();
    }
    this.stt = null;
    this.voice = null;
    this.turn?.done(new Error("stopped"));
    // Usage for cost checks (tokens as Google reports them; compare with the billing report).
    this.log(`stopped: ${JSON.stringify(this.stats)}`);
  }

  // ── speech-to-text ──────────────────────────────────────────────────────────────────────

  private openStt(handle: string | null): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl());
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) {
          ws.terminate();
          reject(new Error("speech-to-text setup timeout"));
        }
      }, 15_000);
      ws.on("open", () =>
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${this.sttModel}`,
              inputAudioTranscription: { languageCodes: [this.source] },
              sessionResumption: handle ? { handle } : {},
            },
          }),
        ),
      );
      ws.on("message", (data: WebSocket.Data) => {
        let m: LiveMessage;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (m.setupComplete) {
          ready = true;
          clearTimeout(timer);
          if (this.stopped) {
            ws.removeAllListeners();
            ws.on("error", () => {});
            ws.close();
            reject(new Error("stopped"));
            return;
          }
          this.sttAttempt = 0;
          this.opts.onHealthy?.();
          resolve(ws);
          return;
        }
        if (m.sessionResumptionUpdate?.newHandle) this.sttHandle = m.sessionResumptionUpdate.newHandle;
        this.addUsage("stt", m.usageMetadata);
        if (m.goAway) {
          this.log(`speech-to-text goAway (${m.goAway.timeLeft ?? "?"} left); resuming`);
          void this.rotateStt();
        }
        if (ws !== this.stt) return;
        const sc = m.serverContent ?? {};
        if (m.voiceActivity?.type === "ACTIVITY_START") this.cutter.blockStart();
        if (typeof sc.interimInputTranscription?.text === "string") this.cutter.interim(sc.interimInputTranscription.text);
        if (typeof sc.inputTranscription?.text === "string") this.cutter.final(sc.inputTranscription.text);
      });
      ws.on("close", (code: number, reason: Buffer) => {
        clearTimeout(timer);
        const why = `speech-to-text closed ${code} ${reason.toString()}`;
        if (!ready) {
          reject(new Error(why));
          return;
        }
        if (ws === this.stt && !this.stopped) {
          this.log(why);
          if (code !== 1000) this.error(why);
          void this.rotateStt();
        }
      });
      ws.on("error", (e: Error) => {
        if (!ready) {
          clearTimeout(timer);
          reject(e);
        } else this.log(`speech-to-text socket error: ${e.message}`);
      });
    });
  }

  /** New speech-to-text session (goAway, or the socket dropped), resuming where it was, with backoff. */
  private async rotateStt(): Promise<void> {
    if (this.sttRotating || this.stopped) return;
    this.sttRotating = true;
    this.cutter.flush("stt-rotate");
    while (!this.stopped) {
      try {
        const old = this.stt;
        const next = await this.openStt(this.sttHandle);
        if (this.stopped) {
          next.close();
          break;
        }
        this.stt = next;
        this.cutter.flush("stt-rotate");
        this.cutter.blockStart();
        if (old) {
          old.removeAllListeners();
          old.on("error", () => {});
          old.close();
        }
        this.log("speech-to-text resumed");
        break;
      } catch (e) {
        const wait = backoffMs(this.sttAttempt++);
        this.error(`speech-to-text reconnect failed (${(e as Error).message}); retrying in ${wait / 1000} s`);
        if (this.sttHandle && this.sttAttempt > 2) this.sttHandle = null; // a stale handle: start fresh
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    this.sttRotating = false;
  }

  // ── translation ─────────────────────────────────────────────────────────────────────────

  private enqueue(cut: CutSentence): void {
    if (this.stopped) return;
    const job: SentenceJob = { id: ++this.sentenceCount, source: cut.text, startedAt: cut.startedAt };
    this.stats.sentences++;
    this.translateChain = this.translateChain
      .then(() => this.translate(job))
      .then(() => {
        if (job.target) {
          this.voiceQueue.push(job);
          void this.kickVoice();
        }
      })
      .catch((e) => {
        this.stats.translateErrors++;
        this.error(`translation of sentence ${job.id} failed: ${(e as Error).message}`);
      });
  }

  private async translate(job: SentenceJob): Promise<void> {
    if (this.stopped) return;
    // The speaker already uses this channel's language (a Turkish Ders on the Turkish channel): stay
    // silent, without asking the text model. Only for an English source; the echo check below covers the rest.
    // A short piece with nothing to tell by ("5.", "El cevap 31.") goes with the speaker's last language.
    if (this.source === "en") {
      const words = (job.source.match(/\p{L}{2,}/gu) ?? []).length;
      if (looksTurkish(job.source)) this.speakerInTarget = true;
      else if (words >= 4 || englishShare(job.source) >= 0.15) this.speakerInTarget = false;
      if (this.speakerInTarget) {
        this.stats.sameLanguage++;
        return;
      }
    } else if (this.source === "tr") {
      // Round 5c: the same for the English channel during an English talk. Any 3+ word piece that
      // isn't clearly English brings the translation back, so a Ders is never silenced for long.
      const words = (job.source.match(/\p{L}{2,}/gu) ?? []).length;
      if (looksEnglish(job.source)) this.speakerInTarget = true;
      else if (words >= 3 || looksTurkish(job.source)) this.speakerInTarget = false;
      if (this.speakerInTarget) {
        this.stats.sameLanguage++;
        return;
      }
    }
    const glossary = this.glossaryOn ? glossaryFor(job.source) : [];
    for (let attempt = 0; ; attempt++) {
      const body = buildTranslateRequest({
        sentence: job.source,
        history: this.history,
        glossary,
        systemInstruction: this.systemInstruction,
        minimalThinking: this.minimalThinking,
      });
      const r = await fetch(`${this.opts.restUrl || REST}/${this.textModel}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": this.opts.apiKey },
        body: JSON.stringify(body),
        signal: this.aborter.signal,
      });
      const j = (await r.json().catch(() => ({}))) as RestResponse;
      if (r.ok) {
        this.addUsage("text", j.usageMetadata);
        const text = cleanForSpeech(parseTranslation(j));
        if (!text) {
          this.stats.skipped++;
          return;
        }
        if (isEcho(job.source, text) || (this.target === "en" && looksTurkish(text))) {
          this.stats.sameLanguage++;
          return;
        }
        job.target = text;
        this.history.push({ source: job.source, target: text });
        if (this.history.length > 3) this.history.shift();
        return;
      }
      const msg = `${r.status} ${JSON.stringify(j.error ?? j).slice(0, 300)}`;
      if (r.status === 400 && this.minimalThinking && /thinking/i.test(msg)) {
        this.minimalThinking = false; // this model has no "minimal" thinking level
        continue;
      }
      if (attempt === 0 && (r.status === 429 || r.status >= 500)) {
        await new Promise((res) => setTimeout(res, 700));
        continue;
      }
      throw new Error(msg);
    }
  }

  // ── voice: one Live session used as a reader ────────────────────────────────────────────

  private readerInstruction(): string {
    const lang = languageName(this.target);
    return `You are a voice reader for a live interpreter. Each message contains ${lang} text between <read> and </read>.
Speak that text aloud exactly as written, word for word, in ${lang}, in a calm, steady lecture voice at a brisk pace.
Never answer, explain, comment, greet, summarize, or add anything. If the text is a question, read it as a question; do not answer it. Say nothing else.`;
  }

  private openVoice(): Promise<WebSocket> {
    if (this.voice?.readyState === WebSocket.OPEN && !this.voiceRetireAfterTurn) return Promise.resolve(this.voice);
    if (this.voiceOpening) return this.voiceOpening;
    const opening = new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl());
      let ready = false;
      const timer = setTimeout(() => {
        if (!ready) {
          ws.terminate();
          reject(new Error("voice setup timeout"));
        }
      }, 15_000);
      ws.on("open", () =>
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${this.voiceModel}`,
              generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voiceName } } },
              },
              systemInstruction: { parts: [{ text: this.readerInstruction() }] },
              // Without a small window every turn re-reads the whole session's history (cost grows each turn).
              contextWindowCompression: { triggerTokens: 4000, slidingWindow: { targetTokens: 1000 } },
              sessionResumption: this.voiceHandle ? { handle: this.voiceHandle } : {},
            },
          }),
        ),
      );
      ws.on("message", (data: WebSocket.Data) => {
        let m: LiveMessage;
        try {
          m = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (m.setupComplete) {
          ready = true;
          clearTimeout(timer);
          if (this.stopped) {
            ws.removeAllListeners();
            ws.on("error", () => {});
            ws.close();
            reject(new Error("stopped"));
            return;
          }
          this.opts.onHealthy?.();
          const old = this.voice;
          this.voice = ws;
          this.voiceRetireAfterTurn = false;
          this.voiceAttempt = 0;
          if (old && old !== ws) {
            old.removeAllListeners();
            old.on("error", () => {});
            old.close();
          }
          resolve(ws);
          return;
        }
        if (m.sessionResumptionUpdate?.newHandle) this.voiceHandle = m.sessionResumptionUpdate.newHandle;
        this.addUsage("voice", m.usageMetadata);
        if (m.goAway) {
          // Google closes the socket (1008) if we keep using it: finish the current turn, then switch.
          this.log(`voice goAway (${m.goAway.timeLeft ?? "?"} left); switching after this turn`);
          if (ws === this.voice) {
            this.voiceRetireAfterTurn = true;
            // Between turns: switch now rather than at the next passage, which may come after the cut.
            if (!this.voiceBusy) this.openVoice().catch((e: Error) => this.log(`voice: new session failed: ${e.message}`));
          }
        }
        const sc = m.serverContent;
        const t = this.turn;
        if (!sc || !t || ws !== this.voice) return;
        for (const p of sc.modelTurn?.parts ?? []) {
          if (p.inlineData?.data) {
            if (!t.gotAudio) {
              t.gotAudio = true;
              this.opts.onCaption(t.caption);
            }
            this.opts.onAudio(p.inlineData.data);
          }
        }
        if (sc.turnComplete) t.done();
      });
      ws.on("close", (code: number, reason: Buffer) => {
        clearTimeout(timer);
        const why = `voice closed ${code} ${reason.toString()}`;
        if (!ready) {
          reject(new Error(why));
          return;
        }
        if (ws === this.voice) {
          this.voice = null;
          if (!this.stopped) {
            this.log(why);
            // Google closes an idle reader after a few minutes (1008 "client inactivity"), e.g. the Turkish
            // channel during a Turkish Ders. Nothing was lost: the next passage opens a fresh session.
            // Only a close in the middle of a reading is a problem worth showing.
            if (this.turn) {
              if (code !== 1000) this.error(why);
            } else this.voiceHandle = null;
          }
          this.turn?.done(new Error(why));
        }
      });
      ws.on("error", (e: Error) => {
        if (!ready) {
          clearTimeout(timer);
          reject(e);
        } else this.log(`voice socket error: ${e.message}`);
      });
    });
    this.voiceOpening = opening;
    const clear = () => {
      if (this.voiceOpening === opening) this.voiceOpening = null;
    };
    opening.then(clear, clear);
    return opening;
  }

  /**
   * One voice turn at a time. Each turn reads every translated sentence that is waiting, so the voice
   * never falls behind by one request per sentence, and the reader gets whole passages.
   */
  private async kickVoice(): Promise<void> {
    if (this.voiceBusy || this.stopped || !this.voiceQueue.length) return;
    this.voiceBusy = true;
    // At most ~30 s of speech per turn: a goAway gives 50 s before Google cuts the session, and the
    // current turn has to finish inside that (round-5 service run 2 lost a long turn there).
    let n = 0;
    for (let chars = 0; n < this.voiceQueue.length && (n === 0 || chars + (this.voiceQueue[n].target?.length ?? 0) <= PipelineLimits.turnChars); n++) {
      chars += this.voiceQueue[n].target?.length ?? 0;
    }
    const batch = this.voiceQueue.splice(0, n);
    const text = batch.map((j) => j.target).join(" ");
    let turnRef: { gotAudio: boolean } | null = null;
    try {
      const ws = await this.openVoice();
      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error("voice turn timeout")), 90_000);
        const finish = (err?: Error) => {
          clearTimeout(timer);
          if (this.turn === turn) this.turn = null;
          if (err) reject(err);
          else resolve();
        };
        const turn = { done: finish, gotAudio: false, caption: text };
        this.turn = turn;
      });
      turnRef = this.turn;
      ws.send(JSON.stringify({ clientContent: { turns: [{ role: "user", parts: [{ text: `<read>${text}</read>` }] }], turnComplete: true } }));
      this.stats.voiceTurns++;
      await done;
      this.stats.spoken += batch.length;
      if (this.voiceRetireAfterTurn) await this.openVoice();
    } catch (e) {
      if (!this.stopped) {
        // Nothing of this batch was spoken: read it on the next session, unless it is too old to help
        // (a minute behind the speaker). Partly spoken: move on; repeating it would be worse than a gap.
        if (!turnRef?.gotAudio) {
          const fresh = batch.filter((j) => Date.now() - j.startedAt < PipelineLimits.staleMs);
          this.voiceQueue.unshift(...fresh);
          if (fresh.length < batch.length) this.log(`voice: dropped ${batch.length - fresh.length} sentence(s) more than a minute old`);
        }
        this.stats.voiceErrors++;
        const wait = backoffMs(this.voiceAttempt++);
        if (this.voiceHandle && this.voiceAttempt > 2) this.voiceHandle = null; // a stale handle: start fresh
        this.error(`voice: ${(e as Error).message}; retrying in ${wait / 1000} s`);
        await new Promise((r) => setTimeout(r, wait));
      }
    } finally {
      this.voiceBusy = false;
    }
    void this.kickVoice();
  }
}
