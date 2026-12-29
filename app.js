// =========================================================
// CONFIG — Paste your Google Sheets "Publish to web" CSV URL
// =========================================================
const CONFIG = {
  CSV_URL:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vSNAZ-O2gOSKNxARC395nng6d5xo9NyIwqWZk9cLDtJER3czjEBRLEqoT048lM5vMsmhC-xnEh-oyRZ/pub?gid=1405669399&single=true&output=csv",
  // GIDs for Weeks 1–7 (preserved automatically when copying the template sheet)
  WEEK_GIDS: [
    "648114820", // Week 1
    "1201402275", // Week 2
    "1529839811", // Week 3
    "694987302", // Week 4
    "2031675696", // Week 5
    "397508131", // Week 6
    "136711173", // Week 7
  ],
  // GID for the "Games" sheet (game high scores)
  GAMES_GID: "469095266",
  AUTO_REFRESH_SECONDS: 60,
};

const state = {
  activeView: "standings", // "standings" or "week-<index>"
  weekViews: [],
  standingsRows: null,
  nightRowsByGid: {},
  gamesHighScores: null,
  gamesLoadPromise: null,
  activeModalGame: null,
  modalTriggerEl: null,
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

function detectStandingsColumns(rows) {
  const weekRow = rows[2] || [];
  const dateRow = rows[3] || [];

  const subColIdx = dateRow.findIndex(
    (v, c) => c >= 2 && /^sub[- ]?total$/i.test((v || "").trim()),
  );
  const totalColIdx = dateRow.findIndex(
    (v, c) =>
      c >= 2 &&
      (/lowest dropped/i.test((v || "").trim()) ||
        /^total$/i.test((weekRow[c] || "").trim())),
  );

  const subTotalCol = subColIdx !== -1 ? subColIdx : 9;
  const totalCol = totalColIdx !== -1 ? totalColIdx : subTotalCol + 1;
  const weekEndCol = Math.max(2, subTotalCol - 1);

  return {
    weekRow,
    dateRow,
    weekStartCol: 2,
    weekEndCol,
    subTotalCol,
    totalCol,
  };
}

function buildWeekViews(rows) {
  const { weekRow, dateRow, weekStartCol, weekEndCol } =
    detectStandingsColumns(rows);
  const weekCount = weekEndCol - weekStartCol + 1;
  const views = [];

  for (let i = 0; i < Math.min(CONFIG.WEEK_GIDS.length, weekCount); i++) {
    const gid = CONFIG.WEEK_GIDS[i];
    if (!gid) continue;
    const col = weekStartCol + i;
    const rawTitle = (dateRow[col] || "").trim();
    const title =
      rawTitle.replace(/_/g, " ") || weekRow[col] || "Wk " + (i + 1);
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
  if (state.activeView !== viewId) {
    closeHighScoreModal();
  }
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

  loadGamesHighScores({ forceRefresh }).catch(() => {});
  await loadNight(week, { forceRefresh });
}

async function refreshActiveView() {
  await selectView(state.activeView, { forceRefresh: true });
}

function normalizeGameKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function formatHighScore(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed).toLocaleString("en-US");
  }
  return trimmed;
}

