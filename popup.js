const site = document.getElementById("site");
const status = document.getElementById("status");
const toggle = document.getElementById("toggle");

let tab;
let origin;
let disabledKey;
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
  const manifest = chrome.runtime.getManifest();
  const declaredHosts = manifest.host_permissions || [];
  if (!chrome.storage?.local || (!declaredHosts.includes(origin) && !declaredHosts.includes(`https://*.${domain}/*`))) {
    status.textContent = "Udvidelsen er ikke genindlæst korrekt. Genindlæs den på chrome://extensions og genindlæs siden.";
    toggle.textContent = "Ikke tilgængelig";
    return;
  }
  if (!await chrome.permissions.contains({ origins: [origin] })) {
    status.textContent = "Tillad adgang til dette website i Chromes indstillinger for udvidelsen.";
    toggle.textContent = "Ikke tilgængelig";
    return;
  }
  disabledKey = `disabled:${url.hostname}`;
  const settings = await chrome.storage.local.get(disabledKey);
  enabled = !settings[disabledKey];
  showState();
}

toggle.addEventListener("click", async () => {
  toggle.disabled = true;
  try {
    if (enabled) {
      await chrome.storage.local.set({ [disabledKey]: true });
    } else {
      await chrome.storage.local.remove(disabledKey);
    }
    enabled = !enabled;
    const openTabs = await chrome.tabs.query({ url: origin });
    const results = await Promise.allSettled(openTabs.filter((openTab) => openTab.id !== undefined).map(async (openTab) => {
      const target = { tabId: openTab.id };
      if (enabled) {
        await chrome.scripting.executeScript({ target, files: ["content.js"] });
      } else {
        await chrome.scripting.executeScript({
          target,
          func: () => globalThis.__bagOverskriften?.stop?.()
        });
      }
    }));
    const failed = results.filter((result) => result.status === "rejected");
    if (failed.length) {
      console.error("Kunne ikke opdatere alle faner:", failed.map((result) => result.reason));
      showState();
      status.textContent = "Indstillingen er gemt, men nogle faner kunne ikke opdateres. Genindlæs dem.";
      return;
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
