// =========================================================
// CONFIG — Paste your Google Sheets "Publish to web" CSV URL
// =========================================================
const CONFIG = {
  CSV_URL:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vSNAZ-O2gOSKNxARC395nng6d5xo9NyIwqWZk9cLDtJER3czjEBRLEqoT048lM5vMsmhC-xnEh-oyRZ/pub?gid=1405669399&single=true&output=csv",
  // GIDs for Weeks 1–7 (preserved automatically when copying the template sheet)
  WEEK_GIDS: [
    "648114820",  // Week 1
    "1201402275", // Week 2
    "1529839811", // Week 3
    "694987302",  // Week 4
    "2031675696", // Week 5
    "397508131",  // Week 6
    "136711173",  // Week 7
  ],
  AUTO_REFRESH_SECONDS: 60,
};

const state = {
  activeView: "standings", // "standings" or "week-<index>"
  weekViews: [],
  standingsRows: null,
  nightRowsByGid: {},
  requestId: 0,
};

function buildSheetCsvUrl(gid) {
  const url = new URL(CONFIG.CSV_URL);
  if (gid != null) {
    url.searchParams.set("gid", String(gid));
  }
  url.searchParams.set("single", "true");
  url.searchParams.set("output", "csv");
  url.searchParams.set("_t", String(Date.now()));
  return url.toString();
}

// Standard RFC-4180 CSV parser (handles commas inside quotes)
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (c === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        cell += c;
      }
    } else {
      if (c === '"') {
        inQuotes = true;
      } else if (c === ",") {
        row.push(cell.trim());
        cell = "";
      } else if (c === "\n") {
        row.push(cell.trim());
        rows.push(row);
        row = [];
        cell = "";
      } else if (c !== "\r") {
        cell += c;
      }
    }
  }
  if (cell.length || row.length) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
}

function escapeHtml(str) {
  return String(str).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[m],
  );
}

function setUpdatedTimestamp() {
  const now = new Date();
  document.getElementById("updatedAt").textContent =
    "Updated " +
    now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function buildWeekViews(rows) {
  const weekRow = rows[2] || [];
  const dateRow = rows[3] || [];
  const views = [];

  for (let i = 0; i < CONFIG.WEEK_GIDS.length; i++) {
    const gid = CONFIG.WEEK_GIDS[i];
    if (!gid) continue;
    const col = 2 + i;
    const rawTitle = (dateRow[col] || "").trim();
    const title = rawTitle.replace(/_/g, " ") || weekRow[col] || "Wk " + (i + 1);
    views.push({
      id: "week-" + i,
      index: i,
      label: weekRow[col] || "Wk " + (i + 1),
      rawTitle,
      title,
      gid,
    });
  }
  return views;
}

function renderViewTabs() {
  const navEl = document.getElementById("viewNav");
  const tabsEl = document.getElementById("viewTabs");
  if (!navEl || !tabsEl) return;

  const tabs = [
    { id: "standings", title: "Standings" },
    ...state.weekViews.map((w) => ({ id: w.id, title: w.title })),
  ];

  tabsEl.innerHTML = tabs
    .map((tab) => {
      const isActive = state.activeView === tab.id;
      return `<button
        type="button"
        role="tab"
        class="view-tab${isActive ? " active" : ""}"
        data-view="${escapeHtml(tab.id)}"
        aria-selected="${isActive ? "true" : "false"}"
        onclick="selectView('${escapeHtml(tab.id)}')"
      >${escapeHtml(tab.title)}</button>`;
    })
    .join("");

  navEl.style.display = "block";
}

function syncActiveTabUI() {
  const tabsEl = document.getElementById("viewTabs");
  if (!tabsEl) return;
  tabsEl.querySelectorAll(".view-tab").forEach((btn) => {
    const isActive = btn.dataset.view === state.activeView;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", isActive ? "true" : "false");
    if (isActive) {
      btn.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "center",
      });
    }
  });
}

async function fetchCsvRows(gid) {
  const res = await fetch(buildSheetCsvUrl(gid));
  if (!res.ok) throw new Error("HTTP " + res.status);
  const csvText = await res.text();
  return parseCSV(csvText);
}

