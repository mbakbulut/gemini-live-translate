// Regression tests for the bridge book-keeping (round 2: Gemini's findings A.1a, A.1c, A.3a/b).
// The real TranslationBridge needs LiveKit and Gemini, so it is replaced by a fake whose start()
// the test resolves or rejects by hand. Run: npm test.
import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

type FakeStatus = "starting" | "active" | "error" | "closed";

class FakeBridge {
  static all: FakeBridge[] = [];
  status: FakeStatus = "starting";
  subscriberCount = 0;
  onStop?: () => void;
  stopCalls = 0;
  identity: string;
  sessionId: string;
  targetLanguage: string;
  config: { systemInstruction?: string; echoTargetLanguage?: boolean };
  engine: { model: string; mode: string } | undefined;
  private settle!: { resolve: () => void; reject: (e: Error) => void };
  constructor(
    sessionId: string,
    targetLanguage: string,
    _organizer: string,
    config: { systemInstruction?: string; echoTargetLanguage?: boolean; engine?: { model: string; mode: string } }
  ) {
    this.engine = config.engine;
    this.sessionId = sessionId;
    this.targetLanguage = targetLanguage;
    this.config = config;
    this.identity = `translator-${targetLanguage}`;
    FakeBridge.all.push(this);
  }
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.settle = {
        resolve: () => {
          if (this.status === "closed") return reject(new Error("Bridge was stopped while starting"));
          this.status = "active";
          resolve();
        },
        reject: (e) => {
          this.status = "error";
          reject(e);
        },
      };
    });
  }
  /** When set, stop() waits for it (like the real bridge awaiting room.disconnect()). */
  static stopGate: Promise<void> | null = null;
  async stop() {
    this.stopCalls++;
    if (this.status === "closed") return;
    this.status = "closed";
    if (FakeBridge.stopGate) await FakeBridge.stopGate;
    this.onStop?.();
  }
  finishStart() {
    this.settle.resolve();
  }
  failStart(msg = "gemini down") {
    this.settle.reject(new Error(msg));
  }
}

mock.module(new URL("./translation-bridge.ts", import.meta.url).href, {
  namedExports: { TranslationBridge: FakeBridge },
});

const { default: TranslationSessionManager } = await import("./translation-session-manager.ts");
type Manager = ReturnType<typeof TranslationSessionManager.getInstance>;

const tick = () => new Promise((r) => setImmediate(r));
let manager: Manager;

beforeEach(async () => {
  manager = TranslationSessionManager.getInstance();
  await manager.removeAllTranslations("main-hall");
  FakeBridge.all = [];
  FakeBridge.stopGate = null;
});

test("many listeners asking at once share ONE bridge with the right count", async () => {
  const calls = Array.from({ length: 8 }, () => manager.getOrCreate("main-hall", "en", "organizer-host"));
  await tick();
  assert.equal(FakeBridge.all.length, 1);
  FakeBridge.all[0].finishStart();
  const bridges = await Promise.all(calls);
  assert.ok(bridges.every((b) => b === bridges[0]));
  assert.equal(bridges[0].subscriberCount, 8);
  assert.equal(manager.getActiveTranslations("main-hall")[0].subscriberCount, 8);
});

test("the bridge gets the Risale instruction for its language and echo off", async () => {
  const p = manager.getOrCreate("main-hall", "tr", "organizer-host");
  await tick();
  const b = FakeBridge.all[0];
  assert.match(b.config.systemInstruction ?? "", /Risale-i Nur readers use in Turkish/);
  assert.equal(b.config.echoTargetLanguage, false);
  b.finishStart();
  await p;
});

test("A.1a: everyone leaves while it starts → the bridge is stopped, not leaked", async () => {
  const p = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  await manager.unsubscribe("main-hall", "en"); // counted, nothing torn down yet
  assert.equal(FakeBridge.all[0].stopCalls, 0);
  FakeBridge.all[0].finishStart();
  await assert.rejects(p, /no listeners left/);
  assert.equal(FakeBridge.all[0].status, "closed");
  assert.deepEqual(manager.getActiveTranslations("main-hall"), []);
});

test("A.1a: one of two leaves while it starts → it runs with 1 listener", async () => {
  const a = manager.getOrCreate("main-hall", "en", "organizer-host");
  const b = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  await manager.unsubscribe("main-hall", "en");
  FakeBridge.all[0].finishStart();
  const [ba, bb] = await Promise.all([a, b]);
  assert.equal(ba, bb);
  assert.equal(ba.subscriberCount, 1);
  await manager.unsubscribe("main-hall", "en");
  assert.equal(FakeBridge.all[0].status, "closed");
});

