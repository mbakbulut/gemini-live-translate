// Round 5: the sentence pipeline (GEMINI_MODEL=pipeline). Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import {
  anchorIn,
  backoffMs,
  buildTranslateRequest,
  cleanForSpeech,
  downsample48to16,
  GLOSSARY,
  glossaryFor,
  isAccountProblem,
  isEcho,
  looksEnglish,
  looksTurkish,
  normalizeTurkish,
  parseTranslation,
  scrubKey,
  SentenceCutter,
  SentencePipeline,
  sourceLanguageFor,
  splitSentences,
  translatorPreamble,
  turkishShare,
  type CutSentence,
} from "./retreat-pipeline.ts";

function cutter(opts: { maxSentenceMs?: number; pauseFlushMs?: number } = {}) {
  let t = 1_000;
  const out: CutSentence[] = [];
  const c = new SentenceCutter((s) => out.push(s), { now: () => t, ...opts });
  return { c, out, advance: (ms: number) => (t += ms), at: () => t };
}

test("cutter: a sentence is sent once the next words start, not before", () => {
  const { c, out, advance } = cutter();
  c.blockStart();
  c.interim("Neden dolayı velayet münacata muvaffak olur?");
  assert.equal(out.length, 0, "the end mark alone may still be revised");
  advance(800);
  c.interim("Neden dolayı velayet münacata muvaffak olur? Bir");
  assert.deepEqual(out.map((s) => s.text), ["Neden dolayı velayet münacata muvaffak olur?"]);
  assert.equal(out[0].startedAt, 1_000);
});

test("cutter: the final text of a block sends its last sentence; nothing is sent twice", () => {
  const { c, out } = cutter();
  c.blockStart();
  c.interim("Bir adam aynayı tutar. O ayna ışık alır");
  c.final("Bir adam aynayı tutar. O ayna ışık alır.");
  assert.deepEqual(out.map((s) => s.text), ["Bir adam aynayı tutar.", "O ayna ışık alır."]);
});

test("cutter: a reworded final does not repeat what was already sent", () => {
  const { c, out } = cutter();
  c.blockStart();
  c.interim("Üstad iki temsil veriyor. İkincisini okuyacağım");
  c.final("Üstad iki temsil vermiş. İkincisini okuyacağız.");
  assert.deepEqual(out.map((s) => s.text), ["Üstad iki temsil veriyor.", "İkincisini okuyacağız."]);
});

test("cutter: a sentence that runs across two blocks is sent whole, timed from where it began", () => {
  const { c, out, advance } = cutter();
  c.blockStart();
  c.interim("Birinci cümle bitti. İmam-ı Rabbani mektubatında demiş ki");
  advance(4_000);
  c.final("Birinci cümle bitti. İmam-ı Rabbani mektubatında demiş ki");
  const tailStarted = 1_000; // the tail began when "Birinci cümle bitti." was sent (same instant here)
  advance(1_000);
  c.blockStart();
  c.interim("bir meselenin inkişafı daha üstündür. Sonra");
  assert.deepEqual(out.map((s) => s.text), [
    "Birinci cümle bitti.",
    "İmam-ı Rabbani mektubatında demiş ki bir meselenin inkişafı daha üstündür.",
  ]);
  assert.equal(out[1].startedAt, tailStarted);
});

test("cutter: round-5 timing fix: a block's tail is timed from the last sentence, not the block start", () => {
  const { c, out, advance } = cutter();
  c.blockStart(); // t = 1000
  advance(30_000);
  c.interim("Uzun bir blok burada bitti. Ve yeni");
  const sentAt = 31_000;
  advance(500);
  c.final("Uzun bir blok burada bitti. Ve yeni cümle");
  advance(500);
  c.blockStart();
  c.final("başlıyor.");
  assert.equal(out[1].text, "Ve yeni cümle başlıyor.");
  assert.equal(out[1].startedAt, sentAt);
});

test("cutter: after a pause an unfinished sentence is said as it is", () => {
  const { c, out, advance } = cutter({ pauseFlushMs: 2_500 });
  c.blockStart();
  c.final("Kırmızı, sarı, mavi, yeşil");
  advance(2_000);
  c.tick();
  assert.equal(out.length, 0);
  advance(1_000);
  c.tick();
  assert.deepEqual(out.map((s) => [s.text, s.why]), [["Kırmızı, sarı, mavi, yeşil", "pause"]]);
});

