"use strict";

// Clubs tab of the Settings window: the clubs you are in, their boats and members. Anyone signed in can
// start a club (and becomes its admin) or join one with the code an admin shares. Admins add boats and
// invite members by e-mail address. The server decides who may do what; the page only asks.
// clubs.list is also what the session details window and the compare filters read.

Object.assign(CHROME.en, { pageClubs: "Clubs" });
Object.assign(CHROME.nl, { pageClubs: "Clubs" });
applyChrome();

const BOAT_CLASSES = ["1x", "2x", "2-", "4x", "4-", "4+", "8+", "other"];

const CLUBS_COPY = {
  en: {
    title: "Your clubs",
    lead: "Sessions can be shared with the members of a club, and compared by boat. Start a club for your rowing club, or join one with the code its admin gives you.",
    loading: "Loading…",
    denied: "Sign in to see your clubs.",
    admin: "admin",
    member: "member",
    members: "Members",
    boats: "Boats",
    noBoats: "No boats yet.",
    addBoat: "Add a boat",
    boatName: "Boat name",
    boatClass: "Class",
    classes: { "1x": "1x single", "2x": "2x double", "2-": "2- pair", "4x": "4x quad", "4-": "4- four", "4+": "4+ coxed four", "8+": "8+ eight", other: "Other" },
    archive: "Archive",
    restore: "Restore",
    archived: "archived",
    save: "Save",
    makeAdmin: "Make admin",
    makeMember: "Make member",
    remove: "Remove",
    removeAsk: (name) => "Remove " + name + " from the club?",
    leave: "Leave club",
    leaveAsk: (name) => "Leave " + name + "? Your sessions in this club become private again.",
    you: "you",
    code: "Join code",
    codeHelp: "Anyone with this code can join the club. Share it only with your members.",
    copy: "Copy",
    copied: "Copied",
    newCode: "New code",
    newCodeAsk: "Make a new code? The old one stops working.",
    invite: "Invite by e-mail",
    inviteHelp: "They join automatically when they sign in with this address.",
    email: "E-mail address",
    send: "Invite",
    waiting: "Invited, not signed in yet",
    withdraw: "Withdraw",
    startTitle: "Start a club",
    startName: "Club name",
    start: "Start club",
    joinTitle: "Join a club",
    joinCode: "Join code",
    join: "Join",
    done: "Done.",
    failed: "Something went wrong. Try again.",
  },
  nl: {
    title: "Jouw clubs",
    lead: "Sessies kun je delen met de leden van een club en vergelijken per boot. Start een club voor je roeivereniging, of word lid met de code die de beheerder je geeft.",
    loading: "Laden…",
    denied: "Log in om je clubs te zien.",
    admin: "beheerder",
    member: "lid",
    members: "Leden",
    boats: "Boten",
    noBoats: "Nog geen boten.",
    addBoat: "Boot toevoegen",
    boatName: "Naam van de boot",
    boatClass: "Klasse",
    classes: { "1x": "1x skiff", "2x": "2x dubbeltwee", "2-": "2- twee zonder", "4x": "4x dubbelvier", "4-": "4- vier zonder", "4+": "4+ vier met", "8+": "8+ acht", other: "Anders" },
    archive: "Archiveer",
    restore: "Herstel",
    archived: "gearchiveerd",
    save: "Opslaan",
    makeAdmin: "Maak beheerder",
    makeMember: "Maak lid",
    remove: "Verwijder",
    removeAsk: (name) => name + " uit de club verwijderen?",
    leave: "Club verlaten",
    leaveAsk: (name) => name + " verlaten? Je sessies in deze club worden weer privé.",
    you: "jij",
    code: "Aanmeldcode",
    codeHelp: "Wie deze code heeft, kan lid worden van de club. Deel hem alleen met je leden.",
    copy: "Kopieer",
    copied: "Gekopieerd",
    newCode: "Nieuwe code",
    newCodeAsk: "Een nieuwe code maken? De oude werkt dan niet meer.",
    invite: "Uitnodigen per e-mail",
    inviteHelp: "Ze zijn automatisch lid zodra ze inloggen met dit adres.",
    email: "E-mailadres",
    send: "Nodig uit",
    waiting: "Uitgenodigd, nog niet ingelogd",
    withdraw: "Trek in",
    startTitle: "Start een club",
    startName: "Naam van de club",
    start: "Start club",
    joinTitle: "Word lid van een club",
    joinCode: "Aanmeldcode",
    join: "Word lid",
    done: "Klaar.",
    failed: "Er ging iets mis. Probeer het opnieuw.",
  },
};

