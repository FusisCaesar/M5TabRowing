"use strict";

// Disk tab of the Settings window: what the server has stored, and a way to remove it. It is for the site
// admins (SITE_ADMINS on the server); the server checks who is asking, the page only asks.

Object.assign(CHROME.en, { pageDisk: "Disk" });
Object.assign(CHROME.nl, { pageDisk: "Schijf" });
applyChrome();

const DISK_COPY = {
  en: {
    title: "Disk management",
    lead: "See what this server has stored and remove what you no longer need. Removed recordings can be read from the tablet again.",
    denied: "Only the site admins can manage the disk. Sign in with an admin address.",
    used: "Recordings",
    free: "Free",
    of: "of",
    path: "Stored in",
    transient: "This storage is not persistent here: everything on it is lost when the server restarts.",
    sessions: "Sessions",
    none: "Nothing is stored.",
    name: "Session",
    size: "Size",
    saved: "Saved",
    files: "Files",
    cached: "open in memory",
    other: "Other files",
    selectAll: "Select all",
    selectNone: "Select none",
    remove: (n) => n ? "Delete " + n + " selected" : "Delete selected",
    refresh: "Refresh",
    owner: "Owner",
    analysis: "of which saved analysis",
    clearCache: (size) => "Clear saved analysis (" + size + ")",
    clearAsk: (size) => "Delete the saved analysis (" + size + ")? Sessions stay; each is analysed again the next time it is opened, which takes a while for a long one.",
    cleared: (n, size) => "Saved analysis deleted: " + n + (n === 1 ? " file, " : " files, ") + size + ".",
    rename: "Rename",
    renameAsk: "Name for this session (leave empty to go back to the file name):",
    ask: (n, size) => "Delete " + n + (n === 1 ? " item" : " items") + " (" + size + ") from the server? This cannot be undone.",
    done: (n) => n + (n === 1 ? " item deleted." : " items deleted."),
    failed: (n) => n + " could not be deleted.",
    loading: "Loading…",
  },
  nl: {
    title: "Schijfbeheer",
    lead: "Zie wat deze server heeft opgeslagen en verwijder wat je niet meer nodig hebt. Verwijderde opnames kun je opnieuw van de tablet lezen.",
    denied: "Alleen de sitebeheerders kunnen de schijf beheren. Log in met een beheerdersadres.",
    used: "Opnames",
    free: "Vrij",
    of: "van",
    path: "Opgeslagen in",
    transient: "Deze opslag is hier niet blijvend: alles erop is weg als de server herstart.",
    sessions: "Sessies",
    none: "Er is niets opgeslagen.",
    name: "Sessie",
    size: "Grootte",
    saved: "Bewaard",
    files: "Bestanden",
    cached: "open in het geheugen",
    other: "Andere bestanden",
    selectAll: "Selecteer alles",
    selectNone: "Selecteer niets",
    remove: (n) => n ? "Verwijder " + n + " geselecteerd" : "Verwijder selectie",
    refresh: "Ververs",
    owner: "Eigenaar",
    analysis: "waarvan opgeslagen analyse",
    clearCache: (size) => "Wis opgeslagen analyse (" + size + ")",
    clearAsk: (size) => "De opgeslagen analyse (" + size + ") verwijderen? De sessies blijven; elke sessie wordt bij het volgende openen opnieuw geanalyseerd, wat bij een lange opname even duurt.",
    cleared: (n, size) => "Opgeslagen analyse gewist: " + n + (n === 1 ? " bestand, " : " bestanden, ") + size + ".",
    rename: "Hernoem",
    renameAsk: "Naam voor deze sessie (leeg laten voor de bestandsnaam):",
    ask: (n, size) => "Verwijder " + n + (n === 1 ? " item" : " items") + " (" + size + ") van de server? Dit kan niet ongedaan worden gemaakt.",
    done: (n) => n + (n === 1 ? " item verwijderd." : " items verwijderd."),
    failed: (n) => n + " konden niet worden verwijderd.",
    loading: "Laden…",
  },
};

const disk = { data: null, picked: new Set(), message: "", busy: false };

function diskCopy() { return DISK_COPY[lang()]; }

