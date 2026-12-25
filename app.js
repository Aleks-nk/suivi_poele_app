/* ==========================================================================
   Foyer — Application principale (Tableau de bord, Journal, Stock, Réglages)
   Les données vivent dans Supabase (voir supabase-config.js).
   Graphiques SVG interactifs sans dépendance externe + export Excel.
   ========================================================================== */

const SETTINGS_KEY = "poele_settings_v1";

let DATA = { sessions: [], achats: [], stock: [] };
let SETTINGS = null;

/* ---------------- Settings locaux ---------------- */

function loadSettings() {
  const raw = localStorage.getItem(SETTINGS_KEY);
  if (raw) { try { return JSON.parse(raw); } catch (e) {} }
  return { capacite: 20, seuilNettoyage: 20, periodeTemp: "30", saison: "all" };
}
function saveSettings(s) { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }

/* ---------------- Helpers ---------------- */

const MONTHS_FR = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const MONTHS_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const DAYS_SHORT = ["Dim.", "Lun.", "Mar.", "Mer.", "Jeu.", "Ven.", "Sam."];

function fmtDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function fmtDateEditorial(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime())) return fmtDate(iso);
  return `${DAYS_SHORT[dt.getDay()]} ${d} ${MONTHS_SHORT[m - 1]} ${y}`;
}

function fmtMonthLabel(ym) {
  if (!ym || ym.length < 7) return ym || "";
  const y = ym.slice(0, 4), m = Number(ym.slice(5, 7));
  return m >= 1 && m <= 12 ? `${MONTHS_FR[m - 1]} ${y}` : ym;
}

function fmtMonthShort(ym) {
  if (!ym || ym.length < 7) return ym || "";
  const m = Number(ym.slice(5, 7));
  const y = ym.slice(2, 4);
  return m >= 1 && m <= 12 ? `${MONTHS_SHORT[m - 1]} ${y}` : ym;
}

function todayISO() {
  return localTodayISO();
}

function isoDaysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function addDaysLabel(days) {
  const d = new Date();
  d.setDate(d.getDate() + Math.round(days));
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

function num(v, digits = 1) {
  if (v === null || v === undefined || v === "" || isNaN(v)) return null;
  return Number(Number(v).toFixed(digits));
}

function tempVal(v) {
  return (v === null || v === undefined || v === "" || isNaN(v)) ? null : Number(v);
}

function avgOf(arr) {
  return arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null;
}

function sortByDateDesc(arr) {
  return [...arr].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}

function sortChrono(arr) {
  return [...arr].sort((a, b) => {
    const d = (a.date || "").localeCompare(b.date || "");
    if (d !== 0) return d;
    return (a.seq || 0) - (b.seq || 0);
  });
}

function sortSessionsDesc(arr) {
  return [...arr].sort((a, b) => {
    const d = (b.date || "").localeCompare(a.date || "");
    if (d !== 0) return d;
    const t = (b.allumage || "").localeCompare(a.allumage || "");
    if (t !== 0) return t;
    return (b.seq || 0) - (a.seq || 0);
  });
}

function monthKey(iso) { return iso ? iso.slice(0, 7) : null; }

function computeDuration(allumage, arret) {
  if (!allumage || !arret) return { h: null, label: null };
  const [ah, am] = allumage.split(":").map(Number);
  const [rh, rm] = arret.split(":").map(Number);
  if ([ah, am, rh, rm].some((n) => isNaN(n))) return { h: null, label: null };
  let diff = (rh * 60 + rm) - (ah * 60 + am);
  if (diff < 0) diff += 24 * 60;
  const hh = Math.floor(diff / 60), mm = diff % 60;
  return { h: num(diff / 60, 2), label: `${hh}h${mm.toString().padStart(2, "0")}` };
}

let toastTimer = null;
function showToast(msg, isError = false) {
  const t = document.getElementById("toast");
  if (!t) return;
  t.textContent = msg;
  t.className = "toast show" + (isError ? " error" : "");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = "toast"; }, 3000);
}

function showSyncStatus(msg, isError = false, isBusy = false) {
  const el = document.getElementById("syncStatus");
  const dot = document.getElementById("syncDot");
  if (el) {
    el.textContent = msg;
    el.style.color = isError ? "var(--bad)" : "var(--text-muted)";
  }
  if (dot) {
    dot.className = "sync-dot" + (isError ? " error" : isBusy ? " busy" : "");
  }
  if (isError || (!isBusy && msg && msg !== "À jour" && msg !== "Synchronisé")) {
    showToast(msg, isError);
  }
}

/* ---------------- Supabase : chargement ---------------- */

function mapRow(row) {
  return Object.assign({}, row, { _id: row.id, seq: new Date(row.created_at || 0).getTime() });
}

async function fetchAllRows(table) {
  const pageSize = 1000;
  const all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await db
      .from(table)
      .select("*")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}

async function reloadAll(isRetry = false) {
  showSyncStatus("Synchronisation…", false, true);
  try {
    const [sessions, achats, stock] = await Promise.all([
      fetchAllRows("sessions"),
      fetchAllRows("achats"),
      fetchAllRows("stock"),
    ]);
    DATA = {
      sessions: sessions.map(mapRow),
      achats: achats.map(mapRow),
      stock: stock.map(mapRow),
    };
    showSyncStatus("À jour", false, false);
    renderAll();
  } catch (err) {
    console.error(err);
    const isAuthError = err && (err.status === 401 || err.code === "PGRST301" || /jwt|token/i.test(err.message || ""));
    if (isAuthError) {
      showSyncStatus("Session expirée — reconnexion nécessaire.", true);
      await db.auth.signOut();
      if (typeof requireAuth === "function") await requireAuth();
      else if (typeof initAuthGate === "function") initAuthGate(startApp);
      return;
    }
    if (!isRetry) {
      showSyncStatus("Nouvelle tentative…", false, true);
      setTimeout(() => reloadAll(true), 1500);
      return;
    }
    showSyncStatus("Erreur Supabase — vérifie supabase-config.js", true);
  }
}

/* ---------------- Navigation (Desktop + Mobile) ---------------- */

function activateTab(targetId) {
  document.querySelectorAll("button[data-target]").forEach((b) => {
    b.classList.toggle("active", b.dataset.target === targetId);
  });
  document.querySelectorAll("section.panel").forEach((p) => {
    p.classList.toggle("active", p.id === targetId);
  });
  if (targetId === "panel-dashboard") renderCharts();
  if (targetId === "panel-sondes") {
    renderSondesPanel();
    if (!SONDES_STATE.lastFetchTs || Date.now() - SONDES_STATE.lastFetchTs > 120000) {
      refreshSondes(false);
    }
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

function initTabs() {
  document.querySelectorAll("button[data-target]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if ((editingAchatId || editingStockId) && btn.dataset.target !== "panel-achats") {
        cancelEditAchat();
        cancelEditStock();
      }
      activateTab(btn.dataset.target);
    });
  });
}

/* ---------------- Tiroir Session (Ajout / Édition) ---------------- */

let editingId = null;
let chargeDeductCtrl = null;
let drawerPowerCtrl = null;
let drawerTempCtrl = null;

function setToggle(id, on) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle("active", !!on);
}

function openSessionDrawer(sessionToEdit = null) {
  const drawer = document.getElementById("sessionDrawer");
  const backdrop = document.getElementById("drawerBackdrop");
  const f = document.getElementById("formSession");
  if (!drawer || !backdrop || !f) return;

  f.reset();
  f.querySelectorAll(".temps-status").forEach((s) => { s.textContent = ""; s.className = s.className.replace(" error", ""); });

  const stopDetails = document.getElementById("drawerStopTempsDetails");
  if (sessionToEdit) {
    editingId = sessionToEdit._id;
    const ext = parseSessionOutdoorTemps(sessionToEdit);
    f.date.value = sessionToEdit.date || todayISO();
    f.allumage.value = fmtHHMM(sessionToEdit.allumage);
    f.arret.value = fmtHHMM(sessionToEdit.arret);
    f.puissance.value = sessionToEdit.puissance ?? "";
    f.temp_demandee.value = sessionToEdit.temp_demandee ?? "";
    ["bas", "o", "z", "n"].forEach((k) => {
      f["temp_ambiante_" + k].value = sessionToEdit["temp_ambiante_" + k] ?? "";
      f["temp_arret_" + k].value = sessionToEdit["temp_arret_" + k] ?? "";
    });
    if (f.temp_ext_sud_debut) f.temp_ext_sud_debut.value = ext.sudDebut ?? (ext.legacyDebut ?? "");
    if (f.temp_ext_sud_arret) f.temp_ext_sud_arret.value = ext.sudArret ?? (ext.legacyArret ?? "");
    if (f.temp_ext_nord_debut) f.temp_ext_nord_debut.value = ext.nordDebut ?? "";
    if (f.temp_ext_nord_arret) f.temp_ext_nord_arret.value = ext.nordArret ?? "";
    f.commentaires.value = ext.cleanComment || "";
    setToggle("btnNettoyage", sessionToEdit.nettoyage);
    setToggle("btnCharge", sessionToEdit.charge);

    const hasStopData = !!(
      sessionToEdit.arret
      || sessionToEdit.temp_arret_bas != null
      || sessionToEdit.temp_arret_o != null
      || sessionToEdit.temp_arret_n != null
      || sessionToEdit.temp_arret_z != null
      || ext.sudArret !== null
      || ext.nordArret !== null
      || ext.legacyArret !== null
    );
    if (stopDetails) stopDetails.open = hasStopData;

    document.getElementById("formSessionTitle").textContent = "Modifier la session";
    const banner = document.getElementById("editBanner");
    banner.style.display = "block";
    banner.textContent = `Session du ${fmtDate(sessionToEdit.date)}${sessionToEdit.allumage ? " (" + fmtHHMM(sessionToEdit.allumage) + ")" : ""}.`;
    document.getElementById("btnSubmitSession").textContent = "Enregistrer les modifications";
  } else {
    editingId = null;
    f.date.value = todayISO();
    setToggle("btnNettoyage", false);
    setToggle("btnCharge", false);
    const last = getLastSessionSettingsLocal();
    if (last.puissance !== null) f.puissance.value = last.puissance;
    if (last.temp_demandee !== null) f.temp_demandee.value = last.temp_demandee;
    if (stopDetails) stopDetails.open = false;

    document.getElementById("formSessionTitle").textContent = "Nouvelle session";
    document.getElementById("editBanner").style.display = "none";
    document.getElementById("btnSubmitSession").textContent = "▶ Démarrer la session";
  }

  if (chargeDeductCtrl) chargeDeductCtrl.sync(false);
  if (drawerPowerCtrl) drawerPowerCtrl.sync();
  if (drawerTempCtrl) drawerTempCtrl.sync();
  f.allumage.dispatchEvent(new Event("input"));

  const bodyEl = drawer.querySelector(".drawer-body");
  if (bodyEl) bodyEl.scrollTop = 0;

  backdrop.classList.add("open");
  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeSessionDrawer() {
  editingId = null;
  const drawer = document.getElementById("sessionDrawer");
  const backdrop = document.getElementById("drawerBackdrop");
  if (drawer) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }
  if (backdrop) backdrop.classList.remove("open");
  document.body.style.overflow = "";
}

function startEditSession(id) {
  const s = DATA.sessions.find((x) => x._id === id);
  if (s) openSessionDrawer(s);
}

function getLastSessionSettingsLocal() {
  const rows = sortSessionsDesc(DATA.sessions);
  const lastP = rows.find((s) => tempVal(s.puissance) !== null);
  const lastT = rows.find((s) => tempVal(s.temp_demandee) !== null);
  const lastClosed = rows.find((s) => s.allumage && s.arret);
  return {
    puissance: lastP ? Number(lastP.puissance) : null,
    temp_demandee: lastT ? Number(lastT.temp_demandee) : null,
    lastClosed: lastClosed || null,
  };
}

/* ---------------- Modification des achats & stock ---------------- */

let editingAchatId = null;
let editingStockId = null;

function updateAchatPreview() {
  const f = document.getElementById("formAchat");
  const el = document.getElementById("achatTotalPreview");
  if (!f || !el) return;
  const nb = Number(f.nb_sacs.value);
  const p = Number(f.prix_sac.value);
  if (nb > 0 && p > 0) el.textContent = `Total : ${fmtFrNum(nb * p, 2)} €`;
  else el.textContent = "";
}

