// Unit tests for the retreat customisation. Run: npm test (Node 22+, no extra packages).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkBroadcastPassword,
  passwordRequired,
  getChannel,
  CHANNELS,
  isRetreatLang,
  systemInstructionFor,
  ORGANIZER_IDENTITY,
} from "./retreat.ts";
import { pickUiLang, t, STRING_KEYS_MATCH } from "./retreat-i18n.ts";

test("broadcast password: default-deny in production, open only in development", () => {
  assert.equal(checkBroadcastPassword("x", undefined, true), "not-configured");
  assert.equal(checkBroadcastPassword(undefined, undefined, false), "ok");
  assert.equal(checkBroadcastPassword("secret", "secret", true), "ok");
  assert.equal(checkBroadcastPassword("secreT", "secret", true), "wrong");
  assert.equal(checkBroadcastPassword("secret!", "secret", true), "wrong");
  assert.equal(checkBroadcastPassword("", "secret", true), "wrong");
  assert.equal(checkBroadcastPassword(null, "secret", false), "wrong");
  assert.equal(checkBroadcastPassword("şifre", "şifre", true), "ok");
});

test("password is required in production even when unset (then nobody can broadcast)", () => {
  assert.equal(passwordRequired(undefined, true), true);
  assert.equal(passwordRequired(undefined, false), false);
  assert.equal(passwordRequired("x", false), true);
});

test("channels: fixed ids, both languages named, unknown ids rejected", () => {
  assert.deepEqual(
    CHANNELS.map((c) => c.id),
    ["main-hall", "grand-ii"]
  );
  assert.equal(getChannel("main-hall")?.name.tr, "Ana Salon");
  assert.equal(getChannel("main-hall")?.name.en, "Main Hall");
  assert.equal(getChannel("lecture"), undefined);
  assert.equal(getChannel("MAIN-HALL"), undefined);
  for (const c of CHANNELS) assert.match(c.id, /^[a-z0-9-]+$/);
  assert.equal(ORGANIZER_IDENTITY, "organizer-host");
});

test("D28 wording: never 'ballroom' / 'balo salonu' in channel names or instructions", () => {
  const all = [
    ...CHANNELS.flatMap((c) => [c.name.en, c.name.tr]),
    systemInstructionFor("en") ?? "",
    systemInstructionFor("tr") ?? "",
  ].join("\n");
  assert.doesNotMatch(all, /ballroom|balo salonu/i);
});

test("languages: only en and tr, each with its own Risale instruction", () => {
  assert.ok(isRetreatLang("en") && isRetreatLang("tr"));
  assert.ok(!isRetreatLang("es") && !isRetreatLang("original") && !isRetreatLang(undefined));
  const en = systemInstructionFor("en") ?? "";
  const tr = systemInstructionFor("tr") ?? "";
  assert.match(en, /mana-i harfî → the indicative meaning/);
  assert.match(en, /never "religion"/);
  assert.match(tr, /the Divine Names, the Most Beautiful Names → Esmâ-i Hüsnâ/);
  assert.match(tr, /speaker says "peace and blessings be upon him"/);
  assert.equal(systemInstructionFor("es"), undefined);
});

test("listener UI language: ?lang= wins, then the browser, default English", () => {
  assert.equal(pickUiLang("tr", "en-US"), "tr");
  assert.equal(pickUiLang("en", "tr-TR"), "en");
  assert.equal(pickUiLang(null, "tr-TR"), "tr");
  assert.equal(pickUiLang("de", "de-DE"), "en");
  assert.equal(pickUiLang(undefined, undefined), "en");
});

test("listener UI text exists in both languages", () => {
  assert.ok(STRING_KEYS_MATCH);
  assert.equal(t("tr", "captionsOnly"), "Sadece altyazı (ses yok)");
  assert.equal(t("en", "english"), "English");
  assert.equal(t("tr", "turkish"), "Türkçe");
});
