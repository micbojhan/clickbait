const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "..", "content.js"), "utf8");

function setup(fetch, origin = "https://ekstrabladet.dk/") {
  let visibility;
  let mutation;
  const links = [];
  const diagnostics = [];

  class Element {
    constructor(tag) {
      this.tag = tag;
      this.nodeType = 1;
      this.children = [];
      this.attributes = {};
      this.textContent = "";
      this.isConnected = true;
    }
    append(...children) {
      for (const child of children) child.parentElement = this;
      this.children.push(...children);
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
    removeAttribute(name) { delete this.attributes[name]; }
    matches(selector) {
      return this.tag === "a";
    }
    closest(selector) { return this.matches(selector) ? this : null; }
    querySelector(selector) {
      const className = selector.slice(selector.lastIndexOf(".") + 1);
      return this.children.find((child) => child.className === className) || null;
    }
    querySelectorAll() { return []; }
  }

  function addLink(href) {
    const link = new Element("a");
    const parent = new Element("article");
    parent.append(link);
    link.setAttribute("href", href);
    link.original = "Den originale overskrift";
    links.push(link);
    return link;
  }

  class FakeDOMParser {
    parseFromString(html) {
      return {
        querySelector(selector) {
          const [, attribute, expected] = selector.match(/meta\[(\w+)="([^"]+)"\]/);
          const tags = html.match(/<meta\b[^>]*>/gi) || [];
          for (const tag of tags) {
            const attrs = Object.fromEntries([...tag.matchAll(/([\w:]+)="([^"]*)"/g)]
              .map((match) => [match[1], match[2]]));
            if (attrs[attribute] === expected) {
              return { getAttribute: () => attrs.content };
            }
          }
          return null;
        }
      };
    }
  }

  const document = {
    nodeType: 9,
    documentElement: new Element("html"),
    head: new Element("head"),
    createElement: (tag) => new Element(tag),
    querySelectorAll(selector) {
      if (selector === "a[data-bag-overskriften]") {
        return links.filter((link) => link.hasAttribute("data-bag-overskriften"));
      }
      if (selector.endsWith("[href]")) {
        return links.filter((link) => link.hasAttribute("href"));
      }
      return [];
    }
  };
  class IntersectionObserver {
    constructor(callback) { visibility = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class MutationObserver {
    constructor(callback) { mutation = callback; }
    observe() {}
    disconnect() {}
  }
  const context = {
    location: new URL(origin),
    document, Node: { ELEMENT_NODE: 1, DOCUMENT_NODE: 9 },
    IntersectionObserver, MutationObserver, DOMParser: FakeDOMParser,
    URL, AbortController, setTimeout, clearTimeout, fetch,
    console: { debug(...args) { diagnostics.push(args); } }
  };
  return {
    addLink,
    start() { runInNewContext(source, context); },
    visible(link) { visibility([{ target: link, isIntersecting: true }]); },
    changed(link) { mutation([{ type: "attributes", target: link }]); },
    stop() { context.__bagOverskriften.stop(); },
    diagnostics
  };
}

function text(link, name) {
  return (link.querySelector(".bag-overskriften-info") || link.parentElement?.querySelector(".bag-overskriften-info"))
    ?.querySelector(`.bag-overskriften-${name}`)?.textContent;
}

test("keeps the original and replaces the URL fallback with article metadata", async () => {
  let options;
  const env = setup(async (url, requestOptions) => {
    options = requestOptions;
    return { ok: true, text: async () => '<head><meta property="og:title" content="Politi undersøger forhold"><meta name="description" content="Hændelse i Nysted"></head>' };
  });
  const link = env.addLink("/krimi/politi-undersoeger-forhold/12345");
  env.start();
  assert.equal(link.original, "Den originale overskrift");
  assert.equal(text(link, "title"), "Politi undersoeger forhold");
  env.visible(link);
  await new Promise(setImmediate);
  assert.equal(text(link, "title"), "Politi undersøger forhold");
  assert.equal(text(link, "description"), "Hændelse i Nysted");
  assert.equal(text(link, "label"), "Fra artiklens metadata");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "manual");
  env.stop();
  assert.equal(link.original, "Den originale overskrift");
  assert.equal(link.hasAttribute("data-bag-overskriften"), false);
  assert.equal(text(link, "title"), undefined);
});

test("failed requests keep the URL fallback; unrelated links are ignored", async () => {
  const env = setup(async () => { throw new Error("offline"); });
  const link = env.addLink("/krimi/en-historie/12345");
  const external = env.addLink("https://other.example/en-historie/12345");
  env.start();
  env.visible(link);
  await new Promise(setImmediate);
  assert.equal(text(link, "title"), "En historie");
  assert.equal(text(link, "label"), "Metadata kunne ikke hentes – ud fra artiklens link");
  assert.equal(env.diagnostics.length, 1);
  assert.equal(external.hasAttribute("data-bag-overskriften"), false);
});

test("redirects are not followed and the URL fallback explains why", async () => {
  const env = setup(async () => ({ type: "opaqueredirect", status: 0, ok: false }));
  const link = env.addLink("/krimi/gammel-artikel/12345");
  env.start();
  env.visible(link);
  await new Promise(setImmediate);
  assert.equal(text(link, "title"), "Gammel artikel");
  assert.equal(text(link, "label"), "Artiklen er flyttet – ud fra artiklens link");
  assert.equal(env.diagnostics.length, 0);
  env.stop();
});

test("a failed request without a usable slug still shows a failure", async () => {
  const env = setup(async () => ({ ok: false, status: 503 }));
  const link = env.addLink("/nyheder/article12345.ece");
  env.start();
  env.visible(link);
  await new Promise(setImmediate);
  assert.equal(text(link, "label"), "Metadata kunne ikke hentes");
  assert.equal(env.diagnostics.length, 1);
  env.stop();
  assert.equal(text(link, "label"), undefined);
});

test("late metadata for an old link cannot overwrite a changed link", async () => {
  let resolve;
  const env = setup(() => new Promise((done) => { resolve = done; }));
  const link = env.addLink("/krimi/foerste-historie/12345");
  env.start();
  env.visible(link);
  link.setAttribute("href", "/krimi/anden-historie/12346");
  env.changed(link);
  resolve({ ok: true, text: async () => '<head><meta property="og:title" content="Gammel titel"></head>' });
  await new Promise(setImmediate);
  assert.equal(text(link, "title"), "Anden historie");
  link.removeAttribute("href");
  env.changed(link);
  assert.equal(link.hasAttribute("data-bag-overskriften"), false);
});

test("Berlingske article cards use metadata and preserve the original headline", async () => {
  const requested = [];
  const env = setup(async (url) => {
    requested.push(url);
    return { ok: true, text: async () => '<head><meta property="og:title" content="Artikeloverskrift"><meta name="description" content="Artiklens beskrivelse"></head>' };
  }, "https://www.berlingske.dk/");
  const link = env.addLink("/internationalt/en-vigtig-historie");
  const otherHost = env.addLink("https://ekstrabladet.dk/nyheder/anden-historie/12345");
  const category = env.addLink("/internationalt");
  env.start();
  assert.equal(text(link, "title"), "En vigtig historie");
  assert.equal(otherHost.hasAttribute("data-bag-overskriften"), false);
  assert.equal(category.hasAttribute("data-bag-overskriften"), false);
  env.visible(link);
  await new Promise(setImmediate);
  assert.deepEqual(requested, ["https://www.berlingske.dk/internationalt/en-vigtig-historie"]);
  assert.equal(text(link, "title"), "Artikeloverskrift");
  assert.equal(text(link, "description"), "Artiklens beskrivelse");
  assert.equal(link.original, "Den originale overskrift");
  env.stop();
  assert.equal(link.hasAttribute("data-bag-overskriften"), false);
});

test("newspaper article links use metadata, fall back to their slug and clean up", async () => {
  const examples = [
    ["https://www.bt.dk/", "/samfund/en-bt-historie", "En bt historie"],
    ["https://www.dr.dk/", "/nyheder/indland/en-dr-historie", "En dr historie"],
    ["https://politiken.dk/", "/indland/art12345/en-politiken-historie", "En politiken historie"],
    ["https://jyllands-posten.dk/", "/indland/ECE12345/en-jp-historie/", "En jp historie"],
    ["https://www.weekendavisen.dk/", "/samfund/en-weekend-historie", "En weekend historie"],
    ["https://tv2.dk/", "https://nyheder.tv2.dk/indland/2026-12-16-en-tv2-historie", "En tv2 historie"]
  ];
  for (const [origin, href, fallback] of examples) {
    let requested;
    const env = setup(async (url) => {
      requested = url;
      return { ok: true, text: async () => '<head><meta property="og:title" content="Artikeloverskrift"><meta name="description" content="Beskrivelse"></head>' };
    }, origin);
    const link = env.addLink(href);
    link.setAttribute("aria-label", "Oprindelig overskrift");
    link.setAttribute("aria-describedby", "eksisterende");
    env.start();
    assert.equal(text(link, "title"), fallback, origin);
    assert.match(link.getAttribute("aria-describedby"), /^eksisterende bag-overskriften-info-/);
    env.visible(link);
    await new Promise(setImmediate);
    assert.equal(requested, new URL(href, origin).href);
    assert.equal(text(link, "title"), "Artikeloverskrift", origin);
    assert.equal(text(link, "description"), "Beskrivelse", origin);
    env.stop();
    assert.equal(link.getAttribute("aria-describedby"), "eksisterende", origin);
    assert.equal(text(link, "title"), undefined, origin);
  }
});

test("TV 2 article links cannot fetch from unrelated websites or undated pages", () => {
  const env = setup(() => { throw new Error("unexpected request"); }, "https://tv2.dk/");
  const external = env.addLink("https://tv2.dk.example.com/2026-12-16-ekstern-artikel");
  const wrongOrigin = env.addLink("https://example.com/2026-12-16-ekstern-artikel");
  const navigation = env.addLink("https://nyheder.tv2.dk/udland");
  env.start();
  for (const link of [external, wrongOrigin, navigation]) {
    assert.equal(link.hasAttribute("data-bag-overskriften"), false);
  }
});