const clubs = { list: null, message: "", busy: false };

function clubsCopy() { return CLUBS_COPY[lang()]; }

function clubsFind(id) { return (clubs.list || []).find((c) => c.id === id) || null; }

// What the server answers: { status, data }.
async function clubsCall(url, body) {
  const options = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const res = await fetch(url, options);
  let data = {};
  try { data = await res.json(); } catch (err) { /* not JSON */ }
  return { status: res.status, data };
}

// Fetches the clubs (once, or again when `again`). Resolves to the list, [] when signed out.
async function clubsLoad(again) {
  if (!auth.enabled || !auth.user) { clubs.list = []; return clubs.list; }
  if (clubs.list && !again) return clubs.list;
  const { status, data } = await clubsCall("/api/clubs");
  clubs.list = status === 200 ? data.clubs : [];
  return clubs.list;
}

// One change to a club. The server answers with the new list, which is drawn at once.
async function clubsAct(url, body) {
  const c = clubsCopy();
  if (clubs.busy) return null;
  clubs.busy = true;
  clubs.message = "";
  let result = null;
  try {
    const { status, data } = await clubsCall(url, body);
    if (status === 200) {
      clubs.list = data.clubs;
      clubs.message = c.done;
      result = data;
    } else if (status === 401) {
      authNeeded();
    } else {
      clubs.message = data.error || c.failed;
    }
  } catch (err) {
    clubs.message = c.failed;
  }
  clubs.busy = false;
  clubsRender();
  if (typeof sessionDlgClubsChanged === "function") sessionDlgClubsChanged();
  if (typeof cmpRenderAll === "function" && document.body.classList.contains("page-compare")) cmpRenderAll();
  return result;
}

function clubsEsc(text) { return authEsc(text); }

function clubsClassOptions(selected) {
  const names = clubsCopy().classes;
  return BOAT_CLASSES.map((k) => "<option value=\"" + k + "\"" + (k === selected ? " selected" : "") + ">" + clubsEsc(names[k]) + "</option>").join("");
}

