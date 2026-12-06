/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * TranslationSessionManager: Singleton that enforces "max 1 Gemini Live API
 * session per language per room" constraint.
 *
 * Usage:
 *   const manager = TranslationSessionManager.getInstance();
 *   const bridge = await manager.getOrCreate(sessionId, targetLanguage, organizerIdentity);
 */

import { TranslationBridge, type BridgeStatus } from "./translation-bridge.ts";
import {
  getChannel,
  ORGANIZER_IDENTITY,
  RETREAT_LANGS,
  systemInstructionFor,
  echoTargetLanguage,
  envValue,
} from "./retreat.ts";
import { describeEngine, engineConfig, type EngineConfig } from "./retreat-engine.ts";
import { ACCOUNT_PROBLEM, isAccountProblem, START_FAILED } from "./retreat-pipeline.ts";

export interface TranslationInfo {
  language: string;
  translatorIdentity: string;
  status: BridgeStatus;
  subscriberCount: number;
  /** Round 4: which Gemini model serves this language, e.g. "gemini-3.8-live (interpret, …)". */
  engine: string;
  /** Round 5: the last Gemini error worth showing the organizer (billing, quota, key, dropped session). */
  error?: string;
}

export interface SessionInfo {
  sessionId: string;
  organizerIdentity: string;
  createdAt: Date;
  allowedLanguages?: string[];
  systemInstruction?: string;
}

const globalForSessionManager = global as unknown as {
  sessionManagerInstance: TranslationSessionManager;
};

class TranslationSessionManager {
  // Map<sessionId, Map<languageCode, TranslationBridge>>
  private translations: Map<string, Map<string, TranslationBridge>> = new Map();

  // Map<sessionId, SessionInfo>
  private sessions: Map<string, SessionInfo> = new Map();

  // Retreat fix: bridges still starting, keyed "sessionId:language". When many listeners ask for the
  // same language at once (everyone waiting when the Ders starts), they all share the first bridge
  // instead of each starting another "translator-<lang>" that would knock the previous one out.
  // Each entry also counts listeners who joined (+1) or left (-1) while the bridge was starting;
  // the bridge gets that count once it is up, and is stopped at once if nobody is left (round 2).
  private starting: Map<string, { promise: Promise<TranslationBridge>; subscribers: number }> =
    new Map();

  // Round 5b (Antigravity R5-4): a language whose bridge failed to start (bad key, no credit) left no
  // row on the broadcast page. The failure is kept here, keyed "sessionId:language", for START_ERROR_MS
  // or until that language starts.
  private startErrors: Map<string, { error: string; at: number }> = new Map();
  static readonly START_ERROR_MS = 10 * 60_000;

  // Retreat round 4: read once at start-up (GEMINI_MODEL etc.); restart the server to change it.
  private readonly engine: EngineConfig;

  private constructor() {
    this.engine = engineConfig();
    for (const w of this.engine.warnings) console.warn(`[SessionManager] ${w}`);
    console.log(`[SessionManager] Translation engine: ${describeEngine(this.engine)}`);
  }

  static getInstance(): TranslationSessionManager {
    if (!globalForSessionManager.sessionManagerInstance) {
      globalForSessionManager.sessionManagerInstance = new TranslationSessionManager();
    }
    return globalForSessionManager.sessionManagerInstance;
  }

  // Session management
  createSession(
    sessionId: string,
    organizerIdentity: string,
    allowedLanguages?: string[],
    systemInstruction?: string
  ): SessionInfo {
    const info: SessionInfo = {
      sessionId,
      organizerIdentity,
      createdAt: new Date(),
      allowedLanguages,
      systemInstruction,
    };
    this.sessions.set(sessionId, info);
    console.log(
      `[SessionManager] Created session ${sessionId} for organizer ${organizerIdentity} with allowed languages: ${allowedLanguages?.join(", ") || "all"}${systemInstruction ? `, systemInstruction: "${systemInstruction.slice(0, 50)}..."` : ""}`
    );
    return info;
  }

  /**
   * Retreat: every configured hall channel always "exists", so its listener link works all week
   * (listeners see "waiting" until the organizer starts broadcasting). Unknown ids still return
   * undefined.
   */
  getSession(sessionId: string): SessionInfo | undefined {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    if (getChannel(sessionId)) {
      return this.createSession(sessionId, ORGANIZER_IDENTITY, [...RETREAT_LANGS]);
    }
    return undefined;
  }

