// Tomorrowland Thailand — set planner.
// Static app: Firebase Auth (Google) + Firestore. Each signed-in
// person's plan lives in their own users/{uid} document and is
// private to them (see firestore.rules).
//
// Demo mode: open with ?demo in the URL to try the whole app with a
// pretend account and an in-browser plan. Demo mode never touches
// Firebase and is kept fully separate from the real config.

import { SETS, ARTISTS, STAGES, STAGE_NAMES, DAYS } from "./data.js";
import { firebaseConfig, configIsPlaceholder } from "./config.js";

const DEMO = new URLSearchParams(location.search).has("demo");
const GATES_OPEN = Date.parse("2026-12-11T13:00:00+07:00");
const FESTIVAL_OVER = Date.parse("2026-12-14T00:00:00+07:00");
const DAY_COLORS = ["fri", "sat", "sun"];

const SET_BY_ID = new Map(SETS.map((s) => [s.id, s]));

// Genre filter: two levels. Parent families group the 16 data genres.
// Display names tidy up the raw data labels; the data keys stay as
// they are and are only ever translated at display time.
const GENRE_DISPLAY = {
  house: "House",
  "tech house": "Tech House",
  "afro house": "Afro House",
  techno: "Techno",
  "hard techno": "Hard Techno",
  "melodic house/techno": "Melodic Techno",
  "EDM/mainstage": "EDM",
  "big room": "Big Room",
  "future rave": "Future Rave",
  "drum and bass": "Drum and Bass",
  "dubstep/bass": "Dubstep",
  trance: "Trance",
  progressive: "Progressive",
  hardstyle: "Hardstyle",
  "disco/funk": "Disco Funk",
  other: "Other",
};
const GENRE_FAMILIES = [
  { id: "house", name: "House", genres: ["house", "tech house", "afro house"] },
  { id: "techno", name: "Techno", genres: ["techno", "hard techno", "melodic house/techno"] },
  { id: "mainstage", name: "Mainstage", genres: ["EDM/mainstage", "big room", "future rave"] },
  { id: "bass", name: "Bass", genres: ["drum and bass", "dubstep/bass"] },
  { id: "trance", name: "Trance", genres: ["trance", "progressive"] },
  { id: "hard", name: "Hard", genres: ["hardstyle"] },
  { id: "discofunk", name: "Disco Funk", genres: ["disco/funk"] },
  { id: "other", name: "Other", genres: ["other"] },
];
const GENRE_FAMILY_BY_ID = new Map(GENRE_FAMILIES.map((f) => [f.id, f]));

function genreName(key) {
  return GENRE_DISPLAY[key] || key;
}
const $app = document.getElementById("app");
const $sheet = document.getElementById("sheet-root");
const $toast = document.getElementById("toast");

// ---------------- state ----------------

let user = null; // { uid, displayName, email } | null
let authKnown = false;
let plan = emptyPlan();
let lastSavedJson = JSON.stringify(plan);

const ui = {
  view: "schedule", // schedule | timetable | share
  day: 0, // index into DAYS
  tierFilter: null, // null | "must" | "maybe"
  search: "",
  genreFamily: null, // genre family id | null
  genreSub: null, // genre key within the family | null (whole family)
  genreExpanded: null, // genre family id whose sub-row is open | null
  stages: new Set(),
  picksOnly: false,
  panel: null, // null | "genres" | "stages"
  copied: false,
};

let sheet = null; // { kind: "artist", name } | { kind: "resolve", aId, bId, type }

function emptyPlan() {
  return { picks: {}, splits: {}, bufferMinutes: 15 };
}

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toast(msg) {
  $toast.textContent = msg;
  $toast.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => ($toast.hidden = true), 2600);
}

function pairKey(a, b) {
  return `${Math.min(a, b)}:${Math.max(a, b)}`;
}

// The earlier set of a pair (start time, then id as tie-break) — the
// "leave at" split marker belongs on the earlier set only.
function isEarlierSet(s, other) {
  return s.startTs < other.startTs || (s.startTs === other.startTs && s.id < other.id);
}

function firstName() {
  const n = (user?.displayName || "").trim();
  if (!n) return null;
  return n.split(/\s+/)[0];
}

// "Dan's Schedule" — possessive of the first name, or the fallback.
function scheduleTitle() {
  const fn = firstName();
  if (!fn) return "My Schedule";
  return fn.endsWith("s") || fn.endsWith("S") ? `${fn}' Schedule` : `${fn}'s Schedule`;
}

// ---------------- plan changes ----------------

let savePlan = async () => {}; // replaced by the active backend

function mutate(fn) {
  const prev = plan;
  plan = JSON.parse(JSON.stringify(plan));
  fn(plan);
  render();
  Promise.resolve(savePlan(JSON.parse(JSON.stringify(plan)))).catch(() => {
    plan = prev;
    render();
    toast("Couldn't save — that change was undone.");
  });
}

function setTier(setId, tier) {
  mutate((p) => {
    if (tier) p.picks[setId] = tier;
    else {
      delete p.picks[setId];
      for (const k of Object.keys(p.splits)) {
        const [a, b] = k.split(":").map(Number);
        if (a === setId || b === setId) delete p.splits[k];
      }
    }
  });
}

function cyclePick(setId) {
  const cur = plan.picks[setId];
  setTier(setId, cur === undefined ? "must" : cur === "must" ? "maybe" : null);
}

// ---------------- conflict engine ----------------

function pickedSetsForDay(date, { ignoreTierFilter = false } = {}) {
  return SETS.filter(
    (s) =>
      s.date === date &&
      plan.picks[s.id] &&
      (ignoreTierFilter || !ui.tierFilter || plan.picks[s.id] === ui.tierFilter),
  ).sort((a, b) => a.startTs - b.startTs);
}

function allPickedForDay(date) {
  return SETS.filter((s) => s.date === date && plan.picks[s.id]).sort(
    (a, b) => a.startTs - b.startTs,
  );
}

// Flags for a sorted list of picked sets (one festival day).
// Returns Map<setId, { clashes: [{other, overlapMin, loud}], tight: {other, gapMin} | null, splits: [{other, crossover}] }>
function computeFlags(sorted) {
  const flags = new Map(
    sorted.map((s) => [s.id, { clashes: [], tight: null, splits: [] }]),
  );
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j];
      const overlap = a.startTs < b.endTs && b.startTs < a.endTs;
      if (!overlap) continue;
      const key = pairKey(a.id, b.id);
      if (plan.splits[key]) {
        flags.get(a.id).splits.push({ other: b, crossover: plan.splits[key] });
        flags.get(b.id).splits.push({ other: a, crossover: plan.splits[key] });
      } else {
        const overlapMin = Math.round(
          (Math.min(a.endTs, b.endTs) - Math.max(a.startTs, b.startTs)) / 60000,
        );
        const loud = plan.picks[a.id] === "must" && plan.picks[b.id] === "must";
        flags.get(a.id).clashes.push({ other: b, overlapMin, loud });
        flags.get(b.id).clashes.push({ other: a, overlapMin, loud });
      }
    }
  }
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    const next = sorted.slice(i + 1).find((b) => b.startTs >= a.endTs);
    if (!next) continue;
    const gapMin = Math.round((next.startTs - a.endTs) / 60000);
    if (gapMin < plan.bufferMinutes && next.stage !== a.stage) {
      flags.get(a.id).tight = { other: next, gapMin };
    }
  }
  return flags;
}