test("cutter: a run-on without an end mark is cut at its last comma after the cap", () => {
  const { c, out, advance } = cutter({ maxSentenceMs: 20_000 });
  c.blockStart();
  c.interim("İnsan şecere-i kâinatın en münevver meyvesi olduğundan, bütün kâinatta cilveleri tezahür eden esmayı, birden");
  advance(21_000);
  c.tick();
  assert.equal(out.length, 1);
  assert.equal(out[0].why, "cap");
  assert.ok(out[0].text.endsWith("esmayı,"));
  c.final("İnsan şecere-i kâinatın en münevver meyvesi olduğundan, bütün kâinatta cilveleri tezahür eden esmayı, birden gösterir.");
  assert.equal(out[1].text, "birden gösterir.");
});

test("cutter: very short pieces are merged into the next sentence", () => {
  assert.deepEqual(splitSentences("5. Mektuptan başlıyoruz. Evet."), ["5.", "Mektuptan başlıyoruz.", "Evet."]);
  const { c, out } = cutter();
  c.blockStart();
  c.final("5. Mektuptan başlıyoruz.");
  assert.deepEqual(out.map((s) => s.text), ["5. Mektuptan başlıyoruz."]);
});

test("cutter: flush sends what is pending (speech-to-text reconnect)", () => {
  const { c, out } = cutter();
  c.blockStart();
  c.interim("Bu cümle yarım kaldı");
  c.flush("stt-rotate");
  assert.deepEqual(out.map((s) => [s.text, s.why]), [["Bu cümle yarım kaldı", "stt-rotate"]]);
  c.flush("again");
  assert.equal(out.length, 1);
});

test("anchorIn finds the end of sent text inside a reworded final", () => {
  const final = "Üstad iki temsil vermiş. İkincisini okuyacağız.";
  assert.equal(final.slice(anchorIn(final, "Üstad iki temsil vermiş.")), "İkincisini okuyacağız.");
});

test("round 5b (Antigravity R5-2): an interim that rewords sent words loses nothing", () => {
  // Antigravity's reproduction: the second interim is shorter and reworded; before, "Ikinci cum" was lost.
  const { c, out } = cutter();
  c.blockStart();
  c.interim("Birinci uzun cumlemiz budur. Iki");
  c.interim("Birinci cumle bu. Ikinci cumle burada biter. Ucuncu");
  assert.deepEqual(out.map((s) => s.text), ["Birinci uzun cumlemiz budur.", "Ikinci cumle burada biter."]);
  // No sentence end to count by: back to a word start, never mid-word.
  const t = "abc defgh ijk lmn";
  assert.equal(t.slice(anchorIn(t, "xyz qrstu")), "defgh ijk lmn");
});

test("glossary: the PM's file loads, and terms are found with suffixes, variants and missing circumflexes", () => {
  assert.equal(GLOSSARY.length, 278);
  const hits = (s: string) => glossaryFor(s).map((e) => e.tr);
  assert.deepEqual(hits("Neden dolayı velayet-i Ahmediye münâcâta muvaffak olur?"), ["velayet", "münacat"]);
  assert.ok(hits("manayı harfi ile bakar").includes("mana-yı harfî"), "speech-to-text variant");
  assert.ok(hits("Vacib-ül vücud mekândan münezzehtir").includes("Vacibü'l-Vücud"));
  assert.ok(!hits("Enerji ile çalışır").includes("ene"), "short terms need a whole word");
  assert.ok(hits("ene bir vahid-i kıyasidir").includes("ene"));
  assert.equal(normalizeTurkish("Mana-yı Harfî (bölüm)"), "mana yı harfi");
});