  // Translation management
  async getOrCreate(
    sessionId: string,
    targetLanguage: string,
    organizerIdentity: string
  ): Promise<TranslationBridge> {
    const key = `${sessionId}:${targetLanguage}`;
    const pending = this.starting.get(key);
    if (pending) {
      pending.subscribers++;
      const bridge = await pending.promise;
      // The bridge may have stopped in the meantime (organizer left, start failed, everyone left).
      if (bridge.status !== "active") {
        throw new Error("Translation stopped while starting; please try again");
      }
      return bridge;
    }

    // An already running bridge: just count one more listener.
    const running = this.translations.get(sessionId)?.get(targetLanguage);
    if (running && running.status === "active") {
      running.subscriberCount++;
      return running;
    }

    const entry = {
      subscribers: 1,
      promise: this.createOrReuse(sessionId, targetLanguage, organizerIdentity),
    };
    this.starting.set(key, entry);
    let bridge: TranslationBridge;
    try {
      bridge = await entry.promise;
    } finally {
      this.starting.delete(key);
    }

    // Reconcile listeners who arrived or left during start-up.
    bridge.subscriberCount = entry.subscribers;
    if (entry.subscribers <= 0) {
      console.log(
        `[SessionManager] Everyone left ${targetLanguage} in ${sessionId} while it was starting; stopping it`
      );
      await this.removeTranslation(sessionId, targetLanguage);
      throw new Error("Translation cancelled: no listeners left");
    }
    if (bridge.status !== "active") {
      throw new Error("Translation stopped while starting; please try again");
    }
    return bridge;
  }

  private async createOrReuse(
    sessionId: string,
    targetLanguage: string,
    organizerIdentity: string
  ): Promise<TranslationBridge> {
    // Check if we already have a bridge for this language
    let languageMap = this.translations.get(sessionId);
    if (languageMap) {
      const existingBridge = languageMap.get(targetLanguage);
      // (Reusing an active bridge is handled in getOrCreate before we get here.)
      // If bridge exists but is in error/closed state, clean it up
      if (existingBridge && (existingBridge.status === "error" || existingBridge.status === "closed")) {
        console.log(
          `[SessionManager] Cleaning up stale bridge for ${targetLanguage}`
        );
        await existingBridge.stop();
        languageMap.delete(targetLanguage);
      }
    }

    // Create a new bridge
    console.log(
      `[SessionManager] Creating new bridge for ${targetLanguage} in session ${sessionId}`
    );

    const session = this.getSession(sessionId);

    const config = {
      // Trimmed (round 4c): pasted secrets often end with a newline.
      geminiApiKey: envValue("GEMINI_API_KEY")!,
      livekitUrl: envValue("LIVEKIT_URL") || "ws://localhost:7880",
      livekitApiKey: envValue("LIVEKIT_API_KEY")!,
      livekitApiSecret: envValue("LIVEKIT_API_SECRET")!,
      // Retreat: the Risale instructions for the target language, unless the session set its own.
      systemInstruction: session?.systemInstruction ?? systemInstructionFor(targetLanguage),
      echoTargetLanguage: echoTargetLanguage(),
      // Round 4: GEMINI_MODEL picks the model (default: 3.5 Live Translate).
      engine: this.engine,
    };

    const bridge = new TranslationBridge(
      sessionId,
      targetLanguage,
      organizerIdentity,
      config
    );

    bridge.onStop = () => {
      const languageMap = this.translations.get(sessionId);
      // Round 3 (R2.1): only remove the entry if it is still this bridge, not a newer one.
      if (languageMap && languageMap.get(targetLanguage) === bridge) {
        languageMap.delete(targetLanguage);
        if (languageMap.size === 0) {
          this.translations.delete(sessionId);
          console.log(
            `[SessionManager] Cleaned up active translations for session ${sessionId} as all translation bridges stopped.`
          );
        }
      }
    };

    // Store the bridge before starting (to prevent race conditions)
    if (!languageMap) {
      languageMap = new Map();
      this.translations.set(sessionId, languageMap);
    }
    languageMap.set(targetLanguage, bridge);

    try {
      await bridge.start();
      bridge.subscriberCount = 1;
      this.startErrors.delete(`${sessionId}:${targetLanguage}`);
      return bridge;
    } catch (error) {
      // Clean up on failure
      languageMap.delete(targetLanguage);
      // Not when the organizer left during the start (the bridge was stopped on purpose).
      const message = error instanceof Error ? error.message : String(error);
      if (!/stopped/i.test(message)) {
        this.startErrors.set(`${sessionId}:${targetLanguage}`, {
          error: isAccountProblem(message) ? ACCOUNT_PROBLEM : START_FAILED,
          at: Date.now(),
        });
      }
      throw error;
    }
  }

