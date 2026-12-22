// Sets the theme kept by enhance.js before anything is drawn, so a page never shows the other
// theme first: the one script that is not deferred. enhance.js reads it back from <html>.
"use strict";
(function () {
  var t = null;
  try { t = localStorage.getItem("cb-theme"); } catch (e) { t = null; }
  if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
})();
