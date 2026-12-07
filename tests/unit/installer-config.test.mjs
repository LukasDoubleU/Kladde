// The installer's publisher (bundle.publisher in tauri.conf.json) and the registry names that installer-hooks.nsh
// writes out by hand, because the hooks file is included before the template defines MANUFACTURER. Run: npm run test:unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const conf = JSON.parse(readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"));
const hooks = readFileSync(resolve(root, "src-tauri/windows/installer-hooks.nsh"), "utf8");

/** Software\<publisher>\<product>: how the template builds MANUPRODUCTKEY, quoted as the hooks write it. */
const key = (publisher) => `"Software\\${publisher}\\${conf.productName}"`;

test("the publisher is set, so Apps & features does not show the host of the app identifier", () => {
  assert.equal(conf.bundle.publisher, "LukasDoubleU");
});

test("the hooks name the install folder key of the publisher and of the old publisher the way the template builds it", () => {
  assert.ok(hooks.includes(key(conf.bundle.publisher)), "the key of the current publisher");
  // Before bundle.publisher the template took the second part of the identifier: io.github.lukasdoubleu.kladde.
  const old = conf.identifier.split(".")[1];
  assert.equal(old, "github");
  assert.ok(hooks.includes(key(old)), "the key of the old publisher");
  assert.ok(hooks.includes(`"$R9\\${conf.productName.toLowerCase()}.exe"`), "the exe the old install folder must hold");
});
