"use strict";

// Session details: which club and boat a session was rowed in, who was in the crew, and who may see it
// (only the crew and you, or everyone in the club). It opens after every recording that was read in, and
// from the Details buttons (toolbar and Overview) for a session you already have. Boat and crew are
// chosen from the club's; a boat that is not there yet can be typed in, a club can be started or joined
// from the window when you have none, and an admin can invite a team mate by e-mail. The server only
// accepts clubs you are in, boats of that club, and crew who are members of it. Only the person who
// read the recording sets this.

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
    noClubs: "You are not in a club yet. A club holds your boats and your team mates; start one, or join one with the code its admin gave you.",
    openClubs: "Clubs",
    save: "Save",
    saving: "Saving…",
    cancel: "Later",
    failed: "Could not save. Try again.",
    archived: "archived",
    newBoat: "+ New boat…",
    newBoatName: "Name of the boat",
    newBoatClass: "Class",
    startClub: "Start a club",
    clubName: "Club name",
    start: "Start club",
    joinClub: "Or join one with a code",
    joinCode: "Join code",
    join: "Join",
    inviteTitle: "Team mate not in the list?",
    inviteHelp: "Invite them by e-mail. Once they have signed in, you can add them to the crew.",
    inviteEmail: "E-mail address",
    invite: "Invite",
    invited: (email) => "Invited " + email + ".",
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
    noClubs: "Je zit nog niet in een club. Een club bevat je boten en je ploeggenoten; start er een, of word lid met de code van de beheerder.",
    openClubs: "Clubs",
    save: "Opslaan",
    saving: "Opslaan…",
    cancel: "Later",
    failed: "Opslaan lukte niet. Probeer het opnieuw.",
    archived: "gearchiveerd",
    newBoat: "+ Nieuwe boot…",
    newBoatName: "Naam van de boot",
    newBoatClass: "Klasse",
    startClub: "Start een club",
    clubName: "Naam van de club",
    start: "Start club",
    joinClub: "Of word lid met een code",
    joinCode: "Aanmeldcode",
    join: "Word lid",
    inviteTitle: "Ploeggenoot staat er niet bij?",
    inviteHelp: "Nodig hem of haar uit per e-mail. Zodra die is ingelogd, kun je diegene aan de ploeg toevoegen.",
    inviteEmail: "E-mailadres",
    invite: "Nodig uit",
    invited: (email) => email + " is uitgenodigd.",
    you: "jij",
    line: (parts) => parts.join(" · "),
    privateTag: "privé",
    sharedTag: "gedeeld met de club",
  },
};

const sd = {
  id: null, title: "", club: null, boat: null, crew: new Set(), visibility: "private", message: "", busy: false,
  newBoat: "", newClass: "4x",  // a boat typed in (boat is "new" then)
};
const SD_LAST = "stroke-session-last";

function sdCopy() { return SD_COPY[lang()]; }
function sdSession(id) { return state.sessions.find((s) => s.id === id) || null; }

function sdLast() {
  try { return JSON.parse(localStorage.getItem(SD_LAST) || "{}") || {}; } catch (err) { return {}; }
}