function fmtGap(mins) {
  if (mins <= 0) return "";
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h && m) return `${h}h ${m}m free`;
  if (h) return `${h}h free`;
  return `${m}m free`;
}

// ---------------- header ----------------

function countdownText() {
  const now = Date.now();
  if (now >= FESTIVAL_OVER) return "Festival over";
  if (now >= GATES_OPEN) return "Gates are open";
  const days = Math.ceil((GATES_OPEN - now) / 86400000);
  return days === 1 ? "1 day to gates" : `${days} days to gates`;
}

function tierCounts() {
  let must = 0, maybe = 0;
  for (const t of Object.values(plan.picks)) t === "must" ? must++ : maybe++;
  return { must, maybe };
}

function headerHtml({ showNav = true } = {}) {
  const { must, maybe } = tierCounts();
  return `
  <header>
    <div class="wordmark"><span class="l1">tomorrowland</span><span class="l2">thailand</span></div>
    <div class="subtitle">Fri 11 to Sun 13 Dec · Wisdom Valley, Pattaya</div>
    <div class="headrow">
      <span class="pill static" id="countdown">${esc(countdownText())}</span>
      <button class="pill must ${ui.tierFilter === "must" ? "on" : ""}" data-action="tierfilter" data-tier="must"><span class="dot must"></span>${must} must see</button>
      <button class="pill maybe ${ui.tierFilter === "maybe" ? "on" : ""}" data-action="tierfilter" data-tier="maybe"><span class="dot maybe"></span>${maybe} maybe</button>
    </div>
    ${DEMO ? `<span class="demobadge">Demo mode — pretend account, nothing leaves this browser</span>` : ""}
    ${
      showNav
        ? `<nav class="nav">
      <button data-action="nav" data-view="schedule" class="${ui.view === "schedule" ? "on" : ""}">My schedule</button>
      <button data-action="nav" data-view="timetable" class="${ui.view === "timetable" ? "on" : ""}">Timetable</button>
      <button data-action="nav" data-view="share" class="${ui.view === "share" ? "on" : ""}">Share</button>
    </nav>`
        : ""
    }
    ${
      showNav && ui.view !== "share"
        ? `<div class="days">${DAYS.map((d, i) => {
            const n = allPickedForDay(d.date).length;
            return `<button data-action="day" data-day="${i}" class="${ui.day === i ? "on" : ""}">${d.label}${n ? `<small>${n} pick${n === 1 ? "" : "s"}</small>` : ""}</button>`;
          }).join("")}</div>`
        : ""
    }
  </header>`;
}

function legendHtml() {
  return `<footer class="legend">
    <span><i class="sw must"></i>Must see</span>
    <span><i class="sw maybe"></i>Maybe</span>
    <span><i class="sw clash"></i>Clash</span>
    <span><i class="sw tight"></i>Tight connection</span>
  </footer>`;
}

// Quiet signed-in line, shown only at the foot of the Share view.
function accountFooterHtml() {
  if (!user) return "";
  return `<footer class="accountfoot">Signed in as ${esc(user.displayName || user.email || "")} · <button class="linkbtn" data-action="signout">Sign out</button></footer>`;
}

// Attribution byline, same wording and treatment as the sign-in page's,
// shown at the foot of every signed-in view.
function bylineHtml() {
  return `<p class="byline">by <a href="https://danilpalma.com">danil palma</a></p>`;
}

// ---------------- My schedule ----------------

function flagsHtml(set, f) {
  if (!f) return "";
  const bits = [];
  for (const c of f.clashes) {
    bits.push(
      `<button class="flag clash ${c.loud ? "loud" : ""}" data-action="flag" data-type="clash" data-a="${set.id}" data-b="${c.other.id}">Clash: ${esc(c.other.artist)}</button>`,
    );
  }
  if (f.tight) {
    const t = f.tight;
    const before = t.other.startTs >= set.endTs;
    bits.push(
      `<button class="flag tight" data-action="flag" data-type="tight" data-a="${set.id}" data-b="${t.other.id}">Tight: ${t.gapMin}m ${before ? "to" : "after"} ${esc(t.other.artist)} at ${esc(STAGE_NAMES[t.other.stage])}</button>`,
    );
  }
  for (const sp of f.splits) {
    bits.push(
      `<button class="flag split" data-action="flag" data-type="clash" data-a="${set.id}" data-b="${sp.other.id}">Split with ${esc(sp.other.artist)}${isEarlierSet(set, sp.other) ? ` · <span class="keep">leave at ${esc(sp.crossover)}</span>` : ""}</button>`,
    );
  }
  return bits.length ? `<div class="flags">${bits.join("")}</div>` : "";
}

function scheduleView() {
  const day = DAYS[ui.day];
  const picked = pickedSetsForDay(day.date);
  const allPicked = allPickedForDay(day.date);
  const flags = computeFlags(allPicked);
  const clashPairs = new Set();
  for (const s of allPicked) {
    for (const c of flags.get(s.id)?.clashes || []) clashPairs.add(pairKey(s.id, c.other.id));
  }
  const nClash = clashPairs.size;
  const nTight = picked.filter((s) => flags.get(s.id)?.tight).length;
  const summaryBits = [];
  if (nClash) summaryBits.push(`${nClash} clash${nClash === 1 ? "" : "es"}`);
  if (nTight) summaryBits.push(`${nTight} tight connection${nTight === 1 ? "" : "s"}`);

  let body = "";
  if (allPicked.length === 0) {
    body = `<div class="empty">No picks for ${esc(day.day)} yet.<br><button class="fbtn" data-action="nav" data-view="timetable">Browse the timetable</button></div>`;
  } else if (picked.length === 0) {
    body = `<div class="empty">No ${esc(ui.tierFilter)} picks on ${esc(day.day)}.<br><button class="fbtn" data-action="showall">Show all picks</button></div>`;
  } else {
    const rows = [];
    picked.forEach((s, i) => {
      if (i > 0) {
        const prev = picked[i - 1];
        const gap = Math.round((s.startTs - prev.endTs) / 60000);
        if (gap > 0) rows.push(`<div class="gaprow">${esc(fmtGap(gap))}</div>`);
      }
      rows.push(`
      <div class="setrow t-${plan.picks[s.id]}" data-action="artist" data-name="${esc(s.artist)}">
        <div class="time">${esc(s.start)} to ${esc(s.end)}</div>
        <div class="main">
          <div class="artist tap" data-action="artist" data-name="${esc(s.artist)}">${esc(s.artist)}</div>
          <div class="meta">${esc(STAGE_NAMES[s.stage])} · ${esc(genreName(s.genre))}</div>
          ${flagsHtml(s, flags.get(s.id))}
        </div>
      </div>`);
    });
    body = rows.join("");
  }

  return `
  <section class="card">
    <div class="cardhead"><h2>${esc(day.day)} ${esc(day.date.slice(8))} Dec</h2><span class="count">${picked.length} pick${picked.length === 1 ? "" : "s"}</span></div>
    ${summaryBits.length ? `<div class="summary">${esc(summaryBits.join(" · "))}</div>` : ""}
    ${body}
  </section>
  <div class="buffer">
    <span>Warn when the next stage starts under</span>
    <span class="opts">${[10, 15, 20, 30]
      .map(
        (m) =>
          `<button data-action="buffer" data-min="${m}" class="${plan.bufferMinutes === m ? "on" : ""}">${m}m</button>`,
      )
      .join("")}</span>
  </div>`;
}