test("A.1c: bridge stopped during start (organizer left) → every waiting caller gets an error", async () => {
  const a = manager.getOrCreate("main-hall", "en", "organizer-host");
  const b = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  await FakeBridge.all[0].stop(); // organizer disconnected
  FakeBridge.all[0].finishStart();
  await assert.rejects(a);
  await assert.rejects(b);
  assert.deepEqual(manager.getActiveTranslations("main-hall"), []);
});

test("a failed start leaves nothing behind and the next request starts fresh", async () => {
  const a = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  FakeBridge.all[0].failStart();
  await assert.rejects(a, /gemini down/);
  const b = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  assert.equal(FakeBridge.all.length, 2);
  FakeBridge.all[1].finishStart();
  assert.equal((await b).subscriberCount, 1);
});

test("round 5b (Antigravity R5-4): a failed start shows on the status list until the language starts", async () => {
  const a = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  FakeBridge.all[0].failStart("402 Your prepayment credits are depleted");
  await assert.rejects(a);
  const [row] = manager.getActiveTranslations("main-hall");
  assert.equal(row.language, "en");
  assert.equal(row.status, "error");
  assert.match(row.error ?? "", /account problem/);
  assert.doesNotMatch(row.error ?? "", /402|prepayment/, "details stay in the server log");
  const b = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  FakeBridge.all[1].finishStart();
  await b;
  assert.equal(manager.getActiveTranslations("main-hall").length, 1);
  assert.equal(manager.getActiveTranslations("main-hall")[0].error, undefined);
});

test("last listener leaving a running bridge stops it", async () => {
  const p = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  FakeBridge.all[0].finishStart();
  await p;
  const again = await manager.getOrCreate("main-hall", "en", "organizer-host");
  assert.equal(again.subscriberCount, 2);
  await manager.unsubscribe("main-hall", "en");
  assert.equal(FakeBridge.all[0].status, "active");
  await manager.unsubscribe("main-hall", "en");
  assert.equal(FakeBridge.all[0].status, "closed");
});

test("fixed hall channels always exist; unknown ids do not", () => {
  assert.ok(manager.getSession("main-hall"));
  assert.ok(manager.getSession("grand-ii"));
  assert.equal(manager.getSession("lecture"), undefined);
});

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

async function startedBridge(lang = "en") {
  const p = manager.getOrCreate("main-hall", lang, "organizer-host");
  await tick();
  FakeBridge.all.at(-1)!.finishStart();
  return p;
}

test("R2.1: removeTranslation finishing late does not delete a newer bridge", async () => {
  const a = await startedBridge();
  const g = gate();
  FakeBridge.stopGate = g.promise;
  const removing = manager.removeTranslation("main-hall", "en"); // A is slow to stop
  const b = await startedBridge(); // a new listener meanwhile → bridge B
  assert.notEqual(a, b);
  g.open();
  await removing;
  const active = manager.getActiveTranslations("main-hall");
  assert.equal(active.length, 1);
  assert.equal(b.status, "active");
  assert.equal(active[0].subscriberCount, 1);
});

test("R2.1: an old bridge's onStop does not remove the bridge that replaced it", async () => {
  const a = await startedBridge();
  const g = gate();
  FakeBridge.stopGate = g.promise;
  const stopping = a.stop(); // e.g. the empty-room check; onStop runs after the gate
  FakeBridge.stopGate = null;
  const b = await startedBridge(); // A is closed, so a new bridge is made
  g.open();
  await stopping;
  assert.equal(manager.getActiveTranslations("main-hall").length, 1);
  assert.equal(b.status, "active");
});

test("round 4: the bridge gets the engine, and the status list names it", async () => {
  const p = manager.getOrCreate("main-hall", "en", "organizer-host");
  await tick();
  assert.equal(FakeBridge.all[0].engine?.model, "gemini-3.5-live-translate-preview");
  assert.equal(FakeBridge.all[0].engine?.mode, "translate");
  FakeBridge.all[0].finishStart();
  await p;
  assert.equal(manager.getActiveTranslations("main-hall")[0].engine, "gemini-3.5-live-translate-preview (translate)");
});
