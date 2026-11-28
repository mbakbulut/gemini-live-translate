/**
 * Listener-page text in English and Turkish. Labels follow the guest's app language (`?lang=`,
 * passed by the retreat app), not the language they listen to (retreat rule D29).
 */

import type { RetreatLang } from "./retreat-channels.ts";

const STRINGS = {
  en: {
    title: "Live translation",
    chooseLanguage: "Listen in",
    english: "English",
    turkish: "Türkçe",
    startHint: "Choose a language to start. Use headphones in the hall.",
    waiting: "Translation starts when the speaker begins. You can keep this page open.",
    starting: "Starting translation…",
    live: "Live",
    reconnecting: "Connection lost. Reconnecting…",
    captionsOnly: "Captions only (no sound)",
    captionsTitle: "Captions",
    noCaptionsYet: "Captions appear here while the speaker talks.",
    textSmaller: "Smaller text",
    textLarger: "Larger text",
    joining: "Joining…",
    tapForSound: "Tap to turn on the sound",
    errorTitle: "Something went wrong",
    retry: "Try again",
    unknownChannel: "This translation link is not valid. Please use the link in the retreat app.",
    sameLanguageNote:
      "When the speaker already speaks your language, this channel stays quiet.",
    disclaimer: "Machine translation by Gemini. It can make mistakes, especially with names and terms.",
  },
  tr: {
    title: "Canlı tercüme",
    chooseLanguage: "Dinleme dili",
    english: "English",
    turkish: "Türkçe",
    startHint: "Başlamak için bir dil seçin. Salonda kulaklık kullanın.",
    waiting: "Tercüme, konuşmacı başlayınca başlar. Bu sayfayı açık bırakabilirsiniz.",
    starting: "Tercüme başlatılıyor…",
    live: "Canlı",
    reconnecting: "Bağlantı koptu. Yeniden bağlanılıyor…",
    captionsOnly: "Sadece altyazı (ses yok)",
    captionsTitle: "Altyazı",
    noCaptionsYet: "Konuşmacı konuşurken altyazılar burada görünür.",
    textSmaller: "Yazıyı küçült",
    textLarger: "Yazıyı büyüt",
    joining: "Bağlanılıyor…",
    tapForSound: "Sesi açmak için dokunun",
    errorTitle: "Bir sorun oluştu",
    retry: "Tekrar dene",
    unknownChannel: "Bu tercüme bağlantısı geçerli değil. Lütfen kamp uygulamasındaki bağlantıyı kullanın.",
    sameLanguageNote: "Konuşmacı zaten sizin dilinizde konuşurken bu kanal sessiz kalır.",
    disclaimer: "Gemini ile makine tercümesi. Özellikle isim ve terimlerde hata yapabilir.",
  },
} as const;

export type UiKey = keyof (typeof STRINGS)["en"];

export function t(lang: RetreatLang, key: UiKey): string {
  return STRINGS[lang][key];
}

/** `?lang=tr` / `?lang=en` from the retreat app wins; otherwise the browser's language. */
export function pickUiLang(param: string | null | undefined, browserLang?: string): RetreatLang {
  if (param === "tr" || param === "en") return param;
  return (browserLang || "").toLowerCase().startsWith("tr") ? "tr" : "en";
}

export const STRING_KEYS_MATCH =
  Object.keys(STRINGS.en).sort().join() === Object.keys(STRINGS.tr).sort().join();