function parseGamesData(rows) {
  const byKey = new Map();
  if (!rows || rows.length === 0) return byKey;

  const headerIdx = rows.findIndex((row) =>
    (row || []).some((cell) => /^game$/i.test((cell || "").trim())),
  );
  const headerRow = rows[headerIdx !== -1 ? headerIdx : 0] || [];
  const startRow = headerIdx !== -1 ? headerIdx + 1 : 1;

  const activeCol = headerRow.findIndex((c) =>
    /^active\??$/i.test((c || "").trim()),
  );
  const gameColIdx = headerRow.findIndex((c) =>
    /^game$/i.test((c || "").trim()),
  );
  const gameCol = gameColIdx !== -1 ? gameColIdx : 1;

  let lastNonEmptyHeaderCol = headerRow.length - 1;
  while (
    lastNonEmptyHeaderCol > 0 &&
    !(headerRow[lastNonEmptyHeaderCol] || "").trim()
  ) {
    lastNonEmptyHeaderCol--;
  }

  const scoreColIdx = headerRow.findIndex((c) =>
    /^high[-_ ]?score$/i.test((c || "").trim()),
  );
  const initialsColIdx = headerRow.findIndex((c) =>
    /^high[-_ ]?score[-_ ]?(initials?|name|player)$/i.test((c || "").trim()),
  );
  const dateColIdx = headerRow.findIndex((c) =>
    /^high[-_ ]?score[-_ ]?date$/i.test((c || "").trim()),
  );

  const scoreCol =
    scoreColIdx !== -1
      ? scoreColIdx
      : Math.max(gameCol + 1, lastNonEmptyHeaderCol - 2);
  const initialsCol =
    initialsColIdx !== -1
      ? initialsColIdx
      : Math.max(gameCol + 2, lastNonEmptyHeaderCol - 1);
  const dateCol =
    dateColIdx !== -1
      ? dateColIdx
      : Math.max(gameCol + 3, lastNonEmptyHeaderCol);

  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;

    if (activeCol !== -1) {
      const activeVal = (row[activeCol] || "").trim();
      if (!/^(true|false)$/i.test(activeVal)) continue;
    }

    const name = (row[gameCol] || "").trim();
    if (!name) continue;

    const entry = {
      name,
      highScore: formatHighScore(row[scoreCol]),
      initials: (row[initialsCol] || "").trim(),
      date: (row[dateCol] || "").trim(),
    };
    byKey.set(normalizeGameKey(name), entry);
  }

  return byKey;
}

function findGameHighScore(gameName) {
  if (!state.gamesHighScores) return null;
  const key = normalizeGameKey(gameName);
  if (!key) return null;

  const exact = state.gamesHighScores.get(key);
  if (exact) return exact;

  for (const [entryKey, entry] of state.gamesHighScores.entries()) {
    if (entryKey.startsWith(key + ":") || key.startsWith(entryKey + ":")) {
      return entry;
    }
  }
  return null;
}

async function loadGamesHighScores({ forceRefresh = false } = {}) {
  if (!CONFIG.GAMES_GID) return new Map();
  if (!forceRefresh && state.gamesHighScores) {
    return state.gamesHighScores;
  }
  if (!forceRefresh && state.gamesLoadPromise) {
    return state.gamesLoadPromise;
  }

  const promise = fetchCsvRows(CONFIG.GAMES_GID)
    .then((rows) => {
      const parsed = parseGamesData(rows);
      state.gamesHighScores = parsed;
      if (state.activeModalGame) {
        renderHighScoreModalContent(state.activeModalGame);
      }
      return parsed;
    })
    .finally(() => {
      if (state.gamesLoadPromise === promise) {
        state.gamesLoadPromise = null;
      }
    });

  state.gamesLoadPromise = promise;
  return promise;
}

function renderHighScoreModalContent(
  gameName,
  { loading = false, error = "" } = {},
) {
  const titleEl = document.getElementById("modalGameTitle");
  const bodyEl = document.getElementById("modalBody");
  if (!titleEl || !bodyEl) return;

  const record = findGameHighScore(gameName);
  titleEl.textContent = (record && record.name) || gameName;

  if (loading) {
    bodyEl.innerHTML = `<div class="modal-empty">Loading high score...</div>`;
    return;
  }

  if (error) {
    bodyEl.innerHTML = `<div class="modal-empty">Could not load high score (${escapeHtml(error)}).</div>`;
    return;
  }

  const hasData =
    record && (record.highScore || record.initials || record.date);

  if (!hasData) {
    bodyEl.innerHTML = `<div class="modal-empty">No high score recorded for this game yet.</div>`;
    return;
  }

  const scoreDisplay = record.highScore || "—";
  const initialsDisplay = record.initials || "—";
  const dateDisplay = record.date || "—";

  bodyEl.innerHTML = `
    <div class="modal-score-panel">
      <div class="modal-field-label">High Score</div>
      <div class="modal-score-value">${escapeHtml(scoreDisplay)}</div>
    </div>
    <div class="modal-meta-grid">
      <div class="modal-meta-item">
        <div class="modal-field-label">Set By</div>
        <div class="modal-meta-value holder">${escapeHtml(initialsDisplay)}</div>
      </div>
      <div class="modal-meta-item">
        <div class="modal-field-label">Date Set</div>
        <div class="modal-meta-value">${escapeHtml(dateDisplay)}</div>
      </div>
    </div>
  `;
}

