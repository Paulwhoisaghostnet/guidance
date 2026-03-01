const charts = {};

const statusEl = document.getElementById("status");
const cardsEl = document.getElementById("overviewCards");
const runsBox = document.getElementById("runsBox");
const schedulerBox = document.getElementById("schedulerBox");
const insightsBox = document.getElementById("insightsBox");
const importInspectBox = document.getElementById("importInspectBox");
const scoreMethodBox = document.getElementById("scoreMethodBox");
const nftSummaryBox = document.getElementById("nftSummaryBox");
const objktSummaryBox = document.getElementById("objktSummaryBox");
const creatorFlowBox = document.getElementById("creatorFlowBox");
const dataOpsBox = document.getElementById("dataOpsBox");
const networkSummaryBox = document.getElementById("networkSummaryBox");
const walletAddressInput = document.getElementById("walletAddressInput");
const walletSummaryBox = document.getElementById("walletSummaryBox");
const completenessSummaryBox = document.getElementById("completenessSummaryBox");
const windowSelect = document.getElementById("windowSelect");
const windowStartInput = document.getElementById("windowStartInput");
const windowEndInput = document.getElementById("windowEndInput");
const applyWindowBtn = document.getElementById("applyWindowBtn");
const REQUEST_TIMEOUT_MS = 20000;
let refreshToken = 0;

const MARKET_COLORS = {
  objkt: "#0f766e",
  teia: "#2563eb",
  fxhash: "#f59e0b",
  versum: "#16a34a",
  akaswap: "#8b5cf6",
  anaverse: "#dc2626",
  hen: "#0ea5e9",
  typed: "#a16207",
  "8bidou": "#7c3aed",
  "8scribo": "#f97316",
  emerging: "#4b5563",
  unknown: "#64748b",
};

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.style.background = isError ? "#fdeaea" : "#e5f8f1";
  statusEl.style.borderColor = isError ? "#f4c0c0" : "#b5e8d6";
  statusEl.style.color = isError ? "#7c1212" : "#064934";
}

async function jget(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`GET ${url} => ${res.status}`);
  return res.json();
}

async function jpost(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`POST ${url} => ${res.status}: ${txt}`);
  }
  return res.json();
}

function xtz(vMutez) {
  return Number(vMutez || 0) / 1_000_000;
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString();
}

function fmtUsd(v) {
  return `$${Number(v || 0).toFixed(3)}`;
}

function normalizeMarketplaceLabel(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "unknown";
  if (["objkt", "objkt.com", "objktcom", "objkt-advisor", "objkt_advisor"].includes(v)) return "objkt";
  if (v.includes("fxhash")) return "fxhash";
  if (v.includes("teia")) return "teia";
  if (v.includes("aka")) return "akaswap";
  if (v.includes("versum")) return "versum";
  if (v.includes("ana")) return "anaverse";
  return v;
}

function colorForMarketplace(label) {
  const k = normalizeMarketplaceLabel(label);
  return MARKET_COLORS[k] || MARKET_COLORS.unknown;
}

function loadWindowState() {
  let parsed = { window: "30d", start: "", end: "" };
  try {
    const raw = localStorage.getItem("guidanceAnalyticsWindow");
    if (raw) {
      const val = JSON.parse(raw);
      parsed = {
        window: String(val.window || "30d"),
        start: String(val.start || ""),
        end: String(val.end || ""),
      };
    }
  } catch {
    // ignore localStorage parse errors
  }
  if (windowSelect) windowSelect.value = parsed.window;
  if (windowStartInput) windowStartInput.value = parsed.start;
  if (windowEndInput) windowEndInput.value = parsed.end;
  return parsed;
}

function saveWindowState(state) {
  localStorage.setItem("guidanceAnalyticsWindow", JSON.stringify(state));
}

function currentWindowState() {
  const state = {
    window: String(windowSelect?.value || "30d"),
    start: String(windowStartInput?.value || ""),
    end: String(windowEndInput?.value || ""),
  };
  if (state.window === "custom" && (!state.start || !state.end)) {
    state.window = "30d";
    state.start = "";
    state.end = "";
    if (windowSelect) windowSelect.value = "30d";
  } else if (state.window !== "custom") {
    state.start = "";
    state.end = "";
  }
  return state;
}