function clubsRenderOne(club) {
  const c = clubsCopy();
  const admin = club.role === "admin";
  const me = auth.user ? auth.user.id : null;
  let html = "<section class=\"cl-club\" data-club=\"" + club.id + "\"><div class=\"cl-top\"><h3>" + clubsEsc(club.name) + "</h3>"
    + "<span class=\"cl-role\">" + (admin ? c.admin : c.member) + "</span>"
    + "<button type=\"button\" class=\"quiet\" data-act=\"leave\">" + c.leave + "</button></div>";

  html += "<div class=\"cl-cols\"><div><h4>" + c.members + " (" + club.members.length + ")</h4><ul class=\"cl-list\">";
  for (const m of club.members) {
    const self = m.id === me;
    html += "<li data-user=\"" + m.id + "\"><span class=\"cl-who\"><b>" + clubsEsc(m.name) + (self ? " (" + c.you + ")" : "") + "</b>"
      + (m.email ? "<small>" + clubsEsc(m.email) + "</small>" : "") + "</span>"
      + "<span class=\"cl-role\">" + (m.role === "admin" ? c.admin : c.member) + "</span>";
    if (admin && !self) {
      html += "<button type=\"button\" class=\"quiet\" data-act=\"role\" data-role=\"" + (m.role === "admin" ? "member" : "admin") + "\">"
        + (m.role === "admin" ? c.makeMember : c.makeAdmin) + "</button>"
        + "<button type=\"button\" class=\"quiet\" data-act=\"remove\">" + c.remove + "</button>";
    }
    html += "</li>";
  }
  html += "</ul>";
  if (admin) {
    html += "<h4>" + c.invite + "</h4><p class=\"cl-help\">" + c.inviteHelp + "</p>"
      + "<form class=\"cl-form\" data-act=\"invite\"><input type=\"email\" name=\"email\" placeholder=\"" + c.email + "\" maxlength=\"254\" required>"
      + "<button type=\"submit\">" + c.send + "</button></form>";
    if (club.invites && club.invites.length) {
      html += "<p class=\"cl-help\">" + c.waiting + "</p><ul class=\"cl-list\">";
      for (const email of club.invites) {
        html += "<li data-email=\"" + clubsEsc(email) + "\"><span class=\"cl-who\"><b>" + clubsEsc(email) + "</b></span>"
          + "<button type=\"button\" class=\"quiet\" data-act=\"uninvite\">" + c.withdraw + "</button></li>";
      }
      html += "</ul>";
    }
    html += "<h4>" + c.code + "</h4><p class=\"cl-help\">" + c.codeHelp + "</p>"
      + "<div class=\"cl-code\"><code>" + clubsEsc(club.join_code.slice(0, 4) + " " + club.join_code.slice(4)) + "</code>"
      + "<button type=\"button\" class=\"quiet\" data-act=\"copy\">" + c.copy + "</button>"
      + "<button type=\"button\" class=\"quiet\" data-act=\"rotate\">" + c.newCode + "</button></div>";
  }
  html += "</div><div><h4>" + c.boats + "</h4>";
  if (!club.boats.length) html += "<p class=\"cl-help\">" + c.noBoats + "</p>";
  html += "<ul class=\"cl-list\">";
  for (const b of club.boats) {
    html += "<li data-boat=\"" + b.id + "\" class=\"" + (b.archived ? "off" : "") + "\">";
    if (admin) {
      html += "<form class=\"cl-form cl-boat\" data-act=\"boat\"><input type=\"text\" name=\"name\" maxlength=\"40\" required value=\"" + clubsEsc(b.name) + "\">"
        + "<select name=\"class\">" + clubsClassOptions(b.class) + "</select><button type=\"submit\" class=\"quiet\">" + c.save + "</button>"
        + "<button type=\"button\" class=\"quiet\" data-act=\"archive\" data-archived=\"" + (b.archived ? "0" : "1") + "\">" + (b.archived ? c.restore : c.archive) + "</button></form>";
    } else {
      html += "<span class=\"cl-who\"><b>" + clubsEsc(b.name) + "</b><small>" + clubsEsc(c.classes[b.class] || b.class)
        + (b.archived ? " · " + c.archived : "") + "</small></span>";
    }
    html += "</li>";
  }
  html += "</ul>";
  if (admin) {
    html += "<h4>" + c.addBoat + "</h4><form class=\"cl-form cl-boat\" data-act=\"boat\"><input type=\"text\" name=\"name\" maxlength=\"40\" placeholder=\"" + c.boatName + "\" required>"
      + "<select name=\"class\" aria-label=\"" + c.boatClass + "\">" + clubsClassOptions("4x") + "</select><button type=\"submit\">" + c.addBoat + "</button></form>";
  }
  return html + "</div></div></section>";
}

