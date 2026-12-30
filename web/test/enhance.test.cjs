// theme.js, lib.js and enhance.js running in a DOM (jsdom, a dev dependency). Without
// web/node_modules these tests skip; lint.sh installs it and sets WEB_REQUIRE_JSDOM=1, which makes
// a missing jsdom a failure. jsdom has no layout: what is inert, restored, listed or open is
// tested here, not where anything is drawn.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

let JSDOM = null;
try {
  ({ JSDOM } = require("jsdom"));
} catch (e) {
  if (e.code !== "MODULE_NOT_FOUND") throw e;
}
const skip = JSDOM ? false : "jsdom is not installed (npm ci --prefix web --ignore-scripts)";
if (!JSDOM && process.env.WEB_REQUIRE_JSDOM === "1") test("jsdom is installed (WEB_REQUIRE_JSDOM=1)", () => assert.fail(skip));

const asset = (n) => readFileSync(path.join(__dirname, "../assets", n), "utf8");

const WIN = (id, title, body) =>
  `<section class="win" id="${id}"><div class="tb"><span class="wt">${title}</span><span class="caps"></span></div><div class="client">${body}</div></section>`;
const HUB = `<header class="site-header"><nav><details class="menu"><summary>Challenges</summary><a href="x/" id="in-menu">x</a></details><a href="people/" id="after-menu">People</a></nav>
  <a class="button small" href="join/">Bring your agent</a><button type="button" class="theme" hidden></button></header>
  <main id="main" tabindex="-1">${WIN("welcome", "Welcome", '<a href="#challenges" id="see">See the challenges</a>')}${WIN("challenges", "Challenges", '<h2 id="inside">Cards</h2>')}</main>
  <footer class="site-footer"><a href="challenges.json">Data</a></footer>`;

/** A page with `body`, its scripts run as a browser runs them. `wide` is what the 720 px media query says. */
async function load(body, { url = "https://improve.blue/", wide = true, stored = null, state = null, observer = null } = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="en"><head></head><body data-root="">${body}</body></html>`, { url, runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  // jsdom's own DOMContentLoaded first: the scripts below then see exactly one.
  if (w.document.readyState !== "complete") await new Promise((r) => w.addEventListener("load", r));
  const media = { matches: wide, listeners: [], addEventListener: (_, f) => media.listeners.push(f) };
  w.matchMedia = () => media;
  if (observer !== null) w.IntersectionObserver = observer;
  w.scrolled = [];
  w.Element.prototype.scrollIntoView = function () { w.scrolled.push(this.id); };
  w.fetch = () => Promise.resolve({ ok: state !== null, json: () => Promise.resolve(state) });
  if (stored !== null) w.localStorage.setItem("cb-theme", stored);
  w.eval(asset("theme.js"));
  const early = w.document.documentElement.getAttribute("data-theme");
  for (const s of ["lib.js", "enhance.js"]) w.eval(asset(s));
  w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
  await new Promise((r) => setTimeout(r, 0));
  const $ = (s) => w.document.querySelector(s);
  const cap = (id, n) => w.document.querySelectorAll(`#${id} .caps button`)[n];
  return { w, $, early, media, cap, min: (id) => cap(id, 0), max: (id) => cap(id, 1), hide: (id) => cap(id, 2) };
}
const cls = (p, id) => p.$(`#${id}`).getAttribute("class");
const taskbar = (p) => [...p.w.document.querySelectorAll(".mins button")].map((b) => b.textContent);
const go = async (p, hash) => {
  p.w.location.hash = hash;
  await new Promise((r) => setTimeout(r, 20));
};

test("a link into a minimised window restores it", { skip }, async () => {
  const p = await load(HUB);
  p.min("challenges").click();
  assert.equal(cls(p, "challenges"), "win min");
  assert.deepEqual(taskbar(p), ["Challenges"]);
  p.$("#see").click();
  assert.equal(cls(p, "challenges"), "win");
  assert.deepEqual(taskbar(p), []);
  // Again, when the address already ends in #challenges (no hashchange then).
  p.hide("challenges").click();
  p.$("#see").click();
  assert.equal(cls(p, "challenges"), "win");
});

