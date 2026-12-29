/** Where the app was loaded from (ends with "/"; empty in tests and workers). To use for every relative address: they
 *  are wrong once a line's short address is shown (src/address.ts). */
export const APP = typeof document === "undefined" ? "" : new URL("./", document.baseURI).href;
