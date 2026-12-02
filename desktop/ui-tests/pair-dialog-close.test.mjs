// The Pair a phone dialog ends the agent's live QR on every way of closing it, and offers only lifetimes the agent allows
// (a pairing QR lives at most 300 s: FR-17).
//
//   node --test desktop/ui-tests/pair-dialog-close.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { webcrypto } from "node:crypto";
import { fileURLToPath } from "node:url";

const page = fileURLToPath(new URL("../ui-dev/harness.html", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const live = [];
afterEach(() => { for (const w of live.splice(0)) { try { w.close(); } catch { /* already closed */ } } });

/** The window on the stub core; calls lists every command the window asks of the core, with its arguments. */
async function open(view) {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errs.push("script: " + ((e.detail && e.detail.stack) || e.message).split("\n").slice(0, 3).join(" | ")));
  vc.on("error", (...a) => errs.push("console.error: " + a.join(" ").slice(0, 300)));
  const dom = await JSDOM.fromFile(page, {
    runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc,
    url: "file://" + page + "?fast=1" + (view ? "&view=" + view : ""),
    beforeParse(w) {
      w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
      w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.HTMLElement.prototype.scrollIntoView = function () {};
      Object.defineProperty(w.crypto, "subtle", { value: webcrypto.subtle, configurable: true });
      w.navigator.clipboard = { writeText: () => Promise.resolve() };
      Object.defineProperty(w, "innerWidth", { value: 1400, configurable: true, writable: true });
    },
  });
  const w = dom.window;
  live.push(w);
  for (let i = 0; i < 100 && !(w.A && w.A.ready && w.A.E.servers.length); i++) await sleep(30);
  await sleep(150);
  const calls = [];
  const E = w.A.E; const orig = E.call.bind(E);
  E.call = (name, args) => { calls.push({ name, args }); return orig(name, args); };
  return { w, d: w.document, A: w.A, calls, errs };
}

const count = (calls, name) => calls.filter((c) => c.name === name).length;
const dialog = (d) => d.querySelector(".scrim .dlg.fxpd");

/** Opens the dialog and waits until its code is drawn. */
async function openPair(ctx) {
  ctx.A.pairDialog(); await sleep(400);
  assert.ok(dialog(ctx.d), "the pairing dialog is open");
  assert.equal(count(ctx.calls, "close_pairing_qr"), 0, "nothing is closed while it is open");
}

test("the Done button ends the live QR once", async () => {
  const ctx = await open(); await openPair(ctx);
  const done = [...dialog(ctx.d).querySelectorAll(".df button")].find((b) => b.textContent.trim() === "Done");
  assert.ok(done, "the dialog has a Done button");
  done.click(); await sleep(100);
  assert.equal(dialog(ctx.d), null, "the dialog is closed");
  assert.equal(count(ctx.calls, "close_pairing_qr"), 1);
});

test("Escape ends the live QR once", async () => {
  const ctx = await open(); await openPair(ctx);
  ctx.d.dispatchEvent(new ctx.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await sleep(100);
  assert.equal(dialog(ctx.d), null, "the dialog is closed");
  assert.equal(count(ctx.calls, "close_pairing_qr"), 1);
});

test("a click on the backdrop ends the live QR once", async () => {
  const ctx = await open(); await openPair(ctx);
  const scrim = dialog(ctx.d).closest(".scrim");
  scrim.dispatchEvent(new ctx.w.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  await sleep(100);
  assert.equal(dialog(ctx.d), null, "the dialog is closed");
  assert.equal(count(ctx.calls, "close_pairing_qr"), 1);
});

test("the lifetime choices are 2 and 5 minutes", async () => {
  const ctx = await open("settings"); const { A, d } = ctx;
  d.querySelector('[data-snav="Security"]').click(); await sleep(100);
  const values = [...d.querySelectorAll('[data-set="pairLife"] [data-v]')].map((b) => b.getAttribute("data-v"));
  assert.deepEqual(values, ["2", "5"]);
  assert.equal(A.E.PAIR_LIFE_DEFAULT, 5, "the default is 5 minutes");
});

test("a saved lifetime of 10 minutes asks the agent for 300 s at most", async () => {
  const ctx = await open(); const { A, calls } = ctx;
  A.S.pairLife = 10;
  await openPair(ctx);
  const asked = calls.filter((c) => c.name === "generate_pairing_code" || c.name === "generate_local_pairing_code");
  assert.ok(asked.length >= 1, "a code was asked for");
  assert.equal(asked[0].args.ttlSeconds, 300);
});

test("the default lifetime asks for 300 s and 2 minutes asks for 120 s", async () => {
  const a = await open(); a.A.S.pairLife = undefined;
  await openPair(a);
  assert.equal(a.calls.find((c) => /generate_.*pairing_code/.test(c.name)).args.ttlSeconds, 300);
  const b = await open(); b.A.S.pairLife = 2;
  await openPair(b);
  assert.equal(b.calls.find((c) => /generate_.*pairing_code/.test(c.name)).args.ttlSeconds, 120);
});
