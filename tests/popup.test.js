const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "..", "popup.js"), "utf8");

const manifest = JSON.parse(readFileSync(join(__dirname, "..", "manifest.json"), "utf8"));

async function setup({ url = "https://ekstrabladet.dk/", disabled = false, permission = true, executeError, storageAvailable = true, hostPermissions = manifest.host_permissions } = {}) {
  const elements = Object.fromEntries(["site", "status", "toggle"].map((id) => [id, {
    textContent: "", disabled: true,
    addEventListener(type, listener) { this.listener = listener; }
  }]));
  const calls = [];
  const key = `disabled:${new URL(url).hostname}`;
  const values = disabled ? { [key]: true } : {};
  const chrome = {
    runtime: { getManifest: () => ({ host_permissions: hostPermissions }) },
    tabs: { async query(query) { return query.url ? [{ id: 42, url }, { id: 43, url }] : [{ id: 42, url }]; } },
    permissions: { async contains() { return permission; } },
    storage: { local: {
      async get(name) { return { [name]: values[name] }; },
      async set(items) { Object.assign(values, items); calls.push(["set", Object.keys(items)[0]]); },
      async remove(name) { delete values[name]; calls.push(["remove", name]); }
    } },
    scripting: { async executeScript(options) {
      calls.push([options.func ? "stop" : "start", options.target.tabId]);
      if (executeError && options.target.tabId === 42) throw new Error(executeError);
      if (options.func) options.func();
    } }
  };
  if (!storageAvailable) delete chrome.storage;
  const errors = [];
  runInNewContext(source, {
    chrome, URL,
    document: { getElementById(id) { return elements[id]; } },
    console: { error(...args) { errors.push(args); } }
  });
  await new Promise(setImmediate);
  return { elements, calls, errors, values };
}

test("supported sites are enabled by default and can be disabled on all open tabs", async () => {
  for (const url of [
    "https://ekstrabladet.dk/", "https://www.berlingske.dk/", "https://www.bt.dk/",
    "https://www.dr.dk/", "https://tv2.dk/", "https://politiken.dk/",
    "https://jyllands-posten.dk/", "https://www.weekendavisen.dk/"
  ]) {
    const { elements, calls, values } = await setup({ url });
    assert.match(elements.status.textContent, /Aktiveret/);
    await elements.toggle.listener();
    const key = `disabled:${new URL(url).hostname}`;
    assert.equal(values[key], true);
    assert.deepEqual(calls, [["set", key], ["stop", 42], ["stop", 43]]);
    assert.equal(elements.status.textContent, "Ikke aktiveret");
  }
});

test("a disabled site can be re-enabled across open tabs", async () => {
  const { elements, calls, values } = await setup({ disabled: true });
  assert.equal(elements.status.textContent, "Ikke aktiveret");
  await elements.toggle.listener();
  assert.deepEqual(calls, [["remove", "disabled:ekstrabladet.dk"], ["start", 42], ["start", 43]]);
  assert.equal(values["disabled:ekstrabladet.dk"], undefined);
  assert.match(elements.status.textContent, /Aktiveret/);
});

test("failed tab updates are reported without losing the saved setting", async () => {
  const { elements, errors, values } = await setup({ executeError: "Closed tab" });
  await elements.toggle.listener();
  assert.equal(values["disabled:ekstrabladet.dk"], true);
  assert.match(elements.status.textContent, /Genindlæs/);
  assert.equal(errors.length, 1);
});

test("unsupported sites and withheld access cannot be toggled", async () => {
  for (const url of ["https://tv2.dk.example.com/", "http://www.dr.dk/"]) {
    const { elements } = await setup({ url });
    assert.equal(elements.toggle.disabled, true);
    assert.match(elements.status.textContent, /ikke understøttet/);
  }
  const { elements } = await setup({ permission: false });
  assert.equal(elements.toggle.disabled, true);
  assert.match(elements.status.textContent, /Tillad adgang/);
});

test("an outdated manifest or missing storage reports that the extension must be reloaded", async () => {
  for (const options of [{ hostPermissions: [] }, { storageAvailable: false }]) {
    const { elements, errors, calls } = await setup({ url: "https://www.bt.dk/", ...options });
    assert.equal(elements.toggle.disabled, true);
    assert.match(elements.status.textContent, /Genindlæs den på chrome:\/\/extensions/);
    assert.equal(errors.length, 0);
    assert.deepEqual(calls, []);
  }
});