function startEditAchat(id) {
  const a = DATA.achats.find((x) => x._id === id);
  if (!a) return;
  editingAchatId = id;
  const f = document.getElementById("formAchat");
  f.date.value = a.date || todayISO();
  f.magasin.value = a.magasin || "";
  f.marque.value = a.marque || "";
  f.nb_sacs.value = a.nb_sacs ?? "";
  f.prix_sac.value = a.prix_sac ?? "";
  f.note.value = a.note || "";
  updateAchatPreview();
  document.getElementById("formAchatTitle").textContent = "Modifier l'achat";
  const b = document.getElementById("editBannerAchat");
  b.style.display = "block";
  b.textContent = `Modification de l'achat du ${fmtDate(a.date)}. Le stock n'est pas recalculé automatiquement.`;
  document.getElementById("btnSubmitAchat").textContent = "Enregistrer";
  document.getElementById("btnCancelAchat").style.display = "";
  f.scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelEditAchat() {
  editingAchatId = null;
  const f = document.getElementById("formAchat");
  if (!f) return;
  f.reset();
  setDefaultDate(f);
  updateAchatPreview();
  document.getElementById("formAchatTitle").textContent = "Ajouter un achat";
  document.getElementById("editBannerAchat").style.display = "none";
  document.getElementById("btnSubmitAchat").textContent = "+ Ajouter l'achat";
  document.getElementById("btnCancelAchat").style.display = "none";
}

function startEditStock(id) {
  const st = DATA.stock.find((x) => x._id === id);
  if (!st) return;
  editingStockId = id;
  const f = document.getElementById("formStock");
  f.date.value = st.date || todayISO();
  f.stock_sacs.value = st.stock_sacs ?? "";
  document.getElementById("formStockTitle").textContent = "Modifier le relevé";
  const b = document.getElementById("editBannerStock");
  b.style.display = "block";
  b.textContent = `Modification du relevé du ${fmtDate(st.date)}.`;
  document.getElementById("btnSubmitStock").textContent = "Enregistrer";
  document.getElementById("btnCancelStock").style.display = "";
  f.scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelEditStock() {
  editingStockId = null;
  const f = document.getElementById("formStock");
  if (!f) return;
  f.reset();
  setDefaultDate(f);
  document.getElementById("formStockTitle").textContent = "Corriger le stock (inventaire)";
  document.getElementById("editBannerStock").style.display = "none";
  document.getElementById("btnSubmitStock").textContent = "Enregistrer le relevé";
  document.getElementById("btnCancelStock").style.display = "none";
}

/* ---------------- Stock & Autonomie ---------------- */

function currentStock() {
  const s = sortChrono(DATA.stock);
  return s.length ? Number(s[s.length - 1].stock_sacs) : 0;
}

async function pushStockEntry(date, value) {
  const { error } = await db.from("stock").insert({ date, stock_sacs: num(value, 2) });
  if (error) { console.error(error); showSyncStatus("Erreur d'écriture stock", true); return false; }
  return true;
}

function estimateAutonomy() {
  const s = sortChrono(DATA.stock);
  if (s.length < 2) return null;
  let totalConso = 0, totalJours = 0;
  for (let i = 1; i < s.length; i++) {
    const prev = s[i - 1], cur = s[i];
    const delta = Number(cur.stock_sacs) - Number(prev.stock_sacs);
    if (delta < 0) {
      totalConso += -delta;
      const days = (new Date(cur.date) - new Date(prev.date)) / 86400000;
      if (days > 0) totalJours += days;
    }
  }
  if (totalJours <= 0 || totalConso <= 0) return null;
  const rate = totalConso / totalJours;
  const stock = currentStock();
  return { rate, joursRestants: rate > 0 ? Math.round(stock / rate) : null };
}

function renderGauge() {
  const stock = currentStock();
  const capacite = SETTINGS.capacite || 20;
  const pct = Math.max(0, Math.min(1, stock / capacite));
  const r = 40, c = 2 * Math.PI * r;
  const fill = document.getElementById("gaugeFill");
  if (fill) {
    fill.setAttribute("stroke-dasharray", `${c}`);
    fill.setAttribute("stroke-dashoffset", `${c * (1 - pct)}`);
    fill.style.stroke = pct > 0.35 ? "var(--ember)" : pct > 0.15 ? "var(--warn)" : "var(--bad)";
  }
  const numEl = document.getElementById("gaugeNum");
  if (numEl) numEl.textContent = fmtFrNum(stock, stock % 1 === 0 ? 0 : 1);

  const auto = estimateAutonomy();
  const el = document.getElementById("autonomyValue");
  const dateEl = document.getElementById("autonomyDate");
  if (el) {
    if (!auto || auto.joursRestants === null) {
      el.textContent = "Autonomie à calculer";
      el.className = "silo-autonomy";
      if (dateEl) dateEl.textContent = "Ajoute au moins 2 relevés de stock";
    } else {
      el.textContent = `≈ ${auto.joursRestants} jours`;
      el.className = "silo-autonomy " + (auto.joursRestants > 30 ? "autonomy-ok" : auto.joursRestants > 10 ? "autonomy-warn" : "autonomy-bad");
      if (dateEl) dateEl.textContent = `${fmtFrNum(auto.rate, 2)} sac/j · jusqu'au ${addDaysLabel(auto.joursRestants)}`;
    }
  }

  const chrono = sortChrono(DATA.stock);
  const lastStockEntry = chrono.length ? chrono[chrono.length - 1] : null;
  const stDate = document.getElementById("stockDate");
  if (stDate) stDate.textContent = lastStockEntry ? fmtDate(lastStockEntry.date) : "—";

  const bigStock = document.getElementById("stockCurrentBig");
  if (bigStock) {
    const val = num(stock, 1);
    const unit = val > 1 ? "sacs" : "sac";
    bigStock.innerHTML = `${escapeHtml(fmtFrNum(val, val % 1 === 0 ? 0 : 1))}<span class="u">${unit}</span>`;
  }
  const capBar = document.getElementById("stockCapacityBar");
  const capLbl = document.getElementById("stockCapacityLabel");
  if (capBar) capBar.style.width = `${Math.round(pct * 100)}%`;
  if (capLbl) capLbl.textContent = `${Math.round(pct * 100)} % de la capacité de référence (${capacite} sacs)`;
}

/* ---------------- Saisons & Météo live ---------------- */

function seasonOf(iso) {
  if (!iso || iso.length < 7) return null;
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  if (isNaN(y) || isNaN(m)) return null;
  return m >= 9 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}

function seasonLabel(key) {
  if (!key || key === "all") return "Toutes les saisons";
  return "Hiver " + key.replace("-", "–");
}

function currentSeason() {
  return SETTINGS && SETTINGS.saison ? SETTINGS.saison : "all";
}

function availableSeasons() {
  const set = new Set();
  [...DATA.sessions, ...DATA.achats, ...DATA.stock].forEach((r) => {
    const k = seasonOf(r.date);
    if (k) set.add(k);
  });
  return [...set].sort().reverse();
}

function inSelectedSeason(iso) {
  const sel = currentSeason();
  return sel === "all" || seasonOf(iso) === sel;
}

function renderSeasonSelect() {
  const selEl = document.getElementById("seasonFilter");
  if (!selEl) return;
  const seasons = availableSeasons();
  let cur = currentSeason();
  if (cur !== "all" && !seasons.includes(cur)) {
    cur = "all";
    if (SETTINGS) { SETTINGS.saison = "all"; saveSettings(SETTINGS); }
  }
  selEl.innerHTML = `<option value="all">Toutes les saisons</option>` +
    seasons.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(seasonLabel(k))}</option>`).join("");
  selEl.value = cur;
}

function initSeasonFilter() {
  const selEl = document.getElementById("seasonFilter");
  if (!selEl) return;
  selEl.addEventListener("change", () => {
    SETTINGS.saison = selEl.value || "all";
    saveSettings(SETTINGS);
    renderPillars();
    renderCharts();
  });
}

let meteoCache = { ts: 0, key: "", data: null };

async function renderMeteoWidget(force = false) {
  const el = document.getElementById("meteoWidget");
  if (!el) return;
  const cfg = loadMeteoConfig();
  if (!cfg) {
    el.innerHTML = `<button type="button" class="meteo-link" id="btnGotoMeteo">🌤️ Configurer la météo extérieure</button>`;
    const btn = document.getElementById("btnGotoMeteo");
    if (btn) btn.addEventListener("click", () => {
      activateTab("panel-settings");
      const inp = document.getElementById("meteoCityInput");
      if (inp) inp.focus();
    });
    return;
  }
  const cacheKey = `${cfg.lat},${cfg.lon}`;
  if (!force && meteoCache.data && meteoCache.key === cacheKey && Date.now() - meteoCache.ts < 600000) {
    paintMeteoWidget(el, meteoCache.data);
    return;
  }
  el.innerHTML = `<span class="meteo-loading">🌤️ Météo ${escapeHtml(cfg.name || "")}…</span>`;
  try {
    const w = await fetchOutdoorWeather(cfg);
    meteoCache = { ts: Date.now(), key: cacheKey, data: w };
    paintMeteoWidget(el, w);
  } catch (e) {
    el.innerHTML = `<span class="meteo-err">Météo indisponible</span> <button type="button" class="meteo-refresh" title="Réessayer">↻</button>`;
    const r = el.querySelector(".meteo-refresh");
    if (r) r.addEventListener("click", () => renderMeteoWidget(true));
  }
}

function paintMeteoWidget(el, w) {
  el.innerHTML = `
    <span class="meteo-main">${escapeHtml(w.icon)} <b>${escapeHtml(fmtFrNum(w.temp, 1))} °C</b></span>
    <span class="meteo-meta">${escapeHtml(w.label)}${w.name ? " · " + escapeHtml(w.name) : ""}</span>
    <button type="button" class="meteo-refresh" title="Actualiser la météo">↻</button>
  `;
  el.querySelector(".meteo-refresh").addEventListener("click", () => renderMeteoWidget(true));
}

/* ---------------- Piliers : Cycles, Entretien & Bilan ---------------- */

function nettoyageInfo() {
  const chrono = [...DATA.sessions].sort((x, y) =>
    (x.date || "").localeCompare(y.date || "") || (x.allumage || "").localeCompare(y.allumage || "") || (x.seq || 0) - (y.seq || 0));
  let idx = -1;
  chrono.forEach((s, i) => { if (s.nettoyage) idx = i; });
  const heures = chrono.slice(idx + 1).reduce((acc, s) => acc + (Number(s.duree_h) || 0), 0);
  if (idx === -1) return { none: true, heures };
  const last = chrono[idx];
  const days = Math.round((new Date(isoDaysAgo(0)) - new Date(last.date)) / 86400000);
  return { none: false, last, days, heures };
}

function coutParHeure(prixSac, sessionsList = DATA.sessions) {
  const withDur = sessionsList.filter((s) => s.date && Number(s.duree_h) > 0);
  if (!withDur.length) return { cout: null, heures: 0, sacs: 0 };
  const first = withDur.map((s) => s.date).sort()[0];
  const heures = withDur.reduce((acc, s) => acc + Number(s.duree_h), 0);
  const chrono = sortChrono(DATA.stock);
  let sacs = 0;
  for (let i = 1; i < chrono.length; i++) {
    const delta = Number(chrono[i].stock_sacs) - Number(chrono[i - 1].stock_sacs);
    if (delta < 0 && chrono[i].date >= first && inSelectedSeason(chrono[i].date)) sacs += -delta;
  }
  if (!prixSac || sacs <= 0 || heures <= 0) return { cout: null, heures, sacs };
  return { cout: (sacs * prixSac) / heures, heures, sacs };
}

function chargeCycles(sessionsList = DATA.sessions) {
  const chrono = [...sessionsList].sort((x, y) =>
    (x.date || "").localeCompare(y.date || "") || (x.allumage || "").localeCompare(y.allumage || "") || (x.seq || 0) - (y.seq || 0));
  const idxs = [];
  chrono.forEach((s, i) => { if (s.charge) idxs.push(i); });
  const sumH = (arr) => arr.reduce((acc, s) => acc + (Number(s.duree_h) || 0), 0);
  const cycles = [];
  for (let k = 1; k < idxs.length; k++) cycles.push(sumH(chrono.slice(idxs[k - 1] + 1, idxs[k] + 1)));
  const current = idxs.length ? sumH(chrono.slice(idxs[idxs.length - 1] + 1)) : 0;
  return { nbCharges: idxs.length, cycles, current };
}

function renderPillars() {
  const sel = currentSeason();
  const sessions = DATA.sessions.filter((s) => inSelectedSeason(s.date));
  const achats = DATA.achats.filter((a) => inSelectedSeason(a.date));

  // 1. Cycle trémie granulés
  const cc = chargeCycles(sessions);
  const chargeVal = document.getElementById("chargeVal");
  const chargeBar = document.getElementById("chargeBar");
  const chargeSub = document.getElementById("chargeSub");
  if (cc.cycles.length) {
    const moy = avgOf(cc.cycles);
    const pct = moy > 0 ? Math.min(100, Math.round((cc.current / moy) * 100)) : 0;
    chargeVal.textContent = `${fmtFrNum(cc.current, 1)} / ${fmtFrNum(moy, 1)} h`;
    chargeBar.style.width = `${pct}%`;
    chargeBar.className = "progress-fill" + (pct >= 90 ? " warn" : "");
    chargeSub.textContent = `Moy. sur ${cc.cycles.length} cycle${cc.cycles.length > 1 ? "s" : ""} · dernier ${fmtFrNum(cc.cycles[cc.cycles.length - 1], 1)} h`;
  } else {
    chargeVal.textContent = cc.nbCharges === 1 ? `${fmtFrNum(cc.current, 1)} h en cours` : "—";
    chargeBar.style.width = "0%";
    chargeSub.textContent = cc.nbCharges === 1 ? "1 charge enregistrée — une 2e calculera la moyenne" : "Active « Charge granulés » pour mesurer tes cycles";
  }

  // 2. Nettoyage (état réel global)
  const net = nettoyageInfo();
  const seuil = Number(SETTINGS && SETTINGS.seuilNettoyage) || 0;
  const alerte = seuil > 0 && net.heures >= seuil;
  const netVal = document.getElementById("nettoyageVal");
  const netBar = document.getElementById("nettoyageBar");
  const netSub = document.getElementById("nettoyageSub");

  if (seuil > 0) {
    const pct = Math.min(100, Math.round((net.heures / seuil) * 100));
    netVal.textContent = `${fmtFrNum(net.heures, 1)} / ${seuil} h`;
    netVal.className = "cycle-val" + (alerte ? " is-alert" : "");
    netBar.style.width = `${pct}%`;
    netBar.className = "progress-fill " + (alerte ? "bad" : pct >= 75 ? "warn" : "sage");
  } else {
    netVal.textContent = `${fmtFrNum(net.heures, 1)} h`;
    netVal.className = "cycle-val";
    netBar.style.width = "0%";
    netBar.className = "progress-fill sage";
  }

  if (net.none) {
    netSub.textContent = "Aucun nettoyage enregistré" + (alerte ? " · nettoyage conseillé" : "");
  } else {
    const quand = net.days <= 0 ? "aujourd'hui" : net.days === 1 ? "hier" : `il y a ${net.days} j`;
    netSub.textContent = `Dernier : ${quand} (${fmtDate(net.last.date)})${alerte ? " · nettoyage conseillé !" : ""}`;
  }
  netSub.className = "cycle-sub" + (alerte ? " is-alert" : "");

  // 3. Bilan & Rendement
  const nbSessions = sessions.length;
  const totalHeures = sessions.reduce((sum, s) => sum + (Number(s.duree_h) || 0), 0);
  const totalAchats = achats.reduce((sum, a) => sum + (Number(a.prix_total) || 0), 0);
  const totalSacsAchetes = achats.reduce((sum, a) => sum + (Number(a.nb_sacs) || 0), 0);
  const prixMoyenSac = totalSacsAchetes ? totalAchats / totalSacsAchetes : null;

  const allAchatsTotal = DATA.achats.reduce((sum, a) => sum + (Number(a.prix_total) || 0), 0);
  const allSacsTotal = DATA.achats.reduce((sum, a) => sum + (Number(a.nb_sacs) || 0), 0);
  const prixRef = prixMoyenSac !== null ? prixMoyenSac : (allSacsTotal ? allAchatsTotal / allSacsTotal : null);

  const cph = coutParHeure(prixRef, sessions);
  const temps = sessions.map((s) => tempVal(s.temp_ambiante_bas)).filter((t) => t !== null);
  const tempMoy = avgOf(temps);
  const extParsed = sessions.map((s) => parseSessionOutdoorTemps(s));
  const sudTemps = extParsed.map((e) => e.sudDebut).filter((t) => t !== null);
  const nordTemps = extParsed.map((e) => e.nordDebut).filter((t) => t !== null);
  const legTemps = extParsed.map((e) => e.legacyDebut).filter((t) => t !== null);
  const sudMoy = avgOf(sudTemps);
  const nordMoy = avgOf(nordTemps);
  const legMoy = avgOf(legTemps);
  const snDiffs = extParsed.filter((e) => e.sudDebut !== null && e.nordDebut !== null).map((e) => e.sudDebut - e.nordDebut);
  const snDiffMoy = avgOf(snDiffs);

  let extMetricVal = "—";
  let extMetricSub = "non renseigné";
  if (sudMoy !== null || nordMoy !== null) {
    extMetricVal = `${sudMoy !== null ? fmtFrNum(sudMoy, 1) + "°" : "—"} / ${nordMoy !== null ? fmtFrNum(nordMoy, 1) + "°" : "—"}`;
    extMetricSub = snDiffMoy !== null
      ? `Sud ${snDiffMoy >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(snDiffMoy), 1)}° vs Nord`
      : `Sud (${sudTemps.length}) · Nord (${nordTemps.length})`;
  } else if (legMoy !== null) {
    extMetricVal = `${fmtFrNum(legMoy, 1)} °C`;
    extMetricSub = `sur ${legTemps.length} relevé${legTemps.length > 1 ? "s" : ""}`;
  }

  const metaEl = document.getElementById("seasonSummaryMeta");
  if (metaEl) metaEl.textContent = `${nbSessions} session${nbSessions > 1 ? "s" : ""}`;

  const metrics = [
    {
      label: "Coût par heure",
      val: cph.cout !== null ? `${fmtFrNum(cph.cout, 2)} €/h` : "—",
      sub: cph.sacs > 0 ? `${fmtFrNum(cph.sacs, 1)} sac${cph.sacs > 1 ? "s" : ""}${cph.heures < 20 ? " · peu fiable" : ""}` : "pas assez de données",
      accent: true,
    },
    {
      label: "Heures de chauffe",
      val: `${fmtFrNum(totalHeures, 1)} h`,
      sub: sel === "all" ? "cumul total" : seasonLabel(sel),
    },
    {
      label: "Dépensé",
      val: `${fmtFrNum(totalAchats, 0)} €`,
      sub: `${num(totalSacsAchetes, 0)} sacs achetés`,
    },
    {
      label: "Prix moy. / sac",
      val: prixMoyenSac !== null ? `${fmtFrNum(prixMoyenSac, 2)} €` : "—",
      sub: "toutes enseignes",
    },
    {
      label: "Intérieur moy.",
      val: tempMoy !== null ? `${fmtFrNum(tempMoy, 1)} °C` : "—",
      sub: "salon au démarrage",
    },
    {
      label: "Ext. Sud / Nord",
      val: extMetricVal,
      sub: extMetricSub,
    },
  ];

  const matrix = document.getElementById("metricsMatrix");
  if (matrix) {
    matrix.innerHTML = metrics.map((m) => `
      <div class="metric-cell">
        <div class="metric-label">${escapeHtml(m.label)}</div>
        <div class="metric-val${m.accent ? " accent" : ""}">${escapeHtml(m.val)}</div>
        <div class="metric-sub">${escapeHtml(m.sub)}</div>
      </div>
    `).join("");
  }
}

/* ==========================================================================
   Moteur de graphiques SVG interactifs (zéro dépendance externe)
   ========================================================================== */

function createTooltip(container) {
  let tt = container.querySelector(".chart-tooltip");
  if (!tt) {
    tt = document.createElement("div");
    tt.className = "chart-tooltip";
    container.appendChild(tt);
  }
  return tt;
}

function renderEmptyChart(container, text) {
  container.innerHTML = `<p class="chart-empty">${escapeHtml(text)}</p>`;
}

function renderDualLineChart(container, {
  labels, start, stop, color, color2 = null, yMin, yMax,
  label1 = "Début", label2 = "Arrêt", invertDiff = false,
  emptyText = "Pas de relevés pour cette pièce sur cette période.",
}) {
  const c1 = color;
  const c2 = color2 || color;
  const hasData = start.some((v) => v !== null) || stop.some((v) => v !== null);
  if (!hasData || !labels.length) {
    renderEmptyChart(container, emptyText);
    return;
  }

  const W = 520, H = 205;
  const pad = { t: 14, r: 16, b: 28, l: 38 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const n = labels.length;

  const xOf = (i) => pad.l + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yOf = (v) => pad.t + plotH - ((v - yMin) / Math.max(0.1, yMax - yMin)) * plotH;

  // Grille Y (4 paliers)
  const ySteps = 4;
  let gridHtml = "";
  for (let s = 0; s <= ySteps; s++) {
    const val = yMin + ((yMax - yMin) * s) / ySteps;
    const y = yOf(val);
    gridHtml += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    gridHtml += `<text x="${pad.l - 7}" y="${y + 4}" text-anchor="end" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${Math.round(val)}°</text>`;
  }

  // Labels X (max 6)
  const xStep = Math.max(1, Math.ceil(n / 6));
  let xAxisHtml = "";
  for (let i = 0; i < n; i += xStep) {
    xAxisHtml += `<text x="${xOf(i)}" y="${H - 6}" text-anchor="middle" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${escapeHtml(labels[i])}</text>`;
  }
  if (n > 1 && (n - 1) % xStep !== 0 && (xOf(n - 1) - xOf(Math.floor((n - 1) / xStep) * xStep)) > 48) {
    xAxisHtml += `<text x="${xOf(n - 1)}" y="${H - 6}" text-anchor="middle" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${escapeHtml(labels[n - 1])}</text>`;
  }

  const buildPath = (arr) => {
    const pts = [];
    arr.forEach((v, i) => { if (v !== null) pts.push([xOf(i), yOf(v)]); });
    if (!pts.length) return "";
    return pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  };

  let bandHtml = "";
  for (let i = 0; i < n; i++) {
    if (start[i] !== null && stop[i] !== null) {
      bandHtml += `<line x1="${xOf(i).toFixed(1)}" y1="${yOf(start[i]).toFixed(1)}" x2="${xOf(i).toFixed(1)}" y2="${yOf(stop[i]).toFixed(1)}" stroke="${c1}" stroke-opacity="0.24" stroke-width="2"/>`;
    }
  }

  const pStart = buildPath(start);
  const pStop = buildPath(stop);

  let dotsHtml = "";
  for (let i = 0; i < n; i++) {
    const x = xOf(i).toFixed(1);
    if (start[i] !== null) {
      dotsHtml += `<circle cx="${x}" cy="${yOf(start[i]).toFixed(1)}" r="3.2" fill="${c1}" stroke="var(--surface)" stroke-width="1.3"/>`;
    }
    if (stop[i] !== null) {
      const y = yOf(stop[i]);
      dotsHtml += `<polygon points="${x},${(y - 4.4).toFixed(1)} ${(Number(x) + 4.4).toFixed(1)},${y.toFixed(1)} ${x},${(y + 4.4).toFixed(1)} ${(Number(x) - 4.4).toFixed(1)},${y.toFixed(1)}" fill="${c2}" stroke="var(--surface)" stroke-width="1.2"/>`;
    }
  }

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Graphique de températures">
      ${gridHtml}
      ${xAxisHtml}
      ${bandHtml}
      ${pStart ? `<path d="${pStart}" fill="none" stroke="${c1}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
      ${pStop ? `<path d="${pStop}" fill="none" stroke="${c2}" stroke-width="2" stroke-dasharray="5 4" stroke-linecap="round" stroke-linejoin="round"/>` : ""}
      ${dotsHtml}
      <line class="hover-guide" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" style="display:none"/>
      <rect class="hit-area" x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>
    </svg>
  `;

  const svg = container.querySelector("svg");
  const guide = svg.querySelector(".hover-guide");
  const hit = svg.querySelector(".hit-area");
  const tt = createTooltip(container);

  hit.addEventListener("mousemove", (e) => {
    const rect = container.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const idx = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((relX - pad.l) / plotW) * (n - 1))));
    const gx = xOf(idx);
    guide.setAttribute("x1", gx);
    guide.setAttribute("x2", gx);
    guide.style.display = "";

    const sV = start[idx], eV = stop[idx];
    const rows = [];
    if (sV !== null) rows.push(`${label1} : ${fmtFrNum(sV, 1)} °C`);
    if (eV !== null) rows.push(`${label2} : ${fmtFrNum(eV, 1)} °C`);
    if (sV !== null && eV !== null) {
      const d = Number((invertDiff ? (sV - eV) : (eV - sV)).toFixed(1));
      rows.push(`Écart : ${d > 0 ? "+" : d < 0 ? "−" : ""}${fmtFrNum(Math.abs(d), 1)} °C`);
    }
    tt.innerHTML = `<div class="tt-title">${escapeHtml(labels[idx])}</div>${rows.map((r) => `<div class="tt-row">${escapeHtml(r)}</div>`).join("")}`;
    const pxX = (gx / W) * rect.width;
    const clampedX = Math.max(66, Math.min(rect.width - 66, pxX));
    const refVal = eV !== null ? eV : (sV !== null ? sV : (yMin + yMax) / 2);
    const pxY = Math.max(44, (yOf(refVal) / H) * rect.height);
    tt.style.left = `${clampedX}px`;
    tt.style.top = `${pxY}px`;
    tt.classList.add("show");
  });

  hit.addEventListener("mouseleave", () => {
    guide.style.display = "none";
    tt.classList.remove("show");
  });
}

function renderBarChart(container, { labels, fullLabels, values, color, unit, emptyText }) {
  if (!labels.length) {
    renderEmptyChart(container, emptyText);
    return;
  }

  const W = 520, H = 230;
  const pad = { t: 18, r: 16, b: 30, l: 42 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const maxVal = Math.max(...values, 1) * 1.12;
  const n = labels.length;
  const slotW = plotW / n;
  const barW = Math.min(40, Math.max(10, slotW * 0.56));

  const yOf = (v) => pad.t + plotH - (v / maxVal) * plotH;

  let gridHtml = "";
  for (let s = 0; s <= 4; s++) {
    const val = (maxVal * s) / 4;
    const y = yOf(val);
    gridHtml += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    gridHtml += `<text x="${pad.l - 7}" y="${y + 4}" text-anchor="end" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${Math.round(val)}</text>`;
  }

  const xStep = Math.max(1, Math.ceil(n / 7));
  let barsHtml = "";
  let xAxisHtml = "";
  for (let i = 0; i < n; i++) {
    const cx = pad.l + slotW * i + slotW / 2;
    const y = yOf(values[i]);
    const h = Math.max(2, pad.t + plotH - y);
    barsHtml += `<rect class="bar-rect" data-i="${i}" x="${(cx - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${color}" opacity="0.88" style="cursor:pointer; transition:opacity 0.14s"/>`;
    if (i % xStep === 0 || i === n - 1) {
      xAxisHtml += `<text x="${cx.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${escapeHtml(labels[i])}</text>`;
    }
  }

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Graphique en barres">
      ${gridHtml}
      ${xAxisHtml}
      ${barsHtml}
    </svg>
  `;

  const tt = createTooltip(container);
  container.querySelectorAll(".bar-rect").forEach((rectEl) => {
    rectEl.addEventListener("mouseenter", () => {
      const i = Number(rectEl.dataset.i);
      rectEl.setAttribute("opacity", "1");
      const box = container.getBoundingClientRect();
      const cx = ((pad.l + slotW * i + slotW / 2) / W) * box.width;
      const topY = Math.max(40, (yOf(values[i]) / H) * box.height);
      tt.innerHTML = `<div class="tt-title">${escapeHtml(fullLabels[i])}</div><div class="tt-row">${escapeHtml(fmtFrNum(values[i], 1))} ${escapeHtml(unit)}</div>`;
      tt.style.left = `${Math.max(58, Math.min(box.width - 58, cx))}px`;
      tt.style.top = `${topY}px`;
      tt.classList.add("show");
    });
    rectEl.addEventListener("mouseleave", () => {
      rectEl.setAttribute("opacity", "0.88");
      tt.classList.remove("show");
    });
  });
}

function renderAreaChart(container, { labels, values, color, unit, emptyText }) {
  if (!labels.length) {
    renderEmptyChart(container, emptyText);
    return;
  }

  const W = 960, H = 230;
  const pad = { t: 18, r: 20, b: 30, l: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;
  const maxVal = Math.max(...values, 1) * 1.12;
  const n = labels.length;

  const xOf = (i) => pad.l + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const yOf = (v) => pad.t + plotH - (v / maxVal) * plotH;

  let gridHtml = "";
  for (let s = 0; s <= 4; s++) {
    const val = (maxVal * s) / 4;
    const y = yOf(val);
    gridHtml += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    gridHtml += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${Math.round(val)}</text>`;
  }

  const xStep = Math.max(1, Math.ceil(n / 8));
  let xAxisHtml = "";
  for (let i = 0; i < n; i += xStep) {
    xAxisHtml += `<text x="${xOf(i)}" y="${H - 8}" text-anchor="middle" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${escapeHtml(labels[i])}</text>`;
  }

  const pts = values.map((v, i) => [xOf(i), yOf(v)]);
  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
  const areaPath = pts.length > 1
    ? `${linePath} L${pts[pts.length - 1][0].toFixed(1)},${(pad.t + plotH).toFixed(1)} L${pts[0][0].toFixed(1)},${(pad.t + plotH).toFixed(1)} Z`
    : "";

  const gradId = "grad_" + Math.random().toString(36).slice(2, 8);
  const dotsHtml = pts.map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="${color}" stroke="var(--surface)" stroke-width="1.3"/>`).join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Évolution du stock">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${color}" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="${color}" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      ${gridHtml}
      ${xAxisHtml}
      ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})"/>` : ""}
      <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
      ${dotsHtml}
      <line class="hover-guide" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" style="display:none"/>
      <rect class="hit-area" x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>
    </svg>
  `;

  const svg = container.querySelector("svg");
  const guide = svg.querySelector(".hover-guide");
  const hit = svg.querySelector(".hit-area");
  const tt = createTooltip(container);

  hit.addEventListener("mousemove", (e) => {
    const rect = container.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const idx = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((relX - pad.l) / plotW) * (n - 1))));
    const gx = xOf(idx);
    guide.setAttribute("x1", gx);
    guide.setAttribute("x2", gx);
    guide.style.display = "";

    tt.innerHTML = `<div class="tt-title">${escapeHtml(labels[idx])}</div><div class="tt-row">${escapeHtml(fmtFrNum(values[idx], 1))} ${escapeHtml(unit)}</div>`;
    const pxX = (gx / W) * rect.width;
    const pxY = Math.max(40, (yOf(values[idx]) / H) * rect.height);
    tt.style.left = `${Math.max(58, Math.min(rect.width - 58, pxX))}px`;
    tt.style.top = `${pxY}px`;
    tt.classList.add("show");
  });

  hit.addEventListener("mouseleave", () => {
    guide.style.display = "none";
    tt.classList.remove("show");
  });
}

/* ---------------- Rendu des graphiques du Dashboard ---------------- */

const ROOM_CHARTS = [
  { k: "bas", cssVar: "--room-bas" },
  { k: "o", cssVar: "--room-o" },
  { k: "z", cssVar: "--room-z" },
  { k: "n", cssVar: "--room-n" },
];

function currentPeriod() {
  const p = SETTINGS && SETTINGS.periodeTemp;
  return (p === "7" || p === "all") ? p : "30";
}

function initPeriodToggle() {
  const buttons = document.querySelectorAll(".period-toggle button");
  const paint = () => buttons.forEach((b) => b.classList.toggle("active", b.dataset.period === currentPeriod()));
  buttons.forEach((b) => b.addEventListener("click", () => {
    SETTINGS.periodeTemp = b.dataset.period;
    saveSettings(SETTINGS);
    paint();
    renderRoomCharts();
  }));
  paint();
}

function renderRoomCharts() {
  const p = currentPeriod();
  const cutoff = p === "all" ? null : isoDaysAgo(p === "7" ? 6 : 29);
  const sessionsP = DATA.sessions.filter((s) => inSelectedSeason(s.date) && (!cutoff || (s.date || "") >= cutoff));

  const byDay = {};
  sessionsP.forEach((s) => {
    if (!s.date) return;
    ROOM_CHARTS.forEach(({ k }) => {
      const st = tempVal(s["temp_ambiante_" + k]);
      const en = tempVal(s["temp_arret_" + k]);
      if (st === null && en === null) return;
      const d = (byDay[s.date] = byDay[s.date] || {});
      const r = (d[k] = d[k] || { s: [], e: [] });
      if (st !== null) r.s.push(st);
      if (en !== null) r.e.push(en);
    });
  });

  const days = Object.keys(byDay).sort();
  const labels = days.map((d) => d.slice(8, 10) + "/" + d.slice(5, 7));

  const series = {};
  let gMin = Infinity, gMax = -Infinity;
  ROOM_CHARTS.forEach(({ k }) => {
    const start = days.map((d) => { const v = avgOf((byDay[d][k] || { s: [] }).s); return v === null ? null : num(v, 1); });
    const stop = days.map((d) => { const v = avgOf((byDay[d][k] || { e: [] }).e); return v === null ? null : num(v, 1); });
    series[k] = { start, stop };
    start.concat(stop).forEach((v) => { if (v !== null) { gMin = Math.min(gMin, v); gMax = Math.max(gMax, v); } });
  });

  const yMin = isFinite(gMin) ? Math.floor(gMin - 1) : 14;
  const yMax = isFinite(gMax) ? Math.ceil(gMax + 1) : 24;
  const cs = getComputedStyle(document.documentElement);

  ROOM_CHARTS.forEach(({ k, cssVar }) => {
    const color = cs.getPropertyValue(cssVar).trim() || "#e8622c";
    const diffs = [];
    sessionsP.forEach((s) => {
      const st = tempVal(s["temp_ambiante_" + k]), en = tempVal(s["temp_arret_" + k]);
      if (st !== null && en !== null) diffs.push(en - st);
    });

    const deltaEl = document.getElementById("delta_" + k);
    const m = avgOf(diffs);
    if (deltaEl) {
      if (m === null) {
        deltaEl.textContent = "—";
        deltaEl.className = "room-delta";
      } else {
        deltaEl.textContent = (m > 0 ? "+" : m < 0 ? "−" : "") + fmtFrNum(Math.abs(m), 1) + "°";
        deltaEl.className = "room-delta " + (m > 0.05 ? "pos" : m < -0.05 ? "neg" : "");
      }
    }

    // Dernier relevé connu de la pièce
    const lastEl = document.getElementById("last_" + k);
    if (lastEl) {
      const lastDay = [...days].reverse().find((d) => byDay[d][k]);
      if (lastDay) {
        const sArr = byDay[lastDay][k].s, eArr = byDay[lastDay][k].e;
        const sv = avgOf(sArr), ev = avgOf(eArr);
        if (sv !== null && ev !== null) lastEl.textContent = `${fmtFrNum(sv, 1)}° → ${fmtFrNum(ev, 1)}°`;
        else if (ev !== null) lastEl.textContent = `${fmtFrNum(ev, 1)}°`;
        else if (sv !== null) lastEl.textContent = `${fmtFrNum(sv, 1)}°`;
        else lastEl.textContent = "";
      } else {
        lastEl.textContent = "";
      }
    }

    const wrap = document.getElementById("chartRoom_" + k);
    if (wrap) {
      renderDualLineChart(wrap, { labels, start: series[k].start, stop: series[k].stop, color, yMin, yMax });
    }
  });

  // Bandeaux extérieurs Sud & Nord + graphique comparatif Extérieur Sud vs Nord
  const extByDay = {};
  const allSud = [], allNord = [], extDiffs = [];
  sessionsP.forEach((s) => {
    if (!s.date) return;
    const ext = parseSessionOutdoorTemps(s);
    const sVals = [ext.sudDebut, ext.sudArret].filter((v) => v !== null);
    const nVals = [ext.nordDebut, ext.nordArret].filter((v) => v !== null);
    if (ext.sudDebut !== null) allSud.push(ext.sudDebut);
    if (ext.nordDebut !== null) allNord.push(ext.nordDebut);
    if (ext.sudDebut !== null && ext.nordDebut !== null) extDiffs.push(ext.sudDebut - ext.nordDebut);
    if (!sVals.length && !nVals.length) return;
    const d = (extByDay[s.date] = extByDay[s.date] || { sud: [], nord: [] });
    d.sud.push(...sVals);
    d.nord.push(...nVals);
  });

  const extDays = Object.keys(extByDay).sort();
  const extLabels = extDays.map((d) => d.slice(8, 10) + "/" + d.slice(5, 7));
  const sudSeries = extDays.map((d) => { const v = avgOf(extByDay[d].sud); return v === null ? null : num(v, 1); });
  const nordSeries = extDays.map((d) => { const v = avgOf(extByDay[d].nord); return v === null ? null : num(v, 1); });

  const lastSudVal = [...sudSeries].reverse().find((v) => v !== null) ?? null;
  const lastNordVal = [...nordSeries].reverse().find((v) => v !== null) ?? null;

  const fSudEl = document.getElementById("facadeExtSud");
  if (fSudEl) {
    const mS = avgOf(allSud);
    fSudEl.textContent = mS !== null
      ? `Ext. Sud moy. ${fmtFrNum(mS, 1)} °C${lastSudVal !== null ? " · dernier " + fmtFrNum(lastSudVal, 1) + "°" : ""}`
      : "Ext. Sud : aucun relevé";
  }

  const fNordEl = document.getElementById("facadeExtNord");
  if (fNordEl) {
    const mN = avgOf(allNord);
    fNordEl.textContent = mN !== null
      ? `Ext. Nord moy. ${fmtFrNum(mN, 1)} °C${lastNordVal !== null ? " · dernier " + fmtFrNum(lastNordVal, 1) + "°" : ""}`
      : "Ext. Nord : aucun relevé";
  }

  const lastExtComp = document.getElementById("last_ext_compare");
  if (lastExtComp) {
    if (lastSudVal !== null || lastNordVal !== null) {
      lastExtComp.textContent = `S ${fmtFrNum(lastSudVal, 1)}° · N ${fmtFrNum(lastNordVal, 1)}°`;
    } else {
      lastExtComp.textContent = "";
    }
  }

  const deltaExtComp = document.getElementById("delta_ext_compare");
  const mDiff = avgOf(extDiffs);
  if (deltaExtComp) {
    if (mDiff === null) {
      deltaExtComp.textContent = "—";
      deltaExtComp.className = "room-delta";
    } else {
      deltaExtComp.textContent = `Sud ${mDiff >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(mDiff), 1)}°`;
      deltaExtComp.className = "room-delta " + (mDiff > 0.05 ? "pos" : mDiff < -0.05 ? "neg" : "");
    }
  }

  const extWrap = document.getElementById("chartExtCompare");
  if (extWrap) {
    const extVals = sudSeries.concat(nordSeries).filter((v) => v !== null);
    const eMin = extVals.length ? Math.floor(Math.min(...extVals) - 1) : -2;
    const eMax = extVals.length ? Math.ceil(Math.max(...extVals) + 1) : 12;
    renderDualLineChart(extWrap, {
      labels: extLabels,
      start: sudSeries,
      stop: nordSeries,
      color: cs.getPropertyValue("--brass").trim() || "#d59d4d",
      color2: cs.getPropertyValue("--slate").trim() || "#679ec9",
      yMin: eMin,
      yMax: eMax,
      label1: "Ext. Sud",
      label2: "Ext. Nord",
      invertDiff: true,
      emptyText: "Ajoute des relevés Ext. Sud et Ext. Nord pour comparer les deux façades.",
    });
  }
}

function renderCharts() {
  renderRoomCharts();
  const cs = getComputedStyle(document.documentElement);
  const ember = cs.getPropertyValue("--ember").trim() || "#e8622c";
  const brass = cs.getPropertyValue("--brass").trim() || "#d59d4d";

  const sessionsF = DATA.sessions.filter((s) => inSelectedSeason(s.date));
  const heuresByMonth = {};
  sessionsF.forEach((s) => {
    const mk = monthKey(s.date);
    if (mk && s.duree_h) heuresByMonth[mk] = (heuresByMonth[mk] || 0) + Number(s.duree_h);
  });
  const heuresMonths = Object.keys(heuresByMonth).sort();
  const totalH = heuresMonths.reduce((a, m) => a + heuresByMonth[m], 0);
  const metaH = document.getElementById("metaHeures");
  if (metaH) metaH.textContent = totalH > 0 ? `${fmtFrNum(totalH, 1)} h au total` : "";

  renderBarChart(document.getElementById("chartHeures"), {
    labels: heuresMonths.map(fmtMonthShort),
    fullLabels: heuresMonths.map(fmtMonthLabel),
    values: heuresMonths.map((m) => num(heuresByMonth[m], 1)),
    color: brass,
    unit: "h",
    emptyText: "Aucune heure de chauffe enregistrée sur cette sélection.",
  });

  const stockChrono = sortChrono(DATA.stock);
  const sacsByMonth = {};
  for (let i = 1; i < stockChrono.length; i++) {
    const delta = Number(stockChrono[i].stock_sacs) - Number(stockChrono[i - 1].stock_sacs);
    if (delta < 0 && inSelectedSeason(stockChrono[i].date)) {
      const mk = monthKey(stockChrono[i].date);
      if (mk) sacsByMonth[mk] = (sacsByMonth[mk] || 0) + (-delta);
    }
  }
  const sacsMonths = Object.keys(sacsByMonth).sort();
  const totalSacsC = sacsMonths.reduce((a, m) => a + sacsByMonth[m], 0);
  const metaS = document.getElementById("metaSacsConso");
  if (metaS) metaS.textContent = totalSacsC > 0 ? `${fmtFrNum(totalSacsC, 1)} sacs consommés` : "";

  renderBarChart(document.getElementById("chartSacsConso"), {
    labels: sacsMonths.map(fmtMonthShort),
    fullLabels: sacsMonths.map(fmtMonthLabel),
    values: sacsMonths.map((m) => num(sacsByMonth[m], 1)),
    color: ember,
    unit: "sacs",
    emptyText: "Ajoute des relevés de stock pour suivre la consommation mensuelle.",
  });

  const stockSorted = stockChrono.filter((s) => inSelectedSeason(s.date));
  const metaSt = document.getElementById("metaStock");
  if (metaSt) metaSt.textContent = stockSorted.length ? `${stockSorted.length} relevé${stockSorted.length > 1 ? "s" : ""}` : "";

  renderAreaChart(document.getElementById("chartStock"), {
    labels: stockSorted.map((s) => fmtDate(s.date)),
    values: stockSorted.map((s) => Number(s.stock_sacs)),
    color: ember,
    unit: "sacs",
    emptyText: "Aucun relevé de stock sur cette saison.",
  });
}

/* ---------------- Journal des sessions ---------------- */

const ROOM_META = [
  ["bas", "Salon · Sud", "--room-bas"],
  ["o", "Ch. O · Sud", "--room-o"],
  ["n", "Ch. N · Sud", "--room-n"],
  ["z", "Ch. Z · Nord", "--room-z"],
];

function roomStripHtml(s) {
  const items = ROOM_META
    .map(([k, label, cssVar]) => ({
      label,
      cssVar,
      start: tempVal(s["temp_ambiante_" + k]),
      stop: tempVal(s["temp_arret_" + k]),
    }))
    .filter((r) => r.start !== null || r.stop !== null);

  if (!items.length) return "";
  return `<div class="room-strip">` + items.map((r) => {
    let deltaHtml = "";
    if (r.start !== null && r.stop !== null) {
      const d = Number((r.stop - r.start).toFixed(1));
      const cls = d > 0 ? "pos" : d < 0 ? "neg" : "zero";
      const txt = d > 0 ? `+${fmtFrNum(d, 1)}°` : d < 0 ? `−${fmtFrNum(Math.abs(d), 1)}°` : "0°";
      deltaHtml = `<span class="room-mini-delta ${cls}">${txt}</span>`;
    }
    const valsHtml = (r.start !== null && r.stop !== null)
      ? `<span>${fmtFrNum(r.start, 1)}°</span><span class="arrow">→</span><span>${fmtFrNum(r.stop, 1)}°</span>`
      : r.start !== null
        ? `<span>${fmtFrNum(r.start, 1)}°</span><span class="arrow">début</span>`
        : `<span class="arrow">arrêt</span><span>${fmtFrNum(r.stop, 1)}°</span>`;

    return `
      <div class="room-mini">
        <div class="room-mini-top">
          <span class="room-mini-label"><span class="room-swatch" style="background:var(${r.cssVar}); width:7px; height:7px;"></span>${escapeHtml(r.label)}</span>
          ${deltaHtml}
        </div>
        <div class="room-mini-vals">${valsHtml}</div>
      </div>
    `;
  }).join("") + `</div>`;
}

function normalizeSearch(str) {
  return String(str ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function sessionSearchText(s) {
  const ext = parseSessionOutdoorTemps(s);
  return normalizeSearch([
    fmtDate(s.date),
    fmtDateEditorial(s.date),
    s.date,
    fmtHHMM(s.allumage),
    fmtHHMM(s.arret),
    s.duree_label,
    s.puissance !== null && s.puissance !== undefined ? `puissance p${s.puissance} ${s.puissance}` : "",
    s.nettoyage ? "nettoyage" : "",
    s.charge ? "charge granules" : "",
    isOpenSession(s) ? "en cours" : "",
    ext.cleanComment,
  ].filter(Boolean).join(" "));
}

const HISTORY_PAGE_SIZE = 30;
let historyFilter = "all";
let historyMonth = "";
let sessionsVisibleCount = HISTORY_PAGE_SIZE;

function renderMonthFilter() {
  const sel = document.getElementById("filterMonth");
  if (!sel) return;
  const months = [...new Set(DATA.sessions.map((s) => monthKey(s.date)).filter(Boolean))].sort().reverse();
  if (historyMonth && !months.includes(historyMonth)) historyMonth = "";
  sel.innerHTML = `<option value="">Tous les mois</option>` +
    months.map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(fmtMonthLabel(m))}</option>`).join("");
  sel.value = historyMonth;
}

