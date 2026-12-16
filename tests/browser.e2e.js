const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const extensionPath = path.resolve(__dirname, "..");
const chromePath = process.env.CHROME_PATH || (process.platform === "win32"
  ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  : process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const sites = [
  ["https://ekstrabladet.dk/", "a.dre-item__title"],
  ["https://www.berlingske.dk/", "a:has([data-article-headline])"],
  ["https://www.bt.dk/", "a:has([data-article-headline])"],
  ["https://www.dr.dk/", "a.hydra-teaser-title, a.hydra-card-title"],
  ["https://tv2.dk/", "a.tc_teaser__link"],
  ["https://politiken.dk/", "a:has(> :is(h1,h2,h3,h4,h5)), a[data-article-id]:has(> span)"],
  ["https://jyllands-posten.dk/", "article.teaser:has(h2) > a.teaser-link"],
  ["https://www.weekendavisen.dk/", "a:has([data-article-headline])"]
];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bag-overskriften-chrome-"));
  const browser = spawn(chromePath, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"
  ], { stdio: "ignore" });
  let spawnError;
  browser.on("error", (error) => { spawnError = error; });
  let socket;
  let nextId = 0;
  const pending = new Map();
  const events = [];
  let send;
  try {
    const portFile = path.join(profile, "DevToolsActivePort");
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) {
      if (spawnError) throw spawnError;
      await delay(200);
    }
    if (!fs.existsSync(portFile)) throw new Error("Chrome did not start. Set CHROME_PATH to your Chrome executable.");
    const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    console.log(`Testing with ${version.Browser}`);
    socket = new WebSocket(version.webSocketDebuggerUrl);
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const callback = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) callback.reject(new Error(JSON.stringify(message.error)));
        else callback.resolve(message.result);
      } else {
        events.push(message);
      }
    });
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
    async function attach(targetId) {
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Runtime.enable", {}, sessionId);
      return { targetId, sessionId };
    }
    async function create(url, background = false) {
      const { targetId } = await send("Target.createTarget", { url, background });
      return attach(targetId);
    }
    async function evaluate(target, expression) {
      const result = await send("Runtime.evaluate", {
        expression, returnByValue: true, awaitPromise: true, userGesture: true
      }, target.sessionId);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    }
    async function waitFor(target, expression, seconds = 45) {
      for (let i = 0; i < seconds * 5; i++) {
        const result = await evaluate(target, expression).catch(() => null);
        if (result) return result;
        await delay(200);
      }
      throw new Error(`Timed out: ${expression}`);
    }
    const { id } = await send("Extensions.loadUnpacked", { path: extensionPath });
    const management = await create("chrome://extensions", true);
    await waitFor(management, "typeof chrome.developerPrivate === 'object'");
    const inspector = await create(`chrome-extension://${id}/popup.html`, true);
    await waitFor(inspector, "typeof chrome.storage === 'object'");
    async function openPopup(site) {
      await send("Target.activateTarget", { targetId: site.targetId });
      const tabs = await send("Target.getTargets", { filter: [{ type: "tab" }] });
      const activeTab = tabs.targetInfos.find((target) => target.embedderData?.tabActive);
      assert.ok(activeTab, "No active tab in test browser");
      const before = await send("Target.getTargets");
      await send("Extensions.triggerAction", { id, targetId: activeTab.targetId });
      for (let i = 0; i < 50; i++) {
        const targets = await send("Target.getTargets");
        const popup = targets.targetInfos.find((target) =>
          target.url === `chrome-extension://${id}/popup.html` &&
          !before.targetInfos.some((old) => old.targetId === target.targetId));
        if (popup) {
          const target = await attach(popup.targetId);
          await waitFor(target, "document.querySelector('#toggle') && !document.querySelector('#toggle').disabled");
          return target;
        }
        await delay(100);
      }
      throw new Error("Extension popup did not open");
    }

    for (const [siteUrl, selector] of sites) {
      const site = await create(siteUrl);
      await waitFor(site, `document.readyState === 'complete' && document.querySelectorAll(${JSON.stringify(selector)}).length > 0`);
      await waitFor(site, "document.querySelectorAll('[data-bag-overskriften]').length > 0");
      const original = await evaluate(site, `(() => {
        const copy = document.querySelector(${JSON.stringify(selector)}).cloneNode(true);
        copy.querySelector('.bag-overskriften-info')?.remove();
        return copy.textContent;
      })()`);
      let popup = await openPopup(site);
      assert.equal(await evaluate(popup, "document.querySelector('#status').textContent"), "Aktiveret på dette website");
      if (siteUrl === "https://www.bt.dk/") {
        try {
          await waitFor(site, `!!document.querySelector('a[data-bag-overskriften] > [data-article-headline][data-fluid="true"]')`);
        } catch (error) {
          const sample = await evaluate(site, `([...document.querySelectorAll('a[data-bag-overskriften]')].slice(0,3).map(x => x.outerHTML.slice(0,1200)))`);
          throw new Error(`B.T. fluid headlines unavailable: ${JSON.stringify(sample)}; ${error.message}`);
        }
        for (const width of [1440, 800, 390]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, site.sessionId);
          await delay(500);
          const sizes = await evaluate(site, `(() => {
            const headlines = [...document.querySelectorAll('a[data-bag-overskriften] > [data-article-headline][data-fluid="true"]')];
            const headline = headlines.find(item => item.parentElement.href.includes('pia-k-om-politikers-kritik-af-billig-flaeskesteg') && item.getBoundingClientRect().height > 0)
              || headlines.find(item => item.getBoundingClientRect().height > 0);
            if (!headline) return null;
            const link = headline.parentElement;
            link.id = 'bt-headline-size-test';
            const info = link.querySelector('.bag-overskriften-info');
            const reduced = { height: headline.getBoundingClientRect().height, infoFont: getComputedStyle(info).fontSize,
              zoom: getComputedStyle(headline).zoom, width: headline.getBoundingClientRect().width,
              child: {font: getComputedStyle(headline.firstElementChild).fontSize, height: headline.firstElementChild.getBoundingClientRect().height} };
            link.removeAttribute('data-bag-overskriften');
            const original = { height: headline.getBoundingClientRect().height, infoFont: getComputedStyle(info).fontSize };
            link.setAttribute('data-bag-overskriften', '');
            return { reduced, original };
          })()`);
          assert.ok(sizes && sizes.original.height > 0, `Visible B.T. headline missing at ${width}`);
          const ratio = sizes.reduced.height / sizes.original.height;
          assert.ok(ratio <= 0.6 && ratio >= 0.4,
            `B.T. headline was not approximately half size at ${width}: ${JSON.stringify(sizes)}`);
          assert.equal(sizes.reduced.infoFont, sizes.original.infoFont);
        }
        await send("Emulation.clearDeviceMetricsOverride", {}, site.sessionId);
      }
      if (siteUrl === "https://ekstrabladet.dk/") {
        const picturedArticle = '#pictured-article-test';
        await evaluate(site, `(() => {
          const link = document.createElement('a');
          link.id = 'pictured-article-test';
          link.className = 'dre-item__title dre-item__title--responsive';
          link.href = '/underholdning/filmogtv/modigt-tv-2-tager-roeven-paa-ny-rasmus/11386767';
          link.innerHTML = '<div class="dre-item__alt-title--lg"><p style="font-size:21.8125em">Tager</p><p style="font-size:14.4375em">røven på</p><p style="font-size:11.3125em">ny Rasmus</p></div>';
          document.body.append(link);
        })()`);
        await waitFor(site, `document.querySelector(${JSON.stringify(picturedArticle)}).hasAttribute('data-bag-overskriften')`);
        await evaluate(site, `document.querySelector(${JSON.stringify(picturedArticle)}).scrollIntoView()`);
        await waitFor(site, `document.querySelector(${JSON.stringify(picturedArticle)})?.querySelector('.bag-overskriften-byline')?.textContent.includes('Pernille Christensen')`);
        const pictured = await evaluate(site, `(() => {
          const link = document.querySelector(${JSON.stringify(picturedArticle)});
          return {
            headline: link.querySelector('.bag-overskriften-article-title')?.textContent,
            byline: link.querySelector('.bag-overskriften-byline')?.textContent
          };
        })()`);
        assert.match(pictured.headline, /ny Rasmus/i);
        assert.match(pictured.byline, /Pernille Christensen/);
        await evaluate(site, `document.querySelector(${JSON.stringify(picturedArticle)}).remove()`);
        await evaluate(site, `(() => {
          const link = document.createElement('a');
          link.className = 'dre-item__title dre-item__title--responsive';
          link.href = '/nyheder/test-overskrift/99999999';
          link.id = 'headline-size-test';
          link.innerHTML = '<div class="dre-item__alt-title--lg" style="display:block"><p style="font-size:14em;white-space:nowrap">Original overskrift</p></div>' +
            '<div class="dre-item__alt-title--sm" style="display:block"><p style="font-size:23vw;white-space:nowrap">Mobil overskrift</p></div>';
          document.body.append(link);
        })()`);
        await waitFor(site, "document.querySelector('#headline-size-test[data-bag-overskriften]')");
        for (const width of [1440, 800, 390]) {
          await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, site.sessionId);
          const sizes = await evaluate(site, `(() => {
            const link = document.querySelector('#headline-size-test');
            const rows = [...link.querySelectorAll('p')];
            const info = link.querySelector('.bag-overskriften-info');
            const measure = () => ({ heights: rows.map(row => row.getBoundingClientRect().height), infoFont: getComputedStyle(info).fontSize });
            const reduced = measure();
            link.removeAttribute('data-bag-overskriften');
            const original = measure();
            link.setAttribute('data-bag-overskriften', '');
            return { reduced, original };
          })()`);
          for (let i = 0; i < sizes.original.heights.length; i++) {
            assert.ok(sizes.original.heights[i] > 0, `Headline must be visible at width ${width}`);
            assert.ok(Math.abs(sizes.reduced.heights[i] / sizes.original.heights[i] - 0.5) < 0.02,
              `Headline at width ${width} was not reduced by 50%: ${JSON.stringify(sizes)}`);
          }
          assert.equal(sizes.reduced.infoFont, sizes.original.infoFont, "Metadata font must remain unchanged");
        }
        await send("Emulation.clearDeviceMetricsOverride", {}, site.sessionId);
        for (const article of [
          "/nyheder/Udland/eu-og-indien-har-underskrevet-frihandelsaftale/11386744",
          "/krimi/politi-massivt-til-stede-undersoeger-mistaenkeligt-forhold/11386834"
        ]) {
          await evaluate(site, `(() => {
            const link = document.createElement('a');
            link.className = 'dre-item__title';
            link.href = ${JSON.stringify(article)};
            link.textContent = 'Oprindelig overskrift';
            link.id = 'redirect-test';
            document.body.append(link);
            link.scrollIntoView();
          })()`);
          try {
            await waitFor(site, "document.querySelector('#redirect-test .bag-overskriften-label')?.textContent.startsWith('Fra artiklens')");
          } catch (error) {
            const label = await evaluate(site, "document.querySelector('#redirect-test')?.innerText");
            const runtimeErrors = await evaluate(management, `chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true})
              .then(items => items.find(item => item.id === '${id}').runtimeErrors.map(error => error.message))`);
            throw new Error(`Redirect ${article}: ${label}; extension errors: ${JSON.stringify(runtimeErrors)}; ${error.message}`);
          }
          assert.equal(await evaluate(site, "document.querySelector('#redirect-test').childNodes[0].textContent"), "Oprindelig overskrift");
          await evaluate(site, "document.querySelector('#redirect-test').remove()");
        }
      }
      await evaluate(site, "document.querySelectorAll('a[data-bag-overskriften]')[2].scrollIntoView()");
      await waitFor(site, "document.querySelector('.bag-overskriften-description:not(:empty)')");
      const cacheSize = await evaluate(inspector, "chrome.storage.local.get('articleMetadataCache').then(x=>Object.keys(x.articleMetadataCache||{}).length)");
      assert.ok(cacheSize > 0, "Article metadata was not cached");

      await send("Target.closeTarget", { targetId: popup.targetId });
      const cachedArticle = "https://ekstrabladet.dk/nyheder/Udland/eu-og-indien-har-underskrevet-frihandelsaftale/11386744";
      if (siteUrl === "https://ekstrabladet.dk/") {
        await delay(1000);
        const cached = await evaluate(inspector, `(async () => {
          const stored = await chrome.storage.local.get('articleMetadataCache');
          const entry = stored.articleMetadataCache?.[${JSON.stringify(cachedArticle)}];
          if (!entry) return false;
          entry.metadata.title = 'Cachetest: genbrugt på tværs af faner';
          await chrome.storage.local.set(stored);
          return true;
        })()`);
        assert.equal(cached, true, "Redirected article was not cached");
      }
      const otherTab = await create(siteUrl);
      await waitFor(otherTab, "document.querySelectorAll('[data-bag-overskriften]').length > 0");
      if (siteUrl === "https://ekstrabladet.dk/") {
        await evaluate(otherTab, `(() => {
          const link = document.createElement('a');
          link.className = 'dre-item__title';
          link.href = ${JSON.stringify(cachedArticle)};
          link.textContent = 'Cachetest';
          link.id = 'cache-test';
          document.body.append(link);
          link.scrollIntoView();
        })()`);
        await waitFor(otherTab, "document.querySelector('#cache-test .bag-overskriften-title')?.textContent === 'Cachetest: genbrugt på tværs af faner'");
        await evaluate(otherTab, "document.querySelector('#cache-test').remove()");
      }
      popup = await openPopup(site);
      await evaluate(popup, "document.querySelector('#toggle').click()");
      await waitFor(popup, "document.querySelector('#status').textContent === 'Ikke aktiveret'");
      assert.equal(await evaluate(site, "document.querySelectorAll('[data-bag-overskriften]').length"), 0);
      assert.equal(await evaluate(otherTab, "document.querySelectorAll('[data-bag-overskriften]').length"), 0);
      if (siteUrl === "https://www.bt.dk/") {
        const zoom = await evaluate(site, "getComputedStyle(document.querySelector('#bt-headline-size-test > [data-article-headline]')).zoom");
        assert.ok(zoom === "1" || zoom === "normal", `B.T. headline size was not restored: ${zoom}`);
      }
      if (siteUrl === "https://ekstrabladet.dk/") {
        const restored = await evaluate(site, `(() => {
          const link = document.querySelector('#headline-size-test');
          return {
            text: link.textContent,
            zooms: [...link.querySelectorAll('div')].map(row => getComputedStyle(row).zoom),
            info: !!link.querySelector('.bag-overskriften-info')
          };
        })()`);
        assert.equal(restored.text, "Original overskriftMobil overskrift");
        assert.ok(restored.zooms.every((zoom) => zoom === "1" || zoom === "normal"), JSON.stringify(restored));
        assert.equal(restored.info, false);
      }
      assert.equal(await evaluate(site, `document.querySelector(${JSON.stringify(selector)}).textContent`), original);
      const beforeReload = await evaluate(site, "performance.timeOrigin");
      await send("Page.reload", {}, site.sessionId);
      await waitFor(site, `performance.timeOrigin !== ${beforeReload} && document.readyState === 'complete'`);
      await delay(1000);
      assert.equal(await evaluate(site, "document.querySelectorAll('[data-bag-overskriften]').length"), 0);
      assert.equal(await evaluate(inspector, `chrome.storage.local.get('disabled:${new URL(siteUrl).hostname}').then(x=>x['disabled:${new URL(siteUrl).hostname}'])`), true);
      await evaluate(popup, "document.querySelector('#toggle').click()");
      await waitFor(popup, "document.querySelector('#status').textContent === 'Aktiveret på dette website'");
      await waitFor(otherTab, "document.querySelectorAll('[data-bag-overskriften]').length > 0");
      const popupErrors = events.filter((event) => event.sessionId === popup.sessionId &&
        event.method === "Runtime.consoleAPICalled" && ["warning", "error"].includes(event.params.type));
      assert.equal(popupErrors.length, 0, JSON.stringify(popupErrors));
      for (const target of [popup, site, otherTab]) await send("Target.closeTarget", { targetId: target.targetId });
      console.log(`PASS ${siteUrl}: metadata, cache, default-on, opt-out, reload and re-enable`);
    }
    const unrelated = await create("https://example.com/");
    await waitFor(unrelated, "location.hostname === 'example.com' && document.readyState === 'complete' && document.body");
    await evaluate(unrelated, `(() => {
      const link = document.createElement('a');
      link.className = 'dre-item__title';
      link.href = '/nyheder/en-historie/12345';
      link.textContent = 'Uændret overskrift';
      document.body.append(link);
    })()`);
    await delay(1500);
    assert.equal(await evaluate(unrelated, "document.querySelector('.dre-item__title').textContent"), "Uændret overskrift");
    assert.equal(await evaluate(unrelated, "document.querySelectorAll('[data-bag-overskriften]').length"), 0);
    assert.equal(await evaluate(inspector, "chrome.permissions.contains({origins:['https://example.com/*']})"), false);
    await send("Target.closeTarget", { targetId: unrelated.targetId });
    console.log("PASS unrelated website remains unchanged.");
    const extensionErrors = await evaluate(management, `chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true})
      .then(items => items.find(item => item.id === '${id}').runtimeErrors.map(error => error.message))`);
    assert.deepEqual(extensionErrors, [], JSON.stringify(extensionErrors));
    console.log("Chrome extension error list is empty.");
  } finally {
    if (send && socket?.readyState === WebSocket.OPEN) {
      await Promise.race([send("Browser.close").catch(() => {}), delay(3000)]);
      socket.close();
    } else if (browser.pid && browser.exitCode === null) {
      browser.kill();
    }
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        break;
      } catch (error) {
        if (attempt === 19) console.error(`Could not remove test profile ${profile}:`, error);
        await delay(500);
      }
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