test("translate request: glossary, the last 3 pairs as context, minimal thinking", () => {
  const body = buildTranslateRequest({
    sentence: "Velayet zıldan geçer.",
    history: [1, 2, 3, 4].map((n) => ({ source: `TR${n}`, target: `EN${n}` })),
    glossary: glossaryFor("Velayet zıldan geçer."),
    systemInstruction: "SYS",
    minimalThinking: true,
  }) as { systemInstruction: { parts: { text: string }[] }; contents: { parts: { text: string }[] }[]; generationConfig: Record<string, unknown> };
  const prompt = body.contents[0].parts[0].text;
  assert.equal(body.systemInstruction.parts[0].text, "SYS");
  assert.match(prompt, /velayet → sainthood/);
  assert.ok(!prompt.includes("TR1") && prompt.includes("TR2") && prompt.includes("EN4"));
  assert.ok(prompt.endsWith("NEW text:\nVelayet zıldan geçer."));
  assert.deepEqual(body.generationConfig, { temperature: 0.2, thinkingConfig: { thinkingLevel: "minimal" } });
  const noThinking = buildTranslateRequest({ sentence: "x", history: [], glossary: [], systemInstruction: "S", minimalThinking: false }) as {
    generationConfig: Record<string, unknown>;
    contents: { parts: { text: string }[] }[];
  };
  assert.deepEqual(noThinking.generationConfig, { temperature: 0.2 });
  assert.equal(noThinking.contents[0].parts[0].text, "NEW text:\nx");
});

test("preamble: Turkish → English mentions the question words; English → Turkish does not", () => {
  assert.equal(sourceLanguageFor("en"), "tr");
  assert.equal(sourceLanguageFor("tr"), "en");
  assert.match(translatorPreamble("tr", "en"), /Neden/);
  assert.match(translatorPreamble("tr", "en"), /Turkish Risale-i Nur lecture \(Ders\) into English/);
  assert.doesNotMatch(translatorPreamble("en", "tr"), /Neden/);
});

test("parseTranslation and cleanForSpeech", () => {
  const resp = (parts: { text: string; thought?: boolean }[]) => ({ candidates: [{ content: { parts } }] });
  assert.equal(parseTranslation(resp([{ text: "thinking", thought: true }, { text: " Why is it? " }])), "Why is it?");
  assert.equal(parseTranslation(resp([{ text: "<skip>" }])), "");
  assert.equal(parseTranslation({}), "");
  assert.equal(cleanForSpeech('At the station of *Qab-i Qavsayn*, the **two bows**'), "At the station of Qab-i Qavsayn, the two bows");
  assert.equal(cleanForSpeech("<skip>"), "");
});

test("errors: backoff 1 s → 30 s, account problems recognised, keys scrubbed", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoffMs), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  assert.ok(isAccountProblem("1011 Your prepayment credits are depleted"));
  assert.ok(isAccountProblem("429 RESOURCE_EXHAUSTED quota exceeded"));
  assert.ok(!isAccountProblem("1008 Connection aborted after GoAway"));
  assert.equal(scrubKey("wss://x/ws?key=AIzaSyABCDEFGHIJKLMNOPQRSTUVWX&y=1"), "wss://x/ws?key=***&y=1");
});

test("downsample48to16 averages each 3 samples", () => {
  assert.deepEqual([...downsample48to16(Int16Array.from([3, 6, 9, 30, 30, 30, 1]))], [6, 30]);
});

// ─── End to end against a local stand-in for Gemini (speech-to-text, text, voice) ───