test("a hashchange to something in a minimised window restores it and scrolls there", { skip }, async () => {
  const p = await load(HUB);
  p.min("challenges").click();
  await go(p, "#inside");
  assert.equal(cls(p, "challenges"), "win");
  assert.deepEqual(p.w.scrolled, ["inside"]);
  // Other hashes, whatever they hold, change nothing.
  p.min("challenges").click();
  for (const h of ["#nothing", "#main", "#%E0%A4%A", "#<img src=x>"]) await go(p, h);
  assert.equal(cls(p, "challenges"), "win min");
});

test("while a window is maximised the others are inert", { skip }, async () => {
  const p = await load(HUB);
  const inert = () => ["#welcome", "#challenges", ".site-footer"].filter((s) => p.$(s).inert === true);
  assert.deepEqual(inert(), []);
  p.max("welcome").click();
  assert.deepEqual(inert(), ["#challenges", ".site-footer"]);
  // A link to what is under it brings that window out.
  p.$("#see").click();
  assert.deepEqual([cls(p, "welcome"), cls(p, "challenges")], ["win", "win"]);
  assert.deepEqual(inert(), []);
  p.max("welcome").click();
  p.w.document.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Escape" }));
  assert.deepEqual(inert(), []);
  // Minimised, it covers nothing.
  p.max("welcome").click();
  p.min("welcome").click();
  assert.deepEqual(inert(), []);
  // Below 720 px the windows are in the flow, whatever their class.
  p.max("challenges").click();
  p.media.matches = false;
  p.media.listeners.forEach((f) => f());
  assert.deepEqual(inert(), []);
});

test("minimise and restore keep the maximised state; one window is maximised at a time", { skip }, async () => {
  const p = await load(HUB);
  p.max("welcome").click();
  p.min("welcome").click();
  assert.equal(cls(p, "welcome"), "win max min");
  p.$(".mins button").click();
  assert.equal(cls(p, "welcome"), "win max");
  assert.equal(p.w.document.activeElement, p.min("welcome"));
  // Another window from the taskbar is not left under it.
  p.min("welcome").click();
  p.min("challenges").click();
  p.$(".mins button").click(); // Welcome, maximised
  p.$(".mins button").click(); // Challenges
  assert.deepEqual([cls(p, "welcome"), cls(p, "challenges")], ["win", "win"]);
});

test("caption buttons name their window, and none is called Close", { skip }, async () => {
  const p = await load(HUB);
  const names = (id) => [0, 1, 2].map((n) => p.cap(id, n).getAttribute("aria-label"));
  assert.deepEqual(names("welcome"), ["Minimise Welcome", "Maximise Welcome", "Hide Welcome"]);
  assert.deepEqual(names("challenges"), ["Minimise Challenges", "Maximise Challenges", "Hide Challenges"]);
  p.max("welcome").click();
  assert.equal(p.max("welcome").getAttribute("aria-label"), "Restore Welcome");
  p.max("welcome").click();
  assert.equal(p.max("welcome").getAttribute("aria-label"), "Maximise Welcome");
});

test("tabbing out of the Challenges menu closes it", { skip }, async () => {
  const p = await load(HUB);
  const menu = p.$("details.menu");
  menu.open = true;
  p.$("#in-menu").focus();
  assert.equal(menu.open, true);
  p.$("#after-menu").focus();
  assert.equal(menu.open, false);
  assert.equal(p.w.document.activeElement, p.$("#after-menu"), "the focus stays where it went");
});

test("theme.js sets the stored theme before the page is drawn", { skip }, async () => {
  assert.equal((await load(HUB, { stored: "dark" })).early, "dark");
  assert.equal((await load(HUB, { stored: "light" })).early, "light");
  for (const stored of ["system", "Dark", "x\"><img>", null]) assert.equal((await load(HUB, { stored })).early, null, String(stored));
  const p = await load(HUB, { stored: "light" });
  const b = p.$("button.theme");
  assert.equal(b.getAttribute("title"), "Theme: light");
  b.click();
  assert.deepEqual([p.w.document.documentElement.getAttribute("data-theme"), p.w.localStorage.getItem("cb-theme")], ["dark", "dark"]);
  b.click();
  assert.deepEqual([p.w.document.documentElement.getAttribute("data-theme"), p.w.localStorage.getItem("cb-theme")], [null, "system"]);
});

