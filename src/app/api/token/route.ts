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
import { randomBytes } from "node:crypto";
import { AccessToken } from "livekit-server-sdk";
import TranslationSessionManager from "@/lib/translation-session-manager";
import { checkBroadcastPassword, envValue, getChannel, ORGANIZER_IDENTITY, PASSWORD_HEADER } from "@/lib/retreat";

// GET /api/token — Generate a LiveKit access token
export async function GET(req: NextRequest) {
  const room = req.nextUrl.searchParams.get("room");
  const role = req.nextUrl.searchParams.get("role") || "attendee";
  // Retreat (round 2, A.2a): listeners get a server-chosen identity, so nobody can request a token
  // with another guest's identity and kick them out of the room.
  const identity =
    role === "organizer"
      ? req.nextUrl.searchParams.get("identity")
      : `attendee-${randomBytes(6).toString("hex")}`;

  if (!room || !identity) {
    return NextResponse.json(
      { error: "Missing room or identity parameter" },
      { status: 400 }
    );
  }

  const isOrganizer = role === "organizer";

  // Check if session exists in the manager for attendees
  if (!isOrganizer) {
    const manager = TranslationSessionManager.getInstance();
    const session = manager.getSession(room);
    if (!session) {
      return NextResponse.json(
        { error: "Broadcast session has not started yet or has ended" },
        { status: 404 }
      );
    }
  }

  if (isOrganizer) {
    // Retreat: password in a header (not the URL), constant-time compare, required in production.
    const pw = checkBroadcastPassword(req.headers.get(PASSWORD_HEADER));
    if (pw !== "ok") {
      return NextResponse.json(
        { error: pw === "wrong" ? "Incorrect password" : "Broadcasting is disabled: BROADCAST_PASSWORD is not set on the server." },
        { status: pw === "wrong" ? 401 : 503 }
      );
    }
    if (identity !== ORGANIZER_IDENTITY || !getChannel(room)) {
      return NextResponse.json({ error: "Unknown channel" }, { status: 400 });
    }
  }

  const apiKey = envValue("LIVEKIT_API_KEY");
  const apiSecret = envValue("LIVEKIT_API_SECRET");

  if (!apiKey || !apiSecret) {
    return NextResponse.json(
      { error: "LiveKit credentials not configured" },
      { status: 500 }
    );
  }

  const at = new AccessToken(apiKey, apiSecret, {
    identity,
    name: identity,
    ttl: "4h",
  });

  at.addGrant({
    roomJoin: true,
    room,
    canPublish: isOrganizer,
    canSubscribe: true,
    canPublishData: isOrganizer,
    canUpdateOwnMetadata: true,
  });

  const token = await at.toJwt();
  const serverUrl = envValue("LIVEKIT_URL") || "ws://localhost:7880";

  return NextResponse.json({ token, serverUrl });
}
