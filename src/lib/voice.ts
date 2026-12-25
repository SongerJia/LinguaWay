import { ACCENT_LANG, accentLang } from "./lang.ts";

export { ACCENT_LANG };

/** 口音 id：来自 LangProfile.accents（英语 us / uk，日语 jp） */
export type Accent = string;

const norm = (lang: string) => lang.toLowerCase().replace("_", "-");

/** 语音的语言标签是否和口音一致（en_US、en-GB-oxendict 这类写法也认） */
export function voiceMatchesAccent(lang: string, accent: Accent) {
  const want = norm(accentLang(accent));
  const l = norm(lang);
  return l === want || l.startsWith(want + "-");
}

/**
 * 从和口音同一语种的语音里挑一个：先按口音找；用户明确选过的发音人只在口音一致时才用。
 * 没有对应口音的语音时退回同语种的任意语音，不拿其他语言的语音去读。
 */
export function chooseVoice<T extends { voiceURI: string; name: string; lang: string }>(
  voices: T[],
  voiceURI: string | null,
  accent: Accent,
): T | undefined {
  const family = norm(accentLang(accent)).split("-")[0]; // en / ja
  const sameLang = voices.filter((v) => norm(v.lang).startsWith(family));
  const picked = voiceURI ? sameLang.find((v) => v.voiceURI === voiceURI) : undefined;
  if (picked && voiceMatchesAccent(picked.lang, accent)) return picked;
  const same = sameLang.filter((v) => voiceMatchesAccent(v.lang, accent));
  return same.find((v) => /natural|online/i.test(v.name)) ?? same[0] ?? sameLang[0];
}