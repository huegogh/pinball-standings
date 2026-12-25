// =========================================================
// CONFIG — Paste your Google Sheets "Publish to web" CSV URL
// =========================================================
const CONFIG = {
  CSV_URL:
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vT9ueOSjDCIIFd8AoFuFEwhfy25fJR65D-komCvdWgWG16w7SovxEmcSuf998AJjEYR3ETJpvbRLmNM/pub?gid=1405669399&single=true&output=csv",
  AUTO_REFRESH_SECONDS: 60,
};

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

async function loadStandings() {
  const statusEl = document.getElementById("status");
  if (!CONFIG.CSV_URL || CONFIG.CSV_URL.startsWith("PASTE_")) {
    statusEl.textContent =
      "Set CONFIG.CSV_URL in app.js to your published Standings CSV link.";
    return;
  }

  try {
    const sep = CONFIG.CSV_URL.includes("?") ? "&" : "?";
    const res = await fetch(CONFIG.CSV_URL + sep + "_t=" + Date.now());
    if (!res.ok) throw new Error("HTTP " + res.status);
    const csvText = await res.text();
    render(parseCSV(csvText));

    const now = new Date();
    document.getElementById("updatedAt").textContent =
      "Updated " +
      now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch (err) {
    statusEl.style.display = "block";
    statusEl.textContent = "Could not load standings (" + err.message + ").";
  }
}

function render(rows) {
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
setInterval(loadStandings, CONFIG.AUTO_REFRESH_SECONDS * 1000);