async function openGameHighScoreModal(gameName, event) {
  if (event) event.stopPropagation();
  const modalEl = document.getElementById("highScoreModal");
  const closeBtn = document.getElementById("modalCloseBtn");
  if (!modalEl || !gameName) return;

  state.activeModalGame = gameName;
  state.modalTriggerEl =
    (event && event.currentTarget) || document.activeElement;

  modalEl.hidden = false;
  document.body.classList.add("modal-open");

  if (state.gamesHighScores) {
    renderHighScoreModalContent(gameName);
  } else {
    renderHighScoreModalContent(gameName, { loading: true });
    try {
      await loadGamesHighScores();
      if (state.activeModalGame === gameName) {
        renderHighScoreModalContent(gameName);
      }
    } catch (err) {
      if (state.activeModalGame === gameName) {
        renderHighScoreModalContent(gameName, { error: err.message });
      }
    }
  }

  if (closeBtn) closeBtn.focus();
}

function closeHighScoreModal() {
  const modalEl = document.getElementById("highScoreModal");
  if (!modalEl || modalEl.hidden) return;

  modalEl.hidden = true;
  document.body.classList.remove("modal-open");
  state.activeModalGame = null;

  const trigger = state.modalTriggerEl;
  state.modalTriggerEl = null;
  if (trigger && typeof trigger.focus === "function" && trigger.isConnected) {
    trigger.focus();
  }
}