function windowToDays(state) {
  const key = String(state.window || "30d").toLowerCase();
  const map = {
    "24h": 1,
    "48h": 2,
    "72h": 3,
    "96h": 4,
    "7d": 7,
    "14d": 14,
    "30d": 30,
    "90d": 90,
    "6mo": 180,
    "12mo": 365,
    "36mo": 1095,
    all: 3650,
    alltime: 3650,
  };
  if (key === "custom" && state.start && state.end) {
    const start = new Date(state.start);
    const end = new Date(state.end);
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end >= start) {
      const diffMs = end.getTime() - start.getTime();
      return Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)) + 1);
    }
  }
  return map[key] || 30;
}

function buildWindowQuery(state) {
  const q = new URLSearchParams();
  if (state.window) q.set("window", state.window);
  if (state.window === "custom") {
    if (state.start) q.set("start", state.start);
    if (state.end) q.set("end", state.end);
  }
  return q.toString();
}

function renderChart(id, config) {
  const ctx = document.getElementById(id);
  if (!ctx) return;
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart(ctx, config);
}

function renderOverview(overview) {
  const cards = [
    ["Creators", overview.creators],
    ["Raw Txs", overview.rawTransactions],
    ["Raw Transfers", overview.rawTransfers],
    ["Objkt Sales", overview.rawObjktSales],
    ["Discovered Contracts", overview.discoveredContracts || 0],
    ["Objkt Volume", `${Number(overview.objktVolumeXtz || 0).toFixed(2)} ꜩ`],
    ["Tx Volume", `${Number(overview.txVolumeXtz || 0).toFixed(2)} ꜩ`],
    ["XTZ Price", overview.latestXtzPriceUsd ? `${fmtUsd(overview.latestXtzPriceUsd)}` : "-"],
    ["Last Sync", overview.latestSync ? `${overview.latestSync.source} (${overview.latestSync.status})` : "-"],
  ];

  cardsEl.innerHTML = cards
    .map(([k, v]) => `<div class="card"><div class="k">${k}</div><div class="v">${v}</div></div>`)
    .join("");
}

function renderDaily(rows) {
  const labels = rows.map((r) => r.day || r.bucket);
  const volume = rows.map((r) => xtz(r.volume_mutez));
  const sales = rows.map((r) => Number(r.sales_count || 0));

  renderChart("dailyChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "NFT Volume (ꜩ)",
          data: volume,
          borderColor: "#00684f",
          backgroundColor: "rgba(0,104,79,0.16)",
          tension: 0.28,
          fill: true,
          yAxisID: "y1",
        },
        {
          label: "Sales Count",
          data: sales,
          borderColor: "#044fb0",
          backgroundColor: "rgba(4,79,176,0.10)",
          tension: 0.25,
          fill: false,
          yAxisID: "y",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left" },
        y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });
}

function renderXtzPrice(rows) {
  const labels = rows.map((r) => r.day);
  const avg = rows.map((r) => Number(r.avg_usd || 0));

  renderChart("xtzPriceChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "XTZ Avg USD",
          data: avg,
          borderColor: "#1f7a5b",
          backgroundColor: "rgba(31,122,91,0.14)",
          tension: 0.26,
          fill: true,
        },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderNetworkHealth(payload) {
  const daily = payload?.daily || [];
  const labels = daily.map((r) => r.day);
  const active = daily.map((r) => Number(r.active_wallets || 0));
  const txs = daily.map((r) => Number(r.tx_count || 0));

  renderChart("networkHealthChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Active Wallets",
          data: active,
          borderColor: "#8e5ad6",
          backgroundColor: "rgba(142,90,214,0.12)",
          yAxisID: "y",
          fill: true,
          tension: 0.25,
        },
        {
          label: "Transactions",
          data: txs,
          borderColor: "#d77f1f",
          yAxisID: "y1",
          fill: false,
          tension: 0.24,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left" },
        y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });

  networkSummaryBox.textContent = JSON.stringify(payload.summary || {}, null, 2);
}

