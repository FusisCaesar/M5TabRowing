"use strict";

// Oars page: what the sticks on the oars saw, seat by seat. How far each seat's catch and finish lie from
// the stroke seat, how far apart the crew is, and the oar's arc, drive and angles, all against the session's
// time. Needs the session's _oars.csv (the Tab5 writes it when oar sensors are paired); without it the page
// stays hidden. The figures come from /api/oars (tools/oars.py).

const OARS_WORDS = {
  en: { pageOars: "Oars" },
  nl: { pageOars: "Riemen" },
};

const OARS_COPY = {
  en: {
    seat: "Seat",
    stick: "stick",
    sticks: "sticks",
    strokes: "strokes",
    refLabel: "Compare with",
    howTo: "How to read this page",
    refName: (seat, top) => "Seat " + seat + (top ? " (stroke seat)" : ""),
    charts: {
      catch: (ref) => "Catch vs seat " + ref + " (ms, + is later)",
      finish: (ref) => "Finish vs seat " + ref + " (ms, + is later)",
      spread: () => "Crew spread, latest minus earliest (ms)",
      arc: () => "Arc (°)",
      drive: () => "Drive (s)",
      catchdeg: () => "Catch angle (°)",
      finishdeg: () => "Finish angle (°)",
    },
    spreadSeries: ["Catch", "Finish"],
    stats: {
      catchSpread: "Catch spread", finishSpread: "Finish spread", strokes: "Oar strokes",
      coverage: "Coverage", arc: "Avg arc", seats: "Seats",
    },
    head: ["Seat", "Arc", "Catch / finish", "Drive", "Catch", "Finish"],
    noGap: "no oar data",
    gap: (a, b) => "No oar data from " + a + " to " + b + " while the boat kept rowing. The sticks or the tablet's Bluetooth dropped out.",
    rejected: (n) => n + " oar stroke" + (n === 1 ? " was" : "s were") + " left out: a stick being handled, or not zeroed yet.",
    none: "None of the oar strokes in this session could be used: the sticks were not zeroed, or were never rowed with.",
    noRef: "Too few usable strokes for a comparison between seats.",
    fine: (ref) => "Offsets are the middle value of each seat against seat " + ref + ", positive is later. The spread is the latest seat minus the earliest at each stroke. Angles are against the zero set on the stick, so they differ between seats and sessions; the arc does not.",
    pause: "paused",
    signal: "dBm",
  },
  nl: {
    seat: "Plek",
    stick: "sensor",
    sticks: "sensoren",
    strokes: "slagen",
    refLabel: "Vergelijk met",
    howTo: "Zo lees je deze pagina",
    refName: (seat, top) => "Plek " + seat + (top ? " (slagroeier)" : ""),
    charts: {
      catch: (ref) => "Inpik t.o.v. plek " + ref + " (ms, + is later)",
      finish: (ref) => "Uitpik t.o.v. plek " + ref + " (ms, + is later)",
      spread: () => "Spreiding crew, laatste min eerste (ms)",
      arc: () => "Boog (°)",
      drive: () => "Haal (s)",
      catchdeg: () => "Hoek inpik (°)",
      finishdeg: () => "Hoek uitpik (°)",
    },
    spreadSeries: ["Inpik", "Uitpik"],
    stats: {
      catchSpread: "Inpikspreiding", finishSpread: "Uitpikspreiding", strokes: "Riemslagen",
      coverage: "Dekking", arc: "Gem. boog", seats: "Plekken",
    },
    head: ["Plek", "Boog", "Inpik / uitpik", "Haal", "Inpik", "Uitpik"],
    noGap: "geen riemdata",
    gap: (a, b) => "Geen riemdata van " + a + " tot " + b + " terwijl de boot doorroeide. De sensoren of de Bluetooth van de tablet vielen uit.",
    rejected: (n) => n + " riemslag" + (n === 1 ? " is" : "en zijn") + " weggelaten: een sensor die werd vastgehouden, of nog niet op nul gezet.",
    none: "Geen enkele riemslag in deze sessie was bruikbaar: de sensoren waren niet op nul gezet, of er is niet mee geroeid.",
    noRef: "Te weinig bruikbare slagen om de plekken te vergelijken.",
    fine: (ref) => "Verschillen zijn de middelste waarde van elke plek ten opzichte van plek " + ref + ", positief is later. De spreiding is bij elke slag de laatste plek min de eerste. Hoeken staan tegen de nul die op de sensor is gezet, dus ze verschillen per plek en per sessie; de boog niet.",
    pause: "pauze",
    signal: "dBm",
  },
};

