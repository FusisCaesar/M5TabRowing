"use strict";

// Session details: which club and boat a session was rowed in, who was in the crew, and who may see it
// (only the crew and you, or everyone in the club). It opens after a recording was read in, when you are
// in a club, and from the Details button in the Overview. The server only accepts clubs you are in,
// boats of that club, and crew who are members of it. Only the person who read the recording sets this.

Object.assign(CHROME.en, { details: "Details" });
Object.assign(CHROME.nl, { details: "Details" });
applyChrome();

const SD_COPY = {
  en: {
    title: "Session details",
    lead: "Say which boat this was and who rowed, so it can be compared with other sessions in the same boat.",
    name: "Title",
    club: "Club",
    noClub: "No club",
    boat: "Boat",
    noBoat: "Not said",
    crew: "Who rowed",
    visibility: "Who can see this session",
    private: "Only the crew and me",
    shared: "Everyone in the club",
    needClub: "Pick a club to share this session with it.",
    noClubs: "You are not in a club yet. Start or join one to share sessions and compare them by boat.",
    openClubs: "Clubs",
    save: "Save",
    saving: "Saving…",
    cancel: "Cancel",
    failed: "Could not save. Try again.",
    archived: "archived",
    you: "you",
    line: (parts) => parts.join(" · "),
    privateTag: "private",
    sharedTag: "shared with the club",
  },
  nl: {
    title: "Sessiegegevens",
    lead: "Geef aan in welke boot dit was en wie er roeide, zodat je het kunt vergelijken met andere sessies in dezelfde boot.",
    name: "Titel",
    club: "Club",
    noClub: "Geen club",
    boat: "Boot",
    noBoat: "Niet opgegeven",
    crew: "Wie roeiden er",
    visibility: "Wie kan deze sessie zien",
    private: "Alleen de ploeg en ik",
    shared: "Iedereen in de club",
    needClub: "Kies een club om de sessie ermee te delen.",
    noClubs: "Je zit nog niet in een club. Start of kies er een om sessies te delen en per boot te vergelijken.",
    openClubs: "Clubs",
    save: "Opslaan",
    saving: "Opslaan…",
    cancel: "Annuleren",
    failed: "Opslaan lukte niet. Probeer het opnieuw.",
    archived: "gearchiveerd",
    you: "jij",
    line: (parts) => parts.join(" · "),
    privateTag: "privé",
    sharedTag: "gedeeld met de club",
  },
};

const sd = { id: null, title: "", club: null, boat: null, crew: new Set(), visibility: "private", message: "", busy: false };
const SD_LAST = "stroke-session-last";

function sdCopy() { return SD_COPY[lang()]; }
function sdSession(id) { return state.sessions.find((s) => s.id === id) || null; }

function sdLast() {
  try { return JSON.parse(localStorage.getItem(SD_LAST) || "{}") || {}; } catch (err) { return {}; }
}

// The words under the title in the Overview, and the Details button that goes with them.
function sessionDlgSync() {
  const button = $("ov-details");
  const line = $("ov-meta");
  if (!button || !line) return;
  const c = sdCopy();
  const s = sdSession($("session").value);
  const mine = !!s && s.mine && !s.demo && auth.enabled && !!auth.user;
  button.hidden = !mine;
  button.textContent = CHROME[lang()].details;
  const parts = [];
  if (s && s.club) parts.push(s.club.name);
  if (s && s.boat) parts.push(s.boat.name);
  if (s && s.crew && s.crew.length) parts.push(s.crew.map((m) => m.name).join(", "));
  if (s && s.club && s.visibility) parts.push(s.visibility === "club" ? c.sharedTag : c.privateTag);
  if (s && !s.mine && s.owner) parts.push(s.owner);
  line.textContent = c.line(parts);
  line.hidden = !parts.length;
}