// ---------------- Timetable ----------------

function filteredSets() {
  const day = DAYS[ui.day];
  const q = ui.search.trim().toLowerCase();
  return SETS.filter((s) => {
    if (s.date !== day.date) return false;
    if (q && !s.artist.toLowerCase().includes(q)) return false;
    if (ui.genreFamily) {
      if (ui.genreSub) {
        if (s.genre !== ui.genreSub) return false;
      } else if (!GENRE_FAMILY_BY_ID.get(ui.genreFamily).genres.includes(s.genre)) return false;
    }
    if (ui.stages.size && !ui.stages.has(s.stage)) return false;
    if (ui.picksOnly && !plan.picks[s.id]) return false;
    if (ui.tierFilter && plan.picks[s.id] !== ui.tierFilter) return false;
    return true;
  });
}

function activeFilterCount() {
  return (
    (ui.genreFamily ? 1 : 0) +
    ui.stages.size +
    (ui.search.trim() ? 1 : 0) +
    (ui.picksOnly ? 1 : 0) +
    (ui.tierFilter ? 1 : 0)
  );
}

function timetableResultsHtml() {
  const day = DAYS[ui.day];
  const sets = filteredSets();
  const n = activeFilterCount();
  const dayFlags = computeFlags(allPickedForDay(day.date));
  let html = `<div class="statusline">${sets.length} set${sets.length === 1 ? "" : "s"} on ${esc(day.day)}${n ? " with filters on" : ""}</div>`;
  if (!sets.length) {
    html += `<div class="card"><div class="empty">Nothing matches.<br><button class="fbtn" data-action="clearfilters">Clear filters</button></div></div>`;
    return html;
  }
  for (const stage of STAGES) {
    const rows = sets.filter((s) => s.stage === stage).sort((a, b) => a.startTs - b.startTs);
    if (!rows.length) continue;
    html += `<div class="stagehead">${esc(STAGE_NAMES[stage])}</div><section class="card" style="margin-top:8px">`;
    html += rows
      .map((s) => {
        const tier = plan.picks[s.id];
        if (!s.pickable) {
          return `<div class="setrow dimmed"><div class="time">${esc(s.start)} to ${esc(s.end)}</div><div class="main"><div class="artist">Still to be announced</div><div class="meta">${esc(genreName(s.genre))}</div></div></div>`;
        }
        const clash = dayFlags.get(s.id)?.clashes.length;
        return `
        <div class="setrow ${tier ? `t-${tier}` : ""}" data-action="artist" data-name="${esc(s.artist)}">
          <div class="time">${esc(s.start)} to ${esc(s.end)}</div>
          <div class="main">
            <div class="artist"><span data-action="artist" data-name="${esc(s.artist)}">${esc(s.artist)}</span>${clash ? `<span class="clashtag">Clash</span>` : ""}</div>
            <div class="meta">${esc(genreName(s.genre))}</div>
          </div>
          <button type="button" class="tierpill ${tier || ""}" data-action="cycle" data-id="${s.id}">${tier === "must" ? "Must see" : tier === "maybe" ? "Maybe" : "Add"}</button>
        </div>`;
      })
      .join("");
    html += `</section>`;
  }
  return html;
}

function genrePanelHtml() {
  const chips = [
    `<button class="chip ${ui.genreFamily ? "" : "on"}" data-action="genre-all">All</button>`,
    ...GENRE_FAMILIES.map((f) => {
      const selected = ui.genreFamily === f.id;
      const expandable = f.genres.length > 1;
      const expanded = ui.genreExpanded === f.id;
      return `<span class="chip pchip ${selected ? "on" : ""}"><button class="pname" data-action="genre-parent" data-family="${f.id}">${esc(f.name)}</button>${
        expandable
          ? `<button class="chev" data-action="genre-expand" data-family="${f.id}" aria-label="${expanded ? "Hide" : "Show"} ${esc(f.name)} sub-genres">${expanded ? "▴" : "▾"}</button>`
          : ""
      }</span>`;
    }),
  ].join("");
  let html = `<div class="chippanel">${chips}</div>`;
  const fam = ui.genreExpanded ? GENRE_FAMILY_BY_ID.get(ui.genreExpanded) : null;
  if (fam && fam.genres.length > 1) {
    const wholeActive = ui.genreFamily === fam.id && !ui.genreSub;
    html += `<div class="subrow"><div class="sublabel">${esc(fam.name)} family</div><button class="subchip ${wholeActive ? "on" : ""}" data-action="genre-sub" data-family="${fam.id}" data-value="">All ${esc(fam.name.toLowerCase())}</button>${fam.genres
      .map(
        (g) =>
          `<button class="subchip ${ui.genreFamily === fam.id && ui.genreSub === g ? "on" : ""}" data-action="genre-sub" data-family="${fam.id}" data-value="${esc(g)}">${esc(genreName(g))}</button>`,
      )
      .join("")}</div>`;
  }
  return html;
}

function groupbarHtml() {
  const n = activeFilterCount();
  return `<div class="groupbar" id="tt-groupbar">
      <div class="segmented">
        <button class="fseg ${ui.panel === "genres" ? "on" : ""}" data-action="panel" data-panel="genres">Genres</button>
        <button class="fseg ${ui.panel === "stages" ? "on" : ""}" data-action="panel" data-panel="stages">Stages</button>
        <button class="fseg ${ui.picksOnly ? "on" : ""}" data-action="picksonly">My picks</button>
      </div>
      ${n ? `<button class="clearbtn" data-action="clearfilters">Clear</button>` : ""}
    </div>`;
}

function timetableView() {
  return `
  <section class="card filters">
    <input type="search" id="search" placeholder="Search artists" value="${esc(ui.search)}" autocomplete="off">
    ${groupbarHtml()}
    ${ui.panel === "genres" ? genrePanelHtml() : ""}
    ${
      ui.panel === "stages"
        ? `<div class="chippanel">${STAGES.map((g) => `<button class="chip ${ui.stages.has(g) ? "on" : ""}" data-action="chip" data-kind="stages" data-value="${esc(g)}">${esc(STAGE_NAMES[g])}</button>`).join("")}</div>`
        : ""
    }
    <div id="tt-results">${timetableResultsHtml()}</div>
  </section>`;
}

// ---------------- Share ----------------

function posterCardHtml(dayIdx) {
  const day = DAYS[dayIdx];
  const picked = allPickedForDay(day.date);
  if (!picked.length) return "";
  const flags = computeFlags(picked);
  const [d, m] = [day.date.slice(8), day.date.slice(5, 7)];
  const rows = picked
    .map((s) => {
      const f = flags.get(s.id);
      const bits = [`${esc(STAGE_NAMES[s.stage])} · ${plan.picks[s.id] === "must" ? "Must see" : "Maybe"}`];
      if (f?.clashes.length) bits.push(`<span class="pclash">· Clash</span>`);
      const sp = f?.splits.find((x) => isEarlierSet(s, x.other));
      if (sp) bits.push(`· Split, <span class="keep">leave at ${esc(sp.crossover)}</span>`);
      return `<div class="prow">
        <span class="pmark ${plan.picks[s.id] === "must" ? "must" : ""}"></span>
        <span class="ptime">${esc(s.start)} to ${esc(s.end)}</span>
        <span><span class="partist">${esc(s.artist)}</span><br><span class="pmeta">${bits.join(" ")}</span></span>
      </div>`;
    })
    .join("");
  return `<div class="poster ${DAY_COLORS[dayIdx]}">
    <div class="pdate">${d}.${m}.26</div>
    <div class="pday">${esc(day.day)}</div>
    <div class="pvenue">Wisdom Valley, Pattaya</div>
    ${rows}
  </div>`;
}