Object.assign(CHROME.en, OARS_WORDS.en);
Object.assign(CHROME.nl, OARS_WORDS.nl);
applyChrome();

const SEAT_COLORS = ["#2f6fa3", "#8a6d1d", "#c4552a", "#1f7a4d", "#7b4fa3", "#12899b", "#b0386b", "#5b7384"];
const OA_LEFT = 46;
const OA_RIGHT = 6;
const OA_JOIN_S = 20;   // the line is broken where the next stroke is this much later
const OA_NEAR_S = 4;    // the hover shows a stroke when it is this close to the pointer
const OA_SMOOTH = 4;    // strokes either side in the running middle value

const oa = { token: 0, data: null, cursor: null, frame: 0, id: null };

function oaCopy() { return OARS_COPY[lang()]; }
function oaColor(seat) { return SEAT_COLORS[(seat - 1) % SEAT_COLORS.length]; }
function oaEsc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function oarsAvailable() { return !!(oa.data && oa.data.has_oars); }

const OA_MINUS = "\u2212";
function oaSigned(x) { return x == null ? "—" : (x < 0 ? OA_MINUS : x > 0 ? "+" : "") + Math.abs(Math.round(x)); }
function oaFixed(x, digits, unit) { return x == null ? "—" : x.toFixed(digits).replace("-", OA_MINUS) + (unit || ""); }

function oaSeat(seat) { return oa.data.seats.find((s) => s.seat === seat); }

// The series of one chart: [{seat, color, label, xs, ys}], points without a value left out.
function oaSeries(key) {
  const d = oa.data;
  const out = [];
  if (key === "spread") {
    const c = oaCopy();
    const sp = d.spread;
    const pairs = (vals) => sp.t.map((t, i) => [t, vals[i]]).filter((p) => p[1] != null);
    for (const [i, vals] of [sp.catch, sp.finish].entries()) {
      const p = pairs(vals);
      out.push({ seat: 0, color: i ? "#7f95a3" : "#0b3c5d", label: c.spreadSeries[i], xs: p.map((q) => q[0]), ys: p.map((q) => q[1]) });
    }
    return out;
  }
  const field = { catch: "catch_off", finish: "finish_off", arc: "arc", drive: "drive", catchdeg: "catch", finishdeg: "finish" }[key];
  for (const s of d.seats) {
    if (!s.ok || ((key === "catch" || key === "finish") && s.ref)) continue;
    const xs = [];
    const ys = [];
    s.t.forEach((t, i) => {
      const y = s[field][i];
      if (y != null) { xs.push(t); ys.push(y); }
    });
    if (xs.length) out.push({ seat: s.seat, color: oaColor(s.seat), label: String(s.seat), xs, ys });
  }
  return out;
}

function oaMiddle(values) {
  const v = values.slice().sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : 0.5 * (v[m - 1] + v[m]);
}

function oaSmooth(ys) {
  return ys.map((_, i) => oaMiddle(ys.slice(Math.max(0, i - OA_SMOOTH), Math.min(ys.length, i + OA_SMOOTH + 1))));
}

function oaPercentile(values, p) {
  const v = values.slice().sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.max(0, Math.floor(v.length * p)))];
}

// [low, high] of the vertical axis, on round numbers.
function oaRange(key, series) {
  const all = [].concat(...series.map((s) => s.ys));
  if (!all.length) return null;
  const lo = oaPercentile(all, 0.01);
  const hi = oaPercentile(all, 0.99);
  if (key === "catch" || key === "finish") {
    const m = Math.min(400, Math.max(100, Math.ceil(Math.max(Math.abs(lo), Math.abs(hi)) / 50) * 50));
    return [-m, m];
  }
  if (key === "spread") return [0, Math.max(100, Math.ceil(hi / 50) * 50)];
  const step = key === "drive" ? 0.2 : 10;
  let a = Math.floor(lo / step) * step;
  let b = Math.ceil(hi / step) * step;
  if (b - a < step * 2) b = a + step * 2;
  if (key === "arc" || key === "drive") a = Math.max(0, a);
  return [a, b];
}

