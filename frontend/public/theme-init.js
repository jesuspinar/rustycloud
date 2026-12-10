/*
 * Applies the light or dark appearance before the first paint (feature 003, research R2).
 *
 * Loaded from <head> as a blocking classic script, because the app bundle is a module and runs
 * too late, and the Content Security Policy forbids inline scripts. Twin of
 * src/lib/appearance.ts: both MUST follow the table in contract C2
 * (specs/003-dark-mode-settings/contracts/appearance.md), which tests/appearance-cases.ts
 * checks against both. This script only reads the choice; it never writes it.
 */
(function () {
  var dark = false;
  try {
    var choice = null;
    try {
      choice = window.localStorage.getItem("rustycloud.appearance");
    } catch (e) {
      choice = null;
    }
    if (choice === "dark") {
      dark = true;
    } else if (choice !== "light") {
      try {
        dark = typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
      } catch (e) {
        dark = false;
      }
    }
  } catch (e) {
    dark = false;
  }
  try {
    var html = document.documentElement;
    if (dark) html.classList.add("dark");
    else html.classList.remove("dark");
    html.style.colorScheme = dark ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "theme-color");
      document.head.appendChild(meta);
    }
    meta.setAttribute("content", dark ? "#0a0a0a" : "#ffffff");
  } catch (e) {
    // Never break the page over its colors.
  }
})();