function renderMarket(rows) {
  const grouped = {};
  for (const row of rows || []) {
    const label = normalizeMarketplaceLabel(row.marketplace || row.marketplace_group || row.marketplace_name || "unknown");
    if (!grouped[label]) grouped[label] = 0;
    grouped[label] += Number(row.volume_mutez || row.interactions || row.sales_count || 0);
  }
  const entries = Object.entries(grouped).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 12);
  const labels = entries.map((e) => e[0]);
  const values = entries.map((e) => e[1]);

  renderChart("marketChart", {
    type: "bar",
    data: {
      labels,
      datasets: [{ label: "Marketplace Presence", data: values, backgroundColor: labels.map((l) => colorForMarketplace(l)) }],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderCreators(rows) {
  const top = rows.slice(0, 12);
  const labels = top.map((r) => r.display_name || r.name || `${String(r.address).slice(0, 10)}...`);
  const scores = top.map((r) => Number(r.score || 0));

  renderChart("creatorChart", {
    type: "bar",
    data: {
      labels,
      datasets: [{ label: "Score", data: scores, backgroundColor: "rgba(4,79,176,0.75)" }],
    },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, scales: { x: { min: 0, max: 100 } } },
  });
}

function renderResale(rows) {
  const labels = rows.map((r) => r.day || r.bucket);
  const primarySales = rows.map((r) => Number(r.primary_sales || 0));
  const secondarySales = rows.map((r) => Number(r.secondary_sales || r.resale_sales || 0));
  const primaryVolume = rows.map((r) => xtz(r.primary_volume_mutez));
  const secondaryVolume = rows.map((r) => xtz(r.secondary_volume_mutez || r.resale_volume_mutez));
  const rate = rows.map((r, idx) => {
    if (r.resale_rate !== undefined && r.resale_rate !== null) return Number(r.resale_rate || 0);
    const p = primarySales[idx];
    const s = secondarySales[idx];
    return p + s > 0 ? (s / (p + s)) * 100 : 0;
  });

  renderChart("resaleChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Resale Rate (%)",
          data: rate,
          borderColor: "#d77f1f",
          backgroundColor: "rgba(215,127,31,0.18)",
          fill: true,
          tension: 0.25,
        },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });

  renderChart("primarySecondaryChart", {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          type: "bar",
          label: "Primary Sales (count)",
          data: primarySales,
          backgroundColor: "rgba(4,79,176,0.55)",
          yAxisID: "y",
          stack: "count",
        },
        {
          type: "bar",
          label: "Secondary Sales (count)",
          data: secondarySales,
          backgroundColor: "rgba(215,127,31,0.55)",
          yAxisID: "y",
          stack: "count",
        },
        {
          type: "line",
          label: "Primary Volume (ꜩ)",
          data: primaryVolume,
          borderColor: "#1f7a5b",
          backgroundColor: "rgba(31,122,91,0.15)",
          yAxisID: "y1",
          tension: 0.25,
          fill: false,
        },
        {
          type: "line",
          label: "Secondary Volume (ꜩ)",
          data: secondaryVolume,
          borderColor: "#9b5252",
          backgroundColor: "rgba(155,82,82,0.15)",
          yAxisID: "y1",
          tension: 0.25,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left", stacked: true },
        y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });
}

