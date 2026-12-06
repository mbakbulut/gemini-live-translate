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
 *
 * Modified for the Risale-i Nur Winter Retreat: English / Türkçe only, labels follow the retreat
 * app's language (?lang=), a captions-only mode, larger text, and automatic rejoin when the
 * organizer's broadcast drops and comes back.
 */

"use client";

import { useEffect, useState, useCallback, useRef, use, useSyncExternalStore } from "react";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  useRoomContext,
} from "@livekit/components-react";
import "@livekit/components-styles";
import { Track, RoomEvent } from "livekit-client";
import { getChannel, ORGANIZER_IDENTITY, type RetreatLang } from "@/lib/retreat-channels";
import { pickUiLang, t } from "@/lib/retreat-i18n";

interface TranscriptEntry {
  id: string;
  text: string;
  final: boolean;
}

const FONT_MIN = 14;
const FONT_MAX = 32;
const FONT_DEFAULT = 20;
/** How long our translator may be missing from the room before the page asks for it again. */
const TRANSLATOR_MISSING_MS = 12_000;

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or blocked storage: the setting just isn't remembered.
  }
}

// The URL and browser language don't change while the page is open, so "subscribing" is a no-op.
const noSubscribe = () => () => {};

function useUiLang(): RetreatLang {
  return useSyncExternalStore(
    noSubscribe,
    () => pickUiLang(new URLSearchParams(window.location.search).get("lang"), navigator.language),
    () => "en"
  );
}

/** Suggested listening language: ?listen=, then the guest's last choice, then the app language. */
function readSuggestedLanguage(): RetreatLang {
  const q = new URLSearchParams(window.location.search);
  const listen = q.get("listen");
  if (listen === "en" || listen === "tr") return listen;
  const saved = readStorage("watch_language");
  if (saved === "en" || saved === "tr") return saved;
  return pickUiLang(q.get("lang"), navigator.language);
}

