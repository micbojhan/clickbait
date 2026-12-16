const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "..", "background.js"), "utf8");

function setup(handler) {
  let messageListener;
  let headersListener;
  let beforeListener;
  let requestId = 0;
  let installedListener;
  let alarmListener;
  let now = 1_000_000;
  const storage = {};
  const requests = [];
  const logs = [];
  const removed = [];
  class Clock extends Date { static now() { return now; } }
  const chrome = {
    runtime: {
      id: "extension-id",
      onMessage: { addListener(listener) { messageListener = listener; } },
      onInstalled: { addListener(listener) { installedListener = listener; } }
    },
    webRequest: {
      onBeforeRequest: { addListener(listener) { beforeListener = listener; } },
      onHeadersReceived: { addListener(listener) { headersListener = listener; } }
    },
    storage: { local: {
      async get(key) { return { [key]: structuredClone(storage[key]) }; },
      async set(items) { Object.assign(storage, structuredClone(items)); },
      async remove(key) { delete storage[key]; }
    } },
    alarms: { onAlarm: { addListener(listener) { alarmListener = listener; } }, async create() {} },
    scripting: {
      async getRegisteredContentScripts() { return [{ id: "site-dr.dk", js: ["content.js"] }, { id: "unrelated", js: ["other.js"] }]; },
      async unregisterContentScripts({ ids }) { removed.push(...ids); }
    }
  };
  const fakeFetch = async (url, options) => {
    requests.push({ url, options });
    const details = { url, initiator: "chrome-extension://extension-id", requestId: String(++requestId) };
    beforeListener(details);
    const response = await handler(url, options);
    if (response.location) {
      const emit = () => headersListener({
        ...details, statusCode: 301, responseHeaders: [{ name: "Location", value: response.location }]
      });
      if (response.delayedHeaders) setTimeout(emit, 20);
      else emit();
    }
    return response;
  };
  runInNewContext(source, {
    chrome, URL, DOMException, AbortController, setTimeout, clearTimeout, fetch: fakeFetch, Date: Clock,
    console: { debug(...args) { logs.push(args); }, error(...args) { logs.push(args); } }
  });
  const sender = { id: "extension-id", tab: { id: 1 }, url: "https://ekstrabladet.dk/" };
  function send(message, from = sender) {
    return new Promise((resolve) => messageListener({ sessionId: "session", ...message }, from, resolve));
  }
  return {
    send, requests, storage, removed, logs,
    tick(milliseconds) { now += milliseconds; },
    installed: installedListener,
    alarm: alarmListener
  };
}

test("follows same-origin redirects without credentials and rejects cross-origin redirects", async () => {
  const env = setup(async (url) => {
    if (url.endsWith("/old")) return { type: "opaqueredirect", location: "/new" };
    if (url.endsWith("/unsafe")) return { type: "opaqueredirect", location: "https://other.example/target" };
    return { ok: true, text: async () => "<head>Article</head>" };
  });
  const result = await env.send({ type: "article", url: "https://ekstrabladet.dk/old" });
  assert.equal(result.html, "<head>Article</head>");
  assert.deepEqual(env.requests.map((request) => request.url), ["https://ekstrabladet.dk/old", "https://ekstrabladet.dk/new"]);
  for (const request of env.requests) {
    assert.equal(request.options.credentials, "omit");
    assert.equal(request.options.redirect, "manual");
  }
  const unsafe = await env.send({ type: "article", url: "https://ekstrabladet.dk/unsafe" });
  assert.match(unsafe.failure, /andet website/);
  assert.equal(env.requests.some((request) => request.url.includes("other.example")), false);
});

test("redirect loops and unverifiable redirects are reported", async () => {
  const env = setup(async (url) => url.endsWith("/loop")
    ? { type: "opaqueredirect", location: "/loop" }
    : { type: "opaqueredirect" });
  assert.match((await env.send({ type: "article", url: "https://ekstrabladet.dk/loop" })).failure, /løkke/);
  assert.match((await env.send({ type: "article", url: "https://ekstrabladet.dk/unknown" })).failure, /kunne ikke læses/);
});

test("waits for delayed redirect headers before following a verified same-origin target", async () => {
  const env = setup(async (url) => url.endsWith("/old")
    ? { type: "opaqueredirect", location: "/new", delayedHeaders: true }
    : { ok: true, text: async () => "updated article" });
  const result = await env.send({ type: "article", url: "https://ekstrabladet.dk/old" });
  assert.equal(result.html, "updated article");
  assert.deepEqual(env.requests.map((request) => request.url), ["https://ekstrabladet.dk/old", "https://ekstrabladet.dk/new"]);
});

