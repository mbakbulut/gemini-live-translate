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

import { NextRequest, NextResponse } from "next/server";
import TranslationSessionManager from "@/lib/translation-session-manager";
import {
  CHANNELS,
  getChannel,
  checkBroadcastPassword,
  ORGANIZER_IDENTITY,
  PASSWORD_HEADER,
  RETREAT_LANGS,
} from "@/lib/retreat";

// POST /api/sessions — Start (or restart) a broadcast on one of the retreat's hall channels.
// Retreat: only the configured channels and languages; instructions come from src/lib/retreat.ts.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const pw = checkBroadcastPassword(req.headers.get(PASSWORD_HEADER) ?? body.password);
    if (pw === "not-configured") {
      return NextResponse.json(
        { error: "Broadcasting is disabled: BROADCAST_PASSWORD is not set on the server." },
        { status: 503 }
      );
    }
    if (pw === "wrong") {
      return NextResponse.json({ error: "Incorrect password" }, { status: 401 });
    }

    const channel = typeof body.eventId === "string" ? getChannel(body.eventId.trim()) : undefined;
    if (!channel) {
      return NextResponse.json(
        { error: `Unknown channel. Use one of: ${CHANNELS.map((c) => c.id).join(", ")}` },
        { status: 400 }
      );
    }
    const sessionId = channel.id;

    const manager = TranslationSessionManager.getInstance();

    // Clean up any stale translations/livekit rooms or translator bots from previous sessions under the same ID
    if (manager.getSession(sessionId)) {
      console.log(`[SessionsAPI] Restarting session ${sessionId}. Tearing down previous bridges...`);
      await manager.removeAllTranslations(sessionId);
    }

    manager.createSession(sessionId, ORGANIZER_IDENTITY, [...RETREAT_LANGS]);

    // Build the attendee join URL
    const protocol = req.headers.get("x-forwarded-proto") || "http";
    const host = req.headers.get("host") || "localhost:3000";
    const joinUrl = `${protocol}://${host}/session/${sessionId}/watch`;

    return NextResponse.json({
      sessionId,
      organizerIdentity: ORGANIZER_IDENTITY,
      joinUrl,
      broadcastUrl: `${protocol}://${host}/session/${sessionId}/broadcast`,
    });
  } catch (error) {
    console.error("Error creating session:", error);
    return NextResponse.json(
      { error: "Failed to create session" },
      { status: 500 }
    );
  }
}

// GET /api/sessions — List all active sessions
export async function GET() {
  const manager = TranslationSessionManager.getInstance();
  const sessions = manager.getAllSessions();
  return NextResponse.json({ sessions });
}