  getActiveTranslations(sessionId: string): TranslationInfo[] {
    const languageMap = this.translations.get(sessionId) ?? new Map<string, TranslationBridge>();

    const result: TranslationInfo[] = [];
    for (const [key, failed] of this.startErrors) {
      const [sid, language] = [key.slice(0, key.lastIndexOf(":")), key.slice(key.lastIndexOf(":") + 1)];
      if (sid !== sessionId || languageMap.has(language)) continue;
      if (Date.now() - failed.at > TranslationSessionManager.START_ERROR_MS) {
        this.startErrors.delete(key);
        continue;
      }
      result.push({ language, translatorIdentity: "", status: "error", subscriberCount: 0, engine: describeEngine(this.engine), error: failed.error });
    }
    for (const [language, bridge] of languageMap) {
      result.push({
        language,
        translatorIdentity: bridge.identity,
        status: bridge.status,
        subscriberCount: bridge.subscriberCount,
        engine: describeEngine(bridge.engine),
        ...(bridge.lastError ? { error: bridge.lastError } : {}),
      });
    }
    return result;
  }

  /**
   * Decrement subscriber count for a language. If the last subscriber
   * leaves, stop the bridge and tear down the Gemini session.
   */
  async unsubscribe(
    sessionId: string,
    targetLanguage: string
  ): Promise<void> {
    // A listener leaving while the bridge is still starting: count it, don't tear the bridge down
    // under the callers still waiting for it (getOrCreate reconciles when start-up finishes).
    const pending = this.starting.get(`${sessionId}:${targetLanguage}`);
    if (pending) {
      pending.subscribers = Math.max(0, pending.subscribers - 1);
      return;
    }
    const languageMap = this.translations.get(sessionId);
    if (!languageMap) return;

    const bridge = languageMap.get(targetLanguage);
    if (!bridge || bridge.status === "closed") return;

    bridge.subscriberCount = Math.max(0, bridge.subscriberCount - 1);
    console.log(
      `[SessionManager] Unsubscribed from ${targetLanguage} in session ${sessionId} (${bridge.subscriberCount} remaining)`
    );

    if (bridge.subscriberCount === 0) {
      languageMap.delete(targetLanguage);
      if (languageMap.size === 0) {
        this.translations.delete(sessionId);
      }

      console.log(
        `[SessionManager] No more subscribers for ${targetLanguage}, tearing down bridge`
      );
      bridge.onStop = undefined;
      await bridge.stop();
    }
  }

  async removeTranslation(
    sessionId: string,
    targetLanguage: string
  ): Promise<void> {
    const languageMap = this.translations.get(sessionId);
    if (!languageMap) return;

    const bridge = languageMap.get(targetLanguage);
    if (bridge) {
      // Round 3 (R2.1): take it out of the map *before* awaiting stop(), so a new bridge created
      // for this language meanwhile is never deleted when the old one finishes stopping.
      languageMap.delete(targetLanguage);
      if (languageMap.size === 0) this.translations.delete(sessionId);
      bridge.onStop = undefined;
      await bridge.stop();
      console.log(
        `[SessionManager] Removed bridge for ${targetLanguage} in session ${sessionId}`
      );
    }
  }

  async removeAllTranslations(sessionId: string): Promise<void> {
    const languageMap = this.translations.get(sessionId);
    if (languageMap) {
      for (const [, bridge] of languageMap) {
        bridge.onStop = undefined;
        await bridge.stop();
      }
      languageMap.clear();
      this.translations.delete(sessionId);
    }
    for (const key of this.startErrors.keys()) if (key.startsWith(`${sessionId}:`)) this.startErrors.delete(key);
    this.sessions.delete(sessionId);
    console.log(
      `[SessionManager] Removed all bridges and session for ${sessionId}`
    );
  }

  getAllSessions(): SessionInfo[] {
    return Array.from(this.sessions.values());
  }
}

export default TranslationSessionManager;