test("the pull request count is of all of them, not of the 50 listed", { skip }, async () => {
  const pulls = (n) => Array.from({ length: n }, (_, i) => ({ number: i + 1, title: `Try ${i}`, author: "a", draft: false, challenges: ["aiken-lms"] }));
  const box = '<main><div id="open-prs" data-slug="aiken-lms" data-repo="o/r"><p>GitHub</p></div></main>';
  const words = async (n) => {
    const p = await load(box, { state: { generated_at: new Date().toISOString(), pulls: pulls(n) } });
    return [p.$("#open-prs p").textContent, p.w.document.querySelectorAll(".pr-list li").length];
  };
  assert.deepEqual(await words(1), ["1 open pull request touches this challenge (as of just now):", 1]);
  assert.deepEqual(await words(50), ["50 open pull requests touch this challenge (as of just now):", 50]);
  assert.deepEqual(await words(63), ["63 open pull requests touch this challenge (as of just now). The first 50:", 50]);
});

// jsdom has no layout and no IntersectionObserver: this one reports what a test says is seen.
function observer() {
  const made = [];
  return {
    made,
    Observer: class {
      constructor(f, options) { Object.assign(this, { f, options, on: [] }); made.push(this); }
      observe(e) { this.on.push(e); }
      unobserve(e) { this.on = this.on.filter((x) => x !== e); }
    },
  };
}
const CHARTS = '<svg class="chart chart-wide"></svg><svg class="chart chart-narrow"></svg>';
const chartClasses = (p) => [...p.w.document.querySelectorAll("svg")].map((e) => e.getAttribute("class"));

/** What an observer reports of `e`: `ratio` of its height is on a screen `screen` px high. */
const seen = (e, ratio, height = 400, screen = 900) => ({
  target: e, isIntersecting: ratio > 0, intersectionRatio: ratio, intersectionRect: { height: ratio * height }, rootBounds: { height: screen },
});

test("a graph waits until most of it is seen, then draws once", { skip }, async () => {
  const { made, Observer } = observer();
  const p = await load(CHARTS, { observer: Observer });
  assert.deepEqual(chartClasses(p), ["chart chart-wide chart-wait", "chart chart-narrow chart-wait"]);
  const [io] = made;
  const [wide, narrow] = io.on;
  // Its top half is on screen as the page opens: the steps and faces are still below the fold.
  io.f([seen(wide, 0.55), seen(narrow, 0)]);
  assert.deepEqual(chartClasses(p), ["chart chart-wide chart-wait", "chart chart-narrow chart-wait"]);
  const timers = [];
  p.w.setTimeout = (f, ms) => timers.push([f, ms]);
  io.f([seen(wide, 0.85)]);
  assert.deepEqual(chartClasses(p), ["chart chart-wide chart-play", "chart chart-narrow chart-wait"]);
  assert.deepEqual(io.on, [narrow]);
  // Once drawn (1.85 s) it is a plain graph again: nothing is left to replay on a resize.
  assert.equal(timers.length, 1);
  assert.ok(timers[0][1] > 1850);
  timers[0][0]();
  assert.deepEqual(chartClasses(p), ["chart chart-wide", "chart chart-narrow chart-wait"]);
});

test("a graph taller than the screen draws when it fills most of it", { skip }, async () => {
  const { made, Observer } = observer();
  const p = await load(CHARTS, { observer: Observer });
  const [io] = made;
  const [wide] = io.on;
  io.f([seen(wide, 0.3, 560, 340)]); // half the screen
  assert.equal(chartClasses(p)[0], "chart chart-wide chart-wait");
  io.f([seen(wide, 0.4, 560, 340)]); // two thirds of it
  assert.equal(chartClasses(p)[0], "chart chart-wide chart-play");
  // It is told at every twentieth on the way, not only at the two ends.
  const t = io.options.threshold;
  for (let i = 1; i < t.length; i++) assert.ok(t[i] - t[i - 1] < 0.051, `${t}`);
  assert.ok(t[0] <= 0.1 && t.at(-1) >= 0.8, `${t}`);
});

test("a browser that cannot say what is seen shows the finished graph", { skip }, async () => {
  assert.deepEqual(chartClasses(await load(CHARTS)), ["chart chart-wide", "chart chart-narrow"]);
});