function shareView() {
  const total = Object.keys(plan.picks).length;
  if (!total) {
    return `<section class="card"><div class="cardhead"><h2>Share my schedule</h2></div><div class="empty">Nothing to share yet — pick some sets first.</div></section>`;
  }
  return `
  <section class="card sharecard">
    <div class="cardhead" style="padding:0 0 6px"><h2>Share my schedule</h2></div>
    <button class="btn filled" data-action="export-img">Export image</button>
    <button class="btn outline" data-action="export-ics">Export calendar file</button>
    <button class="btn outline" data-action="copy-text">${ui.copied ? "Copied" : "Copy as text"}</button>
  </section>
  ${DAYS.map((_, i) => posterCardHtml(i)).join("")}`;
}

// ---------------- sheets ----------------

function openSheet(s) {
  sheet = s;
  renderSheet();
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  sheet = null;
  $sheet.innerHTML = "";
  document.body.style.overflow = "";
}

function initials(name) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

function segHtml(setId) {
  const tier = plan.picks[setId];
  return `<span class="seg">
    <button data-action="seg" data-id="${setId}" data-tier="" class="${!tier ? "on-none" : ""}">Not going</button>
    <button data-action="seg" data-id="${setId}" data-tier="maybe" class="${tier === "maybe" ? "on-maybe" : ""}">Maybe</button>
    <button data-action="seg" data-id="${setId}" data-tier="must" class="${tier === "must" ? "on-must" : ""}">Must see</button>
  </span>`;
}

function artistSheetHtml(name) {
  const profile = ARTISTS[name] || {};
  const sets = SETS.filter((s) => s.artist === name).sort((a, b) => a.startTs - b.startTs);
  const genres = [...new Set(sets.map((s) => s.genre))];
  const header = profile.photo
    ? `<div class="photohead"><img src="assets/photos/${esc(profile.photo)}" alt=""></div>`
    : `<div class="photohead"><div class="initials">${esc(initials(name))}</div></div>`;
  return `
  <button class="linkbtn close" data-action="sheet-close">Close</button>
  ${header}
  <h3>${esc(name)}</h3>
  <div class="genrepills">${genres.map((g) => `<span>${esc(genreName(g))}</span>`).join("")}</div>
  ${
    profile.bio
      ? `<p class="bio">${esc(profile.bio)}</p>`
      : `<p class="bio">Bio and photo are on the way for this artist. Their sets are below.</p>`
  }
  ${
    profile.youtubeUrl
      ? `<a class="watchlink" href="${esc(profile.youtubeUrl)}" target="_blank" rel="noopener">Watch a set${profile.youtubeLabel ? ` — ${esc(profile.youtubeLabel)}` : ""}${profile.youtubeNote ? `<small>${esc(profile.youtubeNote)}</small>` : ""}</a>`
      : ""
  }
  <h4 style="margin:18px 0 4px">Sets this weekend</h4>
  ${sets
    .map(
      (s) => `<div class="setline">
        <div class="when"><b>${esc(s.day)} · ${esc(s.start)} to ${esc(s.end)}</b>${esc(STAGE_NAMES[s.stage])}</div>
        ${s.pickable ? segHtml(s.id) : `<span style="color:var(--dim);font-size:13px">Still to be announced</span>`}
      </div>`,
    )
    .join("")}`;
}

function resolveSheetHtml(aId, bId, type) {
  const a = SET_BY_ID.get(aId), b = SET_BY_ID.get(bId);
  const [first, second] = a.startTs <= b.startTs ? [a, b] : [b, a];
  const key = pairKey(a.id, b.id);
  const split = plan.splits[key];
  const overlapMin = Math.round(
    (Math.min(a.endTs, b.endTs) - Math.max(a.startTs, b.startTs)) / 60000,
  );
  const gapMin = Math.round(
    (Math.max(a.startTs, b.startTs) - Math.min(a.endTs, b.endTs)) / 60000,
  );
  const oneMaybe = plan.picks[a.id] === "maybe" || plan.picks[b.id] === "maybe";
  const line = (s) => `
    <div class="setline">
      <div class="when"><b>${esc(s.artist)}</b>${esc(s.day)} · ${esc(s.start)} to ${esc(s.end)} · ${esc(STAGE_NAMES[s.stage])}</div>
      <span class="tierpill ${plan.picks[s.id] || ""}">${plan.picks[s.id] === "must" ? "Must see" : "Maybe"}</span>
    </div>`;
  let actions = "";
  if (type === "clash") {
    actions = `
      <button class="btn filled" data-action="keep" data-id="${first.id}" data-other="${second.id}">Keep ${esc(first.artist)} only</button>
      <button class="btn outline" data-action="keep" data-id="${second.id}" data-other="${first.id}">Keep ${esc(second.artist)} only</button>
      ${
        split
          ? `<div class="splitbanner">Split planned — see ${esc(first.artist)}, <span class="keep">leave at ${esc(split)}</span>, then catch ${esc(second.artist)}.</div>
             <button class="btn outline" data-action="undosplit" data-a="${a.id}" data-b="${b.id}">Undo the split</button>`
          : `<button class="btn outline" data-action="split" data-a="${first.id}" data-b="${second.id}">Split them</button>`
      }`;
  } else {
    actions = `
      <button class="btn filled" data-action="keep" data-id="${first.id}" data-other="${second.id}">Keep ${esc(first.artist)} only</button>
      <button class="btn outline" data-action="keep" data-id="${second.id}" data-other="${first.id}">Keep ${esc(second.artist)} only</button>
      <button class="btn outline" data-action="sheet-close">Keep both</button>`;
  }
  return `
  <h3>${type === "clash" ? "These sets clash" : "Tight connection"}</h3>
  <p class="explain">${
    type === "clash"
      ? `They overlap by ${overlapMin} minutes, so you cannot see both in full.${oneMaybe ? " One of them is only a maybe, so this may not matter." : ""}`
      : `Only ${gapMin} minutes between stages, and your warning is set to ${plan.bufferMinutes} minutes.${oneMaybe ? " One of them is only a maybe, so this may not matter." : ""}`
  }</p>
  ${line(first)}${line(second)}
  ${actions}
  <button class="btn outline" data-action="sheet-close">Decide later</button>`;
}

function renderSheet() {
  if (!sheet) return;
  const inner =
    sheet.kind === "artist"
      ? artistSheetHtml(sheet.name)
      : resolveSheetHtml(sheet.aId, sheet.bId, sheet.type);
  $sheet.innerHTML = `<div class="backdrop" id="backdrop"><div class="sheet">${inner}</div></div>`;
  const bd = document.getElementById("backdrop");
  let downOnBackdrop = false;
  bd.addEventListener("pointerdown", (e) => (downOnBackdrop = e.target === bd));
  bd.addEventListener("click", (e) => {
    if (e.target === bd && downOnBackdrop) closeSheet();
  });
}

