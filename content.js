(() => {
  const domains = [
    "ekstrabladet.dk", "berlingske.dk", "bt.dk", "dr.dk", "tv2.dk",
    "politiken.dk", "jyllands-posten.dk", "weekendavisen.dk"
  ];
  const domain = domains.find((name) => location.hostname === name || location.hostname.endsWith(`.${name}`));
  if (location.protocol !== "https:" || !domain) {
    return;
  }

  const existing = globalThis.__bagOverskriften;
  if (existing) {
    existing.scan(document);
    return;
  }

  let linkSelector;
  if (domain === "ekstrabladet.dk") {
    linkSelector = "a.dre-item__title";
  } else if (domain === "berlingske.dk" || domain === "bt.dk" || domain === "weekendavisen.dk") {
    linkSelector = "a:has([data-article-headline])";
  } else if (domain === "dr.dk") {
    linkSelector = ":is(a.hydra-card-title, a.hydra-teaser-title, a.hydra-card-liveblog-content__item-title)";
  } else if (domain === "tv2.dk") {
    linkSelector = "a.tc_teaser__link";
  } else if (domain === "politiken.dk") {
    linkSelector = ":is(a:has(> :is(h1, h2, h3, h4, h5)), a[data-article-id]:has(> span))";
  } else if (domain === "jyllands-posten.dk") {
    linkSelector = "article.teaser:has(h2) > a.teaser-link";
  } else {
    return;
  }
  const selector = `${linkSelector}[href]`;
  const marker = "data-bag-overskriften";
  const className = "bag-overskriften-info";
  const states = new WeakMap();
  const requests = new Map();
  const queue = [];
  const controllers = new Set();
  let nextInfoId = 0;
  let running = 0;
  let stopped = false;

  function articleLink(href) {
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return null;
    }
    const isTv2Link = domain === "tv2.dk" &&
      (url.hostname === "tv2.dk" || url.hostname.endsWith(".tv2.dk"));
    if (url.protocol !== "https:" || (url.origin !== location.origin && !isTv2Link)) {
      return null;
    }
    const parts = url.pathname.split("/").filter(Boolean);
    const last = parts.at(-1) || "";
    let fallback = "";
    let slug = "";
    if (["berlingske.dk", "bt.dk", "weekendavisen.dk"].includes(domain) && parts.length >= 2) {
      slug = last;
    } else if (domain === "dr.dk" && parts.length >= 3 && ["nyheder", "sporten"].includes(parts[0])) {
      slug = last;
    } else if (domain === "tv2.dk" && /^\d{4}-\d{2}-\d{2}-/.test(last)) {
      slug = last.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    } else if (domain === "politiken.dk" && parts.length >= 3 && /^art\d+$/i.test(parts.at(-2))) {
      slug = last;
    } else if (domain === "jyllands-posten.dk" && parts.length >= 3 && /^ece\d+$/i.test(parts.at(-2))) {
      slug = last;
    } else if (domain === "ekstrabladet.dk" && /^\d+$/.test(last) && parts.length >= 2) {
      slug = parts.at(-2);
    } else if (domain !== "ekstrabladet.dk" || !/^article\d+\.ece$/i.test(last)) {
      return null;
    }
    if (slug) {
      try {
        fallback = decodeURIComponent(slug).replace(/[-_]+/g, " ").trim();
      } catch {
        return null;
      }
      if (!/[\p{L}]/u.test(fallback)) {
        return null;
      }
      fallback = fallback.charAt(0).toLocaleUpperCase("da-DK") + fallback.slice(1);
    }
    url.hash = "";
    url.search = "";
    return { url: url.href, fallback };
  }

  function render(link, state) {
    const container = domain === "jyllands-posten.dk" ? link.parentElement : link;
    let info = container.querySelector(`:scope > .${className}`);
    const title = state.metadata?.title || state.fallback;
    const description = state.metadata?.description || "";
    if (!title && !description && !state.failure) {
      removeInfo(link);
      return;
    }
    if (!info) {
      info = document.createElement("span");
      info.className = className;
      if (link.hasAttribute("aria-label") || domain === "jyllands-posten.dk") {
        info.id = `bag-overskriften-info-${++nextInfoId}`;
        const ids = (link.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
        ids.push(info.id);
        link.setAttribute("aria-describedby", ids.join(" "));
      }
      for (const name of ["label", "title", "description"]) {
        const element = document.createElement("span");
        element.className = `bag-overskriften-${name}`;
        info.append(element);
      }
      container.append(info);
    }
    const values = {
      label: state.metadata ? "Fra artiklens metadata" :
        state.failure ? `${state.failure}${state.fallback ? " – ud fra artiklens link" : ""}` : "Ud fra artiklens link",
      title,
      description
    };
    for (const [name, text] of Object.entries(values)) {
      const element = info.querySelector(`.bag-overskriften-${name}`);
      if (element.textContent !== text) {
        element.textContent = text;
      }
    }
    if (!link.hasAttribute(marker)) {
      link.setAttribute(marker, "");
    }
  }

  function removeInfo(link) {
    const container = domain === "jyllands-posten.dk" ? link.parentElement : link;
    const info = container?.querySelector(`:scope > .${className}`);
    if (info?.id) {
      const ids = (link.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== info.id);
      if (ids.length) {
        link.setAttribute("aria-describedby", ids.join(" "));
      } else {
        link.removeAttribute("aria-describedby");
      }
    }
    info?.remove();
    link.removeAttribute(marker);
  }

  function update(link) {
    const article = articleLink(link.getAttribute("href"));
    let state = states.get(link);
    if (!article) {
      visibility.unobserve(link);
      states.delete(link);
      removeInfo(link);
      return;
    }
    if (!state || state.url !== article.url) {
      visibility.unobserve(link);
      state = { ...article, metadata: null, failure: "", requested: false };
      states.set(link, state);
    }
    render(link, state);
    if (!state.requested) {
      visibility.observe(link);
    }
  }

  function scan(root) {
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) {
      return;
    }
    if (root.matches?.(selector)) {
      update(root);
    }
    root.querySelectorAll(selector).forEach(update);
  }

  function parseMetadata(html) {
    const head = html.split(/<\/head\s*>/i, 1)[0];
    const tags = head.match(/<meta\b[^>]*>/gi) || [];
    const metadata = new DOMParser().parseFromString(tags.join(""), "text/html");
    const value = (selector) => metadata.querySelector(selector)?.getAttribute("content")?.trim() || "";
    const title = value('meta[property="og:title"]') || value('meta[name="twitter:title"]');
    let description = value('meta[name="description"]') || value('meta[property="og:description"]');
    if (/^(læs mere her|læs mere|read more)[.!]?$/i.test(description)) {
      description = "";
    }
    return title || description ? { title, description } : null;
  }

  async function fetchMetadata(url) {
    const controller = new AbortController();
    controllers.add(controller);
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(url, {
        credentials: "omit",
        redirect: "manual",
        signal: controller.signal
      });
      if (response.type === "opaqueredirect") {
        return { metadata: null, failure: "Artiklen er flyttet" };
      }
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const html = await response.text();
      return { metadata: parseMetadata(html), failure: "" };
    } catch (error) {
      if (!stopped) {
        console.debug("Kunne ikke hente artikelmetadata:", url, error);
      }
      return { metadata: null, failure: "Metadata kunne ikke hentes" };
    } finally {
      clearTimeout(timeout);
      controllers.delete(controller);
    }
  }

  function processQueue() {
    while (!stopped && running < 3 && queue.length) {
      const { url, resolve } = queue.shift();
      running++;
      fetchMetadata(url).then(resolve).finally(() => {
        running--;
        processQueue();
      });
    }
  }

  function requestMetadata(url) {
    if (!requests.has(url)) {
      requests.set(url, new Promise((resolve) => {
        queue.push({ url, resolve });
        processQueue();
      }));
    }
    return requests.get(url);
  }

  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) {
        continue;
      }
      const link = entry.target;
      visibility.unobserve(link);
      const state = states.get(link);
      if (!state || state.requested) {
        continue;
      }
      state.requested = true;
      requestMetadata(state.url).then(({ metadata, failure }) => {
        if (!stopped && link.isConnected && states.get(link) === state) {
          state.metadata = metadata;
          state.failure = failure;
          render(link, state);
        }
      });
    }
  }, { rootMargin: "300px" });

  const style = document.createElement("style");
  style.textContent = `
    a[${marker}] > .${className}, article.teaser > .${className} {
      display: block;
      box-sizing: border-box;
      margin: .5rem;
      padding: .75rem;
      border-radius: .35rem;
      background: #f7f5ef;
      color: #17212b;
      font: 400 1rem/1.35 system-ui, sans-serif;
      letter-spacing: normal;
      text-align: left;
      text-transform: none;
      overflow-wrap: anywhere;
      white-space: normal;
    }
    a.tc_teaser__link[${marker}] { flex-wrap: wrap; }
    a.tc_teaser__link[${marker}] > .${className} { flex: 0 0 calc(100% - 1rem); }
    article.teaser > .${className} { position: relative; z-index: 11; pointer-events: none; }
    .${className} .bag-overskriften-label {
      display: block;
      margin-bottom: .35rem;
      font-size: .7rem;
      font-weight: 700;
      letter-spacing: .04em;
      text-transform: uppercase;
    }
    .${className} .bag-overskriften-title { display: block; font-weight: 700; }
    .${className} .bag-overskriften-description { display: block; margin-top: .3rem; }
    .${className} .bag-overskriften-description:empty { display: none; }
  `;
  document.head.append(style);

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === "attributes") {
        if (mutation.target.matches(linkSelector)) {
          update(mutation.target);
        }
      } else {
        const parentLink = mutation.target.nodeType === Node.ELEMENT_NODE
          ? mutation.target.closest(selector)
          : mutation.target.parentElement?.closest(selector);
        if (parentLink) {
          update(parentLink);
        }
        mutation.addedNodes.forEach(scan);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["href"]
  });
  scan(document);

  function stop() {
    stopped = true;
    observer.disconnect();
    visibility.disconnect();
    controllers.forEach((controller) => controller.abort());
    queue.length = 0;
    document.querySelectorAll(`a[${marker}]`).forEach(removeInfo);
    style.remove();
    delete globalThis.__bagOverskriften;
  }

  globalThis.__bagOverskriften = { scan, stop };
})();