function renderCex(rows) {
  const top = rows.slice(0, 10);
  const labels = top.map((r) => r.display_name || `${String(r.address).slice(0, 8)}...`);
  const values = top.map((r) => xtz(r.cex_funding_mutez));

  renderChart("cexChart", {
    type: "bar",
    data: { labels, datasets: [{ label: "CEX Funding (ꜩ)", data: values, backgroundColor: "rgba(26, 121, 97, 0.8)" }] },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderFees(rows) {
  const grouped = {};
  for (const row of rows) {
    if (!grouped[row.day]) grouped[row.day] = 0;
    grouped[row.day] += xtz(row.estimated_fees_mutez);
  }

  const labels = Object.keys(grouped).sort();
  const values = labels.map((d) => grouped[d]);

  renderChart("feeChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Estimated Fees (ꜩ)",
          data: values,
          borderColor: "#8e5ad6",
          backgroundColor: "rgba(142,90,214,0.16)",
          fill: true,
          tension: 0.25,
        },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderInsights(payload) {
  const insights = payload?.insights || [];
  if (!insights.length) {
    insightsBox.innerHTML = `<div class="insight low"><div class="title">No insights yet</div><div class="summary">Run sync/import to generate insight cards.</div></div>`;
    return;
  }

  insightsBox.innerHTML = insights
    .map(
      (i) => `
      <div class="insight ${i.severity || "low"}">
        <div class="title">${i.title || "Insight"}</div>
        <div class="summary">${i.summary || ""}</div>
      </div>
    `
    )
    .join("");
}

function renderRuns(runs) {
  runsBox.textContent = runs
    .map((r) => `#${r.id} ${r.source} ${r.status}\nstart: ${r.started_at}\nend: ${r.finished_at || "-"}\n`)
    .join("\n");
}

function renderScheduler(status) {
  schedulerBox.textContent = JSON.stringify(status, null, 2);
}

function renderImportInspect(payload) {
  importInspectBox.textContent = JSON.stringify(payload, null, 2);
}

function renderScoreMethodology(payload) {
  const method = payload || {};
  scoreMethodBox.textContent = JSON.stringify(method, null, 2);
}

function renderNftSummary(payload) {
  nftSummaryBox.textContent = JSON.stringify(
    {
      concentration: payload?.concentration || {},
      marketShareTop: (payload?.marketShare || []).slice(0, 8),
    },
    null,
    2
  );
}

function renderObjktDaily(payload) {
  const daily = payload?.daily || [];
  const labels = daily.map((r) => r.day);
  const volumes = daily.map((r) => xtz(r.volume_mutez));
  const sales = daily.map((r) => Number(r.sales_count || 0));

  renderChart("objktDailyChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Objkt Volume (ꜩ)",
          data: volumes,
          borderColor: "#00684f",
          backgroundColor: "rgba(0,104,79,0.12)",
          fill: true,
          yAxisID: "y",
        },
        {
          label: "Sales",
          data: sales,
          borderColor: "#044fb0",
          fill: false,
          yAxisID: "y1",
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left" },
        y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });
}

function renderObjktCreators(payload) {
  const top = (payload?.topCreators || []).slice(0, 12);
  const labels = top.map((r) => r.name || `${String(r.address).slice(0, 10)}...`);
  const values = top.map((r) => xtz(r.volume_mutez));

  renderChart("objktCreatorChart", {
    type: "bar",
    data: { labels, datasets: [{ label: "Volume (ꜩ)", data: values, backgroundColor: "rgba(31,122,91,0.78)" }] },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false },
  });
}

function renderObjktCollections(payload) {
  const top = (payload?.topCollections || []).slice(0, 12);
  const labels = top.map((r) => r.token_name || `${String(r.token_contract).slice(0, 8)}...`);
  const values = top.map((r) => xtz(r.volume_mutez));

  renderChart("objktCollectionChart", {
    type: "bar",
    data: { labels, datasets: [{ label: "Volume (ꜩ)", data: values, backgroundColor: "rgba(142,90,214,0.75)" }] },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false },
  });
}

function renderMarketShare(payload) {
  const rows = (payload?.marketShare || []).slice(0, 10);
  const labels = rows.map((r) => normalizeMarketplaceLabel(r.marketplace_group || "unknown"));
  const values = rows.map((r) => xtz(r.volume_mutez));

  renderChart("objktMarketShareChart", {
    type: "doughnut",
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: labels.map((l) => colorForMarketplace(l)) }],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });
}

function renderObjktSummary(payload) {
  const daily = payload?.daily || [];
  const latest = daily[daily.length - 1] || null;
  objktSummaryBox.textContent = JSON.stringify({ latest, topCreators: (payload?.topCreators || []).slice(0, 5) }, null, 2);
}

function renderCreatorFlow(rows) {
  creatorFlowBox.textContent = JSON.stringify(rows.slice(0, 20), null, 2);
}

function renderDataOps(payload) {
  dataOpsBox.textContent = JSON.stringify(payload, null, 2);
}

