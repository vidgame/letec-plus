// The app's public name, defined here only: index.html and the manifest are filled in from this file at build time
// (appIdentity in vite.config.ts), the icon is public/icon.svg, and the headers of index.html and
// site/index.html spell the name in drawn letters: to redraw with a new name (the browser tests check it).
// The name is provisional: write texts so that any name fits ("X : nouvelle version", never "version de X" or "d’X").
// Not tied to it, never rename: the "letec.*" storage keys and "letec-*" caches (favourites and offline timetables
// would be lost), the relay address, the "letec" Worker.
export const APP_NAME: string = "Halte";
export const APP_TAGLINE: string = "TEC, STIB et De Lijn, application non officielle";
/** Title of the home page: browser tab and search results. */
export const APP_TITLE: string = `${APP_NAME} : horaires TEC, STIB et De Lijn en direct`;
/** The languages of the site and the app; French first: its texts are the ones above. */
export type Lang = "fr" | "en" | "nl";
export const APP_TAGLINES: Record<Lang, string> = { fr: APP_TAGLINE, en: "TEC, STIB and De Lijn, unofficial app", nl: "TEC, MIVB en De Lijn, niet-officiële app" };
export const APP_TITLES: Record<Lang, string> = { fr: APP_TITLE, en: `${APP_NAME}: live times for TEC, STIB and De Lijn`, nl: `${APP_NAME}: live vertrektijden van TEC, MIVB en De Lijn` };
/** The public address, with its final "/": the presentation page (site/), and the one search engines keep. */
export const SITE_URL: string = "https://halte.norlide.com/";
/** The app itself, below the presentation page. The same build is also published alone on GitHub Pages. */
export const APP_URL: string = `${SITE_URL}app/`;
/** What the app keeps and sends (site/confidentialite/, translated in site/en/privacy/ and site/nl/privacy/): update all three when that changes. */
export const PRIVACY_URL: string = `${SITE_URL}confidentialite/`;
/** Name of the Android app as published today; set it to APP_NAME once the renamed app is released. */
export const ANDROID_APP_NAME: string = "LETEC+";