function initHistoryFilters() {
  const pills = document.querySelectorAll("#historyFilters button[data-hfilter]");
  pills.forEach((btn) => {
    btn.addEventListener("click", () => {
      historyFilter = btn.dataset.hfilter || "all";
      pills.forEach((b) => b.classList.toggle("active", b === btn));
      sessionsVisibleCount = HISTORY_PAGE_SIZE;
      renderSessionsList(document.getElementById("searchSessions").value);
    });
  });

  const monthSel = document.getElementById("filterMonth");
  if (monthSel) {
    monthSel.addEventListener("change", () => {
      historyMonth = monthSel.value || "";
      sessionsVisibleCount = HISTORY_PAGE_SIZE;
      renderSessionsList(document.getElementById("searchSessions").value);
    });
  }

  const btnMore = document.getElementById("btnLoadMoreSessions");
  if (btnMore) {
    btnMore.addEventListener("click", () => {
      sessionsVisibleCount += HISTORY_PAGE_SIZE;
      renderSessionsList(document.getElementById("searchSessions").value);
    });
  }
}

function extChipHtml(ext) {
  const chips = [];
  const fmtPair = (a, b) => {
    if (a !== null && b !== null) return `${fmtFrNum(a, 1)}° → ${fmtFrNum(b, 1)}°`;
    if (a !== null) return `${fmtFrNum(a, 1)}°`;
    if (b !== null) return `→ ${fmtFrNum(b, 1)}°`;
    return "";
  };
  const sudTxt = fmtPair(ext.sudDebut, ext.sudArret);
  const nordTxt = fmtPair(ext.nordDebut, ext.nordArret);
  if (sudTxt) chips.push(`<span class="pill brass mono" title="Extérieur côté Sud (Salon, Ch. O, Ch. N)">☀️ Sud ${escapeHtml(sudTxt)}</span>`);
  if (nordTxt) chips.push(`<span class="pill slate mono" title="Extérieur côté Nord (Ch. Z)">❄️ Nord ${escapeHtml(nordTxt)}</span>`);
  if (!chips.length) {
    const legTxt = fmtPair(ext.legacyDebut, ext.legacyArret);
    if (legTxt) chips.push(`<span class="pill slate mono" title="Température extérieure">Ext. ${escapeHtml(legTxt)}</span>`);
  }
  return chips.join(" ");
}