function renderCompleteness(payload) {
  const rows = payload?.daily || [];
  const labels = rows.map((r) => r.day);
  const localSales = rows.map((r) => Number(r.sales_count || 0));
  const externalSales = rows.map((r) => Number(r.external_sales || 0));
  const score = rows.map((r) => Number(r.completeness_score || 0));
  const gaps = (payload?.recommendedBackfillDays || []).slice(0, 30);

  renderChart("completenessChart", {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          type: "bar",
          label: "Local Sales",
          data: localSales,
          backgroundColor: "rgba(4,79,176,0.45)",
          yAxisID: "y",
        },
        {
          type: "bar",
          label: "External Coverage Sales",
          data: externalSales,
          backgroundColor: "rgba(215,127,31,0.35)",
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Completeness Score",
          data: score,
          borderColor: "#0f766e",
          backgroundColor: "rgba(15,118,110,0.15)",
          yAxisID: "y1",
          tension: 0.22,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left" },
        y1: { beginAtZero: true, min: 0, max: 100, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });

  if (completenessSummaryBox) {
    completenessSummaryBox.textContent = JSON.stringify(
      {
        summary: payload?.summary || {},
        window: payload?.window || {},
        topBackfillDays: gaps,
      },
      null,
      2
    );
  }
}

function renderWalletPerspective(payload) {
  const stats = payload?.stats || {};
  const creator = stats.creator || {};
  const collector = stats.collector || {};
  const seller = stats.seller || {};
  const holder = stats.holder || {};

  const roleLabels = ["Creator", "Collector", "Seller", "Holder"];
  const roleCounts = [
    Number(creator.sales_count || 0),
    Number(collector.buys_count || 0),
    Number(seller.sales_count || 0),
    Number(holder.positions || 0),
  ];
  const roleVolumes = [
    xtz(creator.volume_mutez),
    xtz(collector.buy_volume_mutez),
    xtz(seller.volume_mutez),
    0,
  ];

  renderChart("walletRoleChart", {
    type: "bar",
    data: {
      labels: roleLabels,
      datasets: [
        {
          type: "bar",
          label: "Activity Count",
          data: roleCounts,
          backgroundColor: ["rgba(4,79,176,0.65)", "rgba(31,122,91,0.65)", "rgba(215,127,31,0.65)", "rgba(142,90,214,0.65)"],
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Volume (ꜩ)",
          data: roleVolumes,
          borderColor: "#9b5252",
          backgroundColor: "rgba(155,82,82,0.12)",
          yAxisID: "y1",
          tension: 0.25,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: { beginAtZero: true, position: "left" },
        y1: { beginAtZero: true, position: "right", grid: { drawOnChartArea: false } },
      },
    },
  });

  const daily = payload?.daily || [];
  const labels = daily.map((r) => r.day);
  const creatorSales = daily.map((r) => Number(r.creator_sales || 0));
  const collectorBuys = daily.map((r) => Number(r.collector_buys || 0));
  const collectorSells = daily.map((r) => Number(r.collector_sales || 0));

  renderChart("walletTimelineChart", {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Creator Sales",
          data: creatorSales,
          borderColor: "#044fb0",
          backgroundColor: "rgba(4,79,176,0.10)",
          tension: 0.23,
          fill: true,
        },
        {
          label: "Collector Buys",
          data: collectorBuys,
          borderColor: "#1f7a5b",
          backgroundColor: "rgba(31,122,91,0.10)",
          tension: 0.23,
          fill: true,
        },
        {
          label: "Collector Sells",
          data: collectorSells,
          borderColor: "#d77f1f",
          backgroundColor: "rgba(215,127,31,0.08)",
          tension: 0.23,
          fill: true,
        },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false },
  });

  walletSummaryBox.textContent = JSON.stringify(
    {
      address: payload?.address,
      displayName: payload?.display_name,
      roles: payload?.roles,
      stats: payload?.stats,
      marketplaceRoles: (payload?.marketplaceRoles || []).slice(0, 20),
      topCreatorCollectors: (payload?.creatorCollectors || []).slice(0, 10),
      topCollectedCreators: (payload?.collectorCreators || []).slice(0, 10),
      topHoldings: (payload?.topHoldings || []).slice(0, 10),
    },
    null,
    2
  );
}

async function loadWalletPerspective(addressOverride) {
  if (!walletAddressInput || !walletSummaryBox) return;
  const address = String(addressOverride || walletAddressInput.value || "").trim();
  if (!address) {
    walletSummaryBox.textContent = "Enter a wallet or contract address to load creator/collector/holder context.";
    return;
  }

  const payload = await jget(`/api/analytics/wallet/${encodeURIComponent(address)}?days=120`);
  walletAddressInput.value = payload?.address || address;
  localStorage.setItem("guidanceWalletAddress", walletAddressInput.value);
  renderWalletPerspective(payload);
}

function initTabs() {
  const buttons = Array.from(document.querySelectorAll(".tab-btn"));
  const panels = Array.from(document.querySelectorAll(".tab-panel"));

  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab;
      buttons.forEach((b) => b.classList.toggle("active", b === btn));
      panels.forEach((panel) => {
        panel.classList.toggle("active", panel.id === `tab-${tab}`);
      });
    });
  });
}

