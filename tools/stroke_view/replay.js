"use strict";

// Replay of the oars on the Oars page: the boat from above and from the side, every oar moving as the
// sticks reported it. The sticks send two moments per stroke, the catch and the finish, with the oar's angle
// at each. Between them the angle is filled in with a smooth sweep, so the picture is exact at the turning
// points and drawn in between. Blade depth and height are not measured: the blade is drawn in the water
// from catch to finish and above it on the recovery.

const RP_WORDS = {
  en: {
    centre: "Line up arcs",
    centreTip: "Shift each oar so the middle of its arc matches the crew's. The arc is measured well, but each stick's zero may not have been exactly square.",
    rigs: { port: "Sweep, stroke seat on port", starboard: "Sweep, stroke seat on starboard", scull: "Sculling" },
    top: "From above",
    side: "From the side",
    bow: "bow",
    stern: "stern",
    ref: "ref",
    stroke: "stroke",
    spread: "catch spread",
    idle: "no stroke",
    note: "Drawn from each oar's catch and finish: the oar's angle at those two moments is measured, the sweep between them is filled in, and the blade's depth and height are drawn, not measured. Click a chart to jump there.",
    play: "Play", pause: "Pause", prev: "Previous stroke", next: "Next stroke",
  },
  nl: {
    centre: "Bogen gelijkleggen",
    centreTip: "Verschuif elke riem zo dat het midden van zijn boog gelijk ligt met dat van de ploeg. De boog wordt goed gemeten, maar de nul van een sensor stond misschien niet precies haaks.",
    rigs: { port: "Boord, slag aan bakboord", starboard: "Boord, slag aan stuurboord", scull: "Scullen" },
    top: "Van boven",
    side: "Van opzij",
    bow: "boeg",
    stern: "spiegel",
    ref: "ref",
    stroke: "slag",
    spread: "inpikspreiding",
    idle: "geen slag",
    note: "Getekend uit de inpik en uitpik van elke riem: de hoek op die twee momenten is gemeten, de zwaai ertussen is ingevuld, en de diepte en hoogte van het blad zijn getekend, niet gemeten. Klik in een grafiek om daarheen te springen.",
    play: "Afspelen", pause: "Pauze", prev: "Vorige slag", next: "Volgende slag",
  },
};

// Metres, roughly a racing boat. Only the proportions matter.
const RP_SPACING = 1.45;
const RP_RIG = {
  sweep: { pin: 0.85, out: 2.3, inb: 1.15, blade: 0.5 },
  scull: { pin: 0.8, out: 2.0, inb: 0.88, blade: 0.45 },
};
const RP_MAX_RECOVERY_S = 4.0;  // a longer wait after the finish is a pause, not a recovery
const RP_ENTRY_S = 0.08;        // how long the blade takes to go in and come out, in the drawing
// The rower sits on the bow side of the pin, facing the stern: hips just past the pin at
// the catch, RP_SLIDE_M further towards the bow at the finish.
const RP_HIPS_M = 0.1;
const RP_SLIDE_M = 0.6;
const rpHips = (x, slide) => x + RP_HIPS_M + (1 - slide) * RP_SLIDE_M;
const RP_SKIP_S = 3.0;          // pauses longer than this are skipped while playing
const RP_CHART_MS = 200;        // the charts' replay marker is redrawn this often while playing

const rp = { t: 0, playing: false, last: 0, frame: 0, chartAt: 0, id: null };

function rpWords() { return RP_WORDS[lang()]; }

function rpRigKey() {
  const v = $("rp-rig").value;
  return v === "scull" || v === "starboard" ? v : "port";
}

function rpSeatCount() {
  const d = oa.data;
  return d ? Math.max(1, ...d.seats.map((s) => s.seat)) : 1;
}

// +1 starboard (drawn below the boat), -1 port (above): bow points right, so port is the top side.
function rpSide(seat, n) {
  const rig = rpRigKey();
  const strokeSide = rig === "starboard" ? 1 : -1;
  return (n - seat) % 2 === 0 ? strokeSide : -strokeSide;
}

function rpBisect(xs, t) {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= t) lo = mid + 1; else hi = mid;
  }
  return lo - 1;
}

function rpCentreShift() {
  const d = oa.data;
  const mids = {};
  const all = [];
  for (const s of d.seats) {
    if (s.avg.catch == null || s.avg.finish == null) continue;
    mids[s.seat] = (s.avg.catch + s.avg.finish) / 2;
    all.push(mids[s.seat]);
  }
  const crew = all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0;
  const out = {};
  for (const k of Object.keys(mids)) out[k] = $("rp-centre").checked ? crew - mids[k] : 0;
  return out;
}