// ---------------- first-run guide (coach marks) ----------------
// Ported from the Palm Reader (palm-queue) reader tour
// (src/app/features/reader/reader-tour.ts + reader-guide.ts): a
// ring highlights the real control for each step and a small
// bubble sits next to it. Positions come from getBoundingClientRect
// and are always clamped inside the viewport. The tour closes with
// Done (finished) or Skip, and either way it is not shown again.
//
// Four steps total: one each for My schedule and Share, and two
// for the Timetable, shown back to back as one sequence. Each
// tab's guide runs on first arrival at that tab and points at
// that tab's main actions. The share step waits until there is
// an export button to point at, which needs at least one pick.

const GUIDE_MARGIN = 16;
const GUIDE_GAP = 14;
const GUIDE_RING_PAD = 4;

const SCHEDULE_GUIDE = [
  {
    targets: [".setrow", ".card"],
    // State-aware: the line differs while the plan is still empty.
    text: () =>
      Object.keys(plan.picks).length
        ? "Your picks and clashes live here."
        : "Your weekend plan will live here.",
  },
];

const TIMETABLE_GUIDE = [
  {
    // The set card body: tapping it opens the artist sheet.
    targets: ['.setrow[data-action="artist"]', ".setrow", ".card"],
    text: "Tap an artist to see their details and watch a set.",
  },
  {
    targets: [".tierpill", '[data-action="panel"][data-panel="genres"]'],
    text: "Add sets with the pill, and filter by genre and stages.",
  },
];

const SHARE_GUIDE = [
  {
    targets: ['[data-action="export-img"]'],
    text: "Export your schedule as an image.",
  },
];

const GUIDE_KEYS = {
  schedule: "tomorrowland.scheduleGuideSeen",
  timetable: "tomorrowland.timetableGuideSeen",
  share: "tomorrowland.shareGuideSeen",
};

// Has this device already seen the guide? Never throws (storage can be blocked).
function guideSeen(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

// Remembers on this device that the guide has been seen. Never throws.
// The flag lives in localStorage, as in the Palm Reader pattern (and
// demo mode keeps its whole plan there too): the Firestore plan
// document may only hold picks, splits and bufferMinutes under
// firestore.rules, so the flag cannot ride along in the plan.
function markGuideSeen(key) {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Storage is blocked. The guide may show again next visit, which is harmless.
  }
}

let guide = null; // { steps, key, index, root, dim, ring, bubble, raf, settleUntil }

// Called at the end of render(): starts a guide the first time its
// view is reached, and never while one is already open.
function maybeStartGuide() {
  if (guide || !user || sheet) return;
  if (ui.view === "schedule" && !guideSeen(GUIDE_KEYS.schedule)) {
    if (guideFindTarget(SCHEDULE_GUIDE[0])) startGuide(SCHEDULE_GUIDE, GUIDE_KEYS.schedule);
  } else if (ui.view === "timetable" && !guideSeen(GUIDE_KEYS.timetable)) {
    if (guideFindTarget(TIMETABLE_GUIDE[0])) startGuide(TIMETABLE_GUIDE, GUIDE_KEYS.timetable);
  } else if (ui.view === "share" && !guideSeen(GUIDE_KEYS.share)) {
    if (guideFindTarget(SHARE_GUIDE[0])) startGuide(SHARE_GUIDE, GUIDE_KEYS.share);
  }
}

function startGuide(steps, key) {
  const root = document.createElement("div");
  root.className = "tour";
  root.innerHTML = `
    <div class="tour-dim" hidden></div>
    <div class="tour-ring" hidden></div>
    <section class="tour-bubble" role="dialog" aria-labelledby="tour-title" tabindex="-1" style="top:${GUIDE_MARGIN}px;left:${GUIDE_MARGIN}px">
      <div class="tour-head"><span>Planner guide</span><span data-role="counter" aria-live="polite"></span></div>
      <h2 id="tour-title"></h2>
      <div class="tour-foot">
        <button type="button" class="tour-skip">Skip</button>
        <span class="tour-spacer"></span>
        <button type="button" class="tour-back">Back</button>
        <button type="button" class="tour-next"></button>
      </div>
    </section>`;
  document.body.appendChild(root);
  guide = {
    steps,
    key,
    index: 0,
    root,
    dim: root.querySelector(".tour-dim"),
    ring: root.querySelector(".tour-ring"),
    bubble: root.querySelector(".tour-bubble"),
    raf: 0,
    settleUntil: 0,
  };
  root.querySelector(".tour-skip").addEventListener("click", closeGuide);
  root.querySelector(".tour-back").addEventListener("click", guideBack);
  root.querySelector(".tour-next").addEventListener("click", guideNext);
  document.addEventListener("keydown", guideKeys);
  // Scrolling inside any container (not only the window) also moves targets.
  document.addEventListener("scroll", guideSchedule, true);
  window.addEventListener("resize", guideSchedule);
  window.addEventListener("orientationchange", guideSchedule);
  guideShow();
  guide.bubble.focus({ preventScroll: true });
  guideGoTo();
}

function closeGuide() {
  if (!guide) return;
  markGuideSeen(guide.key);
  cancelAnimationFrame(guide.raf);
  document.removeEventListener("keydown", guideKeys);
  document.removeEventListener("scroll", guideSchedule, true);
  window.removeEventListener("resize", guideSchedule);
  window.removeEventListener("orientationchange", guideSchedule);
  guide.root.remove();
  guide = null;
}

function guideBack() {
  if (!guide || guide.index === 0) return;
  guide.index -= 1;
  guideShow();
  guideGoTo();
}

function guideNext() {
  if (!guide) return;
  if (guide.index === guide.steps.length - 1) {
    closeGuide();
    return;
  }
  guide.index += 1;
  guideShow();
  guideGoTo();
}

function guideKeys(e) {
  if (!guide) return;
  if (e.key === "Escape") closeGuide();
  else if (e.key === "ArrowRight" && !e.target.closest("input, textarea, select")) guideNext();
  else if (e.key === "ArrowLeft" && !e.target.closest("input, textarea, select")) guideBack();
}

function guideShow() {
  const step = guide.steps[guide.index];
  guide.bubble.querySelector('[data-role="counter"]').textContent =
    `${guide.index + 1} of ${guide.steps.length}`;
  guide.bubble.querySelector("#tour-title").textContent =
    typeof step.text === "function" ? step.text() : step.text;
  guide.bubble.querySelector(".tour-back").disabled = guide.index === 0;
  guide.bubble.querySelector(".tour-next").textContent =
    guide.index === guide.steps.length - 1 ? "Done" : "Next";
}

function guideFindTarget(step) {
  for (const selector of step.targets) {
    const el = document.querySelector(selector);
    if (el) return el;
  }
  return null;
}

// Scrolls the new step's target into view, then keeps re-placing while the scroll settles.
function guideGoTo() {
  const target = guideFindTarget(guide.steps[guide.index]);
  if (target) {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    target.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: reduce ? "auto" : "smooth",
    });
  }
  guide.settleUntil = performance.now() + 900;
  guideSchedule();
}

