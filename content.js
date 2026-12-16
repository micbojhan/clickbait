(async () => {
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

  let cancelled = false;
  let cleanup;
  let scanPage;
  const instance = {
    scan(root) { scanPage?.(root); },
    stop() {
      cancelled = true;
      cleanup?.();
      if (globalThis.__bagOverskriften === instance) delete globalThis.__bagOverskriften;
    }
  };
  globalThis.__bagOverskriften = instance;
  let settings;
  try {
    settings = await chrome.storage.local.get(`disabled:${location.hostname}`);
  } catch (error) {
    console.error("Kunne ikke læse indstillingen for dette website:", error);
    instance.stop();
    return;
  }
  if (cancelled || settings[`disabled:${location.hostname}`]) {
    instance.stop();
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
  const sessionId = crypto.randomUUID();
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
      for (const name of ["label", "title", "article-title", "description", "byline"]) {
        const element = document.createElement("span");
        element.className = `bag-overskriften-${name}`;
        info.append(element);
      }
      container.append(info);
    }
    const sources = {
      metadata: "Fra artiklens metadata",
      structured: "Fra artiklens strukturerede data",
      both: "Fra artiklens metadata og strukturerede data"
    };
    const articleTitle = state.metadata?.articleTitle || "";
    const author = state.metadata?.author || "";
    const published = state.metadata?.published || "";
    const date = published ? new Date(published) : null;
    const dateText = date && !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" }).format(date)
      : "";
    const byline = [author ? `Af ${author}` : "", dateText ? `Udgivet ${dateText}` : ""].filter(Boolean).join(" · ");
    const values = {
      label: state.metadata ? `${sources[state.metadata.source]}${!state.metadata.title && state.fallback ? " – titel fra linket" : ""}` :
        state.failure ? `${state.failure}${state.fallback ? " – ud fra artiklens link" : ""}` : "Ud fra artiklens link",
      title,
      "article-title": articleTitle && articleTitle.toLocaleLowerCase("da-DK") !== title.toLocaleLowerCase("da-DK")
        ? `Artiklens overskrift: ${articleTitle}` : "",
      description,
      byline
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
  scanPage = scan;

  function parseMetadata(html) {
    const head = html.split(/<\/head\s*>/i, 1)[0];
    const tags = head.match(/<meta\b[^>]*>/gi) || [];
    const scripts = html.match(/<script\b(?=[^>]*\btype\s*=\s*["']application\/ld\+json["'])[^>]*>[\s\S]*?<\/script\s*>/gi) || [];
    const metadata = new DOMParser().parseFromString([...tags, ...scripts].join(""), "text/html");
    const value = (selector) => metadata.querySelector(selector)?.getAttribute("content")?.trim() || "";
    let title = value('meta[property="og:title"]') || value('meta[name="twitter:title"]');
    let description = value('meta[name="description"]') || value('meta[property="og:description"]');
    if (/^(læs mere her|læs mere|read more)[.!]?$/i.test(description)) {
      description = "";
    }
    let usedStructured = false;
    const usedMetadata = Boolean(title || description);
    let articleTitle = "";
    let author = "";
    let published = "";
    function findArticle(value) {
      if (Array.isArray(value)) {
        for (const item of value) {
          const article = findArticle(item);
          if (article) return article;
        }
      } else if (value && typeof value === "object") {
        const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
        if (types.some((type) => typeof type === "string" && /(?:^|\/)(?:NewsArticle|Article|ReportageNewsArticle|LiveBlogPosting|BlogPosting)$/.test(type))) return value;
        if (value["@graph"]) return findArticle(value["@graph"]);
      }
      return null;
    }
    {
      for (const script of metadata.querySelectorAll('script[type="application/ld+json"]')) {
        let data;
        try {
          data = JSON.parse(script.textContent);
        } catch (error) {
          console.debug("Kunne ikke læse artiklens strukturerede data:", error);
          continue;
        }
        const article = findArticle(data);
        if (!article) continue;
        if (!articleTitle && typeof article.headline === "string") articleTitle = article.headline.trim();
        if (!author) {
          const authors = Array.isArray(article.author) ? article.author : [article.author];
          author = authors.map((item) => typeof item === "string" ? item : item?.name)
            .filter((name) => typeof name === "string" && name.trim()).map((name) => name.trim()).slice(0, 3).join(", ");
        }
        if (!published && typeof article.datePublished === "string") published = article.datePublished.trim();
        if (!title && typeof article.headline === "string" && article.headline.trim()) {
          title = article.headline.trim();
          usedStructured = true;
        }
        if (!description && typeof article.description === "string" && article.description.trim() &&
            !/^(læs mere her|læs mere|read more)[.!]?$/i.test(article.description.trim())) {
          description = article.description.trim();
          usedStructured = true;
        }
        if (title && description && articleTitle && author && published) break;
      }
    }
    usedStructured = usedStructured || Boolean(articleTitle || author || published);
    const source = usedStructured ? (usedMetadata ? "both" : "structured") : "metadata";
    return title || description || articleTitle || author || published ? {
      title: title.slice(0, 500), description: description.slice(0, 3000), source,
      articleTitle: articleTitle.slice(0, 500), author: author.slice(0, 300), published: published.slice(0, 100)
    } : null;
  }

  async function fetchMetadata(url) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "article", url, sessionId });
      if (response.failure) return { metadata: null, failure: response.failure };
      if (response.metadata) return { metadata: response.metadata, failure: "" };
      const metadata = parseMetadata(response.html);
      if (metadata && !stopped) {
        const result = await chrome.runtime.sendMessage({ type: "cache-metadata", url, metadata, sessionId });
        if (result.failure) console.error("Kunne ikke gemme metadata lokalt:", result.failure);
      }
      return { metadata, failure: "" };
    } catch (error) {
      if (!stopped) {
        console.debug("Kunne ikke hente artikelmetadata:", url, error);
      }
      return { metadata: null, failure: "Metadata kunne ikke hentes" };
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
    a.dre-item__title[${marker}] > :is(.dre-item__alt-title--lg, .dre-item__alt-title--md, .dre-item__alt-title--sm) {
      zoom: .5;
    }
    /* B.T.'s fluid text expands to fill its container, so its width must also be reduced. */
    ${domain === "bt.dk" ? `a[${marker}] > [data-article-headline][data-fluid="true"] { zoom: .5; width: 50%; }` : ""}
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
    .${className} .bag-overskriften-article-title { display: block; margin-top: .3rem; }
    .${className} .bag-overskriften-description { display: block; margin-top: .3rem; }
    .${className} .bag-overskriften-byline { display: block; margin-top: .4rem; font-size: .85rem; }
    .${className} :is(.bag-overskriften-article-title, .bag-overskriften-description, .bag-overskriften-byline):empty { display: none; }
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

  cleanup = () => {
    stopped = true;
    observer.disconnect();
    visibility.disconnect();
    chrome.runtime.sendMessage({ type: "cancel", sessionId }).catch((error) => {
      console.debug("Kunne ikke afbryde igangværende hentninger:", error);
    });
    queue.length = 0;
    document.querySelectorAll(`a[${marker}]`).forEach(removeInfo);
    style.remove();
  };
})();
