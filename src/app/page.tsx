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
 * Modified for the Risale-i Nur Winter Retreat: instead of creating ad-hoc sessions, the home page
 * lists the fixed hall channels (their links never change, so the retreat app can point at them).
 */

"use client";

import { useSyncExternalStore } from "react";
import { CHANNELS, type RetreatLang } from "@/lib/retreat-channels";
import { pickUiLang } from "@/lib/retreat-i18n";

const TEXT = {
  en: {
    title: "Retreat live translation",
    intro: "Turkish ↔ English translation of the lectures, on your phone. Choose the hall you are in.",
    listen: "Listen",
    broadcast: "Organizers: broadcast",
  },
  tr: {
    title: "Kamp canlı tercüme",
    intro: "Derslerin Türkçe ↔ İngilizce tercümesi, telefonunuzda. Bulunduğunuz salonu seçin.",
    listen: "Dinle",
    broadcast: "Görevliler: yayın",
  },
} as const;

const noSubscribe = () => () => {};

export default function Home() {
  const ui: RetreatLang = useSyncExternalStore(
    noSubscribe,
    () => pickUiLang(new URLSearchParams(window.location.search).get("lang"), navigator.language),
    () => "en"
  );
  const s = TEXT[ui];

  return (
    <div className="page" lang={ui}>
      <div className="container enter">
        <h1 className="display display-lg" style={{ marginBottom: 12 }}>
          {s.title}
        </h1>
        <p className="body-sm" style={{ marginBottom: 32, fontSize: 16 }}>
          {s.intro}
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {CHANNELS.map((c) => (
            <div
              key={c.id}
              style={{
                border: "1px solid var(--border)",
                background: "var(--bg-elevated)",
                padding: 16,
                display: "flex",
                flexDirection: "column",
                gap: 12,
              }}
            >
              <span style={{ fontSize: 20, fontWeight: 500 }}>{c.name[ui]}</span>
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                <a
                  className="btn btn-dark"
                  href={`/session/${c.id}/watch?lang=${ui}`}
                  style={{ minHeight: 48, flex: "1 1 140px" }}
                >
                  {s.listen}
                </a>
                <a
                  className="btn btn-ghost"
                  href={`/session/${c.id}/broadcast`}
                  style={{ minHeight: 48, flex: "1 1 140px" }}
                >
                  {s.broadcast}
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