async function selectView(viewId, { forceRefresh = false } = {}) {
  state.activeView = viewId;
  syncActiveTabUI();

  if (viewId === "standings") {
    if (!forceRefresh && state.standingsRows) {
      renderStandings(state.standingsRows);
      return;
    }
    await loadStandings();
    return;
  }

  const week = state.weekViews.find((w) => w.id === viewId);
  if (!week) {
    state.activeView = "standings";
    syncActiveTabUI();
    await loadStandings();
    return;
  }

  await loadNight(week, { forceRefresh });
}

async function refreshActiveView() {
  await selectView(state.activeView, { forceRefresh: true });
}

async function loadStandings() {
  const statusEl = document.getElementById("status");
  if (!CONFIG.CSV_URL || CONFIG.CSV_URL.startsWith("PASTE_")) {
    statusEl.textContent =
      "Set CONFIG.CSV_URL in app.js to your published Standings CSV link.";
    return;
  }

  const reqId = ++state.requestId;
  try {
    const rows = await fetchCsvRows(null);
    if (reqId !== state.requestId) return;

    state.standingsRows = rows;
    state.weekViews = buildWeekViews(rows);
    renderViewTabs();

    if (state.activeView === "standings") {
      renderStandings(rows);
    }
    setUpdatedTimestamp();
  } catch (err) {
    if (reqId !== state.requestId) return;
    statusEl.style.display = "block";
    statusEl.textContent = "Could not load standings (" + err.message + ").";
  }
}

async function loadNight(week, { forceRefresh = false } = {}) {
  const statusEl = document.getElementById("status");
  const podiumEl = document.getElementById("podium");
  const tableEl = document.getElementById("table");

  if (!forceRefresh && state.nightRowsByGid[week.gid]) {
    renderNightPreview(week, state.nightRowsByGid[week.gid]);
    return;
  }

  const reqId = ++state.requestId;
  podiumEl.style.display = "none";
  tableEl.style.display = "none";
  statusEl.style.display = "block";
  statusEl.textContent = "Loading " + week.title + " scores...";

  try {
    const rows = await fetchCsvRows(week.gid);
    if (reqId !== state.requestId) return;

    state.nightRowsByGid[week.gid] = rows;
    renderNightPreview(week, rows);
    setUpdatedTimestamp();
  } catch (err) {
    if (reqId !== state.requestId) return;
    podiumEl.style.display = "none";
    tableEl.style.display = "none";
    statusEl.style.display = "block";
    statusEl.textContent =
      "Could not load " + week.title + " (" + err.message + ").";
  }
}

function renderNightPreview(week, rows) {
  const podiumEl = document.getElementById("podium");
  const tableEl = document.getElementById("table");
  const statusEl = document.getElementById("status");

  const gameRow = rows[0] || [];
  const games = [2, 4, 6, 8]
    .map((c) => (gameRow[c] || "").trim())
    .filter(Boolean);

  let playerCount = 0;
  for (let r = 2; r < rows.length; r++) {
    if ((rows[r][1] || "").trim()) playerCount++;
  }

  podiumEl.style.display = "none";
  tableEl.style.display = "none";
  statusEl.style.display = "block";
  statusEl.textContent = games.length
    ? `${week.title} — ${playerCount} players · Games: ${games.join(", ")}`
    : `${week.title} — No game scores posted yet.`;
}