test("concurrent requests to the same URL keep their redirect responses separate", async () => {
  let release;
  let count = 0;
  const env = setup(async (url) => {
    if (!url.endsWith("/old")) return { ok: true, text: async () => url };
    count++;
    if (count === 1) {
      await new Promise((resolve) => { release = resolve; });
      return { type: "opaqueredirect", location: "/one" };
    }
    return { type: "opaqueredirect", location: "/two" };
  });
  const first = env.send({ type: "article", url: "https://ekstrabladet.dk/old", sessionId: "first" });
  const second = env.send({ type: "article", url: "https://ekstrabladet.dk/old", sessionId: "second" });
  await new Promise(setImmediate);
  assert.equal(count, 1);
  release();
  assert.equal((await first).html, "https://ekstrabladet.dk/one");
  assert.equal((await second).html, "https://ekstrabladet.dk/two");
});

test("reuses cached metadata for one hour and bounds concurrent cache writes", async () => {
  const env = setup(async () => ({ ok: true, text: async () => "fresh html" }));
  const metadata = { title: "Titel", description: "Beskrivelse", source: "metadata", articleTitle: "", author: "", published: "" };
  const url = "https://ekstrabladet.dk/one";
  await Promise.all(Array.from({ length: 205 }, (_, i) =>
    env.send({ type: "cache-metadata", url: `https://ekstrabladet.dk/${i}`, metadata })));
  assert.equal(Object.keys(env.storage.articleMetadataCache).length, 200);
  await env.send({ type: "cache-metadata", url, metadata });
  const cached = await env.send({ type: "article", url });
  assert.equal(cached.metadata.title, "Titel");
  assert.equal(env.requests.length, 0);
  env.tick(60 * 60 * 1000);
  env.alarm({ name: "expireArticleMetadata" });
  const expired = await env.send({ type: "article", url });
  assert.equal(expired.html, "fresh html");
  assert.equal(env.requests.length, 1);
  assert.equal(env.storage.articleMetadataCache, undefined);
});

test("older cached metadata is refreshed so additional article details appear", async () => {
  const env = setup(async () => ({ ok: true, text: async () => "updated html" }));
  const url = "https://ekstrabladet.dk/old";
  env.storage.articleMetadataCache = {
    [url]: { savedAt: 1_000_000, metadata: { title: "Titel", description: "", source: "metadata" } }
  };
  assert.equal((await env.send({ type: "article", url })).html, "updated html");
  assert.equal(env.requests.length, 1);
});

test("rejects foreign senders, unrelated article URLs, and malformed cache data", async () => {
  const env = setup(async () => { throw new Error("unexpected request"); });
  for (const result of [
    await env.send({ type: "article", url: "https://example.com/secret" }),
    await env.send({ type: "article", url: "https://ekstrabladet.dk/a" }, { id: "foreign", tab: { id: 1 }, url: "https://ekstrabladet.dk/" }),
    await env.send({ type: "cache-metadata", url: "https://ekstrabladet.dk/a", metadata: { title: "bad" } })
  ]) assert.match(result.failure, /kunne ikke hentes/);
  assert.equal(env.requests.length, 0);
});

test("disabling a session aborts its in-flight request", async () => {
  const env = setup((url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  const request = env.send({ type: "article", url: "https://ekstrabladet.dk/a" });
  await new Promise(setImmediate);
  const cancelled = await env.send({ type: "cancel" });
  assert.equal(cancelled.cancelled, true);
  assert.match((await request).failure, /kunne ikke hentes/);
});

test("cancelling one tab does not cancel another tab requesting the same URL", async () => {
  let count = 0;
  const env = setup((url, options) => {
    count++;
    if (count === 1) return new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    return Promise.resolve({ ok: true, text: async () => "second tab" });
  });
  const first = env.send({ type: "article", url: "https://ekstrabladet.dk/a", sessionId: "first" });
  const second = env.send({ type: "article", url: "https://ekstrabladet.dk/a", sessionId: "second" });
  await new Promise(setImmediate);
  await env.send({ type: "cancel", sessionId: "first" });
  assert.match((await first).failure, /kunne ikke hentes/);
  assert.equal((await second).html, "second tab");
});

test("removes registrations from the previous extension version only", async () => {
  const env = setup(async () => ({}));
  env.installed();
  await new Promise(setImmediate);
  assert.deepEqual(env.removed, ["site-dr.dk"]);
});