function guideSchedule() {
  if (!guide || guide.raf) return;
  guide.raf = requestAnimationFrame(() => {
    if (!guide) return;
    guide.raf = 0;
    guideCompute();
    if (performance.now() < guide.settleUntil) guideSchedule();
  });
}

function guideCompute() {
  if (!guide) return;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.max(120, Math.min(320, vw - 2 * GUIDE_MARGIN));
  const bubble = guide.bubble;
  // Width is set here; measure the height at that width.
  bubble.style.width = `${width}px`;
  const bh = bubble.offsetHeight;
  const clampLeft = (x) =>
    Math.min(Math.max(x, GUIDE_MARGIN), Math.max(GUIDE_MARGIN, vw - GUIDE_MARGIN - width));
  const clampTop = (y) =>
    Math.min(Math.max(y, GUIDE_MARGIN), Math.max(GUIDE_MARGIN, vh - GUIDE_MARGIN - bh));

  const target = guideFindTarget(guide.steps[guide.index]);
  let place;
  if (!target) {
    place = {
      top: clampTop((vh - bh) / 2),
      left: clampLeft((vw - width) / 2),
      width,
      arrowX: null,
      arrowSide: "top",
      ring: null,
    };
  } else {
    const r = target.getBoundingClientRect();
    const ring = {
      top: r.top - GUIDE_RING_PAD,
      left: r.left - GUIDE_RING_PAD,
      width: r.width + 2 * GUIDE_RING_PAD,
      height: r.height + 2 * GUIDE_RING_PAD,
    };
    const below = r.bottom + GUIDE_RING_PAD + GUIDE_GAP;
    const above = r.top - GUIDE_RING_PAD - GUIDE_GAP - bh;
    const left = clampLeft(r.left + r.width / 2 - width / 2);
    const centreX = r.left + r.width / 2;
    const arrowX = Math.min(Math.max(centreX - left, 28), width - 28);
    if (below + bh <= vh - GUIDE_MARGIN) {
      place = { top: below, left, width, arrowX, arrowSide: "top", ring };
    } else if (above >= GUIDE_MARGIN) {
      place = { top: above, left, width, arrowX, arrowSide: "bottom", ring };
    } else {
      // Target too tall for either side: dock the bubble at whichever viewport edge has more room.
      const dockBottom = r.top + r.height / 2 < vh / 2;
      place = {
        top: clampTop(dockBottom ? vh - GUIDE_MARGIN - bh : GUIDE_MARGIN),
        left,
        width,
        arrowX: null,
        arrowSide: "top",
        ring,
      };
    }
  }

  if (place.ring) {
    guide.dim.hidden = true;
    guide.ring.hidden = false;
    guide.ring.style.top = `${place.ring.top}px`;
    guide.ring.style.left = `${place.ring.left}px`;
    guide.ring.style.width = `${place.ring.width}px`;
    guide.ring.style.height = `${place.ring.height}px`;
  } else {
    guide.ring.hidden = true;
    guide.dim.hidden = false;
  }
  bubble.style.top = `${place.top}px`;
  bubble.style.left = `${place.left}px`;
  bubble.style.width = `${place.width}px`;
  bubble.style.setProperty("--arrow-x", `${place.arrowX ?? 0}px`);
  bubble.classList.toggle("arrow-top", place.arrowX !== null && place.arrowSide === "top");
  bubble.classList.toggle("arrow-bottom", place.arrowX !== null && place.arrowSide === "bottom");
}

// ---------------- exports ----------------

function pickedAllDays() {
  return DAYS.map((d) => ({ day: d, picked: allPickedForDay(d.date) })).filter(
    (x) => x.picked.length,
  );
}