function renderStandings(rows) {
  // Title from Row 1 (first non-empty cell)
  const title = (rows[0] || []).find((v) => v) || "League Standings";
  document.getElementById("leagueTitle").textContent = title;
  document.title = title + " — StanPin";

  // Week labels (Row 3, cols C..J) and dates (Row 4, cols C..J)
  const weekRow = rows[2] || [];
  const dateRow = rows[3] || [];
  const weeks = [];
  for (let c = 2; c <= 9; c++) {
    weeks.push({
      label: weekRow[c] || "Wk " + (c - 1),
      date: (dateRow[c] || "").replace(/_/g, " "),
    });
  }

  // Players start at Row 5 (index 4); stop at footer legend or non-numeric rank
  const players = [];
  for (let r = 4; r < rows.length; r++) {
    const row = rows[r];
    const rank = parseInt(row[0], 10);
    const name = (row[1] || "").trim();
    if (isNaN(rank)) break;
    if (!name) continue;

    const weekScores = weeks.map((_, idx) => row[2 + idx] || "");
    const subTotal = Number(String(row[10] || "").replace(/,/g, "")) || 0;
    const total = Number(String(row[11] || "").replace(/,/g, "")) || 0;
    const subTotalDisplay = (row[10] || "").trim() || String(subTotal);
    const totalDisplay = (row[11] || "").trim() || String(total);
    players.push({
      rank,
      name,
      weekScores,
      subTotal,
      total,
      subTotalDisplay,
      totalDisplay,
    });
  }

  const maxTotal = Math.max(1, ...players.map((p) => p.total));

  // Render Top 3 Podium
  const podiumEl = document.getElementById("podium");
  const top3 = players.slice(0, 3);
  if (top3.length > 0) {
    const labels = ["1st Place", "2nd Place", "3rd Place"];
    podiumEl.innerHTML = top3
      .map(
        (p, i) => `
      <div class="podium-card rank-${i + 1}">
        <div class="podium-identity">
          <div class="podium-rank">${labels[i]}</div>
          <div class="podium-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
        </div>
        <div class="podium-metrics">
          <div class="podium-score">${escapeHtml(p.totalDisplay)}</div>
          <div class="podium-sub">pts · sub ${escapeHtml(p.subTotalDisplay)}</div>
        </div>
      </div>
    `,
      )
      .join("");
    podiumEl.style.display = "grid";
  }

  // Render Table Header
  document.getElementById("thead").innerHTML = `
    <tr>
      <th class="col-rank">Rk</th>
      <th class="col-player">Player</th>
      ${weeks
        .map(
          (w) => `
        <th class="col-week">${escapeHtml(w.label)}<span class="week-date">${escapeHtml(w.date)}</span></th>
      `,
        )
        .join("")}
      <th class="col-sub">Sub</th>
      <th class="col-total">Pts</th>
      <th class="col-bar">Progress</th>
    </tr>
  `;

  // Render Table Body
  const tbody = document.getElementById("tbody");
  tbody.innerHTML = players
    .map((p, idx) => {
      const topClass = p.rank <= 3 ? " top-" + p.rank : "";
      const pct = Math.round((p.total / maxTotal) * 100);
      const weekCells = p.weekScores
        .map((val) => {
          const isZero =
            val === "" || val === "0" || val === "0.00" || val === "—";
          return `<td class="col-week${isZero ? " zero" : ""}">${isZero ? "—" : escapeHtml(val)}</td>`;
        })
        .join("");

      const mobileDetails = weeks
        .map((w, i) => {
          const val = p.weekScores[i];
          const isZero =
            val === "" || val === "0" || val === "0.00" || val === "—";
          const display = isZero ? "—" : escapeHtml(val);
          return `<div class="detail-item"><div class="detail-label">${escapeHtml(w.date || w.label)}</div><div class="detail-val">${display}</div></div>`;
        })
        .join("");

      return `
      <tr class="player-row${topClass}" onclick="toggleDetail(${idx})">
        <td class="col-rank">${p.rank}</td>
        <td class="col-player">${escapeHtml(p.name)}</td>
        ${weekCells}
        <td class="col-sub">${escapeHtml(p.subTotalDisplay)}</td>
        <td class="col-total">${escapeHtml(p.totalDisplay)}</td>
        <td class="col-bar"><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></td>
      </tr>
      <tr id="detail-${idx}" class="detail-row">
        <td colspan="${weeks.length + 5}">
          <div class="detail-grid">
            ${mobileDetails}
            <div class="detail-item"><div class="detail-label">Sub-Total</div><div class="detail-val">${escapeHtml(p.subTotalDisplay)}</div></div>
          </div>
        </td>
      </tr>
    `;
    })
    .join("");

  document.getElementById("status").style.display = "none";
  document.getElementById("table").style.display = "table";
}

function toggleDetail(idx) {
  if (window.innerWidth > 820) return;
  document.getElementById("detail-" + idx).classList.toggle("open");
}

function syncThemeButton() {
  const isDark = document.documentElement.classList.contains("dark");
  const btn = document.getElementById("themeToggle");
  if (btn) btn.textContent = isDark ? "Light" : "Dark";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", isDark ? "#06070c" : "#ffffff");
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle("dark");
  localStorage.setItem("stanpin-theme", isDark ? "dark" : "light");
  syncThemeButton();
}

syncThemeButton();
loadStandings();
setInterval(refreshActiveView, CONFIG.AUTO_REFRESH_SECONDS * 1000);