function oaFormat(key, x) {
  if (x == null) return "—";
  if (key === "catch" || key === "finish") return oaSigned(x);
  if (key === "spread") return String(Math.round(x));
  if (key === "drive") return x.toFixed(2);
  return x.toFixed(0);
}

function oaTimeEnd() {
  const d = oa.data;
  return Math.max(60, d.session_s || 0, d.boat_end_s || 0, d.oars_end_s || 0);
}

function oaNearest(xs, t) {
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < t) lo = mid + 1; else hi = mid;
  }
  if (lo > 0 && Math.abs(xs[lo - 1] - t) < Math.abs(xs[lo] - t)) lo--;
  return lo;
}

function oaDrawChart(box, key, first) {
  const d = oa.data;
  const c = oaCopy();
  const canvas = box.querySelector("canvas");
  const dpr = window.devicePixelRatio || 1;
  const w = box.clientWidth - 20;
  const h = box.clientHeight - 4;
  if (w < 40 || h < 30) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const top = 20;
  const bottom = 18;
  const pw = w - OA_LEFT - OA_RIGHT;
  const ph = h - top - bottom;
  const t1 = oaTimeEnd();
  const xOf = (t) => OA_LEFT + (t / t1) * pw;
  const series = oaSeries(key);
  const range = oaRange(key, series);

  ctx.font = "600 11px " + FONT;
  ctx.fillStyle = MUTED;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText(c.charts[key](d.ref).toUpperCase(), 0, 2);

  // Where the sticks said nothing while the boat rowed.
  for (const [a, b] of d.gaps) {
    const x0 = xOf(a);
    const x1 = xOf(b);
    ctx.fillStyle = "rgba(196, 85, 42, 0.10)";
    ctx.fillRect(x0, top, Math.max(2, x1 - x0), ph);
    if (first && x1 - x0 > 70) {
      ctx.fillStyle = "#c4552a";
      ctx.font = "11px " + FONT;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(c.noGap, (x0 + x1) / 2, top + ph / 2);
    }
  }

  const step = ovNiceStep(t1);
  ctx.strokeStyle = GRID;
  ctx.lineWidth = 1;
  ctx.font = "11px " + FONT;
  ctx.textAlign = "center";
  for (let t = 0; t <= t1; t += step) {
    const x = Math.round(xOf(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + ph);
    ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.textBaseline = "top";
    ctx.fillText(ovDuration(t), Math.min(w - 12, Math.max(OA_LEFT, x)), top + ph + 4);
  }
  if (!range) {
    ctx.fillStyle = MUTED;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(c.noRef, OA_LEFT + pw / 2, top + ph / 2);
    return;
  }
  const [lo, hi] = range;
  const yOf = (v) => top + ph * (1 - (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo));
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const f of [0, 0.5, 1]) {
    const v = lo + (hi - lo) * (1 - f);
    const y = Math.round(top + ph * f) + 0.5;
    const zero = (key === "catch" || key === "finish") && f === 0.5;
    ctx.strokeStyle = zero || f === 1 ? ZERO : GRID;
    ctx.beginPath();
    ctx.moveTo(OA_LEFT, y);
    ctx.lineTo(OA_LEFT + pw, y);
    ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.fillText(oaFormat(key, v), OA_LEFT - 6, y);
  }

  for (const s of series) {
    ctx.fillStyle = s.color;
    ctx.globalAlpha = 0.28;
    for (let i = 0; i < s.xs.length; i++) {
      ctx.beginPath();
      ctx.arc(xOf(s.xs[i]), yOf(s.ys[i]), 1.7, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const mid = oaSmooth(s.ys);
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let i = 0; i < mid.length; i++) {
      const x = xOf(s.xs[i]);
      if (i && s.xs[i] - s.xs[i - 1] < OA_JOIN_S) ctx.lineTo(x, yOf(mid[i])); else ctx.moveTo(x, yOf(mid[i]));
    }
    ctx.stroke();
  }

  const replayT = window.oarsReplayTime ? oarsReplayTime() : null;
  if (replayT != null) {
    const x = Math.round(xOf(replayT)) + 0.5;
    ctx.strokeStyle = "#12899b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + ph);
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  if (oa.cursor != null) {
    const x = Math.round(xOf(oa.cursor)) + 0.5;
    ctx.strokeStyle = "#0b3c5d";
    ctx.globalAlpha = 0.45;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + ph);
    ctx.stroke();
    ctx.globalAlpha = 1;
    // Time first, then the nearest stroke of each seat, drawn from the right edge inwards.
    const parts = [];
    for (const s of series) {
      const i = oaNearest(s.xs, oa.cursor);
      if (Math.abs(s.xs[i] - oa.cursor) > OA_NEAR_S) continue;
      parts.push({ text: s.label + "  " + oaFormat(key, s.ys[i]), color: s.color });
      ctx.fillStyle = s.color;
      ctx.beginPath();
      ctx.arc(xOf(s.xs[i]), yOf(s.ys[i]), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    parts.unshift({ text: ovDuration(oa.cursor), color: "#0b3c5d" });
    ctx.font = "650 12px " + FONT;
    ctx.textAlign = "right";
    ctx.textBaseline = "top";
    let at = w - OA_RIGHT;
    for (let i = parts.length - 1; i >= 0; i--) {
      ctx.fillStyle = parts[i].color;
      ctx.fillText(parts[i].text, at, 2);
      at -= ctx.measureText(parts[i].text).width + 14;
    }
  }
}

function oaDrawCharts() {
  const d = oa.data;
  if (!d || !d.has_oars || !document.body.classList.contains("page-oars")) return;
  const boxes = [...document.querySelectorAll(".oa-chart")];
  for (const box of boxes) {
    const key = box.dataset.key;
    box.hidden = (key === "catch" || key === "finish" || key === "spread") && d.ref == null;
  }
  const shown = boxes.filter((b) => !b.hidden);
  shown.forEach((box, n) => oaDrawChart(box, box.dataset.key, n === 0));
}

function oaSchedule() {
  if (oa.frame) return;
  oa.frame = requestAnimationFrame(() => {
    oa.frame = 0;
    oaDrawCharts();
  });
}

function oaStat(label, value, unit, none) {
  return '<div class="stat"><div class="k">' + label + '</div><div class="v' + (none ? " dim" : "") + '">' +
    (none ? "—" : value) + (unit && !none ? "<small>" + unit + "</small>" : "") + "</div></div>";
}

function oaDrawStats() {
  const d = oa.data;
  const c = oaCopy();
  const arcs = d.seats.map((s) => s.avg.arc).filter((x) => x != null);
  const cells = [
    oaStat(c.stats.catchSpread, d.spread_avg.catch, "ms", d.spread_avg.catch == null),
    oaStat(c.stats.finishSpread, d.spread_avg.finish, "ms", d.spread_avg.finish == null),
    oaStat(c.stats.arc, arcs.length ? (arcs.reduce((a, b) => a + b, 0) / arcs.length).toFixed(0) : 0, "°", !arcs.length),
    oaStat(c.stats.strokes, d.strokes, "", d.strokes <= 0),
    oaStat(c.stats.coverage, d.coverage == null ? 0 : Math.round(d.coverage * 100), "%", d.coverage == null),
    oaStat(c.stats.seats, d.seats.length, "", false),
  ];
  $("oa-stats").innerHTML = cells.join("");
}

function oaDrawSeats() {
  const d = oa.data;
  const c = oaCopy();
  const rows = d.seats.map((s) => {
    const a = s.avg;
    const dim = s.ok ? "" : ' class="off"';
    const small = [oaEsc(s.stick), s.rssi == null ? "" : Math.round(s.rssi) + " " + c.signal,
      s.battery ? s.battery[0] + (s.battery[1] !== s.battery[0] ? "→" + s.battery[1] : "") + "%" : ""].filter(Boolean).join(" · ");
    const off = (x, sd) => (s.ref ? "<td>—</td>" : '<td title="' + (sd != null ? "±" + Math.round(sd) + " ms" : "") + '">' + oaSigned(x) + "</td>");
    return "<tr" + dim + '><td class="seat"><i style="background:' + oaColor(s.seat) + '"></i><b>' + s.seat + "</b>" +
      '<span class="who">' + small + "</span></td>" +
      "<td>" + oaFixed(a.arc, 0, "°") + "</td>" +
      "<td>" + oaFixed(a.catch, 0) + " / " + oaFixed(a.finish, 0) + "</td>" +
      "<td>" + oaFixed(a.drive, 2, " s") + "</td>" +
      off(a.catch_off, a.catch_off_sd) + off(a.finish_off, a.finish_off_sd) + "</tr>";
  }).join("");
  $("oa-seats").innerHTML = "<table><thead><tr>" + c.head.map((h) => "<th>" + h + "</th>").join("") + "</tr></thead><tbody>" + rows + "</tbody></table>";
}

function oaDrawHead() {
  const d = oa.data;
  const c = oaCopy();
  const info = state.sessions.find((s) => s.id === d.id);
  $("oa-title").textContent = info ? info.name : d.id;
  const used = d.seats.reduce((n, s) => n + s.ok, 0);
  $("oa-sub").textContent = d.seats.length + " " + (d.seats.length === 1 ? c.stick : c.sticks) + " · " + used + " " + c.strokes;
  $("oa-ref-label").textContent = c.refLabel;
  $("oa-guide").textContent = c.howTo;
  const sel = $("oa-ref");
  const top = Math.max(...d.seats.filter((s) => s.ok >= 5).map((s) => s.seat), 0);
  sel.innerHTML = d.seats.filter((s) => s.ok >= 5)
    .map((s) => '<option value="' + s.seat + '"' + (s.seat === d.ref ? " selected" : "") + ">" + c.refName(s.seat, s.seat === top) + "</option>").join("");
  sel.disabled = sel.options.length < 2;
  $("oa-ref").parentElement.hidden = sel.options.length < 2;

  const notes = [];
  if (!used) notes.push(c.none);
  else if (d.ref == null) notes.push(c.noRef);
  for (const [a, b] of d.gaps) {
    if (b - a >= 20) notes.push(c.gap(ovDuration(a), ovDuration(b)));
  }
  if (d.rejected > 0 && used) notes.push(c.rejected(d.rejected));
  $("oa-notes").innerHTML = notes.map((n, i) => '<p class="' + (i === 0 && (!used || d.ref == null) ? "warn" : "note") + '">' + oaEsc(n) + "</p>").join("");
  $("oa-fine").textContent = d.ref != null ? c.fine(d.ref) : "";
}

function oaRender() {
  if (!oarsAvailable()) return;
  oaDrawHead();
  oaDrawStats();
  oaDrawSeats();
  oaDrawCharts();
  if (window.oarsReplayDraw) oarsReplayDraw();
}

function oarsShow() {
  requestAnimationFrame(() => oaRender());
}

async function oarsLoad(id, ref) {
  const mine = ++oa.token;
  let d = null;
  try {
    d = await getJSON("/api/oars?id=" + encodeURIComponent(id) + (ref != null ? "&ref=" + ref : ""));
  } catch (err) {
    d = null;
  }
  if (mine !== oa.token) return;
  if (!d || !d.has_oars) {
    oa.data = null;
    oa.id = id;
    if (window.ovTabs) ovTabs();
    return;
  }
  oa.data = d;
  oa.id = id;
  oa.cursor = null;
  if (window.oarsReplayReset) oarsReplayReset();
  if (window.ovTabs) ovTabs();
  if (document.body.classList.contains("page-oars")) oaRender();
}

function oaHover(box, event) {
  if (!oarsAvailable()) return;
  const rect = box.querySelector("canvas").getBoundingClientRect();
  const pw = rect.width - OA_LEFT - OA_RIGHT;
  const f = Math.max(0, Math.min(1, (event.clientX - rect.left - OA_LEFT) / pw));
  oa.cursor = f * oaTimeEnd();
  oaSchedule();
}

function oaLeave() {
  oa.cursor = null;
  oaSchedule();
}

for (const box of document.querySelectorAll(".oa-chart")) {
  const canvas = box.querySelector("canvas");
  canvas.addEventListener("pointermove", (e) => oaHover(box, e));
  canvas.addEventListener("pointerleave", oaLeave);
}
$("oa-guide").addEventListener("click", () => {
  ovShowPage("guide");
  requestAnimationFrame(() => {
    const sec = $("g-oars");
    if (sec) sec.scrollIntoView({ block: "start" });
  });
});
$("oa-ref").addEventListener("change", () => {
  if (oa.id) oarsLoad(oa.id, parseInt($("oa-ref").value, 10));
});
$("lang").addEventListener("change", () => { if (oarsAvailable() && document.body.classList.contains("page-oars")) oaRender(); });
if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => oaSchedule()).observe($("oa-charts"));
}
