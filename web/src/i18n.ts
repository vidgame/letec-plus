// The language of the app: French, English or Dutch. The French text is written in the code and is the key of the other
// two (words.ts); names from the timetables and the TEC's own notices are never translated.
// index.html picks the language before anything is drawn (the choice made in the settings, else the browser's) and
// writes it on <html lang>. Tests and workers have no page: French.
import { APP_NAME, APP_TAGLINE, APP_TAGLINES, APP_TITLE, APP_TITLES, PRIVACY_URL, SITE_URL, type Lang } from "./app.ts";
import { WORDS } from "./words.ts";

export type { Lang };
export type Words = keyof typeof WORDS;
export const LANGUAGES: [Lang, string][] = [["fr", "Français"], ["en", "English"], ["nl", "Nederlands"]];

const asked = typeof document === "undefined" ? "fr" : document.documentElement.lang;
export const LANG: Lang = LANGUAGES.find(([lang]) => lang === asked)?.[0] ?? "fr";
/** For dates: Belgian habits, British for English. */
export const LOCALE = { fr: "fr-BE", en: "en-GB", nl: "nl-BE" }[LANG];

const said = (text: Words) => LANG === "fr" ? text : WORDS[text][LANG === "en" ? 0 : 1];
/** The text in the language of the app; {0}, {1}… are replaced by the values, which the caller escapes for HTML. */
export const tr = (text: Words, ...values: (string | number)[]) => said(text).replace(/\{(\d)\}/g, (_, i) => String(values[Number(i)]));
/** The same for a count, given first: French says "0 arrêt", English and Dutch "0 stops". */
export const trn = (count: number, one: Words, many: Words, ...values: (string | number)[]) =>
  tr((LANG === "fr" ? count > 1 : count !== 1) ? many : one, count, ...values);

/** A number with the decimal mark of the language. */
export const decimal = (value: number, digits: number) => LANG === "en" ? value.toFixed(digits) : value.toFixed(digits).replace(".", ",");

export const TAGLINE = APP_TAGLINES[LANG];
/** The presentation and privacy pages in this language (site/). */
export const HOME_PAGE = LANG === "fr" ? SITE_URL : `${SITE_URL}${LANG}/`;
export const PRIVACY_PAGE = LANG === "fr" ? PRIVACY_URL : `${HOME_PAGE}privacy/`;

/** Opens the app again in another language, on the same view. index.html keeps the choice and cleans the address. */
export function changeLanguage(lang: Lang, app: string, hash: string) {
  location.replace(`${app}?lang=${lang}${hash}`);
}

/** Translates the texts written in index.html, which waits hidden for it (styles.css). */
export function translatePage() {
  const root = document.documentElement;
  if (LANG !== "fr") {
    const named: Record<string, string> = {
      [APP_TITLE]: APP_TITLES[LANG], [APP_TAGLINE]: TAGLINE, [`${APP_NAME} · ${APP_TAGLINE}`]: `${APP_NAME} · ${TAGLINE}`,
      [`${APP_NAME}, accueil`]: tr("{0}, accueil", APP_NAME),
    };
    const swap = (text: string) => named[text] ?? (Object.hasOwn(WORDS, text) ? tr(text as Words) : undefined);
    document.title = APP_TITLES[LANG];
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const node = texts.currentNode, text = swap(node.nodeValue!.trim());
      if (text) node.nodeValue = text;
    }
    for (const name of ["aria-label", "title", "placeholder"]) for (const element of document.querySelectorAll(`body [${name}]`)) {
      const text = swap(element.getAttribute(name)!);
      if (text) element.setAttribute(name, text);
    }
  }
  root.removeAttribute("data-untranslated");
}