// The one schedule-image export: a 1080 x 1920 story canvas (9:16).
// The layout is fitted to the fixed canvas, never stretched: the
// whole plan is measured first, then day headers, row heights and
// type scale together so all three days land inside the 1920px.
// Short plans scale up and spread the leftover space between the
// day blocks; long plans step the type down so no row is clipped.
async function exportImage() {
  const groups = pickedAllDays();
  if (!groups.length) return;
  try {
    await Promise.all([
      document.fonts.load('80px Anton'),
      document.fonts.load('700 34px "Space Grotesk"'),
      document.fonts.load('34px "Space Grotesk"'),
    ]);
  } catch {}
  const W = 1080, H = 1920, PAD = 64;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const c = cv.getContext("2d");
  c.fillStyle = "#f5efe0";
  c.fillRect(0, 0, W, H);

  // Shrink a font size until the text fits maxW (floor minSize).
  const fitFont = (text, weight, family, startSize, minSize, maxW) => {
    let size = startSize;
    c.font = `${weight} ${size}px ${family}`;
    while (size > minSize && c.measureText(text).width > maxW) {
      size -= 2;
      c.font = `${weight} ${size}px ${family}`;
    }
    return size;
  };
  // Ellipsis-truncate text to maxW under the current font.
  const fitText = (text, maxW) => {
    let t = text;
    while (t.length > 4 && c.measureText(t).width > maxW) t = t.slice(0, -2);
    return t === text ? t : t.trimEnd() + "…";
  };

  // Header: wordmark, personalised title, subtitle.
  c.fillStyle = "#111111";
  c.font = "62px Anton";
  c.fillText("TOMORROWLAND", PAD, 104);
  c.fillStyle = "#118f64";
  c.fillText("THAILAND", PAD, 168);
  c.fillStyle = "#111111";
  const title = scheduleTitle().toUpperCase();
  fitFont(title, "", "Anton", 100, 52, W - PAD * 2);
  c.fillText(title, PAD, 282);
  c.fillStyle = "#5c5648";
  c.font = '32px "Space Grotesk"';
  c.fillText("Fri 11 to Sun 13 Dec · Wisdom Valley, Pattaya", PAD, 330);

  // Fit the day blocks into the space under the header.
  const top = 372, bottom = H - 56;
  const avail = bottom - top;
  const totalRows = groups.reduce((n, g) => n + g.picked.length, 0);
  const baseHead = 132, baseRow = 80, baseGap = 28;
  const natural =
    groups.length * baseHead + totalRows * baseRow + baseGap * (groups.length - 1);
  const s = avail / natural;
  const k = Math.min(s, 1.35); // scale up gently; leftover is spread below
  let dayHead = baseHead * k, rowH = baseRow * k, gap = baseGap * Math.min(s, 1);
  let used = groups.length * dayHead + totalRows * rowH + gap * (groups.length - 1);
  let leftover = avail - used;
  if (leftover > 0) {
    if (groups.length > 1) {
      const add = (leftover * 0.4) / (groups.length - 1);
      gap += add;
      leftover -= add * (groups.length - 1);
    }
    dayHead += (leftover * 0.3) / groups.length;
    if (totalRows) rowH += (leftover * 0.7) / totalRows;
    else dayHead += leftover / groups.length;
  }
  // Caps: a short plan must not stretch its headers or rows without
  // limit. Anything past the caps is split above and below the blocks,
  // so the content sits centred instead of pulled apart.
  let centrePad = 0;
  if (dayHead > 200) {
    centrePad += (dayHead - 200) * groups.length;
    dayHead = 200;
  }
  if (rowH > 160) {
    centrePad += (rowH - 160) * totalRows;
    rowH = 160;
  }

  // Type derived from the fitted row height, so the two text lines of
  // a row always sit inside the row, whatever the plan size.
  const block = rowH - 10;
  const artistSize = Math.min(38, block * 0.56);
  const metaSize = Math.min(28, block * 0.38);
  const textBlockH = artistSize + 8 + metaSize;
  const dateSize = Math.max(18, Math.min(28, dayHead * 0.19));
  const daySize = Math.max(32, Math.min(58, dayHead * 0.36));
  const venueSize = Math.max(18, Math.min(28, dayHead * 0.19));
  const markerR = Math.max(9, Math.min(15, rowH * 0.16));
  const artistX = PAD + 352;
  const timeX = PAD + 72;

  let y = top + centrePad / 2;
  const dayColors = { Friday: "#2ee6a8", Saturday: "#ffb340", Sunday: "#ff7ab8" };
  for (const { day, picked } of groups) {
    const flags = computeFlags(picked);
    const blockH = dayHead + picked.length * rowH;
    c.fillStyle = dayColors[day.day];
    c.beginPath();
    c.roundRect(PAD, y, W - PAD * 2, blockH, 24);
    c.fill();
    c.fillStyle = "#111111";
    c.font = `700 ${dateSize}px "Space Grotesk"`;
    c.fillText(`${day.date.slice(8)}.${day.date.slice(5, 7)}.26`, PAD + 32, y + dayHead * 0.26);
    c.font = `${daySize}px Anton`;
    c.fillText(day.day.toUpperCase(), PAD + 32, y + dayHead * 0.7);
    c.font = `${venueSize}px "Space Grotesk"`;
    c.globalAlpha = 0.75;
    c.fillText("Wisdom Valley, Pattaya", PAD + 32, y + dayHead * 0.9);
    c.globalAlpha = 1;
    let ry = y + dayHead;
    for (const s of picked) {
      const f = flags.get(s.id);
      const topOff = (rowH - textBlockH) / 2;
      const artistBase = ry + topOff + artistSize * 0.82;
      c.beginPath();
      c.arc(PAD + 40, ry + topOff + artistSize * 0.45, markerR, 0, Math.PI * 2);
      if (plan.picks[s.id] === "must") {
        c.fillStyle = "#111111";
        c.fill();
      } else {
        c.lineWidth = 3;
        c.strokeStyle = "#111111";
        c.stroke();
      }
      c.fillStyle = "#111111";
      const timeText = `${s.start} to ${s.end}`;
      fitFont(timeText, "700", '"Space Grotesk"', Math.min(36, Math.max(22, artistSize)), 18, artistX - timeX - 18);
      c.fillText(timeText, timeX, artistBase);
      const metaBits = [
        `${STAGE_NAMES[s.stage]} · ${plan.picks[s.id] === "must" ? "Must see" : "Maybe"}`,
      ];
      if (f?.clashes.length) metaBits.push("Clash");
      const sp = f?.splits.find((x) => isEarlierSet(s, x.other));
      if (sp) metaBits.push(`Split, leave at ${sp.crossover}`);
      // Artist on the first line, meta underneath (same as the poster
      // cards in the app), so nothing important is squeezed off.
      const maxTextW = W - PAD - artistX - 16;
      c.font = `700 ${artistSize}px "Space Grotesk"`;
      c.fillText(fitText(s.artist, maxTextW), artistX, artistBase);
      c.font = `${metaSize}px "Space Grotesk"`;
      c.globalAlpha = 0.8;
      c.fillText(fitText(metaBits.join(" · "), maxTextW), artistX, artistBase + 8 + metaSize * 0.85);
      c.globalAlpha = 1;
      ry += rowH;
    }
    y += blockH + gap;
  }

  const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
  const file = new File([blob], "tomorrowland-thailand-my-schedule-story.png", { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e && e.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function exportIcs() {
  const dt = (ts) =>
    new Date(ts).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const escIcs = (s) =>
    String(s).replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll("\n", "\\n");
  const events = [];
  for (const s of SETS) {
    const tier = plan.picks[s.id];
    if (!tier) continue;
    events.push(
      [
        "BEGIN:VEVENT",
        `UID:set-${s.id}@tomorrowland-th`,
        `DTSTAMP:${dt(Date.now())}`,
        `DTSTART:${dt(s.startTs)}`,
        `DTEND:${dt(s.endTs)}`,
        `SUMMARY:${escIcs(s.artist)}`,
        `LOCATION:${escIcs(`${STAGE_NAMES[s.stage]}, Wisdom Valley, Pattaya`)}`,
        `DESCRIPTION:${escIcs(`${tier} · ${genreName(s.genre)} · Tomorrowland Thailand 2026`)}`,
        "END:VEVENT",
      ].join("\r\n"),
    );
  }
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Tomorrowland Thailand Planner//EN", ...events, "END:VCALENDAR"].join("\r\n");
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "tomorrowland-thailand-schedule.ics";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function copyText() {
  const lines = ["Tomorrowland Thailand 2026 · My schedule", ""];
  for (const { day, picked } of pickedAllDays()) {
    lines.push(`${day.day} ${day.date.slice(8)} Dec`);
    for (const s of picked) {
      lines.push(
        `${s.start} to ${s.end} · ${s.artist} · ${STAGE_NAMES[s.stage]} · ${plan.picks[s.id] === "must" ? "must see" : "maybe"}`,
      );
    }
    lines.push("");
  }
  const text = lines.join("\n").trim();
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  ui.copied = true;
  render();
  setTimeout(() => {
    ui.copied = false;
    render();
  }, 2000);
}

// ---------------- screens & render ----------------

let mode = "loading"; // loading | setup | app | error
let signInFn = async () => {};
let signOutFn = async () => {};

function wordmarkBlock() {
  return `<div class="wordmark"><span class="l1">tomorrowland</span><span class="l2">thailand</span></div>
  <div class="subtitle">Fri 11 to Sun 13 Dec · Wisdom Valley, Pattaya</div>`;
}

function render() {
  const scrollY = window.scrollY;
  if (mode === "loading") {
    $app.innerHTML = `<div class="boot">Loading…</div>`;
    return;
  }
  if (mode === "setup") {
    $app.innerHTML = `<div class="center">${wordmarkBlock()}
      <p class="signin-note"><b>Setup isn't finished yet.</b><br>The Firebase config still holds placeholder values, so sign-in can't start. Dan: paste the real firebaseConfig into config.js (see the README), then reload.</p></div>`;
    return;
  }
  if (mode === "error") {
    $app.innerHTML = `<div class="center">${wordmarkBlock()}
      <p class="signin-note"><b>Something went wrong starting the app.</b><br>Check the connection and reload. Your saved plan is untouched.</p></div>`;
    return;
  }
  if (!user) {
    $app.innerHTML = `<div class="signin">
      <div class="signin-hero">
        <div class="signin-wordmark">tomorrowland<span class="th">thailand</span></div>
        <div class="signin-dates">Fri 11 to Sun 13 Dec · Wisdom Valley, Pattaya</div>
        <div class="signin-rule"></div>
        <p class="signin-lead">Plan your sets for the weekend.</p>
      </div>
      <div class="signin-foot">
        <p class="signin-privacy">Your plan is private. Only you can see it.</p>
        <button class="signin-gbtn" data-action="signin">
          <svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>
          Sign in with Google</button>
        <p class="signin-byline">by <a href="https://danilpalma.com">danil palma</a></p>
        ${DEMO ? `<p class="signin-demo">Demo mode: the button signs you in as a pretend user.</p>` : ""}
      </div>
    </div>`;
    return;
  }
  const view =
    ui.view === "schedule" ? scheduleView() : ui.view === "timetable" ? timetableView() : shareView();
  $app.innerHTML =
    headerHtml() +
    view +
    legendHtml() +
    (ui.view === "share" ? accountFooterHtml() : "") +
    bylineHtml();
  window.scrollTo(0, scrollY);
  maybeStartGuide();
}

// ---------------- events ----------------

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const a = el.dataset.action;
  if (a === "signin") signInFn();
  else if (a === "signout") signOutFn();
  else if (a === "nav") { ui.view = el.dataset.view; render(); window.scrollTo(0, 0); }
  else if (a === "day") { ui.day = Number(el.dataset.day); render(); }
  else if (a === "tierfilter") {
    const t = el.dataset.tier;
    ui.tierFilter = ui.tierFilter === t ? null : t;
    render();
  }
  else if (a === "showall") { ui.tierFilter = null; render(); }
  else if (a === "cycle") { e.stopPropagation(); cyclePick(Number(el.dataset.id)); }
  else if (a === "artist") { e.stopPropagation(); openSheet({ kind: "artist", name: el.dataset.name }); }
  else if (a === "flag") openSheet({ kind: "resolve", aId: Number(el.dataset.a), bId: Number(el.dataset.b), type: el.dataset.type });
  else if (a === "buffer") mutate((p) => (p.bufferMinutes = Number(el.dataset.min)));
  else if (a === "panel") { ui.panel = ui.panel === el.dataset.panel ? null : el.dataset.panel; render(); }
  else if (a === "picksonly") { ui.picksOnly = !ui.picksOnly; render(); }
  else if (a === "chip") {
    ui.stages.has(el.dataset.value) ? ui.stages.delete(el.dataset.value) : ui.stages.add(el.dataset.value);
    render();
  }
  else if (a === "genre-all") {
    ui.genreFamily = null; ui.genreSub = null; ui.genreExpanded = null;
    render();
  }
  else if (a === "genre-parent") {
    const id = el.dataset.family;
    if (ui.genreFamily === id && !ui.genreSub) {
      ui.genreFamily = null; ui.genreExpanded = null;
    }
    else {
      // One tap into a parent lands on the whole family, sub-row open.
      // A family with no sub-row closes any other family's open panel.
      ui.genreFamily = id; ui.genreSub = null;
      ui.genreExpanded = GENRE_FAMILY_BY_ID.get(id).genres.length > 1 ? id : null;
    }
    render();
  }
  else if (a === "genre-expand") {
    const id = el.dataset.family;
    if (ui.genreExpanded === id) ui.genreExpanded = null;
    else {
      // Opening a family that is not selected lands on the whole family too.
      ui.genreExpanded = id;
      if (ui.genreFamily !== id) { ui.genreFamily = id; ui.genreSub = null; }
    }
    render();
  }
  else if (a === "genre-sub") {
    ui.genreFamily = el.dataset.family;
    ui.genreSub = el.dataset.value || null;
    render();
  }
  else if (a === "clearfilters") {
    ui.genreFamily = null; ui.genreSub = null; ui.genreExpanded = null; ui.stages.clear(); ui.search = ""; ui.picksOnly = false; ui.tierFilter = null;
    render();
  }
  else if (a === "seg") setTier(Number(el.dataset.id), el.dataset.tier || null);
  else if (a === "keep") { setTier(Number(el.dataset.other), null); closeSheet(); }
  else if (a === "split") {
    const A = SET_BY_ID.get(Number(el.dataset.a)), B = SET_BY_ID.get(Number(el.dataset.b));
    mutate((p) => (p.splits[pairKey(A.id, B.id)] = B.start));
    closeSheet();
  }
  else if (a === "undosplit") {
    mutate((p) => delete p.splits[pairKey(Number(el.dataset.a), Number(el.dataset.b))]);
    closeSheet();
  }
  else if (a === "sheet-close") closeSheet();
  else if (a === "export-img") exportImage();
  else if (a === "export-ics") exportIcs();
  else if (a === "copy-text") copyText();
  // Re-render an open sheet after in-sheet plan changes.
  if (sheet && ["seg", "keep", "split", "undosplit"].includes(a)) renderSheet();
});

document.addEventListener("input", (e) => {
  if (e.target.id === "search") {
    ui.search = e.target.value;
    const results = document.getElementById("tt-results");
    if (results) results.innerHTML = timetableResultsHtml();
    // The results line reports the search as a filter; keep the Clear
    // button in the group bar in step with it (it lives outside the
    // results block, so it does not refresh with it otherwise).
    const gb = document.getElementById("tt-groupbar");
    if (gb) gb.outerHTML = groupbarHtml();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && sheet) closeSheet();
});

setInterval(() => {
  const cd = document.getElementById("countdown");
  if (cd) cd.textContent = countdownText();
}, 60000);

// ---------------- backends ----------------

function startDemo() {
  mode = "app";
  const KEY = "tml-demo-plan";
  let signedOut = false;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) plan = { ...emptyPlan(), ...JSON.parse(raw) };
  } catch {}
  user = { uid: "demo-user", displayName: "Dan Palma", email: "demo@example.com" };
  savePlan = async (p) => {
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch {}
  };
  signInFn = async () => {
    signedOut = false;
    user = { uid: "demo-user", displayName: "Dan Palma", email: "demo@example.com" };
    render();
  };
  signOutFn = async () => {
    signedOut = true;
    user = null;
    render();
  };
  void signedOut;
  render();
}

