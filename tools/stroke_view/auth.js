"use strict";

// Signing in: an e-mail address, a 6-digit code sent to it, nothing to remember. The cookie the server
// sets does the rest. Loading your own sessions needs it; the guide and the demo recording do not.
// A server run on your own computer has no accounts (enabled is false) and none of this shows.

Object.assign(CHROME.en, {
  signIn: "Sign in",
  signInNote: "You are looking at the demo recording. Sign in with your e-mail address to load your own sessions.",
  rename: "Rename",
  delete: "Delete",
});
Object.assign(CHROME.nl, {
  signIn: "Inloggen",
  signInNote: "Je ziet de voorbeeldopname. Log in met je e-mailadres om je eigen sessies te laden.",
  rename: "Hernoem",
  delete: "Verwijder",
});
applyChrome();

const AUTH_COPY = {
  en: {
    title: "Sign in",
    lead: "Enter your e-mail address. We send you a 6-digit code, so there is no password to remember. The first time, this makes your account.",
    email: "E-mail address",
    send: "Send code",
    sending: "Sending…",
    sent: (email) => "We sent a code to " + email + ". It works for 10 minutes.",
    code: "Code",
    verify: "Sign in",
    checking: "Checking…",
    other: "Use another address",
    again: "Send a new code",
    nameTitle: "What is your name?",
    nameLead: "Your crew mates see this name next to your sessions.",
    name: "Name",
    save: "Save",
    accountTitle: "Your account",
    signedInAs: "Signed in as",
    signOut: "Sign out",
    clubs: "Clubs and boats",
    close: "Close",
    saved: "Saved.",
    renameAsk: "Name for this session (leave empty to go back to the file name):",
    deleteAsk: (name) => "Delete the session \"" + name + "\" from the server? This cannot be undone. You can read it from the tablet again.",
    failed: "Something went wrong. Try again.",
  },
  nl: {
    title: "Inloggen",
    lead: "Vul je e-mailadres in. We sturen je een code van 6 cijfers, dus geen wachtwoord om te onthouden. De eerste keer maakt dit je account.",
    email: "E-mailadres",
    send: "Stuur code",
    sending: "Versturen…",
    sent: (email) => "We hebben een code gestuurd naar " + email + ". Hij werkt 10 minuten.",
    code: "Code",
    verify: "Inloggen",
    checking: "Controleren…",
    other: "Ander adres gebruiken",
    again: "Stuur een nieuwe code",
    nameTitle: "Wat is je naam?",
    nameLead: "Je ploeggenoten zien deze naam bij je sessies.",
    name: "Naam",
    save: "Opslaan",
    accountTitle: "Je account",
    signedInAs: "Ingelogd als",
    signOut: "Uitloggen",
    clubs: "Clubs en boten",
    close: "Sluiten",
    saved: "Opgeslagen.",
    renameAsk: "Naam voor deze sessie (leeg laten voor de bestandsnaam):",
    deleteAsk: (name) => "De sessie \"" + name + "\" van de server verwijderen? Dit kan niet ongedaan worden gemaakt. Je kunt hem opnieuw van de tablet lezen.",
    failed: "Er ging iets mis. Probeer het opnieuw.",
  },
};

const auth = { enabled: false, user: null, admin: false, step: "email", email: "", message: "", busy: false };

function authCopy() { return AUTH_COPY[lang()]; }