// The words under the title in the Overview, and the Details buttons that go with them.
function sessionDlgSync() {
  const line = $("ov-meta");
  if (!line) return;
  const c = sdCopy();
  const s = sdSession($("session").value);
  const mine = !!s && s.mine && !s.demo && auth.enabled && !!auth.user;
  for (const button of [$("ov-details"), $("session-details")]) {
    button.hidden = !mine;
    button.textContent = CHROME[lang()].details;
  }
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

function sdIsAdmin() {
  const club = clubsFind(sd.club);
  return !!club && club.role === "admin";
}

// The window follows what is picked in it: a club decides the boats and the crew on offer.
function sdRead() {
  const form = $("meta-body");
  if (!form.querySelector("form")) return;
  const f = form.querySelector("form").elements;
  sd.title = f.title.value;
  sd.club = f.club && f.club.value ? Number(f.club.value) : null;
  if (f.boat) sd.boat = f.boat.value === "new" ? "new" : f.boat.value ? Number(f.boat.value) : null;
  else sd.boat = null;
  if (f.newboat) { sd.newBoat = f.newboat.value; sd.newClass = f.newclass.value; }
  sd.visibility = sd.club && f.visibility && f.visibility.value === "club" ? "club" : "private";
  sd.crew = new Set([...form.querySelectorAll("input[name=crew]:checked")].map((box) => Number(box.value)));
}

function sdRender() {
  const c = sdCopy();
  const body = $("meta-body");
  const list = clubs.list || [];
  const esc = authEsc;
  const classes = clubsCopy().classes;
  let html = "<h2>" + c.title + "</h2><p class=\"auth-lead\">" + c.lead + "</p><form id=\"meta-form\">"
    + "<label><span>" + c.name + "</span><input name=\"title\" type=\"text\" maxlength=\"80\" value=\"" + esc(sd.title) + "\"></label>";
  if (list.length) {
    html += "<label><span>" + c.club + "</span><select name=\"club\"><option value=\"\">" + c.noClub + "</option>"
      + list.map((club) => "<option value=\"" + club.id + "\"" + (club.id === sd.club ? " selected" : "") + ">" + esc(club.name) + "</option>").join("")
      + "</select></label>";
    if (sd.club) {
      html += "<label><span>" + c.boat + "</span><select name=\"boat\"><option value=\"\">" + c.noBoat + "</option>"
        + sdBoats().map((b) => "<option value=\"" + b.id + "\"" + (b.id === sd.boat ? " selected" : "") + ">" + esc(b.name)
          + " (" + esc(b.class) + ")" + (b.archived ? " · " + c.archived : "") + "</option>").join("")
        + "<option value=\"new\"" + (sd.boat === "new" ? " selected" : "") + ">" + c.newBoat + "</option></select></label>";
      if (sd.boat === "new") {
        html += "<div class=\"sd-newboat\"><input name=\"newboat\" type=\"text\" maxlength=\"40\" placeholder=\"" + c.newBoatName + "\" value=\"" + esc(sd.newBoat) + "\" required>"
          + "<select name=\"newclass\" aria-label=\"" + c.newBoatClass + "\">"
          + BOAT_CLASSES.map((k) => "<option value=\"" + k + "\"" + (k === sd.newClass ? " selected" : "") + ">" + esc(classes[k]) + "</option>").join("")
          + "</select></div>";
      }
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
    + "<button type=\"button\" id=\"meta-cancel\" class=\"quiet\">" + c.cancel + "</button></div></form>";
  if (!list.length) {
    // No club yet: start one here, or join one with a code.
    html += "<div class=\"sd-extra\"><h3>" + c.startClub + "</h3><p class=\"cl-help\">" + c.noClubs + "</p>"
      + "<div class=\"cl-form\"><input id=\"meta-clubname\" type=\"text\" maxlength=\"60\" placeholder=\"" + c.clubName + "\">"
      + "<button type=\"button\" id=\"meta-start\"" + (sd.busy ? " disabled" : "") + ">" + c.start + "</button></div>"
      + "<p class=\"cl-help\">" + c.joinClub + "</p>"
      + "<div class=\"cl-form\"><input id=\"meta-joincode\" type=\"text\" maxlength=\"12\" autocomplete=\"off\" placeholder=\"" + c.joinCode + "\">"
      + "<button type=\"button\" id=\"meta-join\" class=\"quiet\"" + (sd.busy ? " disabled" : "") + ">" + c.join + "</button></div></div>";
  } else if (sd.club && sdIsAdmin()) {
    html += "<div class=\"sd-extra\"><h3>" + c.inviteTitle + "</h3><p class=\"cl-help\">" + c.inviteHelp + "</p>"
      + "<div class=\"cl-form\"><input id=\"meta-invite-email\" type=\"email\" maxlength=\"254\" placeholder=\"" + c.inviteEmail + "\">"
      + "<button type=\"button\" id=\"meta-invite\" class=\"quiet\"" + (sd.busy ? " disabled" : "") + ">" + c.invite + "</button></div></div>";
  }
  html += "<p class=\"auth-msg\" role=\"status\">" + esc(sd.message) + "</p>";
  body.innerHTML = html;
  const form = $("meta-form");
  form.addEventListener("submit", (e) => { e.preventDefault(); sdSave(); });
  $("meta-cancel").addEventListener("click", () => $("meta").close());
  if ($("meta-start")) $("meta-start").addEventListener("click", () => sdClubCall("/api/clubs/create", { name: $("meta-clubname").value }));
  if ($("meta-join")) $("meta-join").addEventListener("click", () => sdClubCall("/api/clubs/join", { code: $("meta-joincode").value }));
  if ($("meta-invite")) {
    $("meta-invite").addEventListener("click", async () => {
      const email = $("meta-invite-email").value.trim();
      if (!email) return;
      sdRead();
      const ok = await sdClubCall("/api/clubs/invite", { club_id: sd.club, email }, false);
      if (ok) { sd.message = c.invited(email); sdRender(); }
    });
  }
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
  if (form.elements.boat) {
    form.elements.boat.addEventListener("change", () => {
      sdRead();
      sdRender();
      if (sd.boat === "new" && form.elements.newboat) $("meta-form").elements.newboat.focus();
    });
  }
}

// A club call made from this window (start, join, invite). The new list of clubs replaces the old one;
// starting or joining also picks that club, with you as the crew.
async function sdClubCall(url, body, pick = true) {
  const c = sdCopy();
  if (sd.busy) return false;
  sdRead();
  sd.busy = true;
  sd.message = "";
  let done = false;
  try {
    const { status, data } = await clubsCall(url, body);
    if (status === 401) { $("meta").close(); authNeeded(); return false; }
    if (status !== 200) throw new Error(data.error || c.failed);
    clubs.list = data.clubs;
    done = true;
    if (pick && data.id) {
      const club = clubsFind(data.id);
      sd.club = data.id;
      sd.boat = null;
      sd.crew = new Set(club && auth.user && club.members.some((m) => m.id === auth.user.id) ? [auth.user.id] : []);
    }
  } catch (err) {
    sd.message = err.message || c.failed;
  }
  sd.busy = false;
  sdRender();
  return done;
}

async function sdSave() {
  const c = sdCopy();
  sdRead();
  sd.busy = true;
  sd.message = c.saving;
  sdRender();
  try {
    if (sd.boat === "new") {
      // A boat typed in is added to the club first, then chosen.
      const made = await clubsCall("/api/clubs/boat", { club_id: sd.club, name: sd.newBoat, class: sd.newClass });
      if (made.status === 401) { $("meta").close(); return authNeeded(); }
      if (made.status !== 200) throw new Error(made.data.error || c.failed);
      clubs.list = made.data.clubs;
      sd.boat = made.data.id;
      sd.newBoat = "";
    }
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
  if ($("meta").open && !sd.busy) { sdRead(); sdRender(); }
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
  sd.newBoat = "";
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

// Called once a recording was read in and listed: ask for its details (unless it already has them).
async function metaAfterUpload(id) {
  if (!auth.enabled || !auth.user) return;
  const s = sdSession(id);
  if (!s || !s.mine || s.club) return;
  sdOpen(id, true);
}

$("ov-details").addEventListener("click", () => sdOpen($("session").value, false));
$("session-details").addEventListener("click", () => sdOpen($("session").value, false));
$("meta").addEventListener("click", (e) => { if (e.target === $("meta")) $("meta").close(); });
$("lang").addEventListener("change", () => { sessionDlgSync(); if ($("meta").open) { sdRead(); sdRender(); } });