function initHighScoreModal() {
  const modalEl = document.getElementById("highScoreModal");
  const closeBtn = document.getElementById("modalCloseBtn");
  if (!modalEl) return;

  if (closeBtn) {
    closeBtn.addEventListener("click", closeHighScoreModal);
  }

  modalEl.addEventListener("click", (event) => {
    if (event.target === modalEl) {
      closeHighScoreModal();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modalEl.hidden) {
      closeHighScoreModal();
    }
  });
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
    renderNight(week, state.nightRowsByGid[week.gid]);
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
    renderNight(week, rows);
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

function formatPlaceLabel(rank, isTied) {
  const names = { 1: "1st Place", 2: "2nd Place", 3: "3rd Place" };
  const base = names[rank] || rank + "th Place";
  return isTied ? "T-" + base : base;
}

function parseNightData(rows) {
  const gameRow = rows[0] || [];
  const gameColStarts = [2, 4, 6, 8];
  const games = gameColStarts.map((col, idx) => ({
    name: (gameRow[col] || "").trim() || "Game " + (idx + 1),
    scoreCol: col,
    ptsCol: col + 1,
  }));

  const players = [];
  for (let r = 2; r < rows.length; r++) {
    const row = rows[r];
    if (!row) continue;
    const name = (row[1] || "").trim();
    if (!name) continue;

    const gameResults = games.map((g) => {
      const rawScore = (row[g.scoreCol] || "").trim();
      const rawPts = (row[g.ptsCol] || "").trim();
      const hasScore = rawScore !== "" && rawScore !== "0" && rawScore !== "—";
      const hasPts = rawPts !== "" && rawPts !== "—";
      return {
        gameName: g.name,
        score: hasScore ? rawScore : "",
        pts: hasPts ? rawPts : "",
        played: hasScore || hasPts,
      };
    });

    const totalNum = Number(String(row[10] || "").replace(/,/g, "")) || 0;
    const totalDisplay = Math.round(Number((row[10] || "").trim())) || totalNum;
    const gamesPlayed = gameResults.filter((g) => g.played).length;

    if (gamesPlayed === 0 && totalNum === 0) continue;

    players.push({
      name,
      gameResults,
      gamesPlayed,
      total: totalNum,
      totalDisplay,
    });
  }

  // Sort by total points descending, then alphabetically for stable tie order
  players.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  // Standard competition ranking (1, 2, 2, 4...)
  let prevTotal = null;
  let currentRank = 0;
  players.forEach((p, idx) => {
    if (prevTotal === null || Math.abs(p.total - prevTotal) > 1e-9) {
      currentRank = idx + 1;
      prevTotal = p.total;
    }
    p.rank = currentRank;
  });

  // Mark tied ranks
  const rankCounts = {};
  players.forEach((p) => {
    rankCounts[p.rank] = (rankCounts[p.rank] || 0) + 1;
  });
  players.forEach((p) => {
    p.isTied = rankCounts[p.rank] > 1;
  });

  return { games, players };
}

function renderNight(week, rows) {
  const podiumEl = document.getElementById("podium");
  const tableEl = document.getElementById("table");
  const statusEl = document.getElementById("status");
  const footerEl = document.getElementById("footerNote");

  if (footerEl) {
    footerEl.textContent =
      "Rankings reflect total normalized points for " +
      week.title +
      ". Click any game title for its high score; on mobile, tap any player first.";
  }

  const { games, players } = parseNightData(rows);

  if (players.length === 0) {
    podiumEl.style.display = "none";
    tableEl.style.display = "none";
    statusEl.style.display = "block";
    statusEl.textContent = "No scores posted for " + week.title + " yet.";
    return;
  }

  const maxTotal = Math.max(1, ...players.map((p) => p.total));

  // Render Top 3 Podium
  const top3 = players.slice(0, 3);
  podiumEl.innerHTML = top3
    .map((p, i) => {
      const cardRank = Math.min(p.rank, 3);
      const gamesLabel =
        p.gamesPlayed === 1
          ? "1 game"
          : p.gamesPlayed + "/" + games.length + " games";
      return `
      <div class="podium-card rank-${cardRank || i + 1}">
        <div class="podium-identity">
          <div class="podium-rank">${escapeHtml(formatPlaceLabel(p.rank, p.isTied))}</div>
          <div class="podium-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
        </div>
        <div class="podium-metrics">
          <div class="podium-score">${escapeHtml(p.totalDisplay)}</div>
          <div class="podium-sub">pts · ${escapeHtml(gamesLabel)}</div>
        </div>
      </div>
    `;
    })
    .join("");
  podiumEl.style.display = "grid";

  // Render Table Header
  document.getElementById("thead").innerHTML = `
    <tr>
      <th class="col-rank">Rk</th>
      <th class="col-player">Player</th>
      ${games
        .map(
          (g) =>
            `<th class="col-game"><button type="button" class="game-header-link" data-game-name="${escapeHtml(g.name)}" onclick="openGameHighScoreModal(this.dataset.gameName, event)" title="View ${escapeHtml(g.name)} high score">${escapeHtml(g.name)}</button></th>`,
        )
        .join("")}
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
      const rankDisplay = p.isTied ? "T" + p.rank : String(p.rank);

      const gameCells = p.gameResults
        .map((g) => {
          if (!g.played) {
            return `<td class="col-game zero">—</td>`;
          }
          const ptsText = g.pts || "—";
          const scoreText = g.score || "—";
          return `<td class="col-game"><span class="game-pts">${escapeHtml(ptsText)}</span><span class="game-raw">${escapeHtml(scoreText)}</span></td>`;
        })
        .join("");

      const mobileDetails = p.gameResults
        .map((g) => {
          const ptsDisplay = g.pts || "—";
          const scoreDisplay = g.score || "No score";
          return `
            <button type="button" class="detail-item detail-item-link" data-game-name="${escapeHtml(g.gameName)}" onclick="openGameHighScoreModal(this.dataset.gameName, event)" aria-label="View ${escapeHtml(g.gameName)} high score">
              <div class="detail-label">${escapeHtml(g.gameName)}</div>
              <div class="detail-val${g.played ? "" : " zero"}">${escapeHtml(ptsDisplay)}</div>
              <div class="detail-sub">${escapeHtml(scoreDisplay)}</div>
            </button>
          `;
        })
        .join("");

      return `
      <tr class="player-row${topClass}" onclick="toggleDetail(${idx})">
        <td class="col-rank">${escapeHtml(rankDisplay)}</td>
        <td class="col-player">${escapeHtml(p.name)}</td>
        ${gameCells}
        <td class="col-total">${escapeHtml(p.totalDisplay)}</td>
        <td class="col-bar"><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div></td>
      </tr>
      <tr id="detail-${idx}" class="detail-row">
        <td colspan="${games.length + 4}">
          <div class="detail-grid night-detail-grid">
            ${mobileDetails}
          </div>
        </td>
      </tr>
    `;
    })
    .join("");

  statusEl.style.display = "none";
  tableEl.style.display = "table";
}

function openNightFromStandings(viewId, event) {
  if (event) event.stopPropagation();
  selectView(viewId);
  if (window.scrollY > 120) {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function renderStandings(rows) {
  const footerEl = document.getElementById("footerNote");
  if (footerEl) {
    footerEl.textContent =
      "Rankings reflect Total with Lowest Week Dropped. Click any week score for night details; on mobile, tap any player first.";
  }
  // Title from Row 1 (first non-empty cell)
  const title = (rows[0] || []).find((v) => v) || "League Standings";
  document.getElementById("leagueTitle").textContent = title;
  document.title = title + " — StanPin";

  // Dynamically detect week columns, Sub-Total, and Total from Rows 3–4
  const { weekRow, dateRow, weekStartCol, weekEndCol, subTotalCol, totalCol } =
    detectStandingsColumns(rows);
  const weeks = [];
  for (let c = weekStartCol; c <= weekEndCol; c++) {
    weeks.push({
      label: weekRow[c] || "Wk " + (c - weekStartCol + 1),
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

    const weekScores = weeks.map((_, idx) => row[weekStartCol + idx] || "");
    const subTotal =
      Number(String(row[subTotalCol] || "").replace(/,/g, "")) || 0;
    const total = Number(String(row[totalCol] || "").replace(/,/g, "")) || 0;
    const subTotalDisplay = (row[subTotalCol] || "").trim() || String(subTotal);
    const totalDisplay = Math.round(
      Number((row[totalCol] || "").trim() || String(total)),
    );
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

  const weekViewByIndex = new Map(state.weekViews.map((wv) => [wv.index, wv]));

  // Render Table Header
  document.getElementById("thead").innerHTML = `
    <tr>
      <th class="col-rank">Rk</th>
      <th class="col-player">Player</th>
      ${weeks
        .map((w, i) => {
          const wv = weekViewByIndex.get(i);
          const content = `${escapeHtml(w.label)}<span class="week-date">${escapeHtml(w.date)}</span>`;
          if (wv) {
            return `<th class="col-week"><button type="button" class="week-header-link" onclick="openNightFromStandings('${escapeHtml(wv.id)}', event)" title="View ${escapeHtml(wv.title)} scores">${content}</button></th>`;
          }
          return `<th class="col-week">${content}</th>`;
        })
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
        .map((val, i) => {
          const isZero =
            val === "" || val === "0" || val === "0.00" || val === "—";
          const display = isZero ? "—" : escapeHtml(val);
          const wv = weekViewByIndex.get(i);
          if (wv) {
            return `<td class="col-week${isZero ? " zero" : ""}"><button type="button" class="week-score-link" onclick="openNightFromStandings('${escapeHtml(wv.id)}', event)" title="View ${escapeHtml(wv.title)} scores">${display}</button></td>`;
          }
          return `<td class="col-week${isZero ? " zero" : ""}">${display}</td>`;
        })
        .join("");

      const mobileDetails = weeks
        .map((w, i) => {
          const val = p.weekScores[i];
          const isZero =
            val === "" || val === "0" || val === "0.00" || val === "—";
          const display = isZero ? "—" : escapeHtml(val);
          const wv = weekViewByIndex.get(i);
          if (wv) {
            return `<button type="button" class="detail-item detail-item-link" onclick="openNightFromStandings('${escapeHtml(wv.id)}', event)" aria-label="View ${escapeHtml(wv.title)} scores"><div class="detail-label">${escapeHtml(w.date || w.label)}</div><div class="detail-val">${display}</div></button>`;
          }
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
initHighScoreModal();
loadStandings();
loadGamesHighScores().catch(() => {});
setInterval(refreshActiveView, CONFIG.AUTO_REFRESH_SECONDS * 1000);