function diskBytes(n) {
  if (n == null) return "?";
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

function diskDate(seconds) {
  return new Date(seconds * 1000).toLocaleString(lang() === "nl" ? "nl-NL" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
}

function diskEsc(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// One call to the server. Resolves to { status, data } so a refusal can be told from an error.
async function diskCall(url, body) {
  const headers = {};
  const options = { headers };
  if (body !== undefined) {
    options.method = "POST";
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  const res = await fetch(url, options);
  let data = {};
  try { data = await res.json(); } catch (err) { /* not JSON */ }
  return { status: res.status, data };
}

function diskDenied() {
  disk.data = null;
  disk.picked.clear();
  disk.message = diskCopy().denied;
  diskRender();
}

async function diskLoad() {
  disk.busy = true;
  diskRender();
  try {
    const { status, data } = await diskCall("/api/admin/storage");
    if (status === 401 || status === 403) return diskDenied();
    if (status !== 200) throw new Error(data.error || "error " + status);
    disk.data = data;
    const present = new Set(data.sessions.map((s) => s.id).concat(data.other.map((f) => f.name)));
    for (const id of [...disk.picked]) if (!present.has(id)) disk.picked.delete(id);
  } catch (err) {
    disk.message = err.message;
  } finally {
    disk.busy = false;
    diskRender();
  }
}

// After the disk changed, the session list and anything the page kept about a session follow.
async function diskSync(ids) {
  if (typeof cmpForget === "function") for (const id of ids) cmpForget(id);
  if (typeof loadSessions === "function") {
    try { await loadSessions($("session").value); } catch (err) { /* the list shows on the next visit */ }
  }
}

async function diskRename(id) {
  const row = disk.data && disk.data.sessions.find((s) => s.id === id);
  if (!row) return;
  const name = window.prompt(diskCopy().renameAsk, row.name || row.id);
  if (name === null || name.trim() === (row.name || row.id)) return;
  disk.busy = true;
  diskRender();
  try {
    const { status, data } = await diskCall("/api/admin/rename", { id, name });
    if (status === 401 || status === 403) return diskDenied();
    if (status !== 200) throw new Error(data.error || "error " + status);
    disk.message = "";
  } catch (err) {
    disk.message = err.message;
  }
  await diskLoad();
  await diskSync([id]);
}

async function diskClearCache() {
  const d = disk.data;
  const copy = diskCopy();
  if (!d || !d.cache || !window.confirm(copy.clearAsk(diskBytes(d.cache)))) return;
  disk.busy = true;
  diskRender();
  try {
    const { status, data } = await diskCall("/api/admin/clear-cache", {});
    if (status === 401 || status === 403) return diskDenied();
    if (status !== 200) throw new Error(data.error || "error " + status);
    disk.message = copy.cleared(data.cleared, diskBytes(data.bytes));
  } catch (err) {
    disk.message = err.message;
  }
  await diskLoad();
}

async function diskDelete() {
  const d = disk.data;
  if (!d || !disk.picked.size) return;
  const copy = diskCopy();
  const ids = d.sessions.filter((s) => disk.picked.has(s.id));
  const files = d.other.filter((f) => disk.picked.has(f.name));
  const bytes = ids.reduce((sum, s) => sum + s.bytes, 0) + files.reduce((sum, f) => sum + f.bytes, 0);
  if (!window.confirm(copy.ask(ids.length + files.length, diskBytes(bytes)))) return;
  disk.busy = true;
  diskRender();
  try {
    const { status, data } = await diskCall("/api/admin/delete", { ids: ids.map((s) => s.id), files: files.map((f) => f.name) });
    if (status === 401 || status === 403) return diskDenied();
    if (status !== 200) throw new Error(data.error || "error " + status);
    disk.picked.clear();
    disk.message = copy.done(data.deleted.length) + (data.failed.length ? " " + copy.failed(data.failed.length) : "");
  } catch (err) {
    disk.message = err.message;
  }
  await diskLoad();
  await diskSync(ids.map((s) => s.id));
}

function diskRender() {
  const root = $("disk");
  if (!root) return;
  const copy = diskCopy();
  const head = "<h2>" + copy.title + "</h2><p class=\"disk-lead\">" + copy.lead + "</p>";
  if (!disk.data) {
    root.innerHTML = "<div class=\"card disk-card\">" + head
      + "<p class=\"disk-msg\" role=\"status\">" + (disk.busy ? copy.loading : diskEsc(disk.message)) + "</p></div>";
    return;
  }
  const d = disk.data;
  const used = d.total ? Math.min(100, ((d.total - d.free) / d.total) * 100) : 0;
  const mine = d.total ? Math.min(100, (d.kept / d.total) * 100) : 0;
  const rows = d.sessions.map((s) => "<tr><td><label class=\"disk-tick\"><input type=\"checkbox\" data-pick=\"" + diskEsc(s.id) + "\""
    + (disk.picked.has(s.id) ? " checked" : "") + "><b>" + diskEsc(s.name || s.id) + "</b></label>"
    + "<small>" + diskEsc([s.name ? s.id : "", s.owner ? copy.owner + ": " + s.owner : "", s.cached ? copy.cached : ""].filter(Boolean).join(" · ")) + "</small></td>"
    + "<td class=\"num\">" + diskBytes(s.bytes) + "</td><td>" + diskDate(s.saved) + "</td>"
    + "<td>" + diskEsc(s.files.join(", ")) + "</td>"
    + "<td class=\"num\"><button type=\"button\" class=\"quiet disk-rename\" data-rename=\"" + diskEsc(s.id) + "\">" + copy.rename + "</button></td></tr>").join("");
  const loose = d.other.map((f) => "<tr><td><label class=\"disk-tick\"><input type=\"checkbox\" data-pick=\"" + diskEsc(f.name) + "\""
    + (disk.picked.has(f.name) ? " checked" : "") + "><b>" + diskEsc(f.name) + "</b></label></td>"
    + "<td class=\"num\">" + diskBytes(f.bytes) + "</td><td>" + diskDate(f.saved) + "</td><td></td><td></td></tr>").join("");
  const all = d.sessions.length + d.other.length;
  root.innerHTML = "<div class=\"card disk-card\">" + head
    + "<div class=\"disk-bar\" role=\"img\" aria-label=\"" + diskBytes(d.total - d.free) + " " + copy.of + " " + diskBytes(d.total) + "\">"
    + "<i class=\"all\" style=\"width:" + used.toFixed(1) + "%\"></i><i class=\"mine\" style=\"width:" + mine.toFixed(1) + "%\"></i></div>"
    + "<p class=\"disk-stats\"><span>" + copy.used + " <b>" + diskBytes(d.kept) + "</b></span>"
    + (d.cache ? "<span>" + copy.analysis + " <b>" + diskBytes(d.cache) + "</b></span>" : "")
    + "<span>" + copy.free + " <b>" + diskBytes(d.free) + "</b> " + copy.of + " " + diskBytes(d.total) + "</span></p>"
    + "<p class=\"disk-path\">" + copy.path + " <code>" + diskEsc(d.path) + "</code></p>"
    + (d.persistent ? "" : "<p class=\"disk-warn\">" + copy.transient + "</p>")
    + "<div class=\"disk-actions\">"
    + "<button type=\"button\" id=\"disk-all\" class=\"quiet\">" + (disk.picked.size === all && all ? copy.selectNone : copy.selectAll) + "</button>"
    + "<button type=\"button\" id=\"disk-del\" class=\"danger\"" + (disk.picked.size && !disk.busy ? "" : " disabled") + ">" + copy.remove(disk.picked.size) + "</button>"
    + (d.cache ? "<button type=\"button\" id=\"disk-cache\" class=\"quiet\"" + (disk.busy ? " disabled" : "") + ">" + copy.clearCache(diskBytes(d.cache)) + "</button>" : "")
    + "<button type=\"button\" id=\"disk-refresh\" class=\"quiet\"" + (disk.busy ? " disabled" : "") + ">" + copy.refresh + "</button>"
    + "</div>"
    + "<p class=\"disk-msg\" role=\"status\">" + diskEsc(disk.message) + "</p>"
    + (all ? "<div class=\"disk-scroll\"><table id=\"disk-table\"><thead><tr><th>" + copy.name + "</th><th class=\"num\">" + copy.size
      + "</th><th>" + copy.saved + "</th><th>" + copy.files + "</th><th></th></tr></thead><tbody>" + rows
      + (loose ? "<tr class=\"disk-sep\"><td colspan=\"5\">" + copy.other + "</td></tr>" + loose : "") + "</tbody></table></div>"
      : "<p class=\"disk-msg\">" + copy.none + "</p>")
    + "</div>";
  for (const box of root.querySelectorAll("input[data-pick]")) {
    box.addEventListener("change", () => {
      if (box.checked) disk.picked.add(box.dataset.pick);
      else disk.picked.delete(box.dataset.pick);
      diskRender();
    });
  }
  for (const button of root.querySelectorAll("button[data-rename]")) {
    button.addEventListener("click", () => diskRename(button.dataset.rename));
  }
  $("disk-all").addEventListener("click", () => {
    if (disk.picked.size === all) disk.picked.clear();
    else for (const id of d.sessions.map((s) => s.id).concat(d.other.map((f) => f.name))) disk.picked.add(id);
    diskRender();
  });
  $("disk-del").addEventListener("click", diskDelete);
  if ($("disk-cache")) $("disk-cache").addEventListener("click", diskClearCache);
  $("disk-refresh").addEventListener("click", () => { disk.message = ""; diskLoad(); });
}

function diskShow() {
  disk.message = disk.data ? disk.message : "";
  diskRender();
  diskLoad();
}

$("lang").addEventListener("change", () => {
  if ($("settings").open) diskRender();
});
