"use strict";

// Settings window, opened with the cogwheel. It has tabs: Clubs for anyone signed in, Disk for the site
// admins. A tab is a button in #st-tabs with a data-tab and a panel in the window with the same data-tab.
// A tab that needs to draw itself when it opens adds a case to stShow(). authSync() hides the tabs the
// signed-in person may not use.

Object.assign(CHROME.en, { settings: "Settings", settingsClose: "Close" });
Object.assign(CHROME.nl, { settings: "Instellingen", settingsClose: "Sluiten" });
applyChrome();

const st = { tab: "clubs" };

function stTabs() { return [...document.querySelectorAll("#st-tabs button")].filter((btn) => !btn.hidden); }

function stShow(tab) {
  const tabs = stTabs();
  if (!tabs.some((btn) => btn.dataset.tab === tab) && tabs.length) tab = tabs[0].dataset.tab;
  st.tab = tab;
  tabs.forEach((btn, i) => {
    btn.setAttribute("aria-selected", btn.dataset.tab === tab);
    btn.classList.toggle("first", i === 0);
    btn.classList.toggle("last", i === tabs.length - 1);
  });
  for (const panel of document.querySelectorAll("#settings .st-panel")) panel.hidden = panel.dataset.tab !== tab;
  if (tab === "disk") diskShow();
  if (tab === "clubs") clubsShow();
}

function stOpen(tab) {
  $("settings").showModal();
  stShow(tab || st.tab);
}

$("settings-btn").addEventListener("click", () => stOpen());
$("st-close").addEventListener("click", () => $("settings").close());
$("settings").addEventListener("click", (e) => { if (e.target === $("settings")) $("settings").close(); });
for (const btn of document.querySelectorAll("#st-tabs button")) {
  btn.addEventListener("click", () => stShow(btn.dataset.tab));
}