async function refreshDashboard() {
  const token = ++refreshToken;
  const windowState = currentWindowState();
  saveWindowState(windowState);
  const windowQuery = buildWindowQuery(windowState);
  const requestedDays = windowToDays(windowState);
  const analyticDays = Math.min(Math.max(requestedDays, 1), 3650);
  const networkDays = Math.min(analyticDays, 365);

  const pick = (result) => (result && result.status === "fulfilled" ? result.value : null);

  setStatus("Loading core analytics...");
  const coreSettled = await Promise.allSettled([
    jget(`/api/analytics/daily?days=${analyticDays}`),
    jget("/api/analytics/contracts"),
    jget("/api/analytics/creators?limit=30"),
    jget(`/api/analytics/resales?days=${analyticDays}`),
    jget(`/api/analytics/fees?days=${analyticDays}`),
    jget("/api/analytics/xtz-price?days=5000"),
  ]);
  if (token !== refreshToken) return;

  const daily = pick(coreSettled[0]);
  const contracts = pick(coreSettled[1]);
  const creators = pick(coreSettled[2]);
  const resale = pick(coreSettled[3]);
  const fees = pick(coreSettled[4]);
  const xtzPrice = pick(coreSettled[5]);

  if (daily) renderDaily(daily);
  if (contracts) renderMarket(contracts);
  if (creators) renderCreators(creators);
  if (resale) renderResale(resale);
  if (fees) renderFees(fees);
  if (xtzPrice) renderXtzPrice(xtzPrice);

  setStatus("Core analytics loaded. Extended analytics updating...");

  void (async () => {
    const extendedSettled = await Promise.allSettled([
      jget("/api/analytics/overview"),
      jget("/api/sync/runs?limit=20"),
      jget("/api/analytics/insights"),
      jget("/api/analytics/buyers/cex?limit=20"),
      jget("/api/admin/scheduler"),
      jget("/api/import/inspect"),
      jget("/api/analytics/score-methodology"),
      jget(`/api/analytics/network-health?days=${networkDays}`),
      jget(`/api/analytics/nft-market?days=${analyticDays}`),
      jget(`/api/analytics/objkt-only?days=${analyticDays}`),
      jget("/api/analytics/data-ops"),
      jget("/api/data/chunks"),
      jget("/api/analytics/creators/fund-flow?limit=30"),
      jget(`/api/analytics/market-angles?${windowQuery}`),
      jget(`/api/analytics/completeness?${windowQuery}`),
    ]);
    if (token !== refreshToken) return;

    const overview = pick(extendedSettled[0]);
    const runs = pick(extendedSettled[1]);
    const insights = pick(extendedSettled[2]);
    const buyersCex = pick(extendedSettled[3]);
    const scheduler = pick(extendedSettled[4]);
    const inspect = pick(extendedSettled[5]);
    const scoreMethod = pick(extendedSettled[6]);
    const networkHealth = pick(extendedSettled[7]);
    const nftMarket = pick(extendedSettled[8]);
    const objktOnly = pick(extendedSettled[9]);
    const dataOps = pick(extendedSettled[10]);
    const chunks = pick(extendedSettled[11]);
    const creatorFlow = pick(extendedSettled[12]);
    const marketAngles = pick(extendedSettled[13]);
    const completeness = pick(extendedSettled[14]);

    const dailyRows = (marketAngles?.series || []).length ? marketAngles.series : daily || [];
    const resaleRows = (marketAngles?.primarySecondarySeries || []).length ? marketAngles.primarySecondarySeries : resale || [];
    const marketRows = (marketAngles?.byMarketplace || []).length ? marketAngles.byMarketplace : contracts || [];

    if (overview) renderOverview(overview);
    if (dailyRows.length) renderDaily(dailyRows);
    if (networkHealth) renderNetworkHealth(networkHealth);
    if (marketRows.length) renderMarket(marketRows);
    if (buyersCex) renderCex(buyersCex);
    if (resaleRows.length) renderResale(resaleRows);
    if (insights) renderInsights(insights);
    if (runs) renderRuns(runs);
    if (scheduler) renderScheduler(scheduler);
    if (inspect) renderImportInspect(inspect);
    if (scoreMethod) renderScoreMethodology(scoreMethod);
    if (nftMarket) {
      renderNftSummary(nftMarket);
      renderMarketShare(nftMarket);
    }
    if (objktOnly) {
      renderObjktDaily(objktOnly);
      renderObjktCreators(objktOnly);
      renderObjktCollections(objktOnly);
      renderObjktSummary(objktOnly);
    }
    if (creatorFlow) renderCreatorFlow(creatorFlow);
    if (completeness) renderCompleteness(completeness);
    if (dataOps) {
      renderDataOps({
        ...dataOps,
        chunkRows: Array.isArray(chunks) ? chunks.slice(0, 20) : [],
        marketWindow: marketAngles?.window || null,
        completenessSummary: completeness?.summary || null,
        recommendedBackfillDays: (completeness?.recommendedBackfillDays || []).slice(0, 30),
      });
    }

    if (walletAddressInput) {
      const savedWallet = localStorage.getItem("guidanceWalletAddress");
      if (!walletAddressInput.value && savedWallet) {
        walletAddressInput.value = savedWallet;
      }
      try {
        await loadWalletPerspective();
      } catch (error) {
        walletSummaryBox.textContent = `Wallet perspective load failed: ${error}`;
      }
    }

    setStatus("Analytics loaded.");
  })();
}