async function startFirebase() {
  const FB = "https://www.gstatic.com/firebasejs/10.12.5";
  const [{ initializeApp }, authMod, fsMod] = await Promise.all([
    import(`${FB}/firebase-app.js`),
    import(`${FB}/firebase-auth.js`),
    import(`${FB}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);
  signInFn = () =>
    authMod.signInWithPopup(auth, new authMod.GoogleAuthProvider()).catch(() =>
      toast("Sign-in didn't complete."),
    );
  signOutFn = () => authMod.signOut(auth);
  authMod.onAuthStateChanged(auth, (u) => {
    mode = "app";
    if (!u) {
      user = null;
      plan = emptyPlan();
      render();
      return;
    }
    user = { uid: u.uid, displayName: u.displayName, email: u.email };
    const ref = fsMod.doc(db, "users", u.uid);
    savePlan = async (p) => {
      await fsMod.setDoc(ref, p);
    };
    fsMod.onSnapshot(
      ref,
      (snap) => {
        const d = snap.exists() ? snap.data() : {};
        const remote = {
          picks: d.picks || {},
          splits: d.splits || {},
          bufferMinutes: d.bufferMinutes || 15,
        };
        if (JSON.stringify(remote) !== JSON.stringify(plan)) {
          plan = remote;
        }
        render();
      },
      () => toast("Couldn't load your plan — check your connection."),
    );
    render();
  });
}

// ---------------- boot ----------------

if (DEMO) {
  startDemo();
} else if (configIsPlaceholder()) {
  mode = "setup";
  render();
} else {
  startFirebase().catch(() => {
    mode = "error";
    render();
  });
}