// Where one seat's oar is at time t: angle (degrees, + towards the bow), whether the blade is in the water,
// its depth (0..1, drive) or height (0..1, recovery), whether it is squared, and the stroke it belongs to.
function rpPose(s, t, shift) {
  const i = rpBisect(s.t, t);
  const out = { angle: 0, water: false, depth: 0, height: 0, square: false, idle: true, i, slide: 0.5 };
  if (i < 0) {
    if (s.t.length && s.t[0] - t < 1.5) {
      // Coming forward to the first catch.
      out.angle = s.catch[0] + shift;
      out.square = true;
      out.idle = false;
      out.slide = 1;
    }
    return out;
  }
  const c = s.t[i];
  const f = c + s.drive[i];
  if (t <= f) {
    const p = (t - c) / Math.max(0.05, s.drive[i]);
    out.angle = s.finish[i] + (s.catch[i] - s.finish[i]) * 0.5 * (1 + Math.cos(Math.PI * p)) + shift;
    out.water = true;
    out.depth = Math.max(0, Math.min(1, (t - c) / RP_ENTRY_S, (f - t) / RP_ENTRY_S));
    out.square = true;
    out.idle = false;
    out.slide = 1 - (0.5 * (1 - Math.cos(Math.PI * p)));
    return out;
  }
  const nextC = i + 1 < s.t.length ? s.t[i + 1] : null;
  if (nextC != null && nextC - f <= RP_MAX_RECOVERY_S) {
    const q = (t - f) / (nextC - f);
    out.angle = s.finish[i] + (s.catch[i + 1] - s.finish[i]) * 0.5 * (1 - Math.cos(Math.PI * q)) + shift;
    out.height = Math.sin(Math.PI * Math.min(1, q * 1.15));
    out.square = q > 0.72;
    out.idle = false;
    out.slide = 0.5 * (1 - Math.cos(Math.PI * q));
    return out;
  }
  // After the last stroke before a pause: the oar rests at the finish, blade out and feathered.
  out.angle = s.finish[i] + shift;
  out.idle = t - f > 1.5;
  out.slide = 0;
  return out;
}

function rpTimeEnd() { return oaTimeEnd(); }

function rpRefSeat() {
  const d = oa.data;
  return oaSeat(d.ref) || d.seats.filter((s) => s.ok).sort((a, b) => b.ok - a.ok)[0] || null;
}

function rpFirstCatch() {
  const d = oa.data;
  let first = null;
  for (const s of d.seats) if (s.t.length && (first == null || s.t[0] < first)) first = s.t[0];
  return first;
}

// The next catch of any seat after t, or null.
function rpNextCatch(t) {
  let best = null;
  for (const s of oa.data.seats) {
    const i = rpBisect(s.t, t) + 1;
    if (i < s.t.length && (best == null || s.t[i] < best)) best = s.t[i];
  }
  return best;
}

function rpAnyActive(t) {
  const shift = {};
  return oa.data.seats.some((s) => s.t.length && !rpPose(s, t, shift[s.seat] || 0).idle);
}

