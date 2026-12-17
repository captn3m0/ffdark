"use strict";

const DEFAULT_SETTINGS = {
  enabled: true,
  mode: "system",
  disabledHosts: [],
  quirks: {},
  strength: 0.88,
  whitePoint: 0.12,
  adjustImages: true,
  adjustTextLegibility: true,
  luminanceThreshold: 0.375,
  surfaceDepthMode: 3,
  neutralizeBlendModes: true,
  gradientCheck: true,
};

// Images are classified in the content script from pixels the page already loaded, so nothing is fetched here.
const verdicts = new Map();

async function getSettings() {
  const stored = await browser.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

browser.runtime.onMessage.addListener((msg, sender) => {
  const tabId = sender && sender.tab && sender.tab.id;
  switch (msg && msg.type) {
    case "settings":
      return getSettings();
    case "verdict":
      if (tabId === undefined) return undefined;
      verdicts.set(tabId, msg.verdict);
      browser.tabs.sendMessage(tabId, { type: "verdict", verdict: msg.verdict }).catch(() => {});
      return Promise.resolve(true);
    case "getVerdict":
      return Promise.resolve(verdicts.get(tabId) || "unknown");
    default:
      return undefined;
  }
});

browser.tabs.onRemoved.addListener((tabId) => verdicts.delete(tabId));

let snippet = null;

async function registerSnippet() {
  const settings = await getSettings();
  const next = await browser.contentScripts.register({
    matches: ["<all_urls>"],
    js: [{ code: `window.__admSettings = ${JSON.stringify(settings)};` }],
    runAt: "document_start",
    allFrames: true,
    matchAboutBlank: true,
  });
  if (snippet) snippet.unregister();
  snippet = next;
}

registerSnippet();

browser.storage.onChanged.addListener(async (changes) => {
  if (!changes.settings) return;
  registerSnippet();
  const tabs = await browser.tabs.query({});
  const settings = await getSettings();
  for (const tab of tabs) browser.tabs.sendMessage(tab.id, { type: "settings", settings }).catch(() => {});
});