function renderSessionsList(filter = "") {
  const list = document.getElementById("sessionList");
  if (!list) return;
  list.innerHTML = "";
  const q = normalizeSearch(filter.trim());
  const allSorted = sortSessionsDesc(DATA.sessions);
  const rows = allSorted.filter((s) => {
    if (historyFilter === "open" && !isOpenSession(s)) return false;
    if (historyFilter === "nettoyage" && !s.nettoyage) return false;
    if (historyFilter === "charge" && !s.charge) return false;
    if (historyMonth && monthKey(s.date) !== historyMonth) return false;
    if (q && !sessionSearchText(s).includes(q)) return false;
    return true;
  });

  const countEl = document.getElementById("sessionsCount");
  if (countEl) {
    const total = allSorted.length;
    countEl.textContent = rows.length === total
      ? `${total} session${total > 1 ? "s" : ""}`
      : `${rows.length} / ${total}`;
  }

  const emptyEl = document.getElementById("sessionsEmpty");
  if (emptyEl) {
    emptyEl.style.display = rows.length ? "none" : "block";
    emptyEl.textContent = allSorted.length
      ? "Aucune session ne correspond à tes filtres."
      : "Aucune session pour l'instant — clique sur « + Session » ou allume le poêle.";
  }

  const visible = rows.slice(0, sessionsVisibleCount);
  visible.forEach((s) => {
    const div = document.createElement("article");
    const open = isOpenSession(s);
    div.className = "session-card" + (open ? " is-open" : "");
    const ext = parseSessionOutdoorTemps(s);
    const dur = open ? "en cours" : (s.duree_label || (s.duree_h ? `${s.duree_h} h` : "—"));
    const pills = [
      open ? '<span class="pill ember">En cours</span>' : "",
      s.nettoyage ? '<span class="pill slate">🧹 Nettoyage</span>' : "",
      s.charge ? '<span class="pill brass">🔄 Charge</span>' : "",
      extChipHtml(ext),
    ].filter(Boolean).join(" ");

    const reglages = [];
    if (s.puissance !== null && s.puissance !== undefined) reglages.push(`P${s.puissance}`);
    if (tempVal(s.temp_demandee) !== null) reglages.push(`${fmtFrNum(s.temp_demandee, 1)}°`);
    const idAttr = escapeHtml(s._id);

    div.innerHTML = `
      <div class="session-card-head">
        <span class="sdate">${escapeHtml(fmtDateEditorial(s.date))}</span>
        <span class="stimes">${escapeHtml(fmtHHMM(s.allumage) || "?")} → ${escapeHtml(fmtHHMM(s.arret) || (open ? "en cours" : "?"))}</span>
        <span class="sduree">${escapeHtml(dur)}</span>
        ${reglages.length ? `<span class="spuiss">${escapeHtml(reglages.join(" · "))}</span>` : ""}
        ${pills}
        <span class="spacer"></span>
        <span class="row-actions">
          <button type="button" class="edit edit-label" title="Modifier cette session" data-edit="${idAttr}">✎ Modifier</button>
          <button type="button" class="del" title="Supprimer" data-id="${idAttr}" aria-label="Supprimer">✕</button>
        </span>
      </div>
      ${roomStripHtml(s)}
      ${ext.cleanComment ? `<div class="session-comment">${escapeHtml(ext.cleanComment)}</div>` : ""}
    `;
    list.appendChild(div);
  });

  const moreWrap = document.getElementById("sessionsLoadMoreWrap");
  const btnMore = document.getElementById("btnLoadMoreSessions");
  if (moreWrap && btnMore) {
    const remaining = rows.length - visible.length;
    if (remaining > 0) {
      const nextStep = Math.min(HISTORY_PAGE_SIZE, remaining);
      moreWrap.style.display = "flex";
      btnMore.textContent = `Afficher ${nextStep} de plus (${remaining} restante${remaining > 1 ? "s" : ""})`;
    } else {
      moreWrap.style.display = "none";
    }
  }

  list.querySelectorAll("button[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => startEditSession(btn.dataset.edit));
  });

  list.querySelectorAll("button[data-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Supprimer cette session ?")) return;
      const { error } = await db.from("sessions").delete().eq("id", btn.dataset.id);
      if (error) { console.error(error); showSyncStatus("Erreur de suppression", true); return; }
      showToast("Session supprimée");
      reloadAll();
    });
  });
}