async function runAction(label, endpoint, body = {}) {
  try {
    setStatus(`${label} started...`);
    const result = await jpost(endpoint, body);
    const runId = result?.runId ? ` runId=${result.runId}` : "";
    setStatus(`${label} finished.${runId}`);
    await refreshDashboard();
  } catch (error) {
    setStatus(`${label} failed: ${error}`, true);
  }
}

document.getElementById("syncAllBtn").addEventListener("click", () => runAction("Sync All", "/api/sync/all", { tzktHours: 24, objktHours: 24 }));
document.getElementById("syncTzktBtn").addEventListener("click", () => runAction("Sync TzKT", "/api/sync/tzkt", { hours: 24 }));
document.getElementById("syncObjktBtn").addEventListener("click", () => runAction("Sync Objkt", "/api/sync/objkt/recent", { hours: 24, limit: 1200 }));
document.getElementById("syncCoingeckoBtn").addEventListener("click", () => runAction("Sync XTZ Price History", "/api/sync/xtz/historical"));
document
  .getElementById("importBtn")
  .addEventListener("click", () => runAction("Import Existing DBs", "/api/import/existing", { objktSalesLimit: 250000, web3TxLimit: 200000 }));
document.getElementById("rebuildCreatorsBtn").addEventListener("click", () => runAction("Rebuild Creators", "/api/admin/rebuild-creators"));
document.getElementById("refreshLabelsBtn").addEventListener("click", () => runAction("Refresh Labels", "/api/admin/labels/refresh", { tzktLimit: 150 }));
document.getElementById("rebuildChunksBtn").addEventListener("click", () => runAction("Rebuild Chunks", "/api/admin/chunks/rebuild"));
document.getElementById("retentionBtn").addEventListener("click", () => runAction("Retention", "/api/admin/retention/run", { keepDays: 180 }));
document.getElementById("schedulerSyncBtn").addEventListener("click", () => runAction("Scheduler Sync", "/api/admin/scheduler/run-sync"));
if (walletAddressInput) {
  document.getElementById("loadWalletBtn").addEventListener("click", async () => {
    try {
      setStatus("Loading wallet perspective...");
      await loadWalletPerspective();
      setStatus("Wallet perspective loaded.");
    } catch (error) {
      setStatus(`Load wallet failed: ${error}`, true);
    }
  });
  walletAddressInput.addEventListener("keydown", async (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    try {
      setStatus("Loading wallet perspective...");
      await loadWalletPerspective();
      setStatus("Wallet perspective loaded.");
    } catch (error) {
      setStatus(`Load wallet failed: ${error}`, true);
    }
  });
}

initTabs();
loadWindowState();

if (applyWindowBtn) {
  applyWindowBtn.addEventListener("click", async () => {
    try {
      setStatus("Applying analytics window...");
      await refreshDashboard();
      setStatus("Analytics window applied.");
    } catch (error) {
      setStatus(`Window apply failed: ${error}`, true);
    }
  });
}

refreshDashboard().catch((error) => setStatus(`Dashboard init failed: ${error}`, true));