test("pipeline: speech → sentences → translation with glossary → reader voice → audio + captions", async () => {
  const requests: string[] = [];
  const rest = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const j = JSON.parse(body);
      const prompt: string = j.contents[0].parts[0].text;
      requests.push(prompt);
      const sentence = prompt.split("NEW text:\n")[1];
      const english: Record<string, string> = {
        "Neden dolayı velayet münacata muvaffak olur?": "*Why* does sainthood attain the supplication?",
        "Bir adam aynayı tutar.": "A man holds up the mirror.",
      };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: english[sentence] ?? `untranslated: ${sentence}` }] } }], usageMetadata: { totalTokenCount: 10 } }));
    });
  });
  await new Promise<void>((r) => rest.listen(0, "127.0.0.1", r));
  const restPort = (rest.address() as AddressInfo).port;

  const sockets = { stt: 0, voice: 0, voiceTexts: [] as string[] };
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.on("listening", r));
  wss.on("connection", (ws) => {
    let kind = "";
    let spoke = false;
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.setup) {
        kind = m.setup.inputAudioTranscription ? "stt" : "voice";
        if (kind === "stt") {
          sockets.stt++;
          assert.deepEqual(m.setup.inputAudioTranscription, { languageCodes: ["tr"] });
        } else {
          sockets.voice++;
          assert.equal(m.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Charon");
          assert.match(m.setup.systemInstruction.parts[0].text, /word for word/);
          assert.equal(m.setup.contextWindowCompression.triggerTokens, 4000);
        }
        ws.send(JSON.stringify({ setupComplete: {} }));
        return;
      }
      if (kind === "stt" && m.realtimeInput && !spoke) {
        spoke = true;
        assert.equal(m.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
        ws.send(JSON.stringify({ voiceActivity: { type: "ACTIVITY_START" } }));
        ws.send(JSON.stringify({ serverContent: { interimInputTranscription: { text: "Neden dolayı velayet münacata muvaffak olur? Bir" } } }));
        ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: "Neden dolayı velayet münacata muvaffak olur? Bir adam aynayı tutar." } } }));
      }
      if (kind === "voice" && m.clientContent) {
        sockets.voiceTexts.push(m.clientContent.turns[0].parts[0].text);
        const chunk = Buffer.alloc(1920).toString("base64");
        ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: chunk } }] } } }));
        ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: chunk } }] } } }));
        ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });
  const wsPort = (wss.address() as AddressInfo).port;

  const audio: string[] = [];
  const captions: string[] = [];
  const errors: string[] = [];
  const p = new SentencePipeline({
    apiKey: "test-key",
    targetLanguage: "en",
    systemInstruction: "RISALE",
    wsUrl: `ws://127.0.0.1:${wsPort}`,
    restUrl: `http://127.0.0.1:${restPort}`,
    onAudio: (b) => audio.push(b),
    onCaption: (t) => captions.push(t),
    onError: (e) => errors.push(e),
    log: () => {},
  });
  try {
    await p.start();
    p.pushAudio(new Int16Array(4800));
    const deadline = Date.now() + 5_000;
    while (!captions.join(" ").includes("mirror") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));

    assert.deepEqual(errors, []);
    assert.equal(sockets.stt, 1);
    assert.equal(sockets.voice, 1);
    assert.equal(requests.length, 2);
    assert.match(requests[0], /velayet → sainthood/);
    assert.match(requests[0], /münacat → supplication/);
    assert.match(requests[1], /Previous sentences \(context only\):\nSOURCE: Neden dolayı/);
    const spoken = captions.join(" ");
    assert.ok(spoken.includes("Why does sainthood attain the supplication?"), spoken);
    assert.ok(spoken.includes("A man holds up the mirror."), spoken);
    assert.ok(!spoken.includes("*"), "markdown is stripped before speaking");
    assert.ok(sockets.voiceTexts.every((t) => t.startsWith("<read>") && t.endsWith("</read>")));
    assert.ok(audio.length >= 2);
    assert.equal(p.stats.sentences, 2);
  } finally {
    await p.stop();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => rest.close(r));
  }
});

test("pipeline: a translation error is reported, never spoken", async () => {
  const rest = http.createServer((_req, res) => {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: { code: 403, message: "API key not valid", status: "PERMISSION_DENIED" } }));
  });
  await new Promise<void>((r) => rest.listen(0, "127.0.0.1", r));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.on("listening", r));
  let voiceTurns = 0;
  wss.on("connection", (ws) => {
    let kind = "";
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.setup) {
        kind = m.setup.inputAudioTranscription ? "stt" : "voice";
        ws.send(JSON.stringify({ setupComplete: {} }));
      } else if (kind === "stt" && m.realtimeInput) {
        ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: "Bir adam aynayı tutar." } } }));
      } else if (m.clientContent) voiceTurns++;
    });
  });
  const errors: [string, boolean][] = [];
  const p = new SentencePipeline({
    apiKey: "test-key",
    targetLanguage: "en",
    wsUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    restUrl: `http://127.0.0.1:${(rest.address() as AddressInfo).port}`,
    onAudio: () => {},
    onCaption: () => assert.fail("nothing should be spoken"),
    onError: (e, account) => errors.push([e, account]),
    log: () => {},
  });
  try {
    await p.start();
    p.pushAudio(new Int16Array(4800));
    const deadline = Date.now() + 3_000;
    while (!errors.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    assert.equal(errors.length, 1);
    assert.match(errors[0][0], /403/);
    assert.equal(errors[0][1], true, "a key problem is an account problem");
    assert.ok(!errors[0][0].includes("test-key"));
    assert.equal(voiceTurns, 0);
  } finally {
    await p.stop();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => rest.close(r));
  }
});

