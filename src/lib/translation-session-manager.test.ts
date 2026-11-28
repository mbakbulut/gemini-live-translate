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
  private settle!: { resolve: () => void; reject: (e: Error) => void };
  constructor(
    sessionId: string,
    targetLanguage: string,
    _organizer: string,
    config: { systemInstruction?: string; echoTargetLanguage?: boolean }
  ) {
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
  async stop() {
    this.stopCalls++;
    if (this.status === "closed") return;
    this.status = "closed";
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
