// The app's public name, defined here only: index.html and the manifest are filled in from this file at build time
// (appIdentity in vite.config.ts), the logo is public/icon.svg. The name is provisional: write texts so that any name
// fits ("X : nouvelle version", never "version de X" or "d’X").
// Not tied to it, never rename: the "letec.*" storage keys and "letec-*" caches (favourites and offline timetables
// would be lost), the relay address, the "letec" Worker.
export const APP_NAME: string = "Interligne";
export const APP_TAGLINE: string = "Horaires de bus en Wallonie, application non officielle";
/** Name of the Android app as published today; set it to APP_NAME once the renamed app is released. */
export const ANDROID_APP_NAME: string = "LETEC+";