test("same language: Turkish speech is recognised, and an echoed 'translation' is caught", () => {
  // From the round-5 service run: the Turkish channel during the Turkish Ders.
  assert.ok(turkishShare("Burada yalnız şu kadar deriz ki Cenab-ı Hak bize gayet yakındır.") >= 0.5);
  assert.ok(turkishShare("Beşinci.") >= 0.5);
  // English with a few Turkish names stays English.
  assert.ok(turkishShare("Bediüzzaman Said Nursi explains the truths of belief in the Words and the Flashes.") < 0.5);
  assert.ok(turkishShare("Welcome, everyone, to the afternoon session in the Main Hall.") < 0.5);
  assert.ok(isEcho("Elcevap. Otuz birinci", "Elcevap. Otuz birinci."));
  assert.ok(isEcho("biz ondan gayet derecede uzağız", "Biz Ondan gayet derecede uzağız."));
  assert.ok(isEcho("emiyeti", "emiyeti"));
  assert.ok(!isEcho("Bediüzzaman Said Nursi explains the truths of belief.", "Bediüzzaman Said Nursi iman hakikatlerini açıklar."));
  assert.ok(!isEcho("Üstad says", "Üstad diyor"));
});

test("round 5b (Antigravity R5-3): an English talk full of Risale names and terms is not taken for Turkish", () => {
  assert.ok(!looksTurkish("In Sözler, Bediüzzaman Said Nursî explains şefkat and ihlâs."));
  assert.ok(!looksTurkish("O man! Look at her."), "'o' and 'her' are English too");
  assert.ok(!looksTurkish("The Risale-i Nur is a commentary on the Qur'ân."));
  assert.ok(looksTurkish("Burada yalnız şu kadar deriz ki Cenab-ı Hak bize gayet yakındır."));
  assert.ok(looksTurkish("Beşinci."));
  assert.ok(looksTurkish("Bu Söz'de Bediüzzaman şunu söyler."));
});

test("round 5c (Antigravity P5): an English talk is recognised on the English channel; Turkish output is caught", () => {
  // P5 spoke these on the English channel during an English talk.
  assert.ok(looksEnglish("In Sözler, Bediüzzaman Said Nursî explains şefkat and ihlâs."));
  assert.ok(looksEnglish("The word Bismillah is the start of all good things."));
  assert.ok(looksTurkish("Ey insan, ona bak."), "a Turkish line as the English output is not spoken");
  assert.ok(looksTurkish("Evet, bu kelime öyle mübarek bir definedir ki, senin nihayetsiz aczin ve fakrın, seni nihayetsiz bir kudrete ve rahmete bağlar."));
  assert.ok(!looksTurkish("O man, look at it."));
  // A Turkish Ders must never look English: that would silence the English channel.
  for (const s of [
    "Can sıkıntısı insanın kalbine ağır gelir.",
    "Burada yalnız şu kadar deriz ki Cenab-ı Hak bize gayet yakındır.",
    "Yirmi Birinci Söz'de birinci makamda ikinci pencere.",
    "Evet.",
    "5. El cevap 31.",
    // Antigravity's round-5c cases: Turkish words that are also English function words.
    "His ve heves.",
    "His galip gelir.",
    "His alemine bakar.",
    "İnsanda his, heves, akıl...",
    "A maddesi.",
    "Not ver.",
    "He tamam.",
    "Yapma be.",
    "Yere in.",
  ]) assert.ok(!looksEnglish(s), s);
});