/* ---------------- Achats, comparatif marques & stock ---------------- */

function computeBrandsSummary(achats = DATA.achats) {
  const byBrand = new Map();
  achats.forEach((a) => {
    const raw = (a.marque || "").trim();
    if (!raw) return;
    const key = normalizeSearch(raw);
    let b = byBrand.get(key);
    if (!b) {
      b = { marque: raw, magasins: new Set(), nbAchats: 0, totalSacs: 0, totalPrix: 0, minPrix: Infinity, maxPrix: -Infinity };
      byBrand.set(key, b);
    }
    if (a.magasin && a.magasin.trim()) b.magasins.add(a.magasin.trim());
    b.nbAchats++;
    const sacs = Number(a.nb_sacs) || 0;
    const prixSac = a.prix_sac !== null && a.prix_sac !== undefined && !isNaN(a.prix_sac) ? Number(a.prix_sac) : null;
    const total = a.prix_total !== null && a.prix_total !== undefined && !isNaN(a.prix_total)
      ? Number(a.prix_total)
      : (prixSac !== null ? sacs * prixSac : 0);
    b.totalSacs += sacs;
    b.totalPrix += total;
    if (prixSac !== null) {
      b.minPrix = Math.min(b.minPrix, prixSac);
      b.maxPrix = Math.max(b.maxPrix, prixSac);
    }
  });
  return [...byBrand.values()]
    .map((b) => ({
      marque: b.marque,
      magasins: [...b.magasins],
      nbAchats: b.nbAchats,
      totalSacs: b.totalSacs,
      totalPrix: b.totalPrix,
      prixMoy: b.totalSacs > 0 ? b.totalPrix / b.totalSacs : null,
      minPrix: isFinite(b.minPrix) ? b.minPrix : null,
      maxPrix: isFinite(b.maxPrix) ? b.maxPrix : null,
    }))
    .sort((x, y) => {
      if (x.prixMoy === null && y.prixMoy === null) return x.marque.localeCompare(y.marque);
      if (x.prixMoy === null) return 1;
      if (y.prixMoy === null) return -1;
      return x.prixMoy - y.prixMoy;
    });
}

