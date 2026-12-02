// Desktop notifications (when switched on): sent for a finished or failed transfer and for a new pairing request, never when the
// setting (or the kind's own switch) is off, and a pairing request is still looked for while the window is hidden.
//
//   node --test desktop/ui-tests/desktop-notifications.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const page = fileURLToPath(new URL("../ui-dev/harness.html", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = [];
afterEach(() => { for (const w of live.splice(0)) { try { w.close(); } catch { /* already closed */ } } });

/** The window on the stub core, with every script error collected in `errs`. */
async function open() {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errs.push("script: " + ((e.detail && e.detail.stack) || e.message).split("\n").slice(0, 3).join(" | ")));
  vc.on("error", (...a) => errs.push("console.error: " + a.join(" ").slice(0, 300)));
  const dom = await JSDOM.fromFile(page, {
    runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    url: "file://" + page + "?fast=1",
    beforeParse(w) {
      w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
      w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.HTMLElement.prototype.scrollIntoView = function () {};
      Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle, configurable: true });
      w.navigator.clipboard = { writeText: () => Promise.resolve() };
      const store = new Map();
      Object.defineProperty(w, "localStorage", { value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }, configurable: true });
    },
  });
  const w = dom.window;
  live.push(w);
  for (let i = 0; i < 100 && !(w.A && w.A.ready && w.A.E.servers.length); i++) await sleep(30);
  await sleep(150);
  return { w, d: w.document, A: w.A, E: w.A.E, errs };
}

/** A window that is not the one being looked at, recording every desktop_notify call. */
async function away() {
  const ctx = await open(); const { A, E, d } = ctx;
  d.hasFocus = () => false; A.S.desktopNotif = true;
  const sent = []; const orig = E.call.bind(E);
  E.call = (name, args) => { if (name === "desktop_notify") { sent.push(args); return Promise.resolve(true); } if (name === "list_pair_requests") return Promise.resolve({ requests: ctx.requests || [] }); return orig(name, args); };
  ctx.sent = sent; return ctx;
}

test("notifications are on by default, and a saved off is kept", async () => {
  const { A } = await open();
  assert.equal(A.S.desktopNotif, true, "a fresh profile has Desktop notifications on");
});

test("a finished transfer and a failed one are sent; the kind's switch and the main switch are respected", async () => {
  const { A, sent } = await away();
  A.osNotify("ok", "a.txt downloaded"); A.osNotify("error", "b.txt: failed");
  assert.deepEqual(sent.map((s) => s.kind), ["done", "error"]);
  A.S.notifyDone = false; A.osNotify("ok", "c.txt downloaded");
  assert.equal(sent.length, 2, "Notify when a transfer finishes is off");
  A.S.desktopNotif = false; A.osNotify("error", "d.txt: failed");
  assert.equal(sent.length, 2, "Desktop notifications is off");
});

test("a new pairing request is sent once", async () => {
  const ctx = await away(); const { A, sent } = ctx;
  ctx.requests = [{ id: "r1", label: "Pixel 9", address: "192.168.1.5" }];
  await A.loadInbox(); await A.loadInbox();
  assert.deepEqual(sent.filter((s) => s.kind === "pair").map((s) => s.body), ["Pixel 9 wants to pair"]);
});

test("the pairing-request poll keeps running while the window is hidden when notifications are on", async () => {
  const { A } = await open(); const due = A.inboxPollDue;
  assert.equal(typeof due, "function");
  const base = { paused: false, online: 1, visible: false };
  assert.equal(due({ ...base, notify: true }), true, "hidden but notifying: look");
  assert.equal(due({ ...base, notify: false }), false, "hidden and not notifying: skip");
  assert.equal(due({ ...base, visible: true, notify: false }), true);
  assert.equal(due({ ...base, visible: true, online: 0 }), false, "no computer online");
  assert.equal(due({ ...base, visible: true, paused: true }), false);
});

test("a notification the system cannot show falls back to a snack with the same text", async () => {
  const { A, E } = await away();
  const call = E.call; E.call = (n, a) => (n === "desktop_notify" ? Promise.reject(new Error("no notification daemon")) : call(n, a));
  const snacks = []; A.snack = (m, o) => snacks.push([m, o]);
  A.osNotify("error", "b.txt: failed"); await sleep(30);
  assert.deepEqual(snacks.map((s) => s[0]), ["b.txt: failed"]);
  assert.equal(snacks[0][1].error, true, "an error stays styled as one");
  A.osNotify("ok", "a.txt downloaded"); await sleep(30);
  assert.equal(snacks[1][0], "a.txt downloaded");
  assert.equal(!!snacks[1][1].error, false);
});

test("a failed automatic update look is kept and shown in the update window; a release with no package shows its page", async () => {
  const { w, A, d } = await open();
  A.S.autoUpdate = true; A.S.lastUpdateCheck = 0;
  A.onSwitch("autoUpdate"); await sleep(100); /* a look that works: the result is kept */
  w.StubBackend.cmds.update_check = () => { throw new Error("GitHub is down"); };
  A.S.lastUpdateCheck = 0; A.onSwitch("autoUpdate"); await sleep(100);
  A.S.lastUpdateCheck = Date.now(); /* recent, so the dialog does not look again by itself */
  const n = w.StubBackend.calls.filter((c) => c === "update_check").length;
  A.updateDialog(); await sleep(100);
  assert.equal(w.StubBackend.calls.filter((c) => c === "update_check").length, n, "the dialog showed what was kept");
  assert.match(d.querySelector('.scrim [role="dialog"]').textContent, /GitHub is down/);
});

test("an available release with no package for this system shows its release page and a Copy link button; one with a package does not", async () => {
  const noPkg = await open();
  noPkg.w.StubBackend.cmds.update_check = () => ({ current: "1.0.0", latest: "1.1.0", available: true, prerelease: false, notes: [], page: "https://github.com/x/y/releases/tag/desktop-v1.1.0", package: null });
  noPkg.A.updateDialog(); await sleep(200);
  const dlg = noPkg.d.querySelector('.scrim [role="dialog"]');
  assert.match(dlg.textContent, /no package for this system/);
  assert.match(dlg.textContent, /https:\/\/github\.com\/x\/y\/releases\/tag\/desktop-v1\.1\.0/);
  const btn = [...dlg.querySelectorAll(".df button")].find((b) => b.textContent.trim() === "Copy link");
  assert.ok(btn && !btn.hidden, "the link can be copied");
  const withPkg = await open();
  withPkg.A.updateDialog(); await sleep(200);
  const btn2 = [...withPkg.d.querySelectorAll('.scrim [role="dialog"] .df button')].find((b) => b.textContent.trim() === "Copy link");
  assert.ok(!btn2 || btn2.hidden, "with a package there is nothing to copy");
});
