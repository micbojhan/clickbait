const domains = [
  "ekstrabladet.dk", "berlingske.dk", "bt.dk", "dr.dk", "tv2.dk",
  "politiken.dk", "jyllands-posten.dk", "weekendavisen.dk"
];
const cacheKey = "articleMetadataCache";
const cacheAlarm = "expireArticleMetadata";
const cacheLifetime = 60 * 60 * 1000;
const cacheLimit = 200;
const pendingHeaders = new Map();
const pendingFetches = new Map();
const activeRequests = new Map();
let cacheWrite = Promise.resolve();
const requestFilter = { urls: domains.map((domain) => `https://*.${domain}/*`), types: ["xmlhttprequest"] };

function supportedDomain(hostname) {
  return domains.find((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function allowedArticle(url, pageUrl) {
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const domain = supportedDomain(pageUrl.hostname);
  if (pageUrl.protocol !== "https:" || !domain) return false;
  return url.origin === pageUrl.origin ||
    (domain === "tv2.dk" && supportedDomain(url.hostname) === "tv2.dk");
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  const headers = pendingHeaders.get(details.url);
  if (headers && details.initiator === `chrome-extension://${chrome.runtime.id}`) {
    headers.requestId = details.requestId;
  }
}, requestFilter);

chrome.webRequest.onHeadersReceived.addListener((details) => {
  const headers = pendingHeaders.get(details.url);
  if (!headers || !headers.requestId || details.initiator !== `chrome-extension://${chrome.runtime.id}` || details.requestId !== headers.requestId) return;
  if (details.statusCode < 300 || details.statusCode >= 400) return;
  const location = details.responseHeaders?.find((header) => header.name.toLowerCase() === "location")?.value;
  headers.resolve(location);
}, requestFilter, ["responseHeaders"]);

async function fetchOnce(url, signal) {
  const previous = pendingFetches.get(url) || Promise.resolve();
  const request = previous.catch(() => {}).then(async () => {
    if (signal.aborted) throw new DOMException("Hentning blev afbrudt", "AbortError");
    let resolveHeaders;
    const headerResult = new Promise((resolve) => { resolveHeaders = resolve; });
    const headers = { resolve: resolveHeaders };
    pendingHeaders.set(url, headers);
    try {
      const response = await fetch(url, { credentials: "omit", redirect: "manual", signal });
      if (response.type === "opaqueredirect") {
        let timeout;
        try {
          // The webRequest event can arrive after fetch resolves with an opaque redirect.
          const redirect = await Promise.race([
            headerResult,
            new Promise((resolve) => { timeout = setTimeout(resolve, 1000); })
          ]);
          return { redirect };
        } finally {
          clearTimeout(timeout);
        }
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { html: await response.text() };
    } finally {
      pendingHeaders.delete(url);
    }
  });
  pendingFetches.set(url, request);
  try {
    return await request;
  } finally {
    if (pendingFetches.get(url) === request) pendingFetches.delete(url);
  }
}

async function fetchArticle(url, controller) {
  const original = new URL(url);
  const visited = new Set();
  let current = original;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    for (let count = 0; count <= 5; count++) {
      if (visited.has(current.href)) return { failure: "Artiklen omdirigerer i en løkke" };
      visited.add(current.href);
      const result = await fetchOnce(current.href, controller.signal);
      if (result.html !== undefined) return { html: result.html };
      if (!result.redirect) return { failure: "Artiklens nye adresse kunne ikke læses" };
      const next = new URL(result.redirect, current);
      if (next.origin !== original.origin || next.username || next.password) {
        return { failure: "Artiklen er flyttet til et andet website" };
      }
      current = next;
    }
    return { failure: "Artiklen har for mange omdirigeringer" };
  } finally {
    clearTimeout(timeout);
  }
}

async function readCache(url) {
  await cacheWrite;
  const stored = await chrome.storage.local.get(cacheKey);
  const entry = stored[cacheKey]?.[url];
  if (!entry || !Number.isFinite(entry.savedAt) || entry.savedAt > Date.now() || Date.now() - entry.savedAt >= cacheLifetime) return null;
  if (!entry.metadata || typeof entry.metadata.articleTitle !== "string" ||
      typeof entry.metadata.author !== "string" || typeof entry.metadata.published !== "string") return null;
  return entry.metadata;
}

function saveCache(url, metadata) {
  const write = cacheWrite.then(async () => {
    const stored = await chrome.storage.local.get(cacheKey);
    const entries = Object.entries(stored[cacheKey] || {})
      .filter(([, entry]) => entry && Number.isFinite(entry.savedAt) && Date.now() - entry.savedAt < cacheLifetime && entry.savedAt <= Date.now());
    const newest = entries.filter(([key]) => key !== url)
      .sort((a, b) => b[1].savedAt - a[1].savedAt).slice(0, cacheLimit - 1);
    newest.unshift([url, { savedAt: Date.now(), metadata }]);
    await chrome.storage.local.set({ [cacheKey]: Object.fromEntries(newest) });
    const expiresAt = Math.min(...newest.map(([, entry]) => entry.savedAt + cacheLifetime));
    await chrome.alarms.create(cacheAlarm, { when: expiresAt });
  });
  cacheWrite = write.catch((error) => console.error("Kunne ikke gemme metadata lokalt:", error));
  return write;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== cacheAlarm) return;
  const cleanup = cacheWrite.then(async () => {
    const stored = await chrome.storage.local.get(cacheKey);
    const entries = Object.entries(stored[cacheKey] || {})
      .filter(([, entry]) => entry && Number.isFinite(entry.savedAt) && entry.savedAt <= Date.now() &&
        Date.now() - entry.savedAt < cacheLifetime);
    if (!entries.length) {
      await chrome.storage.local.remove(cacheKey);
      return;
    }
    await chrome.storage.local.set({ [cacheKey]: Object.fromEntries(entries) });
    const expiresAt = Math.min(...entries.map(([, entry]) => entry.savedAt + cacheLifetime));
    await chrome.alarms.create(cacheAlarm, { when: expiresAt });
  });
  cacheWrite = cleanup.catch((error) => console.error("Kunne ikke rydde udløbne metadata:", error));
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.scripting.getRegisteredContentScripts().then((scripts) => {
    const ids = scripts.filter((script) => script.id.startsWith("site-") && script.js?.includes("content.js")).map((script) => script.id);
    if (ids.length) return chrome.scripting.unregisterContentScripts({ ids });
  }).catch((error) => console.error("Kunne ikke fjerne gamle scriptregistreringer:", error));
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["article", "cache-metadata", "cancel"].includes(message?.type)) return;
  (async () => {
    const pageUrl = new URL(sender.url);
    if (sender.id !== chrome.runtime.id || sender.tab?.id === undefined ||
        typeof message.sessionId !== "string" || message.sessionId.length > 100 ||
        pageUrl.protocol !== "https:" || !supportedDomain(pageUrl.hostname)) {
      throw new Error("Artikeladressen er ikke tilladt for denne side.");
    }
    const session = `${sender.tab.id}:${message.sessionId}`;
    if (message.type === "cancel") {
      for (const controller of activeRequests.get(session) || []) controller.abort();
      activeRequests.delete(session);
      return { cancelled: true };
    }
    const url = new URL(message.url);
    if (!allowedArticle(url, pageUrl)) throw new Error("Artikeladressen er ikke tilladt for denne side.");
    if (message.type === "cache-metadata") {
      const metadata = message.metadata;
      if (!metadata || typeof metadata.title !== "string" || typeof metadata.description !== "string" ||
          typeof metadata.source !== "string" || metadata.title.length > 500 || metadata.description.length > 3000 ||
          typeof metadata.articleTitle !== "string" || metadata.articleTitle.length > 500 ||
          typeof metadata.author !== "string" || metadata.author.length > 300 ||
          typeof metadata.published !== "string" || metadata.published.length > 100 ||
          !["metadata", "structured", "both"].includes(metadata.source)) {
        throw new Error("Ugyldige metadata kan ikke gemmes.");
      }
      await saveCache(url.href, metadata);
      return { saved: true };
    }
    const controller = new AbortController();
    const requests = activeRequests.get(session) || new Set();
    requests.add(controller);
    activeRequests.set(session, requests);
    try {
      const cached = await readCache(url.href);
      if (controller.signal.aborted) return { failure: "Hentning blev afbrudt" };
      if (cached) return { metadata: cached };
      return await fetchArticle(url.href, controller);
    } finally {
      requests.delete(controller);
      if (!requests.size && activeRequests.get(session) === requests) activeRequests.delete(session);
    }
  })().then(sendResponse, (error) => {
    console.debug("Kunne ikke hente artikelmetadata:", message.url, error);
    sendResponse({ failure: "Metadata kunne ikke hentes" });
  });
  return true;
});