function renderBrandsTable() {
  const section = document.getElementById("brandsCompareSection");
  const tbody = document.querySelector("#brandsTable tbody");
  if (!section || !tbody) return;
  const rows = computeBrandsSummary(DATA.achats);
  if (!rows.length) {
    section.style.display = "none";
    tbody.innerHTML = "";
    return;
  }
  section.style.display = "";
  tbody.innerHTML = "";
  const bestPrix = rows.length >= 2 && rows[0].prixMoy !== null ? rows[0].prixMoy : null;
  const maxPrixMoy = Math.max(...rows.map((r) => r.prixMoy || 0), 1);

  rows.forEach((b) => {
    const tr = document.createElement("tr");
    const isBest = bestPrix !== null && b.prixMoy !== null && Math.abs(b.prixMoy - bestPrix) < 0.005;
    const rangeTxt = b.minPrix === null
      ? "—"
      : (Math.abs(b.maxPrix - b.minPrix) < 0.005 ? `${fmtFrNum(b.minPrix, 2)} €` : `${fmtFrNum(b.minPrix, 2)} – ${fmtFrNum(b.maxPrix, 2)} €`);
    const barPct = b.prixMoy !== null ? Math.round((b.prixMoy / maxPrixMoy) * 100) : 0;

    tr.innerHTML = `
      <td><b>${escapeHtml(b.marque)}</b>${isBest ? ' <span class="pill sage" style="margin-left:6px;">Meilleur prix</span>' : ""}</td>
      <td class="wrap-cell">${escapeHtml(b.magasins.join(", ") || "—")}</td>
      <td class="mono">${b.nbAchats}</td>
      <td class="mono">${escapeHtml(num(b.totalSacs, 0))}</td>
      <td class="brand-bar-cell">
        <span class="mono" style="font-weight:600;">${b.prixMoy !== null ? escapeHtml(fmtFrNum(b.prixMoy, 2)) + " €" : "—"}</span>
        <div class="brand-bar-track"><div class="brand-bar-fill${isBest ? " best" : ""}" style="width:${barPct}%"></div></div>
      </td>
      <td class="mono">${escapeHtml(rangeTxt)}</td>
      <td class="mono" style="font-weight:600;">${escapeHtml(fmtFrNum(b.totalPrix, 2))} €</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderAchatsTable() {
  const tbody = document.querySelector("#achatsTable tbody");
  if (!tbody) return;
  tbody.innerHTML = "";
  const rows = sortByDateDesc(DATA.achats);
  document.getElementById("achatsEmpty").style.display = rows.length ? "none" : "block";
  rows.forEach((a) => {
    const tr = document.createElement("tr");
    const idAttr = escapeHtml(a._id);
    tr.innerHTML = `
      <td class="mono">${escapeHtml(fmtDate(a.date))}</td>
      <td>${escapeHtml(a.magasin || "—")}</td>
      <td><b>${escapeHtml(a.marque || "—")}</b></td>
      <td class="mono">${escapeHtml(a.nb_sacs ?? "—")}</td>
      <td class="mono">${a.prix_sac !== null && a.prix_sac !== undefined ? escapeHtml(fmtFrNum(a.prix_sac, 2)) + " €" : "—"}</td>
      <td><span class="pill brass mono">${a.prix_total !== null && a.prix_total !== undefined ? escapeHtml(fmtFrNum(a.prix_total, 2)) + " €" : "—"}</span></td>
      <td class="wrap-cell">${escapeHtml(a.note || "")}</td>
      <td class="row-actions"><button type="button" class="edit" title="Modifier" data-edit="${idAttr}">✎</button><button type="button" class="del" title="Supprimer" data-id="${idAttr}">✕</button></td>
    `;
    tbody.appendChild(tr);
  });
  tbody.querySelectorAll("button[data-edit]").forEach((btn) => btn.addEventListener("click", () => startEditAchat(btn.dataset.edit)));
  tbody.querySelectorAll("button[data-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Supprimer cet achat ? (le stock ne sera pas retiré automatiquement)")) return;
      const { error } = await db.from("achats").delete().eq("id", btn.dataset.id);
      if (error) { console.error(error); showSyncStatus("Erreur de suppression", true); return; }
      showToast("Achat supprimé");
      reloadAll();
    });
  });
}

function renderStockTable() {
  const tbody = document.querySelector("#stockTable tbody");
  if (!tbody) return;
  tbody.innerHTML = "";
  const rows = sortChrono(DATA.stock).reverse();
  document.getElementById("stockEmpty").style.display = rows.length ? "none" : "block";
  rows.forEach((s) => {
    const tr = document.createElement("tr");
    const idAttr = escapeHtml(s._id);
    tr.innerHTML = `
      <td class="mono">${escapeHtml(fmtDate(s.date))}</td>
      <td><span class="pill mono">${escapeHtml(fmtFrNum(s.stock_sacs, Number(s.stock_sacs) % 1 === 0 ? 0 : 1))} sacs</span></td>
      <td class="row-actions"><button type="button" class="edit" title="Modifier" data-edit="${idAttr}">✎</button><button type="button" class="del" title="Supprimer" data-id="${idAttr}">✕</button></td>
    `;
    tbody.appendChild(tr);
  });
  tbody.querySelectorAll("button[data-edit]").forEach((btn) => btn.addEventListener("click", () => startEditStock(btn.dataset.edit)));
  tbody.querySelectorAll("button[data-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Supprimer ce relevé de stock ?")) return;
      const { error } = await db.from("stock").delete().eq("id", btn.dataset.id);
      if (error) { console.error(error); showSyncStatus("Erreur de suppression", true); return; }
      showToast("Relevé supprimé");
      reloadAll();
    });
  });
}

/* ---------------- Formulaires & Interactions ---------------- */

function setDefaultDate(form) { if (form && form.date) form.date.value = todayISO(); }

async function quickMinusOneBag(btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const next = Math.max(0, Number((currentStock() - 1).toFixed(2)));
    const ok = await pushStockEntry(todayISO(), next);
    if (ok) {
      showToast(`−1 sac enregistré (stock : ${fmtFrNum(next, next % 1 === 0 ? 0 : 1)})`);
      await reloadAll();
    }
  } finally {
    btn.disabled = false;
  }
}

function initForms() {
  const form = document.getElementById("formSession");
  initTempButtons(form);
  initWeatherButtons(form);
  drawerPowerCtrl = bindPowerPills(document.getElementById("drawerPowerPills"), form.puissance);
  drawerTempCtrl = bindTempStepper(document.getElementById("drawerTempStepper"), form.temp_demandee);

  const allumageInput = form.allumage, arretInput = form.arret;
  const dureeDisplay = document.getElementById("dureeDisplay");
  const stopDetails = document.getElementById("drawerStopTempsDetails");
  const submitBtn = document.getElementById("btnSubmitSession");
  let currentDuree = { h: null, label: null };

  function updateDuree() {
    currentDuree = computeDuration(allumageInput.value, arretInput.value);
    dureeDisplay.textContent = currentDuree.label ? `${currentDuree.label} (${currentDuree.h} h)` : "allumage + arrêt";
    if (!editingId && submitBtn) {
      submitBtn.textContent = arretInput.value ? "+ Enregistrer la session" : "▶ Démarrer la session";
    }
    if (arretInput.value && stopDetails && !stopDetails.open) {
      stopDetails.open = true;
    }
  }
  allumageInput.addEventListener("input", updateDuree);
  arretInput.addEventListener("input", updateDuree);

  form.querySelectorAll(".toggle-btn[data-role]").forEach((btn) => {
    btn.addEventListener("click", () => btn.classList.toggle("active"));
  });

  chargeDeductCtrl = bindChargeStockOption(
    document.getElementById("btnCharge"),
    document.getElementById("chargeDeductWrap"),
    document.getElementById("chargeDeductCheck"),
    { isDisabled: () => !!editingId, defaultChecked: true },
  );

  const optNum = (el) => (el && el.value !== "" ? Number(el.value) : null);

  onFormSubmit(form, async (e) => {
    const f = e.target;
    updateDuree();
    const chargeOn = document.getElementById("btnCharge").classList.contains("active");
    const deductCheck = document.getElementById("chargeDeductCheck");
    const shouldDeduct = !editingId && chargeOn && deductCheck && deductCheck.checked;
    const entry = {
      date: f.date.value || todayISO(),
      allumage: f.allumage.value || null,
      arret: f.arret.value || null,
      duree_h: currentDuree.h,
      duree_label: currentDuree.label,
      puissance: optNum(f.puissance),
      temp_demandee: optNum(f.temp_demandee),
      temp_ambiante_bas: optNum(f.temp_ambiante_bas),
      temp_ambiante_o: optNum(f.temp_ambiante_o),
      temp_ambiante_z: optNum(f.temp_ambiante_z),
      temp_ambiante_n: optNum(f.temp_ambiante_n),
      temp_arret_bas: optNum(f.temp_arret_bas),
      temp_arret_o: optNum(f.temp_arret_o),
      temp_arret_z: optNum(f.temp_arret_z),
      temp_arret_n: optNum(f.temp_arret_n),
      temp_ext_sud_debut: optNum(f.temp_ext_sud_debut),
      temp_ext_sud_arret: optNum(f.temp_ext_sud_arret),
      temp_ext_nord_debut: optNum(f.temp_ext_nord_debut),
      temp_ext_nord_arret: optNum(f.temp_ext_nord_arret),
      nettoyage: document.getElementById("btnNettoyage").classList.contains("active"),
      charge: chargeOn,
      commentaires: f.commentaires.value || null,
    };

    if (editingId) {
      const { error } = await saveSessionWithWeather("update", entry, editingId);
      if (error) { console.error(error); showSyncStatus("Erreur de modification", true); return; }
      closeSessionDrawer();
      showToast("Session modifiée ✓");
      await reloadAll();
      return;
    }

    const { error } = await saveSessionWithWeather("insert", entry);
    if (error) { console.error(error); showSyncStatus("Erreur d'ajout", true); return; }
    let msg = "Session enregistrée ✓";
    if (shouldDeduct) {
      const res = await deductOneBagFromStock(entry.date);
      if (res.ok) msg += ` · −1 sac (stock : ${res.newStock})`;
      else msg += " · erreur stock";
    }
    closeSessionDrawer();
    showToast(msg);
    await reloadAll();
  });

  // Boutons ouverture / fermeture tiroir
  ["btnNewSessionDesktop", "btnNewSessionMobile", "btnNewSessionHistory"].forEach((id) => {
    const b = document.getElementById(id);
    if (b) b.addEventListener("click", () => openSessionDrawer(null));
  });
  document.getElementById("btnCloseDrawer").addEventListener("click", closeSessionDrawer);
  document.getElementById("btnCancelEdit").addEventListener("click", closeSessionDrawer);
  document.getElementById("drawerBackdrop").addEventListener("click", closeSessionDrawer);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeSessionDrawer();
  });

  // Formulaire Achats
  const formAchat = document.getElementById("formAchat");
  formAchat.nb_sacs.addEventListener("input", updateAchatPreview);
  formAchat.prix_sac.addEventListener("input", updateAchatPreview);

  onFormSubmit(formAchat, async (e) => {
    const f = e.target;
    const nb = Number(f.nb_sacs.value) || 0;
    const prixSac = Number(f.prix_sac.value) || 0;
    const date = f.date.value || todayISO();
    const entry = {
      date, magasin: f.magasin.value || null, marque: f.marque.value || null,
      nb_sacs: nb, prix_sac: prixSac, prix_total: num(nb * prixSac, 2), note: f.note.value || null,
    };
    if (editingAchatId) {
      const { error: upErr } = await db.from("achats").update(entry).eq("id", editingAchatId);
      if (upErr) { console.error(upErr); showSyncStatus("Erreur de modification", true); return; }
      cancelEditAchat();
      showToast("Achat modifié ✓");
      await reloadAll();
      return;
    }
    const { error } = await db.from("achats").insert(entry);
    if (error) { console.error(error); showSyncStatus("Erreur d'ajout", true); return; }
    if (nb > 0) {
      const chrono = sortChrono(DATA.stock);
      const lastDate = chrono.length ? chrono[chrono.length - 1].date : null;
      if (!lastDate || date >= lastDate) {
        await pushStockEntry(date, currentStock() + nb);
      } else if (confirm(`Cet achat (${fmtDate(date)}) est antérieur au dernier relevé (${fmtDate(lastDate)}). Ajouter +${nb} sacs au stock d'aujourd'hui ?`)) {
        await pushStockEntry(todayISO(), currentStock() + nb);
      }
    }
    f.reset();
    setDefaultDate(f);
    updateAchatPreview();
    showToast("Achat ajouté ✓");
    await reloadAll();
  });

  // Formulaire Stock
  onFormSubmit(document.getElementById("formStock"), async (e) => {
    const f = e.target;
    if (editingStockId) {
      const { error: upErr } = await db.from("stock").update({ date: f.date.value || todayISO(), stock_sacs: Number(f.stock_sacs.value) }).eq("id", editingStockId);
      if (upErr) { console.error(upErr); showSyncStatus("Erreur de modification", true); return; }
      cancelEditStock();
      showToast("Relevé modifié ✓");
      await reloadAll();
      return;
    }
    const ok = await pushStockEntry(f.date.value || todayISO(), Number(f.stock_sacs.value));
    if (!ok) return;
    f.reset();
    setDefaultDate(f);
    showToast("Stock mis à jour ✓");
    await reloadAll();
  });

  document.getElementById("btnCancelAchat").addEventListener("click", cancelEditAchat);
  document.getElementById("btnCancelStock").addEventListener("click", cancelEditStock);

  const btnMoinsUnSac = document.getElementById("btnMoinsUnSac");
  if (btnMoinsUnSac) btnMoinsUnSac.addEventListener("click", () => quickMinusOneBag(btnMoinsUnSac));
  const btnQuickMinus = document.getElementById("btnQuickMinusBag");
  if (btnQuickMinus) btnQuickMinus.addEventListener("click", () => quickMinusOneBag(btnQuickMinus));

  document.getElementById("searchSessions").addEventListener("input", (e) => {
    sessionsVisibleCount = HISTORY_PAGE_SIZE;
    renderSessionsList(e.target.value);
  });
}

/* ---------------- Réglages, Météo & Export ---------------- */

function initMeteoSettings() {
  const input = document.getElementById("meteoCityInput");
  const btnSearch = document.getElementById("btnSearchCity");
  const btnGeo = document.getElementById("btnGeoLoc");
  const btnTest = document.getElementById("btnTestMeteo");
  const btnClear = document.getElementById("btnClearMeteo");
  const resultsEl = document.getElementById("meteoSearchResults");
  const currentEl = document.getElementById("meteoCurrent");
  if (!input || !btnSearch) return;

  const paintCurrent = (extra = "") => {
    const cfg = loadMeteoConfig();
    if (!cfg) {
      currentEl.textContent = extra || "Aucune ville configurée.";
      btnTest.style.display = "none";
      btnClear.style.display = "none";
      return;
    }
    currentEl.textContent = `Actuel : ${cfg.name || "Position"} (${cfg.lat}, ${cfg.lon})${extra ? " — " + extra : ""}`;
    btnTest.style.display = "";
    btnClear.style.display = "";
  };

  const applyLocation = async (loc) => {
    saveMeteoConfig(loc);
    resultsEl.innerHTML = "";
    input.value = loc.name || "";
    paintCurrent("vérification…");
    renderMeteoWidget(true);
    renderRunningBox(DATA.sessions.filter(isOpenSession), runningHooks());
    renderPillars();
    try {
      const w = await fetchOutdoorWeather(loc);
      paintCurrent(`${w.icon} ${fmtFrNum(w.temp, 1)} °C (${w.label})`);
    } catch (e) {
      paintCurrent("erreur : " + e.message);
    }
  };

  const doSearch = async () => {
    const q = input.value.trim();
    if (q.length < 2) { currentEl.textContent = "Saisis au moins 2 lettres."; return; }
    btnSearch.disabled = true;
    resultsEl.innerHTML = `<span class="hint">Recherche…</span>`;
    try {
      const list = await geocodeCity(q);
      if (!list.length) {
        resultsEl.innerHTML = `<span class="hint">Aucune ville trouvée pour « ${escapeHtml(q)} ».</span>`;
        return;
      }
      resultsEl.innerHTML = "";
      list.forEach((loc) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "meteo-result-btn";
        b.textContent = `${loc.name} (${loc.lat.toFixed(2)}, ${loc.lon.toFixed(2)})`;
        b.addEventListener("click", () => applyLocation(loc));
        resultsEl.appendChild(b);
      });
    } catch (e) {
      resultsEl.innerHTML = `<span class="temps-status error">Recherche impossible : ${escapeHtml(e.message)}</span>`;
    } finally {
      btnSearch.disabled = false;
    }
  };

  btnSearch.addEventListener("click", doSearch);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSearch(); } });

  btnGeo.addEventListener("click", () => {
    if (!navigator.geolocation) { currentEl.textContent = "Géolocalisation indisponible."; return; }
    btnGeo.disabled = true;
    currentEl.textContent = "Localisation en cours…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        btnGeo.disabled = false;
        applyLocation({ name: "Ma position", lat: pos.coords.latitude, lon: pos.coords.longitude });
      },
      (err) => {
        btnGeo.disabled = false;
        currentEl.textContent = "Géolocalisation refusée (" + err.message + ").";
      },
      { timeout: 10000 },
    );
  });

  btnTest.addEventListener("click", async () => {
    btnTest.disabled = true;
    paintCurrent("lecture Open-Meteo…");
    try {
      const w = await fetchOutdoorWeather();
      paintCurrent(`${w.icon} ${fmtFrNum(w.temp, 1)} °C (${w.label})`);
      renderMeteoWidget(true);
    } catch (e) {
      paintCurrent("erreur : " + e.message);
    } finally {
      btnTest.disabled = false;
    }
  });

  btnClear.addEventListener("click", () => {
    saveMeteoConfig(null);
    input.value = "";
    resultsEl.innerHTML = "";
    paintCurrent();
    renderMeteoWidget(true);
    renderRunningBox(DATA.sessions.filter(isOpenSession), runningHooks());
    renderPillars();
  });

  const cfg = loadMeteoConfig();
  if (cfg && cfg.name) input.value = cfg.name;
  paintCurrent();
}

function initSettings() {
  const capInput = document.getElementById("capaciteInput");
  capInput.value = SETTINGS.capacite;
  capInput.addEventListener("change", () => {
    SETTINGS.capacite = Math.max(1, Number(capInput.value) || 20);
    saveSettings(SETTINGS);
    renderGauge();
  });

  const seuilInput = document.getElementById("seuilNettoyageInput");
  seuilInput.value = SETTINGS.seuilNettoyage || "";
  seuilInput.addEventListener("change", () => {
    SETTINGS.seuilNettoyage = Math.max(0, Number(seuilInput.value) || 0);
    saveSettings(SETTINGS);
    renderPillars();
  });

  initMeteoSettings();
  document.getElementById("btnExportExcel").addEventListener("click", exportExcel);

  const btnResetAll = document.getElementById("btnResetAll");
  btnResetAll.addEventListener("click", async () => {
    if (btnResetAll.disabled) return;
    if (!confirm("Supprimer DÉFINITIVEMENT toutes les sessions, achats et relevés de stock ? Action irréversible.")) return;
    if (!confirm("Confirme une deuxième fois : tout supprimer ?")) return;
    btnResetAll.disabled = true;
    try {
      const results = await Promise.all([
        db.from("sessions").delete().neq("id", "00000000-0000-0000-0000-000000000000"),
        db.from("achats").delete().neq("id", "00000000-0000-0000-0000-000000000000"),
        db.from("stock").delete().neq("id", "00000000-0000-0000-0000-000000000000"),
      ]);
      const err = results.find((r) => r.error)?.error;
      if (err) {
        console.error(err);
        showSyncStatus("Erreur lors de la réinitialisation.", true);
      } else {
        showToast("Données supprimées");
      }
      await reloadAll();
    } finally {
      btnResetAll.disabled = false;
    }
  });
}

function exportExcel() {
  const sessionsRows = DATA.sessions.map((s) => {
    const ext = parseSessionOutdoorTemps(s);
    return {
      "Date": fmtDate(s.date), "Allumage": s.allumage, "Arrêt": s.arret,
      "Durée": s.duree_label || s.duree_h, "Puissance": s.puissance, "Temp. demandée": s.temp_demandee,
      "Temp. ambiante bas": s.temp_ambiante_bas, "Temp. ambiante O": s.temp_ambiante_o,
      "Temp. ambiante Z": s.temp_ambiante_z, "Temp. ambiante N": s.temp_ambiante_n,
      "Temp. arrêt bas": s.temp_arret_bas, "Temp. arrêt O": s.temp_arret_o,
      "Temp. arrêt Z": s.temp_arret_z, "Temp. arrêt N": s.temp_arret_n,
      "Temp. ext. Sud début": ext.sudDebut, "Temp. ext. Sud arrêt": ext.sudArret,
      "Temp. ext. Nord début": ext.nordDebut, "Temp. ext. Nord arrêt": ext.nordArret,
      "Nettoyage": s.nettoyage ? "Oui" : "", "Charge": s.charge ? "Oui" : "", "Commentaires": ext.cleanComment || "",
    };
  });
  const achatsRows = DATA.achats.map((a) => ({
    "Date": fmtDate(a.date), "Magasin": a.magasin, "Marque": a.marque,
    "Nombre de sacs": a.nb_sacs, "Prix/sac": a.prix_sac, "Prix total": a.prix_total, "Note": a.note || "",
  }));
  const stockRows = DATA.stock.map((s) => ({ "Date": fmtDate(s.date), "Stock (sacs)": s.stock_sacs }));

  if (typeof XLSX !== "undefined") {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sessionsRows), "Sessions");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(achatsRows), "Achats");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(stockRows), "Stock");
    XLSX.writeFile(wb, `poele-carnet-${todayISO()}.xlsx`);
    showToast("Export Excel téléchargé ✓");
    return;
  }

  // Fallback CSV si hors-ligne
  const cols = Object.keys(sessionsRows[0] || { Date: "" });
  const csv = [cols.join(";"), ...sessionsRows.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/"/g, '""')}"`).join(";"))].join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `poele-sessions-${todayISO()}.csv`;
  a.click();
  showToast("Export CSV téléchargé ✓");
}

/* ---------------- Onglet Sondes en direct (6 capteurs SwitchBot) ---------------- */

const SONDES_STATE = {
  loading: false,
  lastFetchTs: 0,
  error: null,
  details: null, // { values, humidity, battery, unmatched, fetchedAt }
};

const SONDES_SPEC_SUD = [
  { k: "bas", label: "Bas / Salon", cssVar: "--room-bas", kind: "indoor", facade: "sud" },
  { k: "o", label: "Chambre O", cssVar: "--room-o", kind: "indoor", facade: "sud" },
  { k: "n", label: "Chambre N", cssVar: "--room-n", kind: "indoor", facade: "sud" },
  { k: "ext_sud", label: "Extérieur Sud", cssVar: "--brass", kind: "outdoor", facade: "sud" },
];

const SONDES_SPEC_NORD = [
  { k: "z", label: "Chambre Z", cssVar: "--room-z", kind: "indoor", facade: "nord" },
  { k: "ext_nord", label: "Extérieur Nord", cssVar: "--slate", kind: "outdoor", facade: "nord" },
];

function getLastRecordedSensorSnapshot() {
  const sorted = sortSessionsDesc(DATA.sessions);
  const snap = { bas: null, o: null, n: null, z: null, ext_sud: null, ext_nord: null };
  for (const s of sorted) {
    const ext = parseSessionOutdoorTemps(s);
    if (snap.bas === null) snap.bas = tempVal(s.temp_arret_bas) ?? tempVal(s.temp_ambiante_bas);
    if (snap.o === null) snap.o = tempVal(s.temp_arret_o) ?? tempVal(s.temp_ambiante_o);
    if (snap.n === null) snap.n = tempVal(s.temp_arret_n) ?? tempVal(s.temp_ambiante_n);
    if (snap.z === null) snap.z = tempVal(s.temp_arret_z) ?? tempVal(s.temp_ambiante_z);
    if (snap.ext_sud === null) snap.ext_sud = ext.sudArret ?? ext.sudDebut;
    if (snap.ext_nord === null) snap.ext_nord = ext.nordArret ?? ext.nordDebut;
    if (Object.values(snap).every((v) => v !== null)) break;
  }
  return snap;
}