test("splitSentences: a Turkish ordinal is not a sentence end", () => {
  assert.deepEqual(splitSentences("4. nükte burası ve 24. mektubun 2. zeylin 4. nüktesi. 70.000 perde arkasında."), [
    "4. nükte burası ve 24. mektubun 2. zeylin 4. nüktesi.",
    "70.000 perde arkasında.",
  ]);
  assert.deepEqual(splitSentences("Read verse 5. Then stop."), ["Read verse 5.", "Then stop."]);
  // Turkish speech: an ordinal before a capital too (sample 2 turned "21. Söz" into "the First Word").
  const tr = "21. Söz'de 1. Makam'da 2. Pencere diyor ya, ancak namazın penceresi nefes alır. Burada da öyle.";
  assert.deepEqual(splitSentences(tr, true), [
    "21. Söz'de 1. Makam'da 2. Pencere diyor ya, ancak namazın penceresi nefes alır.",
    "Burada da öyle.",
  ]);
  assert.equal(splitSentences(tr).length, 5, "English rules still cut there");
});

test("cutter: Turkish ordinals are not cut while the speaker goes on", () => {
  let t = 1_000;
  const out: CutSentence[] = [];
  const c = new SentenceCutter((s) => out.push(s), { now: () => t, turkishOrdinals: true });
  c.blockStart();
  c.interim("21. Söz'de 1.");
  c.interim("21. Söz'de 1. Makam'da 2. Pencere diyor ya.");
  t += 500;
  c.final("21. Söz'de 1. Makam'da 2. Pencere diyor ya. Namaz nefes alır.");
  assert.deepEqual(
    out.map((s) => s.text),
    ["21. Söz'de 1. Makam'da 2. Pencere diyor ya.", "Namaz nefes alır."],
  );
});

test("pipeline: Turkish channel stays silent for Turkish speech; an idle voice close is not an error", async () => {
  const requests: string[] = [];
  const rest = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      requests.push(body);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Ana Salon'a hoş geldiniz." }] } }] }));
    });
  });
  await new Promise<void>((r) => rest.listen(0, "127.0.0.1", r));
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.on("listening", r));
  let voiceSockets = 0;
  let stt: WebSocket | null = null;
  wss.on("connection", (ws) => {
    let kind = "";
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.setup) {
        kind = m.setup.inputAudioTranscription ? "stt" : "voice";
        if (kind === "stt") stt = ws;
        ws.send(JSON.stringify({ setupComplete: {} }));
        // Google closes a reader that has had nothing to read for a while.
        if (kind === "voice" && ++voiceSockets === 1) setTimeout(() => ws.close(1008, "Session closed due to client inactivity."), 50);
        return;
      }
      if (kind === "voice" && m.clientContent) {
        ws.send(JSON.stringify({ serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.alloc(960).toString("base64") } }] } } }));
        ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
      }
    });
  });
  const captions: string[] = [];
  const errors: string[] = [];
  let healthy = 0;
  const p = new SentencePipeline({
    apiKey: "test-key",
    targetLanguage: "tr",
    wsUrl: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    restUrl: `http://127.0.0.1:${(rest.address() as AddressInfo).port}`,
    onAudio: () => {},
    onCaption: (t) => captions.push(t),
    onError: (e) => errors.push(e),
    onHealthy: () => healthy++,
    log: () => {},
  });
  const say = (text: string) => {
    const s = stt as WebSocket | null;
    s?.send(JSON.stringify({ voiceActivity: { type: "ACTIVITY_START" } }));
    s?.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }));
  };
  try {
    await p.start();
    await new Promise((r) => setTimeout(r, 150)); // the idle close happens
    say("Burada yalnız şu kadar deriz ki Cenab-ı Hak bize gayet yakındır. Beşinci olarak devam ediyoruz.");
    // Pieces with nothing to tell by go with the speaker's last language (run 2 spoke "Beşinci." for "5.").
    say("5. El cevap 31.");
    say("Welcome, everyone, to the afternoon session in the Main Hall.");
    const deadline = Date.now() + 3_000;
    while (!captions.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(errors, [], "an idle close is not shown as an error");
    assert.equal(requests.length, 1, "Turkish speech never reaches the text model");
    assert.match(requests[0], /Welcome, everyone/);
    assert.deepEqual(captions, ["Ana Salon'a hoş geldiniz."]);
    assert.equal(voiceSockets, 2, "a fresh reader session was opened for the passage");
    assert.ok(p.stats.sameLanguage >= 1);
    // Round 5b (R5-4): every session that comes up is reported (speech-to-text, reader, fresh reader),
    // so the bridge can clear a connection line on this silent channel.
    assert.equal(healthy, 3);
  } finally {
    await p.stop();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => rest.close(r));
  }
});