function authEsc(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// One call to the server: { status, data }. The server's own words are shown for a refused code.
async function authCall(url, body) {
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

function authTake(me) {
  auth.enabled = !!me.enabled;
  auth.user = me.user || null;
  auth.admin = !!me.admin;
}

// What the page shows for the state: the top bar button, the note, and who may rename or delete.
function authSync() {
  const btn = $("auth-btn");
  if (!btn) return;
  const c = authCopy();
  btn.hidden = !auth.enabled;
  btn.textContent = auth.user ? (auth.user.name || auth.user.email.split("@")[0]) : CHROME[lang()].signIn;
  btn.title = auth.user ? auth.user.email : "";
  btn.classList.toggle("on", !!auth.user);
  $("signin-note").hidden = !(auth.enabled && !auth.user);
  // Settings: Clubs for anyone signed in, Disk for the site admins (and on a viewer without accounts).
  $("st-tab-clubs").hidden = !(auth.enabled && auth.user);
  $("st-tab-disk").hidden = auth.enabled && !auth.admin;
  $("settings-btn").hidden = stTabs().length === 0;
  if (typeof sessionDlgSync === "function") sessionDlgSync();
  const current = state.sessions.find((s) => s.id === $("session").value);
  const mine = !!current && current.mine && !current.demo && (!auth.enabled || !!auth.user);
  $("session-rename").hidden = !mine;
  $("session-delete").hidden = !mine;
  $("session-rename").title = c.renameAsk;
}

function authRender() {
  const c = authCopy();
  const body = $("auth-body");
  const msg = "<p class=\"auth-msg\" role=\"status\">" + authEsc(auth.message) + "</p>";
  const busy = auth.busy ? " disabled" : "";
  if (auth.user && auth.step === "name") {
    body.innerHTML = "<h2>" + c.nameTitle + "</h2><p class=\"auth-lead\">" + c.nameLead + "</p>"
      + "<form id=\"auth-form\"><label><span>" + c.name + "</span>"
      + "<input id=\"auth-name\" type=\"text\" autocomplete=\"name\" maxlength=\"60\" required value=\"" + authEsc(auth.user.name) + "\"></label>"
      + "<div class=\"auth-actions\"><button type=\"submit\"" + busy + ">" + c.save + "</button></div></form>" + msg;
    $("auth-form").addEventListener("submit", (e) => { e.preventDefault(); authSaveName(); });
    $("auth-name").focus();
  } else if (auth.user) {
    body.innerHTML = "<h2>" + c.accountTitle + "</h2>"
      + "<p class=\"auth-lead\">" + c.signedInAs + " <b>" + authEsc(auth.user.email) + "</b></p>"
      + "<form id=\"auth-form\"><label><span>" + c.name + "</span>"
      + "<input id=\"auth-name\" type=\"text\" autocomplete=\"name\" maxlength=\"60\" required value=\"" + authEsc(auth.user.name) + "\"></label>"
      + "<div class=\"auth-actions\"><button type=\"submit\"" + busy + ">" + c.save + "</button>"
      + "<button type=\"button\" id=\"auth-clubs\" class=\"quiet\">" + c.clubs + "</button>"
      + "<button type=\"button\" id=\"auth-out\" class=\"quiet\">" + c.signOut + "</button></div></form>" + msg;
    $("auth-form").addEventListener("submit", (e) => { e.preventDefault(); authSaveName(); });
    $("auth-out").addEventListener("click", authSignOut);
    $("auth-clubs").addEventListener("click", () => { $("auth").close(); stOpen("clubs"); });
  } else if (auth.step === "code") {
    body.innerHTML = "<h2>" + c.title + "</h2><p class=\"auth-lead\">" + authEsc(c.sent(auth.email)) + "</p>"
      + "<form id=\"auth-form\"><label><span>" + c.code + "</span>"
      + "<input id=\"auth-code\" class=\"auth-code\" type=\"text\" inputmode=\"numeric\" autocomplete=\"one-time-code\" "
      + "pattern=\"[0-9 ]*\" maxlength=\"7\" required></label>"
      + "<div class=\"auth-actions\"><button type=\"submit\"" + busy + ">" + c.verify + "</button>"
      + "<button type=\"button\" id=\"auth-again\" class=\"quiet\"" + busy + ">" + c.again + "</button>"
      + "<button type=\"button\" id=\"auth-other\" class=\"quiet\">" + c.other + "</button></div></form>" + msg;
    $("auth-form").addEventListener("submit", (e) => { e.preventDefault(); authVerify($("auth-code").value); });
    $("auth-again").addEventListener("click", () => authRequest(auth.email));
    $("auth-other").addEventListener("click", () => { auth.step = "email"; auth.message = ""; authRender(); });
    $("auth-code").focus();
  } else {
    body.innerHTML = "<h2>" + c.title + "</h2><p class=\"auth-lead\">" + c.lead + "</p>"
      + "<form id=\"auth-form\"><label><span>" + c.email + "</span>"
      + "<input id=\"auth-email\" type=\"email\" autocomplete=\"email\" inputmode=\"email\" maxlength=\"254\" required value=\"" + authEsc(auth.email) + "\"></label>"
      + "<div class=\"auth-actions\"><button type=\"submit\"" + busy + ">" + c.send + "</button></div></form>" + msg;
    $("auth-form").addEventListener("submit", (e) => { e.preventDefault(); authRequest($("auth-email").value.trim()); });
    $("auth-email").focus();
  }
  $("auth-close").textContent = c.close;
}

function authOpen(step) {
  if (!auth.enabled) return;
  if (step) auth.step = step;
  else if (!auth.user) auth.step = auth.step === "code" && auth.email ? "code" : "email";
  else auth.step = "account";
  auth.message = "";
  authRender();
  if (!$("auth").open) $("auth").showModal();
}

async function authRequest(email) {
  const c = authCopy();
  auth.busy = true;
  auth.message = c.sending;
  authRender();
  try {
    const { status, data } = await authCall("/api/auth/request", { email, lang: lang() });
    if (status === 200) {
      auth.email = email;
      auth.step = "code";
      auth.message = "";
    } else {
      auth.email = email;
      auth.message = data.error || c.failed;
    }
  } catch (err) {
    auth.message = c.failed;
  }
  auth.busy = false;
  authRender();
}

async function authVerify(code) {
  const c = authCopy();
  auth.busy = true;
  auth.message = c.checking;
  authRender();
  try {
    const { status, data } = await authCall("/api/auth/verify", { email: auth.email, code });
    if (status === 200) {
      authTake(data);
      auth.busy = false;
      if (!auth.user.name) {
        auth.step = "name";
        auth.message = "";
        authSync();
        authRender();
      } else {
        location.reload();
      }
      return;
    }
    auth.message = data.error || c.failed;
  } catch (err) {
    auth.message = c.failed;
  }
  auth.busy = false;
  authRender();
}

async function authSaveName() {
  const c = authCopy();
  const first = auth.step === "name";
  const name = $("auth-name").value;  // read before the dialog is drawn again
  auth.busy = true;
  authRender();
  try {
    const { status, data } = await authCall("/api/auth/profile", { name });
    if (status === 200) {
      authTake(data);
      if (first) {
        location.reload();
        return;
      }
      auth.message = c.saved;
      authSync();
    } else {
      auth.message = data.error || c.failed;
    }
  } catch (err) {
    auth.message = c.failed;
  }
  auth.busy = false;
  authRender();
}

async function authSignOut() {
  try { await authCall("/api/auth/logout", {}); } catch (err) { /* the cookie expires anyway */ }
  location.reload();
}

// A call the server refused for want of a sign-in (a cookie that ran out, say).
function authNeeded() {
  if (!auth.enabled || $("auth").open) return;
  auth.user = null;
  authSync();
  authOpen("email");
}

async function sessionRename() {
  const current = state.sessions.find((s) => s.id === $("session").value);
  if (!current) return;
  const shown = current.name;
  const name = window.prompt(authCopy().renameAsk, shown);
  if (name === null || name.trim() === shown) return;
  try {
    const { status, data } = await authCall("/api/session/rename", { id: current.id, name });
    if (status === 401) return authNeeded();
    if (status !== 200) throw new Error(data.error || authCopy().failed);
    await loadSessions(current.id);
  } catch (err) {
    setStatus(err.message);
  }
}

async function sessionDelete() {
  const current = state.sessions.find((s) => s.id === $("session").value);
  if (!current || !window.confirm(authCopy().deleteAsk(current.name))) return;
  try {
    const { status, data } = await authCall("/api/session/delete", { ids: [current.id] });
    if (status === 401) return authNeeded();
    if (status !== 200 || data.failed.length) throw new Error(data.error || authCopy().failed);
    if (typeof cmpForget === "function") cmpForget(current.id);
    await loadSessions();
  } catch (err) {
    setStatus(err.message);
  }
}

// Loading your own recording needs a sign-in: ask for it before the file window or the tablet.
document.addEventListener("click", (e) => {
  if (!auth.enabled || auth.user) return;
  if (e.target.closest && e.target.closest("#open, #welcome-open, #tab5, #welcome-tab5")) {
    e.preventDefault();
    e.stopImmediatePropagation();
    authOpen("email");
  }
}, true);

$("auth-btn").addEventListener("click", () => authOpen());
$("signin-btn").addEventListener("click", () => authOpen("email"));
$("auth-close").addEventListener("click", () => $("auth").close());
$("auth").addEventListener("click", (e) => { if (e.target === $("auth")) $("auth").close(); });
$("session-rename").addEventListener("click", sessionRename);
$("session-delete").addEventListener("click", sessionDelete);
$("session").addEventListener("change", authSync);
$("lang").addEventListener("change", () => {
  authSync();
  if ($("auth").open) authRender();
});

(async function authInit() {
  try {
    const { status, data } = await authCall("/api/auth/me");
    if (status === 200) authTake(data);
  } catch (err) { /* an older server: no accounts */ }
  authSync();
})();
