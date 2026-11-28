/**
 * Retreat channels and languages: safe to import from browser components (no Node APIs).
 * Server-only parts (system instructions, password check) are in retreat.ts.
 */

export type RetreatLang = "en" | "tr";
export const RETREAT_LANGS: RetreatLang[] = ["en", "tr"];

export interface Channel {
  /** LiveKit room name and URL segment: /session/<id>/watch */
  id: string;
  name: Record<RetreatLang, string>;
}

/**
 * Fixed channels, one per hall. Listener links stay the same all week, so the retreat app's
 * Live Translation tab can point at them. Grand II is the ladies' hall (whether it needs its own
 * channel is still being confirmed); an unused channel costs nothing.
 */
export const CHANNELS: Channel[] = [
  { id: "main-hall", name: { en: "Main Hall", tr: "Ana Salon" } },
  { id: "grand-ii", name: { en: "Grand II", tr: "Grand II" } },
];

export function getChannel(id: string): Channel | undefined {
  return CHANNELS.find((c) => c.id === id);
}

/** The broadcast page always joins with this identity; bridges subscribe to it. */
export const ORGANIZER_IDENTITY = "organizer-host";

export function isRetreatLang(code: unknown): code is RetreatLang {
  return code === "en" || code === "tr";
}

/** Organizer requests send the password in this header (never in the URL, which ends up in logs). */
export const PASSWORD_HEADER = "x-broadcast-password";