// The list of sessions again, without reading the open session once more.
async function sessionDlgRefresh() {
  state.sessions = await getJSON("/api/sessions");
  for (const opt of $("session").options) {
    const s = sdSession(opt.value);
    if (s) opt.textContent = s.name + "  (" + s.strokes + ")";
  }
  if (typeof cmpSessions === "function") cmpSessions();
  if (typeof pickerSync === "function") pickerSync();
  sessionDlgSync();
}

function sdMembers() {
  const club = clubsFind(sd.club);
  return club ? club.members : [];
}

function sdBoats() {
  const club = clubsFind(sd.club);
  return club ? club.boats.filter((b) => !b.archived || b.id === sd.boat) : [];
}

// The window follows what is picked in it: a club decides the boats and the crew on offer.
function sdRead() {
  const form = $("meta-body");
  if (!form.querySelector("form")) return;
  const f = form.querySelector("form").elements;
  sd.title = f.title.value;
  sd.club = f.club && f.club.value ? Number(f.club.value) : null;
  sd.boat = f.boat && f.boat.value ? Number(f.boat.value) : null;
  sd.visibility = sd.club && f.visibility && f.visibility.value === "club" ? "club" : "private";
  sd.crew = new Set([...form.querySelectorAll("input[name=crew]:checked")].map((box) => Number(box.value)));
}

function sdRender() {
  const c = sdCopy();
  const body = $("meta-body");
  const list = clubs.list || [];
  const esc = authEsc;
  let html = "<h2>" + c.title + "</h2><p class=\"auth-lead\">" + c.lead + "</p><form id=\"meta-form\">"
    + "<label><span>" + c.name + "</span><input name=\"title\" type=\"text\" maxlength=\"80\" value=\"" + esc(sd.title) + "\"></label>";
  if (!list.length) {
    html += "<p class=\"cl-help\">" + c.noClubs + "</p>";
  } else {
    html += "<label><span>" + c.club + "</span><select name=\"club\"><option value=\"\">" + c.noClub + "</option>"
      + list.map((club) => "<option value=\"" + club.id + "\"" + (club.id === sd.club ? " selected" : "") + ">" + esc(club.name) + "</option>").join("")
      + "</select></label>";
    if (sd.club) {
      html += "<label><span>" + c.boat + "</span><select name=\"boat\"><option value=\"\">" + c.noBoat + "</option>"
        + sdBoats().map((b) => "<option value=\"" + b.id + "\"" + (b.id === sd.boat ? " selected" : "") + ">" + esc(b.name)
          + " (" + esc(b.class) + ")" + (b.archived ? " · " + c.archived : "") + "</option>").join("") + "</select></label>";
      html += "<fieldset class=\"sd-crew\"><legend>" + c.crew + "</legend>"
        + sdMembers().map((m) => "<label class=\"sd-check\"><input type=\"checkbox\" name=\"crew\" value=\"" + m.id + "\""
          + (sd.crew.has(m.id) ? " checked" : "") + "><span>" + esc(m.name) + (auth.user && m.id === auth.user.id ? " (" + c.you + ")" : "") + "</span></label>").join("")
        + "</fieldset>";
    }
    html += "<fieldset class=\"sd-vis\"><legend>" + c.visibility + "</legend>"
      + "<label class=\"sd-check\"><input type=\"radio\" name=\"visibility\" value=\"private\"" + (sd.visibility !== "club" || !sd.club ? " checked" : "") + "><span>" + c.private + "</span></label>"
      + "<label class=\"sd-check\"><input type=\"radio\" name=\"visibility\" value=\"club\"" + (sd.visibility === "club" && sd.club ? " checked" : "") + (sd.club ? "" : " disabled") + "><span>" + c.shared + "</span></label>"
      + (sd.club ? "" : "<small>" + c.needClub + "</small>") + "</fieldset>";
  }
  html += "<div class=\"auth-actions\"><button type=\"submit\"" + (sd.busy ? " disabled" : "") + ">" + c.save + "</button>"
    + "<button type=\"button\" id=\"meta-cancel\" class=\"quiet\">" + c.cancel + "</button>"
    + (list.length ? "" : "<button type=\"button\" id=\"meta-clubs\" class=\"quiet\">" + c.openClubs + "</button>") + "</div>"
    + "</form><p class=\"auth-msg\" role=\"status\">" + esc(sd.message) + "</p>";
  body.innerHTML = html;
  const form = $("meta-form");
  form.addEventListener("submit", (e) => { e.preventDefault(); sdSave(); });
  $("meta-cancel").addEventListener("click", () => $("meta").close());
  if ($("meta-clubs")) $("meta-clubs").addEventListener("click", () => { $("meta").close(); stOpen("clubs"); });
  if (form.elements.club) {
    form.elements.club.addEventListener("change", () => {
      sdRead();
      sd.boat = null;
      const last = sdLast();
      const club = clubsFind(sd.club);
      if (club && last.club === club.id && club.boats.some((b) => b.id === last.boat && !b.archived)) sd.boat = last.boat;
      sd.crew = new Set(club && auth.user && club.members.some((m) => m.id === auth.user.id) ? [auth.user.id] : []);
      if (!sd.club) sd.visibility = "private";
      sdRender();
    });
  }
}