function LanguageButtons({
  ui,
  value,
  onPick,
  disabled,
}: {
  ui: RetreatLang;
  value: RetreatLang | null;
  onPick: (l: RetreatLang) => void;
  disabled?: boolean;
}) {
  const options: { code: RetreatLang; label: string }[] = [
    { code: "en", label: t(ui, "english") },
    { code: "tr", label: t(ui, "turkish") },
  ];
  return (
    <div role="group" aria-label={t(ui, "chooseLanguage")} style={{ display: "flex", gap: 12 }}>
      {options.map((o) => {
        const selected = value === o.code;
        return (
          <button
            key={o.code}
            type="button"
            lang={o.code}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => onPick(o.code)}
            className={selected ? "btn btn-dark" : "btn btn-outline"}
            style={{ flex: 1, minHeight: 56, fontSize: 18 }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function ListenerView({
  sessionId,
  ui,
  initialLanguage,
  onLanguageChange,
}: {
  sessionId: string;
  ui: RetreatLang;
  initialLanguage: RetreatLang;
  /** Lets the page remember the choice if it has to rejoin with a fresh connection. */
  onLanguageChange: (l: RetreatLang) => void;
}) {
  const room = useRoomContext();
  const channel = getChannel(sessionId);

  // What the guest chose, and the translation the server has actually set up for them.
  const [wanted, setWanted] = useState<RetreatLang>(initialLanguage);
  const [active, setActive] = useState<RetreatLang | null>(null);
  const [translatorIdentity, setTranslatorIdentity] = useState<string | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const activeRef = useRef<RetreatLang | null>(null);
  // Refs for event handlers and async code that must see the latest values.
  const organizerPresentRef = useRef(false);
  const translatorIdentityRef = useRef<string | null>(null);
  const missingSinceRef = useRef<number | null>(null);

  // Round 2 (A.3a): "present" = the organizer is in the room (the server keeps translations running);
  // "sending" = their audio is unmuted. Only a departure ends a translation; a mute does not.
  const [organizerPresent, setOrganizerPresent] = useState(false);
  const [organizerSending, setOrganizerSending] = useState(false);
  const [roomConnected, setRoomConnected] = useState(true);
  const [isReceivingAudio, setIsReceivingAudio] = useState(false);
  // ListenerView only renders after the guest's tap (never on the server), so storage is safe here.
  const [captionsOnly, setCaptionsOnly] = useState(() => readStorage("watch_captions_only") === "1");
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const [fontSize, setFontSize] = useState(() => {
    const saved = parseInt(readStorage("watch_font_size") || "", 10);
    return saved >= FONT_MIN && saved <= FONT_MAX ? saved : FONT_DEFAULT;
  });
  useEffect(() => writeStorage("watch_font_size", String(fontSize)), [fontSize]);
  useEffect(() => writeStorage("watch_captions_only", captionsOnly ? "1" : "0"), [captionsOnly]);

  // Keep the phone's screen on while listening (where the browser allows it).
  // Round 4c: only while the organizer is broadcasting. The retreat app keeps this page alive in the
  // background all day, so holding the lock while merely waiting kept guests' screens from ever sleeping.
  useEffect(() => {
    if (!organizerPresent) return;
    if (!("wakeLock" in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    let released = false;
    const request = async () => {
      try {
        const next = await (navigator as unknown as {
          wakeLock: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> };
        }).wakeLock.request("screen");
        // The broadcast may have ended while the request was pending: let go at once.
        if (released) next.release().catch(() => {});
        else lock = next;
      } catch {
        // Not allowed here (e.g. inside an app frame); listening still works.
      }
    };
    request();
    const onVisible = () => document.visibilityState === "visible" && request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, [organizerPresent]);

  // Is the organizer in the room, and are they sending audio?
  useEffect(() => {
    if (!room) return;
    const check = () => {
      const participants = Array.from(room.remoteParticipants.values());
      const organizer = participants.find((p) => p.identity === ORGANIZER_IDENTITY);
      // Round 3 self-repair: if our translator has been gone from the room for a while although the
      // organizer is here (the server stopped it, it crashed, we were away too long), ask again.
      const tid = translatorIdentityRef.current;
      if (organizer && activeRef.current && tid && !participants.some((p) => p.identity === tid)) {
        missingSinceRef.current ??= Date.now();
        if (Date.now() - missingSinceRef.current > TRANSLATOR_MISSING_MS) {
          missingSinceRef.current = null;
          activeRef.current = null;
          setActive(null);
          setTranslatorIdentity(null);
        }
      } else {
        missingSinceRef.current = null;
      }
      setOrganizerPresent(!!organizer);
      setOrganizerSending(
        !!organizer &&
          Array.from(organizer.trackPublications.values()).some(
            (pub) => pub.kind === Track.Kind.Audio && !pub.isMuted
          )
      );
    };
    const onDisconnected = () => setRoomConnected(false);
    const onReconnected = () => setRoomConnected(true);
    check();
    const events = [
      RoomEvent.Connected,
      RoomEvent.ParticipantConnected,
      RoomEvent.ParticipantDisconnected,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ] as const;
    events.forEach((e) => room.on(e, check));
    room.on(RoomEvent.Reconnecting, onDisconnected);
    room.on(RoomEvent.Reconnected, onReconnected);
    room.on(RoomEvent.Connected, onReconnected);
    const interval = setInterval(check, 2000);
    return () => {
      events.forEach((e) => room.off(e, check));
      room.off(RoomEvent.Reconnecting, onDisconnected);
      room.off(RoomEvent.Reconnected, onReconnected);
      room.off(RoomEvent.Connected, onReconnected);
      clearInterval(interval);
    };
  }, [room]);

  // When the organizer leaves, the server stops the translation; set it up again when they return.
  // (Adjusting state while rendering is React's recommended way to react to a changed value.)
  const [prevOrganizerPresent, setPrevOrganizerPresent] = useState(organizerPresent);
  if (prevOrganizerPresent !== organizerPresent) {
    setPrevOrganizerPresent(organizerPresent);
    if (!organizerPresent) {
      setActive(null);
      setTranslatorIdentity(null);
    }
  }

  // Keep the refs (declared at the top) in step with state.
  useEffect(() => {
    organizerPresentRef.current = organizerPresent;
    activeRef.current = active;
    translatorIdentityRef.current = translatorIdentity;
  }, [organizerPresent, active, translatorIdentity]);

  // Ask the server for the wanted translation whenever the broadcast is live and it isn't set up yet.
  // One request at a time; a language switch made meanwhile is picked up when it finishes
  // (setting `active` re-runs this effect).
  const inFlightRef = useRef(false);
  useEffect(() => {
    if (!organizerPresent || inFlightRef.current || requestError) return;
    if (active === wanted) return;
    // Start the first translation only once audio is flowing; switching languages is fine any time.
    if (active === null && !organizerSending) return;
    const target = wanted;
    inFlightRef.current = true;
    (async () => {
      try {
        const res = await fetch("/api/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            targetLanguage: target,
            previousLanguage: active ?? undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Translation request failed");
        // If the organizer left meanwhile, the server has already stopped this translation.
        if (!organizerPresentRef.current) return;
        activeRef.current = target;
        setActive(target);
        setTranslatorIdentity(data.translatorIdentity);
        setTranscripts([]);
      } catch (err) {
        setRequestError((err as Error).message);
      } finally {
        inFlightRef.current = false;
      }
    })();
  }, [organizerPresent, organizerSending, wanted, active, requestError, sessionId]);

  // Retry a failed request after a pause (e.g. the server was busy starting the bridge).
  useEffect(() => {
    if (!requestError) return;
    const timer = setTimeout(() => setRequestError(null), 8000);
    return () => clearTimeout(timer);
  }, [requestError]);

  // Tell the translator bots which language this guest follows (captions are sent per language).
  useEffect(() => {
    if (!room) return;
    const setAttr = () =>
      room.localParticipant
        ?.setAttributes({ language: active ?? "" })
        .catch(() => {});
    setAttr();
    room.on(RoomEvent.Connected, setAttr);
    // Round 3 (R2.3): after a Wi-Fi ↔ mobile-data switch LiveKit fires Reconnected, not Connected.
    room.on(RoomEvent.Reconnected, setAttr);
    return () => {
      room.off(RoomEvent.Connected, setAttr);
      room.off(RoomEvent.Reconnected, setAttr);
    };
  }, [room, active]);

  // Subscribe only to the chosen translator's audio (none in captions-only mode).
  useEffect(() => {
    if (!room) return;
    const update = () => {
      let receiving = false;
      for (const [, participant] of room.remoteParticipants) {
        const isMine = !!translatorIdentity && participant.identity === translatorIdentity;
        for (const [, pub] of participant.trackPublications) {
          if (pub.kind !== Track.Kind.Audio) continue;
          const want = isMine && !captionsOnly;
          if (pub.isSubscribed !== want) pub.setSubscribed(want);
          if (want && !pub.isMuted) receiving = true;
        }
      }
      setIsReceivingAudio(receiving);
    };
    update();
    const events = [
      RoomEvent.Connected,
      RoomEvent.TrackPublished,
      RoomEvent.TrackUnpublished,
      RoomEvent.ParticipantConnected,
      RoomEvent.TrackMuted,
      RoomEvent.TrackUnmuted,
    ] as const;
    events.forEach((e) => room.on(e, update));
    return () => events.forEach((e) => room.off(e, update));
  }, [room, translatorIdentity, captionsOnly]);

  // Captions from the translator bot for the active language.
  useEffect(() => {
    if (!room) return;
    const onData = (payload: Uint8Array, _p: unknown, _k: unknown, topic?: string) => {
      if (topic !== "transcription") return;
      try {
        const data = JSON.parse(new TextDecoder().decode(payload));
        if (data.type !== "transcription" || data.language !== activeRef.current) return;
        setTranscripts((prev) => {
          const i = prev.findIndex((x) => x.id === data.segmentId);
          if (i >= 0) {
            const next = [...prev];
            next[i] = { ...next[i], text: next[i].text + data.text, final: data.final };
            return next;
          }
          return [...prev, { id: data.segmentId, text: data.text, final: data.final }].slice(-60);
        });
      } catch {
        // not a caption
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [transcripts]);

  // Free the server-side translation when the guest leaves.
  useEffect(() => {
    const leave = () => {
      const lang = activeRef.current;
      if (!lang) return;
      // Round 2 (A.3c): forget it at once, so pagehide + unmount never count one guest twice.
      activeRef.current = null;
      const body = new Blob([JSON.stringify({ sessionId, targetLanguage: lang })], {
        type: "application/json",
      });
      navigator.sendBeacon?.("/api/translate/unsubscribe", body);
    };
    // Coming back from the browser's back/forward cache: we already left, so join again.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        setActive(null);
        setTranslatorIdentity(null);
      }
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", onPageShow);
      leave();
    };
  }, [sessionId]);

  const pick = useCallback(
    (l: RetreatLang) => {
      setWanted(l);
      writeStorage("watch_language", l);
      onLanguageChange(l);
    },
    [onLanguageChange]
  );

  let status: { text: string; kind: "active" | "waiting" | "error" };
  if (!roomConnected) status = { text: t(ui, "reconnecting"), kind: "error" };
  else if (!organizerPresent || !organizerSending) status = { text: t(ui, "waiting"), kind: "waiting" };
  else if (active !== wanted) status = { text: t(ui, "starting"), kind: "waiting" };
  else status = { text: `${t(ui, "live")} · ${wanted === "en" ? t(ui, "english") : t(ui, "turkish")}`, kind: "active" };

  return (
    <div className="container enter" lang={ui}>
      <div style={{ marginBottom: 28 }}>
        <h1 className="display display-lg" style={{ marginBottom: 6 }}>
          {t(ui, "title")}
        </h1>
        <p className="mono">{channel ? channel.name[ui] : sessionId}</p>
      </div>

      {/* Shown only when the phone blocks sound (e.g. after rejoining without a new tap). */}
      <div style={{ marginBottom: 12 }}>
        <StartAudio label={t(ui, "tapForSound")} className="btn btn-dark" />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 24, minHeight: 28 }}>
        <div className={`waveform ${isReceivingAudio ? "active" : "idle"}`} aria-hidden="true">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="waveform-bar" />
          ))}
        </div>
        <span
          className={`status status--${status.kind}`}
          role="status"
          aria-live="polite"
          style={{ fontSize: 16, fontFamily: "var(--font-body)", lineHeight: 1.45, letterSpacing: 0, textTransform: "none" }}
        >
          <span className="status-dot pulse" />
          {status.text}
        </span>
      </div>

      <span className="label" style={{ display: "block", marginBottom: 10 }}>
        {t(ui, "chooseLanguage")}
      </span>
      <LanguageButtons ui={ui} value={wanted} onPick={pick} />
      <label style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 16, fontSize: 16, minHeight: 44 }}>
        <input
          type="checkbox"
          checked={captionsOnly}
          onChange={(e) => setCaptionsOnly(e.target.checked)}
          style={{ width: 20, height: 20 }}
        />
        {t(ui, "captionsOnly")}
      </label>
      <p className="body-sm" style={{ marginTop: 4 }}>
        {t(ui, "sameLanguageNote")}
      </p>

      <hr className="rule" style={{ margin: "24px 0" }} />

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
        <span className="label">{t(ui, "captionsTitle")}</span>
        <div style={{ display: "flex", gap: 8 }}>
          {([
            ["A−", "textSmaller", -2, fontSize <= FONT_MIN],
            ["A+", "textLarger", 2, fontSize >= FONT_MAX],
          ] as const).map(([label, key, delta, off]) => (
            <button
              key={key}
              type="button"
              className="btn btn-outline"
              onClick={() => setFontSize((f) => Math.min(FONT_MAX, Math.max(FONT_MIN, f + delta)))}
              disabled={off}
              aria-label={t(ui, key)}
              title={t(ui, key)}
              style={{ padding: "8px 14px", minWidth: 48, minHeight: 44, opacity: off ? 0.4 : 1 }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div
        lang={active ?? undefined}
        style={{ maxHeight: "45vh", overflowY: "auto", paddingRight: 8 }}
        aria-live="off"
      >
        {transcripts.length === 0 ? (
          <p className="body-sm italic">{t(ui, "noCaptionsYet")}</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {transcripts.map((x) => (
              <p
                key={x.id}
                style={{
                  fontFamily: "var(--font-body)",
                  fontSize: `${fontSize}px`,
                  lineHeight: 1.55,
                  color: x.final ? "var(--fg)" : "var(--fg-secondary)",
                  margin: 0,
                }}
              >
                {x.text}
              </p>
            ))}
            <div ref={transcriptEndRef} />
          </div>
        )}
      </div>

      {requestError && (
        <p className="status status--error" style={{ marginTop: 16 }}>
          {requestError}
        </p>
      )}

      <hr className="rule" style={{ margin: "24px 0 16px" }} />
      <p className="body-sm">{t(ui, "disclaimer")}</p>
    </div>
  );
}

export default function WatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: sessionId } = use(params);
  const ui = useUiLang();
  const [token, setToken] = useState("");
  const [livekitUrl, setLivekitUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<RetreatLang | null>(null);
  const suggested = useSyncExternalStore<RetreatLang | null>(noSubscribe, readSuggestedLanguage, () => null);

  // Join token for this guest. `attempt` changes when the guest taps "Try again".
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const identity = `attendee-${Math.random().toString(36).slice(2, 10)}`;
    fetch(`/api/token?room=${encodeURIComponent(sessionId)}&identity=${identity}&role=attendee`)
      .then(async (res) => {
        const data = await res.json();
        if (res.status === 404) throw new Error("unknown-channel");
        if (!res.ok || data.error) throw new Error(data.error || "Failed to join");
        if (cancelled) return;
        setToken(data.token);
        setLivekitUrl(data.serverUrl);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, attempt]);

  if (error) {
    return (
      <div className="page" lang={ui}>
        <div className="container" style={{ textAlign: "center" }}>
          <p className="display display-md" style={{ marginBottom: 16 }}>
            {t(ui, "errorTitle")}
          </p>
          <p className="body-sm" style={{ marginBottom: 32 }}>
            {error === "unknown-channel" ? t(ui, "unknownChannel") : error}
          </p>
          <button
            className="btn btn-outline"
            onClick={() => {
              setError(null);
              setAttempt((a) => a + 1);
            }}
            style={{ minHeight: 48 }}
          >
            {t(ui, "retry")}
          </button>
        </div>
      </div>
    );
  }

  if (!started) {
    // A tap is needed before phones allow sound; choosing the language is that tap.
    const channel = getChannel(sessionId);
    return (
      <div className="page" lang={ui}>
        <div className="container enter">
          <h1 className="display display-lg" style={{ marginBottom: 6 }}>
            {t(ui, "title")}
          </h1>
          <p className="mono" style={{ marginBottom: 28 }}>
            {channel ? channel.name[ui] : sessionId}
          </p>
          <span className="label" style={{ display: "block", marginBottom: 10 }}>
            {t(ui, "chooseLanguage")}
          </span>
          <LanguageButtons ui={ui} value={suggested} onPick={(l) => setStarted(l)} disabled={!token} />
          <p className="body-sm" style={{ marginTop: 16 }}>
            {token ? t(ui, "startHint") : t(ui, "joining")}
          </p>
        </div>
      </div>
    );
  }

  if (!token || !livekitUrl) {
    // Rejoining after the connection was lost for good (see onDisconnected below).
    return (
      <div className="page" lang={ui}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <div className="spinner" />
          <p className="body-sm">{t(ui, "reconnecting")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page page-top">
      <LiveKitRoom
        video={false}
        audio={false}
        token={token}
        serverUrl={livekitUrl}
        connectOptions={{ autoSubscribe: false }}
        options={{ disconnectOnPageLeave: false }}
        style={{ display: "flex", flexDirection: "column", alignItems: "center", width: "100%" }}
        onDisconnected={() => {
          // Round 3 (R2.3): LiveKit gave up reconnecting (long sleep, lost signal, expired token).
          // Fetch a fresh token and join again instead of staying on "Reconnecting…" forever.
          setToken("");
          setLivekitUrl("");
          setTimeout(() => setAttempt((a) => a + 1), 2000);
        }}
      >
        <RoomAudioRenderer />
        <ListenerView
          sessionId={sessionId}
          ui={ui}
          initialLanguage={started}
          onLanguageChange={setStarted}
        />
      </LiveKitRoom>
    </div>
  );
}
