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
 * TranslationBridge: Connects a LiveKit room to a Gemini Live API WebSocket
 * for real-time audio translation.
 *
 * Each bridge instance:
 * 1. Joins the LiveKit room as a bot participant (e.g., "translator-es")
 * 2. Subscribes to the organizer's audio track
 * 3. Pipes PCM audio frames to Gemini Live API via WebSocket
 * 4. Receives translated audio back and publishes it as a new track
 */

import {
  Room,
  RoomEvent,
  LocalAudioTrack,
  AudioSource,
  AudioFrame,
  TrackPublishOptions,
  TrackSource,
  RemoteTrackPublication,
  RemoteParticipant,
  RemoteAudioTrack,
  TrackKind,
  AudioStream,
} from "@livekit/rtc-node";
import WebSocket from "ws";
import { buildGeminiSetup, describeEngine, engineConfig, type EngineConfig } from "./retreat-engine.ts";
import { decodePcm16 } from "./retreat.ts";
import { ACCOUNT_PROBLEM, backoffMs, CONNECTION_PROBLEM, isAccountProblem, scrubKey, SentencePipeline } from "./retreat-pipeline.ts";

export type BridgeStatus = "starting" | "active" | "error" | "closed";

export class TranslationBridge {
  private room: Room | null = null;
  private geminiWs: WebSocket | null = null;
  private audioSource: AudioSource | null = null;
  private localTrack: LocalAudioTrack | null = null;
  private publishedTrackSid: string = "";
  private transcriptionSegmentId: number = 0;
  private framesSentToGemini: number = 0;
  private framesReceivedFromGemini: number = 0;
  private resumptionHandle: string | null = null;
  private isReconnecting: boolean = false;
  private stopping: boolean = false;
  private pendingInterimText: string = "";
  private interimTimeout: NodeJS.Timeout | null = null;

  public readonly targetLanguage: string;
  public readonly sessionId: string;
  public readonly identity: string;
  public status: BridgeStatus = "starting";
  public subscriberCount: number = 0;
  public onStop?: () => void;
  /** Round 5: the last Gemini error worth showing on the broadcast page (billing, quota, key…). */
  public lastError: string | null = null;
  // Round 5: one reconnect at a time, with backoff (round 4b saw 313 reconnects in 90 s when the key ran out of credit).
  private reconnectAttempt: number = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  // Round 5: GEMINI_MODEL=pipeline runs the sentence pipeline instead of one Live session.
  private pipeline: SentencePipeline | null = null;

  // Gemini Live API config
  private readonly geminiApiKey: string;
  // Retreat round 4: the model and its kind (translate / interpret) come from GEMINI_MODEL.
  public readonly engine: EngineConfig;
  private readonly sampleRate: number = 24000; // Gemini outputs 24kHz
  private readonly inputSampleRate: number = 48000; // LiveKit default
  private readonly channels: number = 1;

    // LiveKit config
  private readonly livekitUrl: string;
  private readonly livekitApiKey: string;
  private readonly livekitApiSecret: string;
  public readonly systemInstruction?: string;
  private readonly echoTargetLanguage: boolean;

  private geminiSetupComplete: boolean = false;
  private organizerIdentity: string;
  private lastAudioFrameTime: number = 0;
  private captureChain: Promise<void> = Promise.resolve();
  private segmentHasText: boolean = false;
  // Round 3 (R2.4): old sockets still draining after goAway, closed at once by stop().
  private drainingSockets: Set<{ ws: WebSocket; timer: NodeJS.Timeout }> = new Set();
  // Round 3 (R2.2): stop when nobody in the room follows this language any more (closed tabs and
  // phones that walked out of Wi-Fi never send their "leaving" beacon).
  private listenerWatch: NodeJS.Timeout | null = null;
  private noListenersSince: number | null = null;
  static readonly EMPTY_ROOM_GRACE_MS = 45_000;
  static readonly LISTENER_CHECK_MS = 15_000;
  private segmentFinalSent: boolean = false;