async function sdSave() {
  const c = sdCopy();
  sdRead();
  sd.busy = true;
  sd.message = c.saving;
  sdRender();
  try {
    const { status, data } = await clubsCall("/api/session/meta", {
      id: sd.id, title: sd.title.trim(), club_id: sd.club, boat_id: sd.boat, crew: [...sd.crew], visibility: sd.visibility,
    });
    if (status === 401) { $("meta").close(); return authNeeded(); }
    if (status !== 200) throw new Error(data.error || c.failed);
    if (sd.club) {
      try { localStorage.setItem(SD_LAST, JSON.stringify({ club: sd.club, boat: sd.boat, visibility: sd.visibility })); } catch (err) { /* storage blocked */ }
    }
    sd.busy = false;
    $("meta").close();
    await sessionDlgRefresh();
    return;
  } catch (err) {
    sd.message = err.message || c.failed;
  }
  sd.busy = false;
  sdRender();
}

// A club changed in Settings while this window is open (rare, but cheap to follow).
function sessionDlgClubsChanged() {
  if ($("meta").open) { sdRead(); sdRender(); }
}

async function sdOpen(id, fresh) {
  const s = sdSession(id);
  if (!s || !auth.user) return;
  try { await clubsLoad(true); } catch (err) { clubs.list = []; }
  const last = sdLast();
  sd.id = id;
  sd.title = s.name;
  sd.club = s.club ? s.club.id : null;
  sd.boat = s.boat ? s.boat.id : null;
  sd.crew = new Set((s.crew || []).map((m) => m.id));
  sd.visibility = s.visibility === "club" ? "club" : "private";
  sd.message = "";
  sd.busy = false;
  if (fresh && !sd.club) {
    // A new recording starts from what you said last time.
    const club = clubsFind(last.club) || ((clubs.list || []).length === 1 ? clubs.list[0] : null);
    if (club) {
      sd.club = club.id;
      if (last.club === club.id && club.boats.some((b) => b.id === last.boat && !b.archived)) sd.boat = last.boat;
      if (club.members.some((m) => m.id === auth.user.id)) sd.crew = new Set([auth.user.id]);
      if (last.club === club.id && last.visibility === "club") sd.visibility = "club";
    }
  }
  sdRender();
  if (!$("meta").open) $("meta").showModal();
}

// Called once a recording was read in and listed.
async function metaAfterUpload(id) {
  if (!auth.enabled || !auth.user) return;
  const s = sdSession(id);
  if (!s || !s.mine || s.club) return;
  try { await clubsLoad(true); } catch (err) { return; }
  if (!(clubs.list || []).length) return;
  sdOpen(id, true);
}

$("ov-details").addEventListener("click", () => sdOpen($("session").value, false));
$("meta").addEventListener("click", (e) => { if (e.target === $("meta")) $("meta").close(); });
$("lang").addEventListener("change", () => { sessionDlgSync(); if ($("meta").open) { sdRead(); sdRender(); } });
