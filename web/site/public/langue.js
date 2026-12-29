// Ouvre la page dans la langue du visiteur. Même fichier sur norlide.com, Track et le portfolio : modifier les trois.
// Chargé dans <head>, avant l'affichage. Seule une page française redirige, et jamais les robots des moteurs de recherche,
// qui se présentent en anglais : sinon les pages françaises disparaîtraient des résultats.
//
// Les langues d'une page sont celles de ses liens rel="alternate" : français et anglais partout, néerlandais là où il existe.
// Un choix fait ailleurs dans une langue que la page n'a pas ne compte pas : celle du navigateur s'applique.
//
// Cookie norlide_lang, écrit seulement sur un clic : « fr.new » juste après un choix de langue (la page suivante propose alors de s'en
// souvenir, une fois), puis « fr » jusqu'à la fin de la session, ou « fr.keep » pendant six mois si le visiteur le demande.
// L'autorité belge dispense d'accord une langue retenue pour la session ; au-delà, il faut une demande expresse.
(() => {
  const shared = /(^|\.)norlide\.com$/.test(location.hostname);   // le choix vaut pour tous les sous-domaines
  const page = document.documentElement.lang;
  const read = () => document.cookie.match(/(?:^|; )norlide_lang=(fr|en|nl)(?:\.(new|keep))?(?:;|$)/) ?? [];
  const write = (value, age = "") => {
    document.cookie = `norlide_lang=${value}; Path=/; SameSite=Lax${age}${location.protocol === "https:" ? "; Secure" : ""}${shared ? "; Domain=norlide.com" : ""}`;
  };
  const address = lang => document.querySelector(`link[rel="alternate"][hreflang="${CSS.escape(lang)}"]`)?.href;   // absente de la page d'erreur
  const detected = () => (navigator.languages ?? [navigator.language]).map(tag => tag.toLowerCase().split("-")[0]).find(tag => tag === "fr" || address(tag)) ?? "en";
  const robot = /bot\b|crawl|spider|slurp|inspectiontool|lighthouse|facebookexternalhit|preview/i.test(navigator.userAgent);
  const [, chosen, state] = read();

  // S'il refuse les cookies, « #fr » évite au visiteur d'être renvoyé vers une autre langue.
  const wanted = chosen && (chosen === "fr" || address(chosen)) ? chosen : detected();
  if (page === "fr" && wanted !== "fr" && address(wanted) && !robot && location.hash !== "#fr")
    return location.replace(new URL(address(wanted)).pathname + location.search + location.hash);

  const choose = event => {
    const link = event.target.closest?.("a[data-lang]");
    if (!link || event.button > 1) return;
    write(`${link.dataset.lang}.new`);
    if (link.dataset.lang === "fr" && read()[1] !== "fr") link.hash = "fr";
  };
  addEventListener("click", choose, true);
  addEventListener("auxclick", choose, true);

  if (state !== "new" || chosen !== page) return;
  write(page);
  const words = page === "fr"
    ? { shown: "Site affiché en français.", always: "Toujours utiliser le français", cookie: "Enregistre un cookie pendant 6 mois.", done: "C’est retenu pour 6 mois.", close: "Fermer" }
    : page === "nl"
    ? { shown: "Site in het Nederlands.", always: "Altijd Nederlands gebruiken", cookie: "Bewaart een cookie gedurende 6 maanden.", done: "Bewaard voor 6 maanden.", close: "Sluiten" }
    : { shown: "Site shown in English.", always: "Always use English", cookie: "Saves a cookie for 6 months.", done: "Saved for 6 months.", close: "Close" };
  // Styles posés un par un : la politique de sécurité des sites interdit les styles écrits dans la page.
  const make = (tag, text, style) => { const element = document.createElement(tag); element.textContent = text; Object.assign(element.style, style); return element; };
  const show = () => {
    const flat = { background: "none", border: "0", margin: "0", color: "inherit", font: "inherit", cursor: "pointer", minHeight: "44px" };
    const bar = make("aside", "", { position: "fixed", zIndex: "1000", left: "0", right: "0", bottom: "calc(12px + env(safe-area-inset-bottom))", width: "fit-content", maxWidth: "calc(100vw - 24px)", boxSizing: "border-box", margin: "0 auto", padding: "4px 4px 4px 18px", display: "flex", alignItems: "center", gap: "8px", borderRadius: "14px", background: "#fff", color: "#14181f", border: "1px solid #c9ced8", boxShadow: "0 6px 24px rgb(0 0 0 / .18)", fontSize: "15px", lineHeight: "1.4", textAlign: "left" });
    bar.setAttribute("role", "status");
    const text = make("p", `${words.shown} `, { margin: "0", padding: "6px 0", color: "inherit", font: "inherit", maxWidth: "none" });
    const always = make("button", words.always, { ...flat, padding: "0 4px", fontWeight: "700", textDecoration: "underline", textUnderlineOffset: "3px" });
    const close = make("button", "×", { ...flat, minWidth: "44px", padding: "0", fontSize: "22px" });
    always.type = close.type = "button";
    close.setAttribute("aria-label", words.close);
    always.addEventListener("click", () => {
      write(`${page}.keep`, "; Max-Age=15552000");
      text.textContent = words.done;
      close.focus();
    });
    close.addEventListener("click", () => bar.remove());
    text.append(always, ` ${words.cookie}`);
    bar.append(text, close);
    document.body.append(bar);
  };
  addEventListener("DOMContentLoaded", show);
})();
