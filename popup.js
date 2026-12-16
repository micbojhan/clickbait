const site = document.getElementById("site");
const status = document.getElementById("status");
const toggle = document.getElementById("toggle");

let tab;
let origin;
let scriptId;
let enabled = false;

function showState() {
  status.textContent = enabled ? "Aktiveret på dette website" : "Ikke aktiveret";
  toggle.textContent = enabled ? "Slå fra på dette website" : "Slå til på dette website";
  toggle.disabled = false;
}

async function initialize() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  tab = tabs[0];
  if (!tab?.url || tab.id === undefined) {
    site.textContent = "Ukendt website";
    status.textContent = "Åbn et understøttet website for at bruge udvidelsen.";
    toggle.textContent = "Ikke tilgængelig";
    return;
  }

  const url = new URL(tab.url);
  site.textContent = url.hostname || "Ikke et website";
  const domain = [
    "ekstrabladet.dk", "berlingske.dk", "bt.dk", "dr.dk", "tv2.dk",
    "politiken.dk", "jyllands-posten.dk", "weekendavisen.dk"
  ].find(
    (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`)
  );
  if (url.protocol !== "https:" || !domain) {
    status.textContent = "Dette website er endnu ikke understøttet.";
    toggle.textContent = "Ikke tilgængelig";
    return;
  }

  origin = `https://${url.hostname}/*`;
  const declaredHosts = chrome.runtime.getManifest().optional_host_permissions || [];
  if (!declaredHosts.includes(origin) && !declaredHosts.includes(`https://*.${domain}/*`)) {
    status.textContent = "Tilladelsen mangler. Genindlæs udvidelsen på chrome://extensions og genindlæs siden.";
    toggle.textContent = "Ikke tilgængelig";
    return;
  }
  scriptId = `site-${url.hostname}`;
  const scripts = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
  enabled = scripts.length > 0;
  showState();
}

toggle.addEventListener("click", async () => {
  toggle.disabled = true;
  try {
    if (!enabled) {
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        status.textContent = "Tilladelse blev ikke givet.";
        toggle.disabled = false;
        return;
      }
      try {
        await chrome.scripting.registerContentScripts([{
          id: scriptId,
          matches: [origin],
          js: ["content.js"],
          runAt: "document_idle",
          persistAcrossSessions: true
        }]);
      } catch (error) {
        await chrome.permissions.remove({ origins: [origin] });
        throw error;
      }
      enabled = true;
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    } else {
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
      enabled = false;
      const openTabs = await chrome.tabs.query({ url: origin });
      const results = await Promise.allSettled(openTabs.filter((openTab) => openTab.id !== undefined).map(async (openTab) => {
        await chrome.scripting.executeScript({
          target: { tabId: openTab.id },
          func: () => {
            globalThis.__bagOverskriften?.stop?.();
          }
        });
      }));
      await chrome.permissions.remove({ origins: [origin] });
      const failed = results.filter((result) => result.status === "rejected");
      if (failed.length) {
        console.error("Kunne ikke gendanne alle faner:", failed.map((result) => result.reason));
        showState();
        status.textContent = "Slået fra, men nogle faner kunne ikke gendannes. Genindlæs dem.";
        return;
      }
    }
    showState();
  } catch (error) {
    console.error("Kunne ikke ændre indstillingen:", error);
    showState();
    status.textContent = "Der opstod en fejl. Prøv igen eller genindlæs siden.";
  }
});

initialize().catch((error) => {
  console.error("Kunne ikke åbne udvidelsen:", error);
  site.textContent = "Fejl";
  status.textContent = "Kunne ikke læse indstillingerne. Prøv igen.";
  toggle.textContent = "Ikke tilgængelig";
});