  constructor(
    sessionId: string,
    targetLanguage: string,
    organizerIdentity: string,
    config: {
      geminiApiKey: string;
      livekitUrl: string;
      livekitApiKey: string;
      livekitApiSecret: string;
      systemInstruction?: string;
      echoTargetLanguage?: boolean;
      engine?: EngineConfig;
    }
  ) {
    this.sessionId = sessionId;
    this.targetLanguage = targetLanguage;
    this.organizerIdentity = organizerIdentity;
    this.identity = `translator-${targetLanguage}`;
    this.geminiApiKey = config.geminiApiKey;
    this.livekitUrl = config.livekitUrl;
    this.livekitApiKey = config.livekitApiKey;
    this.livekitApiSecret = config.livekitApiSecret;
    this.systemInstruction = config.systemInstruction;
    this.echoTargetLanguage = config.echoTargetLanguage ?? true;
    this.engine = config.engine ?? engineConfig({});
  }

  async start(): Promise<void> {
    console.log(
      `[TranslationBridge:${this.targetLanguage}] Starting bridge for session ${this.sessionId} with ${describeEngine(this.engine)}`
    );

    // Retreat fix: stop() may be called while we are still starting (the organizer left, or the
    // manager cancelled). Check after every step so a stopped bridge never turns "active".
    const abortIfStopped = () => {
      if (this.stopping || this.status === "closed") {
        throw new Error("Bridge was stopped while starting");
      }
    };

    try {
      // 1. Generate token and join LiveKit room
      await this.joinLiveKitRoom();
      abortIfStopped();

      // 2. Connect to Gemini Live API (round 5: or start the sentence pipeline)
      if (this.engine.mode === "pipeline") await this.startPipeline();
      else await this.connectGemini();
      abortIfStopped();

      // 3. Subscribe to organizer's audio and wire up the pipeline
      await this.subscribeToOrganizer();
      abortIfStopped();

      this.status = "active";
      this.listenerWatch = setInterval(() => this.checkListeners(), TranslationBridge.LISTENER_CHECK_MS);
      console.log(
        `[TranslationBridge:${this.targetLanguage}] Bridge is active`
      );
    } catch (error) {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Failed to start:`,
        error
      );
      // Round 5c (Antigravity, verify-round2 R3): stopped from outside while starting (organizer left):
      // the socket error that follows is not a Gemini problem, so it must not show on the broadcast page.
      const stoppedOnPurpose = this.stopping || this.status === "closed";
      // Retreat fix: leave no translator bot in the room and no open Gemini socket behind.
      await this.stop().catch(() => {});
      if (stoppedOnPurpose) throw new Error("Bridge was stopped while starting"); // status stays "closed"
      this.status = "error";
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.status === "closed" || this.stopping) return;
    this.stopping = true;
    console.log(
      `[TranslationBridge:${this.targetLanguage}] Stopping bridge`
    );
    this.status = "closed";

    if (this.interimTimeout) {
      clearTimeout(this.interimTimeout);
      this.interimTimeout = null;
    }
    this.pendingInterimText = "";

    if (this.listenerWatch) {
      clearInterval(this.listenerWatch);
      this.listenerWatch = null;
    }
    for (const d of this.drainingSockets) {
      clearTimeout(d.timer);
      d.ws.removeAllListeners();
      d.ws.on("error", () => {});
      d.ws.close();
    }
    this.drainingSockets.clear();

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pipeline) {
      await this.pipeline.stop().catch(() => {});
      this.pipeline = null;
    }

    if (this.geminiWs) {
      this.geminiWs.close();
      this.geminiWs = null;
    }

    if (this.room) {
      await this.room.disconnect();
      this.room = null;
    }

    this.audioSource = null;
    this.localTrack = null;
    this.geminiSetupComplete = false;

    if (this.onStop) {
      this.onStop();
    }
  }

  private async joinLiveKitRoom(): Promise<void> {
    // Generate a token for the bot participant using the server SDK
    const { AccessToken } = await import("livekit-server-sdk");

    const at = new AccessToken(this.livekitApiKey, this.livekitApiSecret, {
      identity: this.identity,
      name: `Translator (${this.targetLanguage.toUpperCase()})`,
    });

    at.addGrant({
      roomJoin: true,
      room: this.sessionId,
      canPublish: true,
      canSubscribe: true,
    });

    const token = await at.toJwt();

    // Create and connect to the room
    this.room = new Room();

    this.room.on(RoomEvent.Disconnected, () => {
      console.log(
        `[TranslationBridge:${this.targetLanguage}] Disconnected from room`
      );
      this.status = "closed";
    });

    this.room.on(
      RoomEvent.ParticipantDisconnected,
      (participant: RemoteParticipant) => {
        if (participant.identity === this.organizerIdentity) {
          console.log(
            `[TranslationBridge:${this.targetLanguage}] Organizer ${this.organizerIdentity} disconnected, stopping bridge`
          );
          this.stop().catch((err) => {
            console.error(
              `[TranslationBridge:${this.targetLanguage}] Error stopping bridge after organizer disconnect:`,
              err
            );
          });
        }
      }
    );

    await this.room.connect(this.livekitUrl, token, {
      autoSubscribe: false,
      dynacast: false,
    });

    console.log(
      `[TranslationBridge:${this.targetLanguage}] Joined room as ${this.identity}`
    );

    // Create an AudioSource to publish translated audio
    // Gemini outputs 24kHz mono PCM
    this.audioSource = new AudioSource(this.sampleRate, this.channels);
    this.localTrack = LocalAudioTrack.createAudioTrack(
      `translated-audio-${this.targetLanguage}`,
      this.audioSource
    );

    const publishOptions = new TrackPublishOptions();
    publishOptions.source = TrackSource.SOURCE_MICROPHONE;

    await this.room.localParticipant!.publishTrack(
      this.localTrack,
      publishOptions
    );

    // Save published track SID for transcription
    const pubs = this.room.localParticipant!.trackPublications;
    for (const [, pub] of pubs) {
      if (pub.track === this.localTrack) {
        this.publishedTrackSid = pub.sid || "";
        break;
      }
    }

    console.log(
      `[TranslationBridge:${this.targetLanguage}] Published translated audio track (sid: ${this.publishedTrackSid || 'pending'})`
    );
  }

  /**
   * Round 5: the sentence pipeline (retreat-pipeline.ts) in place of one Live session. Its audio goes out
   * through the same publishTranslatedAudio path (decodePcm16), and each spoken passage is one caption.
   */
  private async startPipeline(): Promise<void> {
    const p = this.engine.pipeline ?? {};
    const pipeline = new SentencePipeline({
      apiKey: this.geminiApiKey,
      targetLanguage: this.targetLanguage,
      systemInstruction: this.systemInstruction,
      sttModel: p.stt,
      textModel: p.text,
      voiceModel: p.voice,
      voiceName: this.engine.voiceName,
      wsUrl: process.env.GEMINI_WS_URL || undefined,
      restUrl: process.env.GEMINI_REST_URL || undefined,
      onAudio: (b64) => {
        this.lastError = null;
        this.framesReceivedFromGemini++;
        this.queueAudioFrame(b64);
      },
      onCaption: (text) => {
        this.publishTranscriptionText(text, false);
        this.transcriptionSegmentId++;
        this.segmentHasText = false;
        this.segmentFinalSent = false;
      },
      onError: (_message, accountProblem) => {
        // The details are in the server log; /api/translate/status is public, so only the kind of problem.
        // Round 5b (Antigravity R5-4): a later dropped socket doesn't hide an account problem.
        if (accountProblem) this.lastError = TranslationBridge.ACCOUNT_PROBLEM;
        else if (this.lastError !== TranslationBridge.ACCOUNT_PROBLEM) this.lastError = TranslationBridge.CONNECTION_PROBLEM;
      },
      onHealthy: () => {
        // A session is back. Clears the connection line on a silent channel too (the Turkish channel
        // during a Turkish Ders gets no audio to clear it). An account problem clears only with audio.
        if (this.lastError === TranslationBridge.CONNECTION_PROBLEM) this.lastError = null;
      },
      log: (msg) => console.log(`[TranslationBridge:${this.targetLanguage}] pipeline: ${msg}`),
    });
    this.pipeline = pipeline;
    await pipeline.start();
  }

  /** One pending reconnect at a time, 1 s → 30 s; the attempt count resets when a session is up. */
  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.isReconnecting || this.status !== "active") return;
    const wait = backoffMs(this.reconnectAttempt++);
    console.log(`[TranslationBridge:${this.targetLanguage}] Reconnecting Gemini in ${wait / 1000} s (attempt ${this.reconnectAttempt})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectGemini().catch(() => {});
    }, wait);
  }

  static readonly ACCOUNT_PROBLEM = ACCOUNT_PROBLEM;
  static readonly CONNECTION_PROBLEM = CONNECTION_PROBLEM;

  /** Remember a close reason the organizer should see. Only the kind goes to the (public) status API. */
  private noteCloseReason(code: number, reason: string): void {
    if (code === 1000) return;
    const text = scrubKey(`${code} ${reason}`.trim());
    console.warn(`[TranslationBridge:${this.targetLanguage}] Gemini closed: ${text}`);
    if (isAccountProblem(text)) this.lastError = TranslationBridge.ACCOUNT_PROBLEM;
    else if (this.lastError !== TranslationBridge.ACCOUNT_PROBLEM) this.lastError = TranslationBridge.CONNECTION_PROBLEM;
  }

  /** GEMINI_WS_URL lets tests point the bridge at a local stand-in for the Live API. */
  private geminiUrl(): string {
    const base =
      process.env.GEMINI_WS_URL ||
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    return `${base}${base.includes("?") ? "&" : "?"}key=${encodeURIComponent(this.geminiApiKey)}`;
  }

  private async connectGemini(): Promise<void> {
    const wsUrl = this.geminiUrl();

    return new Promise<void>((resolvePromise, rejectPromise) => {
      // Retreat fix: settle once and always clear the setup poll/timeout (upstream leaked the interval
      // when the socket errored or closed before setup).
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearInterval(checkSetup);
        clearTimeout(setupTimeout);
        if (err) rejectPromise(err);
        else resolvePromise();
      };
      const resolve = () => finish();
      const reject = (err: unknown) => finish(err);

      this.geminiWs = new WebSocket(wsUrl);

      this.geminiWs.on("open", () => {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini WebSocket connected`
        );
        this.sendGeminiSetup();
      });

      this.geminiWs.on("message", (data: WebSocket.Data) => {
        this.handleGeminiMessage(data);
        if (!this.geminiSetupComplete) {
          // Wait for setup complete message
          // resolve will be called in handleGeminiMessage
        }
      });

      this.geminiWs.on("error", (error) => {
        console.error(
          `[TranslationBridge:${this.targetLanguage}] Gemini WebSocket error:`,
          error
        );
        if (!this.geminiSetupComplete) {
          reject(error);
        }
      });

      this.geminiWs.on("close", (code: number, reason: Buffer) => {
        const reasonStr = reason.toString();
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini WebSocket closed`,
          { code, reason: reasonStr }
        );
        this.noteCloseReason(code, reasonStr);
        if (!this.geminiSetupComplete) {
          reject(new Error(`Gemini WebSocket closed before setup: code=${code} reason=${reasonStr}`));
        } else if (this.status === "active") {
          // Auto-reconnect on unexpected closure (round 5: through the one backoff scheduler)
          this.geminiSetupComplete = false;
          this.scheduleReconnect();
        }
      });

      // Store resolve for use when setup complete arrives
      const checkSetup = setInterval(() => {
        if (this.geminiSetupComplete) {
          resolve();
        }
      }, 100);

      // Timeout after 15 seconds
      const setupTimeout = setTimeout(() => {
        if (!this.geminiSetupComplete) {
          reject(new Error("Gemini setup timeout"));
        }
      }, 15000);
    });
  }

  /**
   * Reconnect the Gemini WebSocket after a GoAway or unexpected closure.
   * Reuses the existing LiveKit room + audio pipeline.
   */
  private async reconnectGemini(): Promise<void> {
    if (this.isReconnecting) {
      console.log(
        `[TranslationBridge:${this.targetLanguage}] Reconnection already in progress. Skipping duplicate request.`
      );
      return;
    }
    this.isReconnecting = true;

    try {
      const wsUrl = this.geminiUrl();
      console.log(
        `[TranslationBridge:${this.targetLanguage}] Reconnecting Gemini WebSocket with handle: ${this.resumptionHandle || "none"}...`
      );

      const nextWs = new WebSocket(wsUrl);
      let nextSetupComplete = false;

      nextWs.on("open", () => {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini reconnect WebSocket opened`
        );
        this.sendGeminiSetup(nextWs);
      });

      nextWs.on("message", (data: WebSocket.Data) => {
        try {
          if (!nextSetupComplete) {
            const msg = JSON.parse(data.toString());
            if (msg.setupComplete) {
              console.log(
                `[TranslationBridge:${this.targetLanguage}] Gemini reconnect setup complete`
              );
              nextSetupComplete = true;
              this.geminiSetupComplete = true;
              this.reconnectAttempt = 0;
              this.lastError = null;

              const oldWs = this.geminiWs;
              this.geminiWs = nextWs;
              this.isReconnecting = false;

              if (oldWs) {
                // Retreat fix: after goAway the old session is still speaking the current sentence.
                // Keep playing what it sends (audio + captions only) for a few seconds, then close it,
                // instead of cutting the sentence off.
                console.log(
                  `[TranslationBridge:${this.targetLanguage}] Draining old Gemini WebSocket before closing`
                );
                oldWs.removeAllListeners();
                oldWs.on("error", () => {});
                oldWs.on("message", (old: WebSocket.Data) => this.handleGeminiMessage(old, true));
                const drain = {
                  ws: oldWs,
                  timer: setTimeout(() => {
                    this.drainingSockets.delete(drain);
                    oldWs.removeAllListeners();
                    oldWs.on("error", () => {});
                    oldWs.close();
                  }, 8000),
                };
                this.drainingSockets.add(drain);
              }
              return;
            }
          }
          this.handleGeminiMessage(data);
        } catch (error) {
          console.error(
            `[TranslationBridge:${this.targetLanguage}] Error handling reconnect message:`,
            error
          );
        }
      });

      nextWs.on("error", (error) => {
        console.error(
          `[TranslationBridge:${this.targetLanguage}] Gemini reconnect error:`,
          error
        );
      });

      nextWs.on("close", (code: number, reason: Buffer) => {
        const reasonStr = reason.toString();
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini reconnect WebSocket closed`,
          { code, reason: reasonStr }
        );

        this.noteCloseReason(code, reasonStr);
        if (this.geminiWs === nextWs) {
          this.geminiSetupComplete = false;
        } else {
          // Closed before its setup completed: this reconnect attempt failed.
          this.isReconnecting = false;
        }
        this.scheduleReconnect();
      });
    } catch (error) {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Gemini reconnect initialization failed:`,
        error
      );
      this.isReconnecting = false;
      this.scheduleReconnect();
    }
  }

  private sendGeminiSetup(ws: WebSocket = this.geminiWs!): void {
    // Retreat round 4: built in retreat-engine.ts (translate = unchanged; interpret = general Live model).
    const setupMessage = buildGeminiSetup({
      engine: this.engine,
      targetLanguage: this.targetLanguage,
      systemInstruction: this.systemInstruction,
      echoTargetLanguage: this.echoTargetLanguage,
      resumptionHandle: this.resumptionHandle,
    });

    console.log(
      `[TranslationBridge:${this.targetLanguage}] Sending Gemini setup (resuming: ${!!this.resumptionHandle}):`,
      JSON.stringify(setupMessage, null, 2)
    );

    ws.send(JSON.stringify(setupMessage));
  }

  /** @param draining true for an old socket being retired after goAway: only its audio/captions count. */
  private handleGeminiMessage(data: WebSocket.Data, draining = false): void {
    try {
      const message = JSON.parse(data.toString());

      // Log all messages before setup is complete for debugging
      if (!this.geminiSetupComplete) {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini message (pre-setup):`,
          JSON.stringify(message).slice(0, 500)
        );
      }

      if (draining) {
        delete message.setupComplete;
        delete message.sessionResumptionUpdate;
        delete message.goAway;
      }

      // Handle setup complete
      if (message.setupComplete) {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Gemini setup complete`
        );
        this.geminiSetupComplete = true;
        return;
      }

      // Handle session resumption update
      if (message.sessionResumptionUpdate) {
        const update = message.sessionResumptionUpdate;
        if (update.resumable && update.newHandle) {
          this.resumptionHandle = update.newHandle;
        }
      }

      // Handle GoAway message
      if (message.goAway) {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Received goAway message from Gemini. Time left: ${message.goAway.timeLeft || "unknown"}. Initiating graceful session resumption...`
        );
        this.reconnectGemini().catch((err) => {
          console.error(
            `[TranslationBridge:${this.targetLanguage}] Error during goAway reconnection:`,
            err
          );
        });
      }

      // Handle audio response
      const serverContent = message?.serverContent;
      const parts = serverContent?.modelTurn?.parts;

      if (parts?.length) {
        for (const part of parts) {
          if (part.inlineData?.data) {
            this.framesReceivedFromGemini++;
            if (this.framesReceivedFromGemini <= 3 || this.framesReceivedFromGemini % 100 === 0) {
              console.log(
                `[TranslationBridge:${this.targetLanguage}] Received audio frame #${this.framesReceivedFromGemini} from Gemini (${part.inlineData.data.length} bytes base64)`
              );
            }
            // Queue frame for sequential capture (avoid promise pile-up)
            this.queueAudioFrame(part.inlineData.data);
          }
        }
      }

      // Handle output transcription (separate field from modelTurn)
      if (serverContent?.outputTranscription?.text) {
        const text = serverContent.outputTranscription.text;
        const isInterim = !serverContent.turnComplete;

        if (isInterim) {
          this.handleInterimTranscription(text);
        } else {
          if (this.interimTimeout) {
            clearTimeout(this.interimTimeout);
            this.interimTimeout = null;
          }
          const finalText = this.pendingInterimText + text;
          this.pendingInterimText = "";
          console.log(
            `[TranslationBridge:${this.targetLanguage}] Final Transcription:`,
            finalText.slice(0, 100)
          );
          this.publishTranscriptionText(finalText, false);
        }
      }

      // If turn is complete, flush remaining interim buffer and advance the segment id
      if (serverContent?.turnComplete) {
        if (this.interimTimeout) {
          clearTimeout(this.interimTimeout);
          this.interimTimeout = null;
        }
        // Retreat fix: interim text is usually flushed already, so send a final marker (possibly
        // empty) for any segment that showed text, otherwise the guest's captions stay dimmed.
        if (this.pendingInterimText || (this.segmentHasText && !this.segmentFinalSent)) {
          this.publishTranscriptionText(this.pendingInterimText, false);
          this.pendingInterimText = "";
        }
        this.transcriptionSegmentId++;
        this.segmentHasText = false;
        this.segmentFinalSent = false;
      }
    } catch (error) {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Error parsing Gemini message:`,
        error
      );
    }
  }

  /**
   * Queue an audio frame for sequential capture.
   * Chains each captureFrame call to avoid promise pile-up.
   */
  private queueAudioFrame(base64Audio: string): void {
    this.captureChain = this.captureChain.then(() =>
      this.publishTranslatedAudio(base64Audio)
    );
  }

  private async publishTranslatedAudio(base64Audio: string): Promise<void> {
    if (!this.audioSource || this.status === "closed") return;

    try {
      // Round 4 (Antigravity): Gemini streams 40 ms (1920-byte) PCM chunks, which Node allocates from
      // its shared 8 KiB slab pool with byteOffset > 0. @livekit/rtc-node's AudioSource.captureFrame
      // ignores TypedArray.byteOffset and reads from ArrayBuffer offset 0 (turning speech into static),
      // so decode into a dedicated zero-offset Int16Array.
      const int16 = decodePcm16(base64Audio);

      const frame = new AudioFrame(int16, this.sampleRate, this.channels, int16.length);
      await this.audioSource.captureFrame(frame);

      const now = Date.now();
      if (this.lastAudioFrameTime && now - this.lastAudioFrameTime > 2000) {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Audio resumed after ${now - this.lastAudioFrameTime}ms gap (frame #${this.framesReceivedFromGemini})`
        );
      }
      this.lastAudioFrameTime = now;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("InvalidState") || msg.includes("closed")) {
        console.warn(
          `[TranslationBridge:${this.targetLanguage}] AudioSource closed — stopping capture`
        );
        this.audioSource = null;
      } else {
        console.error(
          `[TranslationBridge:${this.targetLanguage}] Error capturing audio frame:`,
          error
        );
      }
    }
  }

  /** Guests in the room who follow this language (their page sets the `language` attribute). */
  private listenersInRoom(): number {
    if (!this.room) return 0;
    return Array.from(this.room.remoteParticipants.values()).filter(
      (p) => p.identity.startsWith("attendee-") && p.attributes?.language === this.targetLanguage
    ).length;
  }

  /**
   * Round 3 (R2.2): the subscriber count only goes down when a page says goodbye. If nobody in the
   * room has followed this language for EMPTY_ROOM_GRACE_MS, stop anyway (the paid Gemini session
   * would otherwise run into an empty room). A guest who comes back just asks again.
   */
  private checkListeners(): void {
    if (this.status !== "active") return;
    if (this.listenersInRoom() > 0) {
      this.noListenersSince = null;
      return;
    }
    this.noListenersSince ??= Date.now();
    if (Date.now() - this.noListenersSince >= TranslationBridge.EMPTY_ROOM_GRACE_MS) {
      console.log(
        `[TranslationBridge:${this.targetLanguage}] No listeners in the room for ${TranslationBridge.EMPTY_ROOM_GRACE_MS / 1000} s (count said ${this.subscriberCount}); stopping`
      );
      this.stop().catch(() => {});
    }
  }

  private async subscribeToOrganizer(): Promise<void> {
    if (!this.room) return;

    // Find the organizer participant and subscribe to their audio
    const participants = this.room.remoteParticipants;

    for (const [, participant] of participants) {
      if (participant.identity === this.organizerIdentity) {
        this.subscribeToParticipantAudio(participant);
        return;
      }
    }

    // If organizer hasn't joined yet, wait for them
    console.log(
      `[TranslationBridge:${this.targetLanguage}] Waiting for organizer ${this.organizerIdentity}...`
    );

    // Listen for the organizer to publish their track
    this.room.on(
      RoomEvent.TrackPublished,
      (
        publication: RemoteTrackPublication,
        participant: RemoteParticipant
      ) => {
        if (
          participant.identity === this.organizerIdentity &&
          publication.kind === TrackKind.KIND_AUDIO
        ) {
          publication.setSubscribed(true);
        }
      }
    );

    // Once subscribed, pipe to Gemini
    this.room.on(
      RoomEvent.TrackSubscribed,
      (
        track: RemoteAudioTrack,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant
      ) => {
        if (
          participant.identity === this.organizerIdentity &&
          publication.kind === TrackKind.KIND_AUDIO
        ) {
          this.pipeTrackToGemini(track);
        }
      }
    );
  }

  /**
   * Manually subscribe to a participant's audio track (needed when autoSubscribe is off).
   */
  private subscribeToParticipantAudio(
    participant: RemoteParticipant
  ): void {
    for (const [, publication] of participant.trackPublications) {
      if (publication.kind === TrackKind.KIND_AUDIO) {
        // Manually subscribe — this triggers TrackSubscribed event
        publication.setSubscribed(true);
      }
    }

    // Also listen for TrackSubscribed to pipe to Gemini
    this.room!.on(
      RoomEvent.TrackSubscribed,
      (
        track: RemoteAudioTrack,
        pub: RemoteTrackPublication,
        p: RemoteParticipant
      ) => {
        if (
          p.identity === this.organizerIdentity &&
          pub.kind === TrackKind.KIND_AUDIO
        ) {
          this.pipeTrackToGemini(track);
        }
      }
    );
  }

  private pipeTrackToGemini(track: RemoteAudioTrack): void {
    console.log(
      `[TranslationBridge:${this.targetLanguage}] Subscribed to organizer audio track, piping to Gemini`
    );

    const audioStream = new AudioStream(track, {
      sampleRate: this.inputSampleRate,
      numChannels: this.channels,
      frameSizeMs: 100,
    });

    // Process frames as they arrive via ReadableStream reader
    const reader = audioStream.getReader();
    const readLoop = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        this.sendAudioToGemini(value);
      }
    };

    readLoop().catch((err: Error) => {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Audio stream error:`,
        err
      );
    });
  }

  private sendAudioToGemini(frame: AudioFrame): void {
    if (this.pipeline) {
      this.pipeline.pushAudio(frame.data);
      return;
    }
    if (
      !this.geminiWs ||
      this.geminiWs.readyState !== WebSocket.OPEN ||
      !this.geminiSetupComplete
    ) {
      return;
    }

    try {
      // Convert AudioFrame's Int16Array data to base64
      const int16Data = frame.data;
      const buffer = Buffer.from(int16Data.buffer, int16Data.byteOffset, int16Data.byteLength);
      const base64 = buffer.toString("base64");

      this.framesSentToGemini++;
      if (this.framesSentToGemini <= 3 || this.framesSentToGemini % 500 === 0) {
        console.log(
          `[TranslationBridge:${this.targetLanguage}] Sent audio frame #${this.framesSentToGemini} to Gemini (${base64.length} bytes base64, ${int16Data.length} samples)`
        );
      }

      const message = {
        realtimeInput: {
          audio: {
            mimeType: `audio/pcm;rate=${this.inputSampleRate}`,
            data: base64,
          },
        },
      };

      this.geminiWs.send(JSON.stringify(message));
    } catch (error) {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Error sending audio to Gemini:`,
        error
      );
    }
  }

  private handleInterimTranscription(text: string): void {
    this.pendingInterimText += text;

    if (!this.interimTimeout) {
      this.interimTimeout = setTimeout(() => {
        this.flushInterimTranscription();
      }, 150); // Throttle interim text updates to 150ms
    }
  }

  private flushInterimTranscription(): void {
    this.interimTimeout = null;
    if (this.pendingInterimText && this.status === "active") {
      this.publishTranscriptionText(this.pendingInterimText, true);
      this.pendingInterimText = "";
    }
  }

  private async publishTranscriptionText(text: string, interim: boolean): Promise<void> {
    if (!this.room || !this.room.localParticipant) return;
    if (text) this.segmentHasText = true;
    if (!interim) this.segmentFinalSent = true;

    try {
      // Find all remote participants who have set their 'language' attribute to this.targetLanguage
      const destinationIdentities = Array.from(this.room.remoteParticipants.values())
        .filter((p) => p.attributes?.language === this.targetLanguage)
        .map((p) => p.identity);

      // If no one is listening to this language, skip publishing to save bandwidth
      if (destinationIdentities.length === 0) {
        return;
      }

      const payload = JSON.stringify({
        type: "transcription",
        language: this.targetLanguage,
        segmentId: `${this.targetLanguage}-${this.transcriptionSegmentId}`,
        text,
        final: !interim,
        timestamp: Date.now(),
      });

      await this.room.localParticipant.publishData(
        new TextEncoder().encode(payload),
        {
          reliable: !interim, // reliable only for final transcripts, lossy for interim
          topic: "transcription",
          destination_identities: destinationIdentities,
        }
      );
    } catch (error) {
      console.error(
        `[TranslationBridge:${this.targetLanguage}] Error publishing transcription:`,
        error
      );
    }
  }
}