function rpDraw() {
  const canvas = $("rp-canvas");
  const d = oa.data;
  if (!d || !d.has_oars || !document.body.classList.contains("page-oars")) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w < 60 || h < 60) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const words = rpWords();

  const n = rpSeatCount();
  const scull = rpRigKey() === "scull";
  const rig = scull ? RP_RIG.scull : RP_RIG.sweep;
  const hull = 5.5 + n * RP_SPACING;
  const topH = Math.round(h * 0.6);
  const sideTop = topH + 8;
  const sideH = h - sideTop;
  const span = 2 * (rig.pin + rig.out) + 0.6;
  const scale = Math.min((topH - 18) / span, (w - 20) / (hull + 2.2));
  const cx = w / 2;
  const cy = 14 + (topH - 14) / 2;
  const X = (m) => cx + m * scale;
  const seatX = (seat) => ((n + 1) / 2 - seat) * RP_SPACING;
  const shift = rpCentreShift();
  const t = rp.t;

  // ---- from above ----
  ctx.font = "600 11px " + FONT;
  ctx.fillStyle = MUTED;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(words.top.toUpperCase(), 0, 0);
  ctx.textAlign = "right";
  ctx.fillText(words.bow + " →", w, 0);

  ctx.fillStyle = "#eef5f8";
  ctx.fillRect(0, 14, w, topH - 14);
  const half = 0.28;
  ctx.beginPath();
  ctx.moveTo(X(-hull / 2), cy);
  ctx.bezierCurveTo(X(-hull / 2 + 2), cy - half * scale * 1.6, X(hull / 2 - 3), cy - half * scale * 1.6, X(hull / 2), cy);
  ctx.bezierCurveTo(X(hull / 2 - 3), cy + half * scale * 1.6, X(-hull / 2 + 2), cy + half * scale * 1.6, X(-hull / 2), cy);
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#0b3c5d";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const poses = {};
  for (let seat = 1; seat <= n; seat++) {
    const s = oaSeat(seat);
    const x = seatX(seat);
    const has = s && s.t.length;
    const pose = has ? rpPose(s, t, shift[seat] || 0) : null;
    poses[seat] = pose;
    const color = has ? oaColor(seat) : "#bccbd4";
    const sides = scull ? [-1, 1] : [rpSide(seat, n)];
    ctx.globalAlpha = !has || pose.idle ? 0.35 : 1;
    for (const side of sides) {
      const px = x;
      const py = side * rig.pin;
      // rigger
      ctx.strokeStyle = "#9fb2be";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(X(px - 0.3), cy + side * half * 0.8 * scale);
      ctx.lineTo(X(px), cy + py * scale);
      ctx.lineTo(X(px + 0.3), cy + side * half * 0.8 * scale);
      ctx.stroke();
      if (!has) continue;
      const a = pose.angle * Math.PI / 180;
      const dx = Math.sin(a);
      const dy = side * Math.cos(a);
      const at = (r) => [X(px + dx * r), cy + (py + dy * r) * scale];
      const hnd = at(-rig.inb);
      const tip = at(rig.out);
      const neck = at(rig.out - rig.blade);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(hnd[0], hnd[1]);
      ctx.lineTo(neck[0], neck[1]);
      ctx.stroke();
      // Seen from above a square blade is edge-on (a thin line), a feathered blade shows its face.
      if (pose.square) {
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.moveTo(neck[0], neck[1]);
        ctx.lineTo(tip[0], tip[1]);
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.ellipse((neck[0] + tip[0]) / 2, (neck[1] + tip[1]) / 2, rig.blade * scale * 0.6, Math.max(4.5, 0.14 * scale), Math.atan2(tip[1] - neck[1], tip[0] - neck[0]), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.lineCap = "butt";
      ctx.fillStyle = "#0b3c5d";
      ctx.beginPath();
      ctx.arc(X(px), cy + py * scale, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    const slide = has ? pose.slide : 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(X(rpHips(x, slide)), cy, Math.max(3.5, 0.17 * scale), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.font = "650 11px " + FONT;
    ctx.fillStyle = has ? "#0b3c5d" : "#9fb2be";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(seat), X(x + RP_HIPS_M - RP_SPACING / 2 + RP_SLIDE_M / 2), cy);

    // This stroke's catch against the reference seat, next to the blade while it is in the water.
    if (has && pose.water && pose.i >= 0) {
      const off = s.ref ? words.ref : s.catch_off[pose.i] == null ? "" : oaSigned(s.catch_off[pose.i]) + " ms";
      if (off) {
        const side = scull ? 1 : rpSide(seat, n);
        const a = pose.angle * Math.PI / 180;
        const tx = X(x + Math.sin(a) * (rig.out + 0.35));
        const ty = cy + (side * rig.pin + side * Math.cos(a) * (rig.out + 0.35)) * scale;
        ctx.font = "650 11px " + FONT;
        ctx.fillStyle = color;
        ctx.fillText(off, Math.max(18, Math.min(w - 18, tx)), Math.max(22, Math.min(topH - 6, ty)));
      }
    }
  }

  // ---- from the side ----
  ctx.font = "600 11px " + FONT;
  ctx.fillStyle = MUTED;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(words.side.toUpperCase(), 0, sideTop);
  const vscale = (sideH - 16) / 1.5;
  const water = sideTop + 16 + 0.85 * vscale;
  const Y = (m) => water - m * vscale;
  ctx.fillStyle = "#dcebf1";
  ctx.fillRect(0, water, w, h - water);
  ctx.strokeStyle = "#9db8d3";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, water + 0.5);
  ctx.lineTo(w, water + 0.5);
  ctx.stroke();
  // hull profile
  ctx.beginPath();
  ctx.moveTo(X(-hull / 2), Y(0.18));
  ctx.lineTo(X(hull / 2), Y(0.18));
  ctx.quadraticCurveTo(X(hull / 2 - 1.5), Y(-0.12), X(0), Y(-0.12));
  ctx.quadraticCurveTo(X(-hull / 2 + 1.5), Y(-0.12), X(-hull / 2), Y(0.18));
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#0b3c5d";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  for (let seat = n; seat >= 1; seat--) {
    const s = oaSeat(seat);
    const pose = poses[seat];
    const x = seatX(seat);
    const color = s && s.t.length ? oaColor(seat) : "#bccbd4";
    ctx.globalAlpha = !pose || pose.idle ? 0.35 : 1;
    const slide = pose ? pose.slide : 0.5;
    const bx = rpHips(x, slide);
    // The rower faces the stern: leaning forward (towards the stern) at the catch, back at the finish.
    const lean = 0.15 - slide * 0.5;
    const shoulder = [X(bx + lean), Y(0.78)];
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(X(bx), Y(0.3));
    ctx.lineTo(shoulder[0], shoulder[1]);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(X(bx + lean * 1.15), Y(0.92), Math.max(3, 0.09 * vscale), 0, Math.PI * 2);
    ctx.fill();
    if (pose && s && s.t.length) {
      const a = pose.angle * Math.PI / 180;
      const handle = [X(x - Math.sin(a) * rig.inb * 0.85), Y(0.48)];
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(shoulder[0], shoulder[1]);
      ctx.lineTo(handle[0], handle[1]);
      ctx.stroke();
      const level = pose.water ? -0.28 * pose.depth : 0.08 + 0.3 * pose.height;
      const bladeX = X(x + Math.sin(a) * rig.out);
      const neckX = X(x + Math.sin(a) * (rig.out - rig.blade));
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(handle[0], handle[1]);
      ctx.lineTo(neckX, Y(level + 0.06));
      ctx.stroke();
      // the blade: tall when square, a thin edge when feathered
      ctx.lineWidth = pose.square ? Math.max(4, 0.06 * scale) : 3;
      ctx.beginPath();
      if (pose.square) {
        ctx.moveTo(bladeX, Y(level + 0.11));
        ctx.lineTo(bladeX, Y(level - 0.11));
      } else {
        ctx.moveTo(neckX, Y(level + 0.04));
        ctx.lineTo(bladeX, Y(level));
      }
      ctx.stroke();
      ctx.lineCap = "butt";
      if (pose.water && pose.depth > 0.3) {
        ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bladeX - 6, water);
        ctx.lineTo(bladeX + 6, water);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  rpDrawClock();
}

function rpDrawClock() {
  const d = oa.data;
  const words = rpWords();
  const t = rp.t;
  const text = ovDuration(t) + "." + Math.floor((t % 1) * 10);
  const ref = rpRefSeat();
  let info = "";
  if (ref && ref.t.length) {
    const i = rpBisect(ref.t, t);
    if (i >= 0 && t - ref.t[i] < 4) {
      info = words.stroke + " " + (i + 1);
      const j = rpBisect(d.spread.t, ref.t[i] + 0.05);
      if (j >= 0 && Math.abs(d.spread.t[j] - ref.t[i]) < 0.2 && d.spread.catch[j] != null) info += " · " + words.spread + " " + d.spread.catch[j] + " ms";
    }
  }
  $("rp-canvas").setAttribute("aria-label", text + (info ? " · " + info : ""));
  $("rp-clock").title = info;
  $("rp-clock").textContent = text + (info ? "  ·  " + info : "");
  const slider = $("rp-time");
  if (document.activeElement !== slider) slider.value = String(t);
}

function rpChartsMaybe(force) {
  const now = performance.now();
  if (!force && now - rp.chartAt < RP_CHART_MS) return;
  rp.chartAt = now;
  oaSchedule();
}

function rpTick(now) {
  rp.frame = 0;
  if (!rp.playing) return;
  if (!document.body.classList.contains("page-oars")) {
    rpSetPlaying(false);
    return;
  }
  const dt = Math.min(0.1, (now - rp.last) / 1000);
  rp.last = now;
  rp.t += dt * parseFloat($("rp-speed").value || "1");
  // Skip the pauses: nobody rowing and the next catch still a while away.
  if (!rpAnyActive(rp.t)) {
    const next = rpNextCatch(rp.t);
    if (next == null) {
      rp.t = rpTimeEnd();
      rpSetPlaying(false);
    } else if (next - rp.t > RP_SKIP_S) {
      rp.t = next - 1.0;
    }
  }
  rpDraw();
  rpChartsMaybe(false);
  if (rp.playing) rp.frame = requestAnimationFrame(rpTick);
}

function rpSetPlaying(on) {
  rp.playing = on && oarsAvailable();
  const words = rpWords();
  $("rp-play").innerHTML = rp.playing ? "&#9208;" : "&#9654;";
  $("rp-play").setAttribute("aria-label", rp.playing ? words.pause : words.play);
  $("rp-play").title = rp.playing ? words.pause : words.play;
  if (rp.playing && !rp.frame) {
    if (rp.t >= rpTimeEnd() - 0.5) rp.t = Math.max(0, (rpFirstCatch() || 0) - 0.5);
    rp.last = performance.now();
    rp.frame = requestAnimationFrame(rpTick);
  }
  if (!rp.playing) rpChartsMaybe(true);
}

function rpSeek(t) {
  rp.t = Math.max(0, Math.min(rpTimeEnd(), t));
  rpDraw();
  rpChartsMaybe(true);
}

function rpStep(dir) {
  const ref = rpRefSeat();
  if (!ref || !ref.t.length) return;
  const lead = 0.3;
  const i = rpBisect(ref.t, rp.t + lead + 0.01);
  const j = Math.max(0, Math.min(ref.t.length - 1, dir > 0 ? i + 1 : i - 1));
  rpSeek(ref.t[j] - lead);
}

function rpChrome() {
  const words = rpWords();
  $("rp-centre-l").textContent = words.centre;
  $("rp-centre").parentElement.title = words.centreTip;
  $("rp-note").textContent = words.note;
  $("rp-prev").title = words.prev;
  $("rp-prev").setAttribute("aria-label", words.prev);
  $("rp-next").title = words.next;
  $("rp-next").setAttribute("aria-label", words.next);
  const sel = $("rp-rig");
  const keep = sel.value || localStorage.getItem("oars-rig") || "";
  sel.innerHTML = ["port", "starboard", "scull"].map((k) => '<option value="' + k + '">' + words.rigs[k] + "</option>").join("");
  sel.value = ["port", "starboard", "scull"].includes(keep) ? keep : rpSeatCount() === 1 ? "scull" : "port";
  rpSetPlaying(rp.playing);
}

// Called by oars.js when a session's oar data arrives or the reference seat changes.
function oarsReplayReset() {
  const d = oa.data;
  if (!d || !d.has_oars) {
    rpSetPlaying(false);
    return;
  }
  const slider = $("rp-time");
  slider.max = String(rpTimeEnd());
  if (rp.id !== d.id) {
    rp.id = d.id;
    rpSetPlaying(false);
    rp.t = Math.max(0, (rpFirstCatch() || 0) - 0.5);
  }
  rpChrome();
}

function oarsReplayDraw() { rpDraw(); }

// The charts draw where the replay is.
function oarsReplayTime() { return oarsAvailable() ? rp.t : null; }

$("rp-play").addEventListener("click", () => rpSetPlaying(!rp.playing));
$("rp-prev").addEventListener("click", () => rpStep(-1));
$("rp-next").addEventListener("click", () => rpStep(1));
$("rp-time").addEventListener("input", () => rpSeek(parseFloat($("rp-time").value)));
$("rp-centre").addEventListener("change", rpDraw);
$("rp-rig").addEventListener("change", () => {
  try { localStorage.setItem("oars-rig", $("rp-rig").value); } catch (err) { /* storage blocked */ }
  rpDraw();
});
$("lang").addEventListener("change", () => { if (oarsAvailable()) { rpChrome(); rpDraw(); } });
for (const box of document.querySelectorAll(".oa-chart")) {
  box.querySelector("canvas").addEventListener("click", () => {
    if (oa.cursor != null) rpSeek(oa.cursor);
  });
}
document.addEventListener("keydown", (e) => {
  if (!document.body.classList.contains("page-oars") || !oarsAvailable()) return;
  const tag = (e.target && e.target.tagName) || "";
  if (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(tag) && !(tag === "INPUT" && e.target.type === "range")) return;
  if (e.key === " ") {
    e.preventDefault();
    rpSetPlaying(!rp.playing);
  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    rpStep(e.key === "ArrowRight" ? 1 : -1);
  }
});
if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => rpDraw()).observe($("rp-canvas"));
}