function renderSondeCardHtml(spec, vals, hums, bats, lastSnap, targetTemp) {
  const v = vals[spec.k];
  const h = hums ? hums[spec.k] : null;
  const b = bats ? bats[spec.k] : null;
  const prev = lastSnap[spec.k];

  const isOutdoor = spec.kind === "outdoor";
  const cardCls = "sonde-card" + (isOutdoor ? (spec.facade === "sud" ? " is-outdoor-sud" : " is-outdoor-nord") : "");
  const badgeCls = isOutdoor ? (spec.facade === "sud" ? "pill brass" : "pill slate") : "pill";
  const badgeLabel = isOutdoor ? "Extérieur" : "Intérieur";

  // Barre visuelle : intérieur 14°..25°, extérieur -5°..20°
  const minR = isOutdoor ? -5 : 14;
  const maxR = isOutdoor ? 20 : 25;
  const pct = v !== null && v !== undefined ? Math.max(4, Math.min(100, Math.round(((v - minR) / (maxR - minR)) * 100))) : 0;
  const tickPct = (!isOutdoor && targetTemp !== null)
    ? Math.max(0, Math.min(100, Math.round(((targetTemp - minR) / (maxR - minR)) * 100)))
    : null;

  const extras = [];
  if (h !== null && h !== undefined) extras.push(`💧 ${Math.round(h)}%`);
  if (b !== null && b !== undefined) extras.push(`🔋 ${Math.round(b)}%`);

  const footRows = [];
  if (!isOutdoor) {
    const extKey = spec.facade === "sud" ? "ext_sud" : "ext_nord";
    const extVal = vals[extKey];
    if (v !== null && extVal !== null && extVal !== undefined) {
      const diffExt = Number((v - extVal).toFixed(1));
      footRows.push([`vs Ext. ${spec.facade === "sud" ? "Sud" : "Nord"}`, `${diffExt >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(diffExt), 1)} °C`]);
    }
    if (v !== null && targetTemp !== null) {
      const diffT = Number((v - targetTemp).toFixed(1));
      footRows.push([`vs Consigne (${fmtFrNum(targetTemp, 1)}°)`, `${diffT >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(diffT), 1)} °C`]);
    }
  } else {
    const otherKey = spec.facade === "sud" ? "ext_nord" : "ext_sud";
    const otherLabel = spec.facade === "sud" ? "vs Ext. Nord" : "vs Ext. Sud";
    const otherVal = vals[otherKey];
    if (v !== null && otherVal !== null && otherVal !== undefined) {
      const d = Number((v - otherVal).toFixed(1));
      footRows.push([otherLabel, `${d >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(d), 1)} °C`]);
    }
  }
  if (prev !== null) {
    const diffPrev = v !== null ? Number((v - prev).toFixed(1)) : null;
    const prevTxt = diffPrev !== null
      ? `${fmtFrNum(prev, 1)}° (${diffPrev >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(diffPrev), 1)}°)`
      : `${fmtFrNum(prev, 1)}°`;
    footRows.push(["Dernière session", prevTxt]);
  }

  return `
    <article class="${cardCls}">
      <div class="sonde-head">
        <span class="sonde-name"><span class="room-swatch" style="background:var(${spec.cssVar});"></span>${escapeHtml(spec.label)}</span>
        <span class="${badgeCls}">${badgeLabel}</span>
      </div>
      <div class="sonde-reading">
        <div class="sonde-temp${v === null || v === undefined ? " is-empty" : ""}">${v !== null && v !== undefined ? `${escapeHtml(fmtFrNum(v, 1))}<span class="deg">°C</span>` : "—"}</div>
        ${extras.length ? `<div class="sonde-extras">${extras.map((e) => `<span>${escapeHtml(e)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="sonde-meter" title="${isOutdoor ? "Plage −5° à 20°" : "Plage confort 14° à 25°"}">
        <div class="sonde-meter-fill" style="width:${pct}%; background:var(${spec.cssVar});"></div>
        ${tickPct !== null ? `<span class="sonde-target-tick" style="left:${tickPct}%;" title="Consigne ${fmtFrNum(targetTemp, 1)} °C"></span>` : ""}
      </div>
      <div class="sonde-foot">
        ${footRows.length
          ? footRows.map(([k, val]) => `<div class="sonde-foot-row"><span>${escapeHtml(k)}</span><span class="sonde-foot-val">${escapeHtml(val)}</span></div>`).join("")
          : `<div class="sonde-foot-row"><span>En attente de relevé</span><span class="sonde-foot-val">—</span></div>`}
      </div>
    </article>
  `;
}

function renderSondesPanel() {
  const sumEl = document.getElementById("sondesSummary");
  const sudGrid = document.getElementById("sondesGridSud");
  const nordGrid = document.getElementById("sondesGridNord");
  const tsEl = document.getElementById("sondesTimestamp");
  const errEl = document.getElementById("sondesError");
  const btnSess = document.getElementById("btnSessionFromSondes");
  const unmWrap = document.getElementById("sondesUnmatchedWrap");
  const unmList = document.getElementById("sondesUnmatchedList");
  if (!sumEl || !sudGrid || !nordGrid) return;

  const details = SONDES_STATE.details;
  const lastSnap = getLastRecordedSensorSnapshot();
  const live = !!details;
  const vals = live ? details.values : lastSnap;
  const hums = live ? details.humidity : {};
  const bats = live ? details.battery : {};
  const lastSet = getLastSessionSettingsLocal();
  const targetTemp = lastSet && lastSet.temp_demandee !== null ? Number(lastSet.temp_demandee) : null;

  if (errEl) {
    if (SONDES_STATE.error) {
      errEl.style.display = "block";
      errEl.textContent = "Lecture SwitchBot impossible : " + SONDES_STATE.error + " — affichage des dernières valeurs enregistrées.";
    } else {
      errEl.style.display = "none";
    }
  }

  if (tsEl) {
    if (SONDES_STATE.loading) {
      tsEl.textContent = "Lecture des capteurs…";
    } else if (details && details.fetchedAt) {
      const d = details.fetchedAt;
      tsEl.textContent = `Direct · ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    } else {
      tsEl.textContent = "Dernières valeurs de session";
    }
  }

  const hasLiveVals = live && Object.values(details.values).some((v) => v !== null);
  if (btnSess) btnSess.style.display = hasLiveVals ? "" : "none";

  // KPIs de synthèse
  const inVals = [vals.bas, vals.o, vals.n, vals.z].filter((v) => v !== null && v !== undefined);
  const inAvg = avgOf(inVals);
  const extSud = vals.ext_sud;
  const extNord = vals.ext_nord;
  const extVals = [extSud, extNord].filter((v) => v !== null && v !== undefined);
  const extAvg = avgOf(extVals);
  const diffSN = (extSud !== null && extNord !== null) ? Number((extSud - extNord).toFixed(1)) : null;
  const diffInOut = (inAvg !== null && extAvg !== null) ? Number((inAvg - extAvg).toFixed(1)) : null;

  const sudInVals = [vals.bas, vals.o, vals.n].filter((v) => v !== null && v !== undefined);
  const sudInAvg = avgOf(sudInVals);
  const sudBadge = document.getElementById("sondesSudBadge");
  if (sudBadge) {
    sudBadge.textContent = sudInAvg !== null
      ? `Moy. pièces ${fmtFrNum(sudInAvg, 1)} °C${extSud !== null ? " · Ext. " + fmtFrNum(extSud, 1) + "°" : ""}`
      : "—";
  }
  const nordBadge = document.getElementById("sondesNordBadge");
  if (nordBadge) {
    nordBadge.textContent = vals.z !== null
      ? `Ch. Z ${fmtFrNum(vals.z, 1)} °C${extNord !== null ? " · Ext. " + fmtFrNum(extNord, 1) + "°" : ""}`
      : "—";
  }

  sumEl.innerHTML = `
    <div class="sondes-kpi">
      <div class="sondes-kpi-label">Moyenne intérieure</div>
      <div class="sondes-kpi-val accent">${inAvg !== null ? `${fmtFrNum(inAvg, 1)} °C` : "—"}</div>
      <div class="sondes-kpi-sub">${inVals.length ? `${inVals.length}/4 pièces${targetTemp !== null ? ` · consigne ${fmtFrNum(targetTemp, 1)}°` : ""}` : "Aucune sonde intérieure"}</div>
    </div>
    <div class="sondes-kpi">
      <div class="sondes-kpi-label">Extérieur Sud / Nord</div>
      <div class="sondes-kpi-val brass">${extSud !== null || extNord !== null ? `${extSud !== null ? fmtFrNum(extSud, 1) + "°" : "—"} / ${extNord !== null ? fmtFrNum(extNord, 1) + "°" : "—"}` : "—"}</div>
      <div class="sondes-kpi-sub">${diffSN !== null ? `Écart Sud ${diffSN >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(diffSN), 1)} °C vs Nord` : "2 thermomètres extérieurs"}</div>
    </div>
    <div class="sondes-kpi">
      <div class="sondes-kpi-label">Écart intérieur / extérieur</div>
      <div class="sondes-kpi-val slate">${diffInOut !== null ? `${diffInOut >= 0 ? "+" : "−"}${fmtFrNum(Math.abs(diffInOut), 1)} °C` : "—"}</div>
      <div class="sondes-kpi-sub">${live ? "Mesure en direct SwitchBot" : "Basé sur la dernière session"}</div>
    </div>
  `;

  sudGrid.innerHTML = SONDES_SPEC_SUD.map((sp) => renderSondeCardHtml(sp, vals, hums, bats, lastSnap, targetTemp)).join("");
  nordGrid.innerHTML = SONDES_SPEC_NORD.map((sp) => renderSondeCardHtml(sp, vals, hums, bats, lastSnap, targetTemp)).join("");

  if (unmWrap && unmList) {
    const unm = (details && details.unmatched) ? details.unmatched : [];
    if (unm.length) {
      unmWrap.style.display = "block";
      unmList.innerHTML = unm.map((u) => `<span class="pill mono">${escapeHtml(u.name || "Sonde")}${u.temperature !== undefined && u.temperature !== null ? " · " + fmtFrNum(u.temperature, 1) + "°" : ""}</span>`).join("");
    } else {
      unmWrap.style.display = "none";
    }
  }

  renderSondesHourlyChart();
}

/* ---------------- Graphique horaire des sondes (24h / 48h / 7j) ---------------- */

const SONDES_HIST_KEY = "poele_sondes_history_v1";
const ALL_SONDES_SERIES = [
  { k: "bas", label: "Salon", cssVar: "--room-bas", kind: "indoor", dashed: false },
  { k: "o", label: "Ch. O", cssVar: "--room-o", kind: "indoor", dashed: false },
  { k: "n", label: "Ch. N", cssVar: "--room-n", kind: "indoor", dashed: false },
  { k: "z", label: "Ch. Z", cssVar: "--room-z", kind: "indoor", dashed: false },
  { k: "ext_sud", label: "Ext. Sud", cssVar: "--brass", kind: "outdoor", dashed: true },
  { k: "ext_nord", label: "Ext. Nord", cssVar: "--slate", kind: "outdoor", dashed: true },
];

const HOURLY_STATE = {
  rangeHours: 24,
  scope: "all", // "all" | "indoor" | "outdoor"
  hidden: new Set(),
  dbPoints: [],
  dbChecked: false,
  dbSupported: null,
};

function loadLocalSondesHistory() {
  try {
    const raw = localStorage.getItem(SONDES_HIST_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    const cutoff = Date.now() - 8 * 86400000;
    return Array.isArray(arr) ? arr.filter((p) => p && isFinite(p.ts) && p.ts >= cutoff) : [];
  } catch (e) {
    return [];
  }
}

function recordLocalSondesPoint(vals, ts = Date.now()) {
  if (!vals || !Object.values(vals).some((v) => v !== null && v !== undefined)) return;
  const arr = loadLocalSondesHistory();
  const last = arr[arr.length - 1];
  const sameWindow = last && (ts - last.ts) < 10 * 60000;
  const point = {
    ts,
    bas: tempVal(vals.bas), o: tempVal(vals.o), n: tempVal(vals.n), z: tempVal(vals.z),
    ext_sud: tempVal(vals.ext_sud), ext_nord: tempVal(vals.ext_nord),
  };
  if (sameWindow) arr[arr.length - 1] = point;
  else arr.push(point);
  try {
    localStorage.setItem(SONDES_HIST_KEY, JSON.stringify(arr.slice(-500)));
  } catch (e) {}
}

function isMissingSondesLogError(err) {
  if (!err) return false;
  const msg = `${err.code || ""} ${err.message || ""} ${err.details || ""} ${err.status || ""}`;
  return /42P01|PGRST205|404|sondes_log/i.test(msg);
}

async function fetchSondesLogFromDb() {
  if (HOURLY_STATE.dbSupported === false) return;
  try {
    const sinceIso = new Date(Date.now() - 7.5 * 86400000).toISOString();
    const { data, error } = await db
      .from("sondes_log")
      .select("measured_at,bas,o,n,z,ext_sud,ext_nord")
      .gte("measured_at", sinceIso)
      .order("measured_at", { ascending: true })
      .limit(1000);
    if (error) {
      if (isMissingSondesLogError(error)) HOURLY_STATE.dbSupported = false;
      return;
    }
    HOURLY_STATE.dbSupported = true;
    HOURLY_STATE.dbPoints = (data || []).map((r) => ({
      ts: new Date(r.measured_at).getTime(),
      bas: tempVal(r.bas), o: tempVal(r.o), n: tempVal(r.n), z: tempVal(r.z),
      ext_sud: tempVal(r.ext_sud), ext_nord: tempVal(r.ext_nord),
    })).filter((p) => isFinite(p.ts));
  } catch (e) {
    // silencieux si table optionnelle absente
  } finally {
    HOURLY_STATE.dbChecked = true;
  }
}

async function saveSondesLogPoint(vals) {
  if (HOURLY_STATE.dbSupported !== true) return;
  try {
    const payload = {
      measured_at: new Date().toISOString(),
      bas: tempVal(vals.bas), o: tempVal(vals.o), n: tempVal(vals.n), z: tempVal(vals.z),
      ext_sud: tempVal(vals.ext_sud), ext_nord: tempVal(vals.ext_nord),
    };
    const { error } = await db.from("sondes_log").insert(payload);
    if (!error) {
      HOURLY_STATE.dbPoints.push(Object.assign({ ts: Date.now() }, payload));
    }
  } catch (e) {}
}

function sessionTimestampMs(dateIso, hhmm, addDayIfBeforeStart = false, startHhmm = null) {
  const hm = fmtHHMM(hhmm);
  if (!dateIso || !hm) return null;
  const dt = new Date(`${dateIso}T${hm}:00`);
  if (isNaN(dt.getTime())) return null;
  if (addDayIfBeforeStart && startHhmm) {
    const shm = fmtHHMM(startHhmm);
    if (shm && hm < shm) dt.setDate(dt.getDate() + 1);
  }
  return dt.getTime();
}

function collectHourlySondesPoints(rangeHours) {
  const now = Date.now();
  const minTs = now - rangeHours * 3600000;
  const rawPoints = [];

  // 1. Points issus de la table Supabase sondes_log (si créée)
  HOURLY_STATE.dbPoints.forEach((p) => { if (p.ts >= minTs && p.ts <= now + 60000) rawPoints.push(p); });

  // 2. Cache local des relevés directs SwitchBot
  loadLocalSondesHistory().forEach((p) => { if (p.ts >= minTs && p.ts <= now + 60000) rawPoints.push(p); });

  // 3. Points horodatés des sessions (allumage + arrêt)
  DATA.sessions.forEach((s) => {
    const ext = parseSessionOutdoorTemps(s);
    const tsStart = sessionTimestampMs(s.date, s.allumage);
    if (tsStart && tsStart >= minTs && tsStart <= now + 60000) {
      const p = {
        ts: tsStart,
        bas: tempVal(s.temp_ambiante_bas), o: tempVal(s.temp_ambiante_o),
        n: tempVal(s.temp_ambiante_n), z: tempVal(s.temp_ambiante_z),
        ext_sud: ext.sudDebut, ext_nord: ext.nordDebut,
      };
      if (Object.keys(p).some((k) => k !== "ts" && p[k] !== null)) rawPoints.push(p);
    }
    const tsStop = sessionTimestampMs(s.date, s.arret, true, s.allumage);
    if (tsStop && tsStop >= minTs && tsStop <= now + 60000) {
      const p = {
        ts: tsStop,
        bas: tempVal(s.temp_arret_bas), o: tempVal(s.temp_arret_o),
        n: tempVal(s.temp_arret_n), z: tempVal(s.temp_arret_z),
        ext_sud: ext.sudArret, ext_nord: ext.nordArret,
      };
      if (Object.keys(p).some((k) => k !== "ts" && p[k] !== null)) rawPoints.push(p);
    }
  });

  // 4. Relevé en direct courant s'il vient d'être lu
  if (SONDES_STATE.details && SONDES_STATE.details.fetchedAt) {
    const ts = SONDES_STATE.details.fetchedAt.getTime();
    const v = SONDES_STATE.details.values;
    if (ts >= minTs && Object.values(v).some((x) => x !== null)) {
      rawPoints.push({
        ts,
        bas: tempVal(v.bas), o: tempVal(v.o), n: tempVal(v.n), z: tempVal(v.z),
        ext_sud: tempVal(v.ext_sud), ext_nord: tempVal(v.ext_nord),
      });
    }
  }

  rawPoints.sort((a, b) => a.ts - b.ts);

  // Fusionne les points à moins de 5 min d'intervalle
  const merged = [];
  rawPoints.forEach((p) => {
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(p.ts - prev.ts) < 5 * 60000) {
      ALL_SONDES_SERIES.forEach(({ k }) => { if (p[k] !== null && p[k] !== undefined) prev[k] = p[k]; });
      prev.ts = Math.max(prev.ts, p.ts);
    } else {
      merged.push(Object.assign({}, p));
    }
  });
  return merged;
}

function getHeatingIntervals(minTs, maxTs) {
  const bands = [];
  DATA.sessions.forEach((s) => {
    const sTs = sessionTimestampMs(s.date, s.allumage);
    if (!sTs) return;
    const eTs = s.arret ? sessionTimestampMs(s.date, s.arret, true, s.allumage) : Date.now();
    if (!eTs || eTs < minTs || sTs > maxTs) return;
    bands.push([Math.max(minTs, sTs), Math.min(maxTs, eTs)]);
  });
  return bands;
}

function fmtHourTick(ts, rangeHours) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0") + "h";
  if (rangeHours <= 24) return hh;
  const dd = String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
  return rangeHours <= 48 ? `${dd} ${hh}` : dd;
}

function fmtFullTimeFr(ts) {
  const d = new Date(ts);
  const dd = String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0");
  const hm = String(d.getHours()).padStart(2, "0") + "h" + String(d.getMinutes()).padStart(2, "0");
  return `${DAYS_SHORT[d.getDay()]} ${dd} · ${hm}`;
}

function activeHourlySeries() {
  return ALL_SONDES_SERIES.filter((sp) => {
    if (HOURLY_STATE.scope === "indoor" && sp.kind !== "indoor") return false;
    if (HOURLY_STATE.scope === "outdoor" && sp.kind !== "outdoor") return false;
    return !HOURLY_STATE.hidden.has(sp.k);
  });
}

function renderHourlyLegend() {
  const el = document.getElementById("hourlySeriesLegend");
  if (!el) return;
  const pool = ALL_SONDES_SERIES.filter((sp) => {
    if (HOURLY_STATE.scope === "indoor") return sp.kind === "indoor";
    if (HOURLY_STATE.scope === "outdoor") return sp.kind === "outdoor";
    return true;
  });
  el.innerHTML = pool.map((sp) => {
    const off = HOURLY_STATE.hidden.has(sp.k);
    return `<button type="button" class="series-chip${off ? " is-off" : ""}" data-sk="${sp.k}"><span class="room-swatch" style="background:var(${sp.cssVar});"></span>${escapeHtml(sp.label)}</button>`;
  }).join("") + `<span class="series-heat-note"><span class="series-heat-swatch"></span>Poêle en chauffe</span>`;

  el.querySelectorAll(".series-chip[data-sk]").forEach((b) => {
    b.addEventListener("click", () => {
      const k = b.dataset.sk;
      if (HOURLY_STATE.hidden.has(k)) HOURLY_STATE.hidden.delete(k);
      else HOURLY_STATE.hidden.add(k);
      renderSondesHourlyChart();
    });
  });
}

function renderSondesHourlyChart() {
  const wrap = document.getElementById("chartSondesHourly");
  const subEl = document.getElementById("hourlyChartSub");
  if (!wrap) return;

  renderHourlyLegend();

  const rangeHours = HOURLY_STATE.rangeHours;
  const points = collectHourlySondesPoints(rangeHours);
  const series = activeHourlySeries();

  if (subEl) {
    const srcTxt = HOURLY_STATE.dbSupported === true ? "Supabase sondes_log + sessions" : "Relevés directs + horaires des sessions";
    subEl.textContent = `${points.length} relevé${points.length > 1 ? "s" : ""} sur ${rangeHours === 168 ? "7 jours" : rangeHours + " h"} · ${srcTxt}`;
  }

  if (!series.length) {
    renderEmptyChart(wrap, "Active au moins une sonde dans la légende ci-dessus.");
    return;
  }

  const hasAnyVal = points.some((p) => series.some((sp) => p[sp.k] !== null && p[sp.k] !== undefined));
  if (!points.length || !hasAnyVal) {
    wrap.innerHTML = `<div class="chart-empty"><span>Aucun relevé sur les dernières ${rangeHours === 168 ? "7 journées" : rangeHours + " heures"}.${rangeHours < 168 ? ' <button type="button" class="btn secondary sm" id="btnJump7d" style="margin-left:8px;">Voir sur 7 jours</button>' : ""}</span></div>`;
    const jmp = document.getElementById("btnJump7d");
    if (jmp) {
      jmp.addEventListener("click", () => {
        HOURLY_STATE.rangeHours = 168;
        document.querySelectorAll("#hourlyRangeToggle button").forEach((b) => b.classList.toggle("active", Number(b.dataset.hrange) === 168));
        renderSondesHourlyChart();
      });
    }
    return;
  }

  const now = Date.now();
  const tEnd = Math.max(now, points[points.length - 1].ts);
  const tStart = tEnd - rangeHours * 3600000;
  const spanMs = Math.max(3600000, tEnd - tStart);

  let vMin = Infinity, vMax = -Infinity;
  points.forEach((p) => {
    series.forEach((sp) => {
      const v = p[sp.k];
      if (v !== null && v !== undefined) {
        vMin = Math.min(vMin, v);
        vMax = Math.max(vMax, v);
      }
    });
  });
  const yMin = Math.floor(vMin - 1);
  const yMax = Math.ceil(vMax + 1);

  const W = 960, H = 270;
  const pad = { t: 16, r: 20, b: 32, l: 44 };
  const plotW = W - pad.l - pad.r;
  const plotH = H - pad.t - pad.b;

  const xOfTs = (ts) => pad.l + ((ts - tStart) / spanMs) * plotW;
  const yOf = (v) => pad.t + plotH - ((v - yMin) / Math.max(0.5, yMax - yMin)) * plotH;

  // Grille Y
  let gridHtml = "";
  const ySteps = 4;
  for (let s = 0; s <= ySteps; s++) {
    const val = yMin + ((yMax - yMin) * s) / ySteps;
    const y = yOf(val);
    gridHtml += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    gridHtml += `<text x="${pad.l - 8}" y="${y + 4}" text-anchor="end" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${Math.round(val)}°</text>`;
  }

  // Ligne 0 °C de repère si visible
  if (yMin < 0 && yMax > 0) {
    const y0 = yOf(0);
    gridHtml += `<line x1="${pad.l}" y1="${y0}" x2="${W - pad.r}" y2="${y0}" stroke="var(--slate-border)" stroke-width="1" stroke-dasharray="4 4"/>`;
  }

  // Bandes de chauffe du poêle
  const heatBands = getHeatingIntervals(tStart, tEnd);
  const bandsHtml = heatBands.map(([a, b]) => {
    const x1 = xOfTs(a), x2 = Math.max(x1 + 2, xOfTs(b));
    return `<rect x="${x1.toFixed(1)}" y="${pad.t}" width="${(x2 - x1).toFixed(1)}" height="${plotH}" fill="var(--ember)" fill-opacity="0.10" rx="2"/>`;
  }).join("");

  // Axe X horaire (7 repères réguliers)
  let xAxisHtml = "";
  const xTicks = 6;
  for (let i = 0; i <= xTicks; i++) {
    const ts = tStart + (spanMs * i) / xTicks;
    const x = xOfTs(ts);
    xAxisHtml += `<line x1="${x.toFixed(1)}" y1="${pad.t}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="var(--chart-grid)" stroke-width="1" stroke-opacity="0.55"/>`;
    xAxisHtml += `<text x="${x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="var(--chart-axis)" font-family="var(--font-mono)" font-size="11">${escapeHtml(fmtHourTick(ts, rangeHours))}</text>`;
  }

  // Courbes & points par sonde active
  const cs = getComputedStyle(document.documentElement);
  let pathsHtml = "";
  let dotsHtml = "";

  series.forEach((sp) => {
    const color = cs.getPropertyValue(sp.cssVar).trim() || "#e8622c";
    const pts = [];
    points.forEach((p) => {
      if (p[sp.k] !== null && p[sp.k] !== undefined) {
        pts.push([xOfTs(p.ts), yOf(p[sp.k])]);
      }
    });
    if (!pts.length) return;
    if (pts.length > 1) {
      const d = pts.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join(" ");
      pathsHtml += `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sp.dashed ? 1.9 : 2.2}" ${sp.dashed ? 'stroke-dasharray="5 4"' : ""} stroke-linecap="round" stroke-linejoin="round"/>`;
    }
    const showDots = pts.length <= 45;
    if (showDots) {
      pts.forEach((pt) => {
        dotsHtml += `<circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="3.1" fill="${color}" stroke="var(--surface)" stroke-width="1.2"/>`;
      });
    }
  });

  wrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Graphique horaire des sondes">
      ${bandsHtml}
      ${gridHtml}
      ${xAxisHtml}
      ${pathsHtml}
      ${dotsHtml}
      <line class="hover-guide" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="var(--border-strong)" stroke-width="1" stroke-dasharray="3 3" style="display:none"/>
      <rect class="hit-area" x="${pad.l}" y="${pad.t}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>
    </svg>
  `;

  const svg = wrap.querySelector("svg");
  const guide = svg.querySelector(".hover-guide");
  const hit = svg.querySelector(".hit-area");
  const tt = createTooltip(wrap);

  hit.addEventListener("mousemove", (e) => {
    const rect = wrap.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const hoverTs = tStart + ((relX - pad.l) / plotW) * spanMs;
    // Point le plus proche dans le temps
    let best = points[0], bestDist = Infinity;
    points.forEach((p) => {
      const dist = Math.abs(p.ts - hoverTs);
      if (dist < bestDist) { bestDist = dist; best = p; }
    });
    const gx = xOfTs(best.ts);
    guide.setAttribute("x1", gx);
    guide.setAttribute("x2", gx);
    guide.style.display = "";

    const isHeating = heatBands.some(([a, b]) => best.ts >= a && best.ts <= b);
    const rows = [];
    series.forEach((sp) => {
      const v = best[sp.k];
      if (v !== null && v !== undefined) {
        rows.push(`<div class="tt-row"><span style="color:var(${sp.cssVar});">●</span> ${escapeHtml(sp.label)} : ${fmtFrNum(v, 1)} °C</div>`);
      }
    });
    tt.innerHTML = `<div class="tt-title">${escapeHtml(fmtFullTimeFr(best.ts))}${isHeating ? " · 🔥 En chauffe" : ""}</div>${rows.join("")}`;
    const pxX = (gx / W) * rect.width;
    tt.style.left = `${Math.max(88, Math.min(rect.width - 88, pxX))}px`;
    tt.style.top = `42px`;
    tt.classList.add("show");
  });

  hit.addEventListener("mouseleave", () => {
    guide.style.display = "none";
    tt.classList.remove("show");
  });
}

async function refreshSondes(manual = true) {
  if (SONDES_STATE.loading) return;
  const btn = document.getElementById("btnRefreshSondes");
  SONDES_STATE.loading = true;
  SONDES_STATE.error = null;
  if (btn) { btn.disabled = true; btn.textContent = "Lecture…"; }
  renderSondesPanel();
  try {
    const [res] = await Promise.all([
      fetchTemperatures(),
      HOURLY_STATE.dbChecked ? Promise.resolve() : fetchSondesLogFromDb(),
    ]);
    SONDES_STATE.details = extractSensorDetails(res);
    SONDES_STATE.lastFetchTs = Date.now();
    recordLocalSondesPoint(SONDES_STATE.details.values, SONDES_STATE.lastFetchTs);
    await saveSondesLogPoint(SONDES_STATE.details.values);
    const count = Object.values(SONDES_STATE.details.values).filter((v) => v !== null).length;
    if (manual) showToast(`${count} sonde${count > 1 ? "s" : ""} SwitchBot actualisée${count > 1 ? "s" : ""} ✓`);
  } catch (e) {
    SONDES_STATE.error = e.message || "erreur inconnue";
    if (manual) showToast("Lecture sondes impossible", true);
  } finally {
    SONDES_STATE.loading = false;
    if (btn) { btn.disabled = false; btn.textContent = "📡 Actualiser les sondes"; }
    renderSondesPanel();
  }
}

function initSondes() {
  const btnRefresh = document.getElementById("btnRefreshSondes");
  if (btnRefresh) btnRefresh.addEventListener("click", () => refreshSondes(true));

  const btnSess = document.getElementById("btnSessionFromSondes");
  if (btnSess) {
    btnSess.addEventListener("click", () => {
      openSessionDrawer(null);
      const f = document.getElementById("formSession");
      if (f && SONDES_STATE.details) {
        f.allumage.value = nowHHMM();
        fillTemps(f, "ambiante", SONDES_STATE.details.values);
        f.allumage.dispatchEvent(new Event("input"));
      }
    });
  }

  document.querySelectorAll("#hourlyRangeToggle button[data-hrange]").forEach((btn) => {
    btn.addEventListener("click", () => {
      HOURLY_STATE.rangeHours = Number(btn.dataset.hrange) || 24;
      document.querySelectorAll("#hourlyRangeToggle button").forEach((b) => b.classList.toggle("active", b === btn));
      renderSondesHourlyChart();
    });
  });

  document.querySelectorAll("#hourlyScopeToggle button[data-hscope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      HOURLY_STATE.scope = btn.dataset.hscope || "all";
      HOURLY_STATE.hidden.clear();
      document.querySelectorAll("#hourlyScopeToggle button").forEach((b) => b.classList.toggle("active", b === btn));
      renderSondesHourlyChart();
    });
  });
}

/* ---------------- Initialisation ---------------- */

function runningHooks() {
  return {
    onChanged: reloadAll,
    notify: showToast,
    getLastSettings: getLastSessionSettingsLocal,
  };
}

function renderAll() {
  renderRunningBox(DATA.sessions.filter(isOpenSession), runningHooks());
  renderGauge();
  renderSeasonSelect();
  renderMeteoWidget();
  renderPillars();
  renderMonthFilter();
  renderSessionsList(document.getElementById("searchSessions").value);
  renderBrandsTable();
  renderAchatsTable();
  renderStockTable();
  if (document.getElementById("panel-dashboard").classList.contains("active")) renderCharts();
  if (document.getElementById("panel-sondes") && document.getElementById("panel-sondes").classList.contains("active")) renderSondesPanel();
}

let appStarted = false;

async function startApp() {
  const mn = document.getElementById("mobileNav");
  if (mn) mn.style.display = "";
  if (appStarted) { await reloadAll(); return; }
  appStarted = true;
  SETTINGS = loadSettings();
  document.querySelectorAll('input[name="date"]').forEach((el) => { el.value = todayISO(); });
  initTabs();
  initNowButtons();
  initForms();
  initSondes();
  initHistoryFilters();
  initSeasonFilter();
  initSettings();
  initPeriodToggle();
  window.addEventListener("foyer-theme-change", () => {
    if (document.getElementById("panel-dashboard").classList.contains("active")) renderCharts();
    if (document.getElementById("panel-sondes") && document.getElementById("panel-sondes").classList.contains("active")) renderSondesHourlyChart();
  });
  await reloadAll();
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  initAuthGate(startApp);
});
