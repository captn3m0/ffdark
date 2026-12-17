"use strict";

const $ = (id) => document.getElementById(id);

(async () => {
  const settings = await browser.runtime.sendMessage({ type: "settings" });
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  let host = "";
  try {
    host = new URL(tab.url).hostname;
  } catch (e) {
    host = "";
  }
  $("host").textContent = host || "(no site)";
  $("site").disabled = !host;

  const render = () => {
    $("enabled").checked = settings.enabled;
    $("site").checked = !settings.disabledHosts.includes(host);
    $("mode").value = settings.mode;
    for (const k of ["strength", "whitePoint"]) {
      $(k).value = settings[k];
      $(k + "Out").textContent = Number(settings[k]).toFixed(2);
    }
    $("adjustImages").checked = settings.adjustImages;
    $("adjustTextLegibility").checked = settings.adjustTextLegibility;
  };
  const save = () => browser.storage.local.set({ settings });

  render();
  $("enabled").onchange = (e) => { settings.enabled = e.target.checked; save(); };
  $("site").onchange = (e) => {
    const set = new Set(settings.disabledHosts);
    if (e.target.checked) set.delete(host);
    else set.add(host);
    settings.disabledHosts = [...set];
    save();
  };
  $("mode").onchange = (e) => { settings.mode = e.target.value; save(); };
  for (const k of ["strength", "whitePoint"]) {
    $(k).oninput = (e) => { settings[k] = Number(e.target.value); render(); };
    $(k).onchange = save;
  }
  for (const k of ["adjustImages", "adjustTextLegibility"]) {
    $(k).onchange = (e) => { settings[k] = e.target.checked; save(); };
  }
})();
