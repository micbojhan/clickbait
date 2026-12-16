const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "..", "popup.js"), "utf8");
const manifest = JSON.parse(readFileSync(join(__dirname, "..", "manifest.json"), "utf8"));

async function setup({ url = "https://ekstrabladet.dk/", registered = false, grant = true, restoreError, declaredHosts = manifest.optional_host_permissions } = {}) {
  const elements = Object.fromEntries(["site", "status", "toggle"].map((id) => [id, {
    textContent: "",
    disabled: true,
    addEventListener(type, listener) { this.listener = listener; }
  }]));
  const calls = [];
  const chrome = {
    runtime: { getManifest: () => ({ optional_host_permissions: declaredHosts }) },
    tabs: {
      async query(query) {
        return query.url ? [{ id: 42, url }, { id: 43, url }] : [{ id: 42, url }];
      }
    },
    permissions: {
      async request(options) { calls.push(["request", options.origins[0]]); return grant; },
      async remove(options) { calls.push(["remove", options.origins[0]]); return true; }
    },
    scripting: {
      async getRegisteredContentScripts() { return registered ? [{ id: "site-ekstrabladet.dk" }] : []; },
      async registerContentScripts(scripts) { calls.push(["register", scripts[0]]); },
      async unregisterContentScripts(options) { calls.push(["unregister", options.ids[0]]); },
      async executeScript(options) {
        calls.push([options.func ? "restore" : "execute", options.target.tabId]);
        if (options.func && options.target.tabId === 42 && restoreError) throw new Error(restoreError);
        if (options.func) options.func();
      }
    }
  };
  const errors = [];
  runInNewContext(source, {
    chrome,
    document: { getElementById(id) { return elements[id]; } },
    URL,
    console: { error(...args) { errors.push(args); } }
  });
  await new Promise(setImmediate);
  return { elements, calls, errors };
}

test("enables only the selected hostname after permission is granted", async () => {
  const { elements, calls } = await setup({ url: "https://www.ekstrabladet.dk/" });
  assert.equal(elements.toggle.disabled, false);
  await elements.toggle.listener();
  assert.equal(calls[0][0], "request");
  assert.equal(calls[0][1], "https://www.ekstrabladet.dk/*");
  assert.equal(calls[1][0], "register");
  assert.equal(calls[1][1].id, "site-www.ekstrabladet.dk");
  assert.equal(calls[1][1].matches[0], "https://www.ekstrabladet.dk/*");
  assert.equal(calls[1][1].persistAcrossSessions, true);
  assert.equal(calls[2][0], "execute");
  assert.match(elements.status.textContent, /Aktiveret/);
});

test("enables Berlingske independently and only for its selected hostname", async () => {
  const { elements, calls } = await setup({ url: "https://www.berlingske.dk/" });
  assert.equal(elements.toggle.disabled, false);
  await elements.toggle.listener();
  assert.equal(calls[0][1], "https://www.berlingske.dk/*");
  assert.equal(calls[1][1].id, "site-www.berlingske.dk");
  assert.equal(calls[1][1].matches[0], "https://www.berlingske.dk/*");
});

test("enables each additional site only on the selected hostname", async () => {
  const sites = [
    "https://politiken.dk/", "https://jyllands-posten.dk/", "https://www.bt.dk/",
    "https://www.dr.dk/", "https://tv2.dk/", "https://www.weekendavisen.dk/"
  ];
  for (const url of sites) {
    const { elements, calls } = await setup({ url });
    await elements.toggle.listener();
    assert.equal(calls[0][1], `${url}*`);
    assert.equal(calls[1][1].id, `site-${new URL(url).hostname}`);
    assert.equal(calls[1][1].matches[0], `${url}*`);
  }
});

test("disabling Berlingske leaves other site registrations and permissions alone", async () => {
  const { elements, calls } = await setup({ url: "https://www.berlingske.dk/", registered: true });
  await elements.toggle.listener();
  assert.deepEqual(calls, [
    ["unregister", "site-www.berlingske.dk"],
    ["restore", 42],
    ["restore", 43],
    ["remove", "https://www.berlingske.dk/*"]
  ]);
});

test("denied permission does not register or inject a script", async () => {
  const { elements, calls } = await setup({ grant: false });
  await elements.toggle.listener();
  assert.deepEqual(calls, [["request", "https://ekstrabladet.dk/*"]]);
  assert.match(elements.status.textContent, /ikke givet/);
  assert.equal(elements.toggle.disabled, false);
});

test("disabling unregisters, restores open pages and removes permission", async () => {
  const { elements, calls } = await setup({ registered: true });
  await elements.toggle.listener();
  assert.deepEqual(calls, [
    ["unregister", "site-ekstrabladet.dk"],
    ["restore", 42],
    ["restore", 43],
    ["remove", "https://ekstrabladet.dk/*"]
  ]);
  assert.equal(elements.status.textContent, "Ikke aktiveret");
});

test("disabling succeeds when a tab has no content script", async () => {
  const { elements, errors } = await setup({ registered: true });
  await elements.toggle.listener();
  assert.equal(elements.status.textContent, "Ikke aktiveret");
  assert.equal(errors.length, 0);
});

test("disabling reports restoration errors but still removes permission", async () => {
  const { elements, calls, errors } = await setup({ registered: true, restoreError: "Unexpected error" });
  await elements.toggle.listener();
  assert.match(elements.status.textContent, /Genindlæs/);
  assert.equal(errors.length, 1);
  assert.deepEqual(calls.at(-1), ["remove", "https://ekstrabladet.dk/*"]);
  assert.equal(elements.toggle.disabled, false);
});

test("other websites cannot be enabled", async () => {
  for (const url of ["https://ekstrabladet.dk.example.com/", "https://berlingske.dk.example.com/", "https://tv2.dk.example.com/", "http://www.berlingske.dk/"]) {
    const { elements, calls } = await setup({ url });
    assert.equal(elements.toggle.disabled, true);
    assert.match(elements.status.textContent, /ikke understøttet/);
    assert.deepEqual(calls, []);
  }
});

test("an outdated manifest explains how to restore a missing permission", async () => {
  const { elements, calls } = await setup({ url: "https://www.dr.dk/", declaredHosts: [] });
  assert.equal(elements.toggle.disabled, true);
  assert.match(elements.status.textContent, /Genindlæs udvidelsen/);
  assert.deepEqual(calls, []);
});

test("a custom port is not included in the Chrome host match pattern", async () => {
  const { elements, calls } = await setup({ url: "https://www.dr.dk:8443/" });
  await elements.toggle.listener();
  assert.equal(calls[0][1], "https://www.dr.dk/*");
  assert.equal(calls[1][1].matches[0], "https://www.dr.dk/*");
});