function clubsRender() {
  const c = clubsCopy();
  const box = $("clubs");
  if (!box) return;
  let html = "<div class=\"disk-card cl-card\"><h2>" + c.title + "</h2><p class=\"disk-lead\">" + c.lead + "</p>";
  if (!auth.user) {
    html += "<p class=\"disk-msg\">" + c.denied + "</p></div>";
    box.innerHTML = html;
    return;
  }
  if (clubs.list === null) {
    box.innerHTML = html + "<p class=\"disk-msg\">" + c.loading + "</p></div>";
    return;
  }
  for (const club of clubs.list) html += clubsRenderOne(club);
  html += "<div class=\"cl-cols cl-new\"><form class=\"cl-form-block\" data-act=\"create\"><h4>" + c.startTitle + "</h4>"
    + "<div class=\"cl-form\"><input type=\"text\" name=\"name\" maxlength=\"60\" placeholder=\"" + c.startName + "\" required><button type=\"submit\">" + c.start + "</button></div></form>"
    + "<form class=\"cl-form-block\" data-act=\"join\"><h4>" + c.joinTitle + "</h4>"
    + "<div class=\"cl-form\"><input type=\"text\" name=\"code\" maxlength=\"12\" autocapitalize=\"characters\" autocomplete=\"off\" placeholder=\"" + c.joinCode + "\" required><button type=\"submit\">" + c.join + "</button></div></form></div>"
    + "<p class=\"disk-msg\" role=\"status\">" + clubsEsc(clubs.message) + "</p></div>";
  box.innerHTML = html;
}

async function clubsShow() {
  clubs.message = "";
  clubsRender();
  try { await clubsLoad(true); } catch (err) { clubs.list = []; }
  clubsRender();
}

// Clicks and form submits inside the panel, found by their data-act.
function clubsTarget(el) {
  const club = el.closest("[data-club]");
  const li = el.closest("li");
  return {
    club: club ? Number(club.dataset.club) : null,
    user: li && li.dataset.user ? Number(li.dataset.user) : null,
    boat: li && li.dataset.boat ? Number(li.dataset.boat) : null,
    email: li && li.dataset.email ? li.dataset.email : null,
  };
}

$("clubs").addEventListener("click", async (e) => {
  const button = e.target.closest("button[data-act]");
  if (!button) return;
  const c = clubsCopy();
  const t = clubsTarget(button);
  const club = clubsFind(t.club);
  const act = button.dataset.act;
  if (act === "leave") {
    if (window.confirm(c.leaveAsk(club.name))) await clubsAct("/api/clubs/leave", { club_id: t.club });
  } else if (act === "remove") {
    const who = club.members.find((m) => m.id === t.user);
    if (window.confirm(c.removeAsk(who ? who.name : ""))) await clubsAct("/api/clubs/remove", { club_id: t.club, user_id: t.user });
  } else if (act === "role") {
    await clubsAct("/api/clubs/role", { club_id: t.club, user_id: t.user, role: button.dataset.role });
  } else if (act === "uninvite") {
    await clubsAct("/api/clubs/uninvite", { club_id: t.club, email: t.email });
  } else if (act === "rotate") {
    if (window.confirm(c.newCodeAsk)) await clubsAct("/api/clubs/rotate-code", { club_id: t.club });
  } else if (act === "archive") {
    await clubsAct("/api/clubs/boat", { club_id: t.club, boat_id: t.boat, archived: button.dataset.archived === "1" });
  } else if (act === "copy") {
    try {
      await navigator.clipboard.writeText(club.join_code);
      button.textContent = c.copied;
    } catch (err) { /* no clipboard: the code is on the screen */ }
  }
});

$("clubs").addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-act]");
  if (!form) return;
  e.preventDefault();
  const t = clubsTarget(form);
  const field = (name) => form.elements[name].value;
  const act = form.dataset.act;
  if (act === "create") await clubsAct("/api/clubs/create", { name: field("name") });
  else if (act === "join") await clubsAct("/api/clubs/join", { code: field("code") });
  else if (act === "invite") await clubsAct("/api/clubs/invite", { club_id: t.club, email: field("email") });
  else if (act === "boat") await clubsAct("/api/clubs/boat", { club_id: t.club, boat_id: t.boat, name: field("name"), class: field("class") });
});

$("lang").addEventListener("change", () => { if ($("settings").open && st.tab === "clubs") clubsRender(); });
