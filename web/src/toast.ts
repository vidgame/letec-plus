/** A short message at the bottom of the screen, gone after a few seconds. One at a time. Kept out of map.ts so it
 * also works when the map library could not be loaded. */
let toastTimer: number | undefined;
export function toast(text: string) {
  let box = document.getElementById("toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { box!.hidden = true; }, 6000);
}
