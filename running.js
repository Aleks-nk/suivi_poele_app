/* ==========================================================================
   Foyer — Moteur temps réel partagé (index.html & ajouter.html)
   Supporte 4 capteurs intérieurs (Salon, Ch. O, Ch. N côté Sud ; Ch. Z côté Nord)
   + 2 thermomètres extérieurs (Ext. Sud & Ext. Nord) via SwitchBot ou saisie.
   Rétro-compatible avec les anciennes sessions (temp_ext_debut/arret ou [Ext: ...]).
   ========================================================================== */

const THEME_KEY = "poele_theme_v1";
const METEO_KEY = "poele_meteo_v1";

function escapeHtml(v) {
  return String(v ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function fmtHHMM(t) {
  return t ? String(t).slice(0, 5) : "";
}

function fmtFrNum(v, digits = 1) {
  if (v === null || v === undefined || v === "" || isNaN(v)) return "—";
  return Number(v).toFixed(digits).replace(".", ",");
}

function localTodayISO() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function nowHHMM() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function isOpenSession(s) {
  return !!(s && s.allumage && !s.arret);
}

/* ---------------- Thème Clair / Sombre ---------------- */

function getTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === "light" ? "light" : "dark";
}

function applyTheme(theme) {
  const t = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", t);
  localStorage.setItem(THEME_KEY, t);
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.themeChoice === t);
  });
  const toggleBtn = document.getElementById("btnThemeToggle");
  if (toggleBtn) {
    toggleBtn.title = t === "dark" ? "Passer en mode clair (Lin)" : "Passer en mode sombre (Ardoise)";
    toggleBtn.innerHTML = t === "dark"
      ? `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`
      : `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`;
  }
  window.dispatchEvent(new CustomEvent("foyer-theme-change", { detail: { theme: t } }));
}

function initTheme() {
  applyTheme(getTheme());
  const toggleBtn = document.getElementById("btnThemeToggle");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => applyTheme(getTheme() === "dark" ? "light" : "dark"));
  }
  document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.themeChoice));
  });
}

/* ---------------- Chrono live ---------------- */

function elapsedClock(s) {
  const hm = fmtHHMM(s.allumage);
  if (!s.date || !hm) return "";
  const start = new Date(`${s.date}T${hm}:00`);
  const diffSec = Math.floor((Date.now() - start.getTime()) / 1000);
  if (isNaN(diffSec) || diffSec < 0) return "";
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const sec = diffSec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

async function fetchOpenSessions() {
  const { data, error } = await db.from("sessions").select("*")
    .is("arret", null).not("allumage", "is", null)
    .order("date", { ascending: false }).order("allumage", { ascending: false });
  if (error) { console.error(error); return []; }
  return data;
}

async function fetchLastSessionSettings() {
  const { data, error } = await db.from("sessions").select("puissance,temp_demandee,date,allumage,arret,duree_label")
    .order("date", { ascending: false }).order("allumage", { ascending: false, nullsFirst: false }).limit(30);
  if (error || !data) return { puissance: 3, temp_demandee: 21, lastClosed: null };
  const p = data.find((s) => s.puissance !== null && s.puissance !== undefined);
  const t = data.find((s) => s.temp_demandee !== null && s.temp_demandee !== undefined);
  const closed = data.find((s) => s.allumage && s.arret);
  return {
    puissance: p ? Number(p.puissance) : 3,
    temp_demandee: t ? Number(t.temp_demandee) : 21,
    lastClosed: closed || null,
  };
}

/* ---------------- Stock : déduction automatique ---------------- */

async function fetchLatestStock() {
  const { data, error } = await db.from("stock").select("date,stock_sacs,created_at")
    .order("date", { ascending: false }).order("created_at", { ascending: false }).limit(1);
  if (error) throw error;
  return data && data.length ? Number(data[0].stock_sacs) : 0;
}

async function deductOneBagFromStock(date) {
  try {
    const cur = await fetchLatestStock();
    const next = Math.max(0, Number((cur - 1).toFixed(2)));
    const { error } = await db.from("stock").insert({ date: date || localTodayISO(), stock_sacs: next });
    if (error) throw error;
    return { ok: true, newStock: next };
  } catch (error) {
    console.error(error);
    return { ok: false, error };
  }
}

function bindChargeStockOption(chargeBtn, wrapEl, checkboxEl, opts = {}) {
  if (!chargeBtn || !wrapEl || !checkboxEl) return { sync() {} };
  const isDisabled = opts.isDisabled || (() => false);
  const defaultChecked = opts.defaultChecked !== false;

  const sync = (justActivated = false) => {
    const active = chargeBtn.classList.contains("active") && !isDisabled();
    wrapEl.style.display = active ? "flex" : "none";
    if (!active) checkboxEl.checked = false;
    else if (justActivated) checkboxEl.checked = defaultChecked;
  };

  chargeBtn.addEventListener("click", () => {
    setTimeout(() => sync(chargeBtn.classList.contains("active")), 0);
  });

  sync(false);
  return { sync };
}

/* ---------------- Météo extérieure Open-Meteo (optionnelle / bandeau live) ---------------- */

function loadMeteoConfig() {
  try {
    const raw = localStorage.getItem(METEO_KEY);
    if (!raw) return null;
    const cfg = JSON.parse(raw);
    if (cfg && isFinite(cfg.lat) && isFinite(cfg.lon)) return cfg;
  } catch (e) {}
  return null;
}

function saveMeteoConfig(cfg) {
  if (!cfg) { localStorage.removeItem(METEO_KEY); return; }
  localStorage.setItem(METEO_KEY, JSON.stringify({
    name: cfg.name || "",
    lat: Number(Number(cfg.lat).toFixed(4)),
    lon: Number(Number(cfg.lon).toFixed(4)),
  }));
}

function wmoWeatherInfo(code) {
  const c = Number(code);
  if (c === 0) return { icon: "☀️", label: "Ciel dégagé" };
  if (c === 1) return { icon: "🌤️", label: "Peu nuageux" };
  if (c === 2) return { icon: "⛅", label: "Partiellement nuageux" };
  if (c === 3) return { icon: "☁️", label: "Couvert" };
  if (c === 45 || c === 48) return { icon: "☁️", label: "Brouillard" };
  if (c >= 51 && c <= 57) return { icon: "🌦️", label: "Bruine" };
  if (c >= 61 && c <= 67) return { icon: "🌧️", label: "Pluie" };
  if (c >= 71 && c <= 77) return { icon: "❄️", label: "Neige" };
  if (c >= 80 && c <= 82) return { icon: "🌦️", label: "Averses" };
  if (c === 85 || c === 86) return { icon: "🌨️", label: "Averses de neige" };
  if (c >= 95) return { icon: "⛈️", label: "Orage" };
  return { icon: "🌡️", label: "Météo" };
}

async function geocodeCity(query) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=5&language=fr&format=json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return (data.results || []).map((r) => ({
    name: [r.name, r.admin1, r.country_code].filter(Boolean).join(", "),
    lat: r.latitude,
    lon: r.longitude,
  }));
}

async function fetchOutdoorWeather(cfg = loadMeteoConfig()) {
  if (!cfg) throw new Error("Ville non configurée (voir Réglages)");
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(cfg.lat)}&longitude=${encodeURIComponent(cfg.lon)}&current=temperature_2m,weather_code&timezone=auto`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  const cur = data && data.current;
  if (!cur || cur.temperature_2m === undefined || cur.temperature_2m === null) {
    throw new Error("Réponse Open-Meteo invalide");
  }
  const info = wmoWeatherInfo(cur.weather_code);
  return {
    temp: Number(Number(cur.temperature_2m).toFixed(1)),
    code: cur.weather_code,
    icon: info.icon,
    label: info.label,
    name: cfg.name,
  };
}

/* ---------------- Températures extérieures Sud & Nord (colonnes SQL ou balise commentaire) ---------------- */

// Supporte :
// - Colonnes dédiées : temp_ext_sud_debut, temp_ext_sud_arret, temp_ext_nord_debut, temp_ext_nord_arret
// - Anciennes colonnes : temp_ext_debut, temp_ext_arret
// - Balise transparente en fin de commentaires :
//   [Ext S: 4.2° → 1.5° | N: 1.8° → -0.5°]  ou  [Ext: 2.4° → 0.8°]
const EXT_TAG_RE = /(?:\r?\n)?\[Ext(?:\s+([^\]]+)|:\s*([^\]]+))\]\s*$/;
let nativeDualExtColsSupported = null;

function parseRangeStr(str) {
  if (!str) return { debut: null, arret: null };
  const parseT = (s) => {
    if (!s) return null;
    const m = String(s).replace(",", ".").match(/-?\d+(?:\.\d+)?/);
    return m ? Number(m[0]) : null;
  };
  const parts = str.split("→").map((p) => p.trim());
  if (parts.length === 2) return { debut: parseT(parts[0]), arret: parseT(parts[1]) };
  return { debut: parseT(parts[0]), arret: null };
}

function fmtRangePart(debut, arret) {
  const hasD = debut !== null && debut !== undefined && !isNaN(debut);
  const hasA = arret !== null && arret !== undefined && !isNaN(arret);
  if (hasD && hasA) return `${debut}° → ${arret}°`;
  if (hasD) return `${debut}°`;
  if (hasA) return `→ ${arret}°`;
  return "";
}

function parseSessionOutdoorTemps(s) {
  const rawComment = (s && s.commentaires) ? String(s.commentaires) : "";
  const match = rawComment.match(EXT_TAG_RE);

  let tagSud = { debut: null, arret: null };
  let tagNord = { debut: null, arret: null };
  let tagLegacy = { debut: null, arret: null };

  if (match) {
    const dualBody = match[1];
    const legacyBody = match[2];
    if (dualBody) {
      dualBody.split("|").forEach((seg) => {
        const t = seg.trim();
        if (/^S\s*:/i.test(t)) tagSud = parseRangeStr(t.replace(/^S\s*:/i, "").trim());
        else if (/^N\s*:/i.test(t)) tagNord = parseRangeStr(t.replace(/^N\s*:/i, "").trim());
      });
    } else if (legacyBody) {
      tagLegacy = parseRangeStr(legacyBody.trim());
    }
  }

  const toNum = (v) => (v === null || v === undefined || v === "" || isNaN(v) ? null : Number(v));

  const sudDebut = (s && toNum(s.temp_ext_sud_debut) !== null) ? toNum(s.temp_ext_sud_debut) : tagSud.debut;
  const sudArret = (s && toNum(s.temp_ext_sud_arret) !== null) ? toNum(s.temp_ext_sud_arret) : tagSud.arret;
  const nordDebut = (s && toNum(s.temp_ext_nord_debut) !== null) ? toNum(s.temp_ext_nord_debut) : tagNord.debut;
  const nordArret = (s && toNum(s.temp_ext_nord_arret) !== null) ? toNum(s.temp_ext_nord_arret) : tagNord.arret;

  const legDebut = (s && toNum(s.temp_ext_debut) !== null) ? toNum(s.temp_ext_debut) : tagLegacy.debut;
  const legArret = (s && toNum(s.temp_ext_arret) !== null) ? toNum(s.temp_ext_arret) : tagLegacy.arret;

  // Rétro-compatibilité : si aucune valeur Sud/Nord n'existe mais legacy existe, on l'expose aussi dans legacyDebut/legacyArret
  const hasDual = sudDebut !== null || sudArret !== null || nordDebut !== null || nordArret !== null;

  return {
    sudDebut,
    sudArret,
    nordDebut,
    nordArret,
    legacyDebut: hasDual ? null : legDebut,
    legacyArret: hasDual ? null : legArret,
    // Compat helpers
    debut: sudDebut !== null ? sudDebut : (nordDebut !== null ? nordDebut : legDebut),
    arret: sudArret !== null ? sudArret : (nordArret !== null ? nordArret : legArret),
    cleanComment: match ? rawComment.replace(EXT_TAG_RE, "").trim() : rawComment,
  };
}

function buildCommentWithExtTag(cleanComment, { sudDebut, sudArret, nordDebut, nordArret, legacyDebut, legacyArret }) {
  const base = (cleanComment || "").replace(EXT_TAG_RE, "").trim();
  const sPart = fmtRangePart(sudDebut, sudArret);
  const nPart = fmtRangePart(nordDebut, nordArret);
  let tag = "";
  if (sPart || nPart) {
    const segs = [];
    if (sPart) segs.push(`S: ${sPart}`);
    if (nPart) segs.push(`N: ${nPart}`);
    tag = `[Ext ${segs.join(" | ")}]`;
  } else {
    const lPart = fmtRangePart(legacyDebut, legacyArret);
    if (lPart) tag = `[Ext: ${lPart}]`;
  }
  if (!tag) return base || null;
  return base ? `${base}\n${tag}` : tag;
}

function isMissingExtColError(err) {
  if (!err) return false;
  const msg = `${err.code || ""} ${err.message || ""} ${err.details || ""}`;
  return /PGRST204|42703|temp_ext_/i.test(msg);
}

const DUAL_EXT_KEYS = ["temp_ext_sud_debut", "temp_ext_sud_arret", "temp_ext_nord_debut", "temp_ext_nord_arret"];

async function saveSessionWithWeather(action, entry, id = null) {
  const sudDebut = entry.temp_ext_sud_debut ?? null;
  const sudArret = entry.temp_ext_sud_arret ?? null;
  const nordDebut = entry.temp_ext_nord_debut ?? null;
  const nordArret = entry.temp_ext_nord_arret ?? null;
  const legacyDebut = entry.temp_ext_debut ?? null;
  const legacyArret = entry.temp_ext_arret ?? null;

  const hasDualVals = sudDebut !== null || sudArret !== null || nordDebut !== null || nordArret !== null;
  const hasAnyVals = hasDualVals || legacyDebut !== null || legacyArret !== null;

  const exec = (payload) => action === "update"
    ? db.from("sessions").update(payload).eq("id", id)
    : db.from("sessions").insert(payload);

  const stripExt = (obj) => {
    const copy = Object.assign({}, obj);
    DUAL_EXT_KEYS.forEach((k) => delete copy[k]);
    delete copy.temp_ext_debut;
    delete copy.temp_ext_arret;
    return copy;
  };

  if (!hasAnyVals && nativeDualExtColsSupported !== true) {
    return exec(stripExt(entry));
  }

  if (nativeDualExtColsSupported !== false && hasDualVals) {
    const payload = Object.assign({}, entry);
    delete payload.temp_ext_debut;
    delete payload.temp_ext_arret;
    const res = await exec(payload);
    if (!res.error) {
      nativeDualExtColsSupported = true;
      return res;
    }
    if (!isMissingExtColError(res.error)) return res;
    nativeDualExtColsSupported = false;
  }

  // Repli propre dans commentaires (zéro SQL obligatoire)
  const fallback = stripExt(entry);
  fallback.commentaires = buildCommentWithExtTag(fallback.commentaires, {
    sudDebut, sudArret, nordDebut, nordArret, legacyDebut, legacyArret,
  });
  return exec(fallback);
}

// Bouton Open-Meteo (secours pour pré-remplir Ext. Sud / Ext. Nord)
function bindWeatherButton(btn, form) {
  const groupTitle = btn.closest(".field-group-title");
  const scope = btn.closest(".field, .temps-row") || btn.parentElement;
  const status = (groupTitle && groupTitle.nextElementSibling && groupTitle.nextElementSibling.querySelector(".weather-status"))
    || (scope ? scope.querySelector(".weather-status") : null);
  const label = btn.textContent;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Météo…";
    if (status) { status.className = "temps-status weather-status"; status.textContent = ""; }
    try {
      const w = await fetchOutdoorWeather();
      const target = btn.dataset.weather; // "sud_debut", "nord_debut", "sud_arret", "nord_arret", "debut", "arret"
      const targets = target === "debut"
        ? ["temp_ext_sud_debut", "temp_ext_nord_debut"]
        : target === "arret"
          ? ["temp_ext_sud_arret", "temp_ext_nord_arret"]
          : [`temp_ext_${target}`];
      targets.forEach((name) => {
        const inp = form.querySelector(`[name="${name}"]`);
        if (inp) inp.value = w.temp;
      });
      if (status) status.textContent = `${w.icon} ${fmtFrNum(w.temp, 1)} °C (${w.label}${w.name ? " · " + w.name : ""})`;
    } catch (e) {
      if (status) { status.className = "temps-status weather-status error"; status.textContent = e.message; }
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function initWeatherButtons(root) {
  root.querySelectorAll("button[data-weather]").forEach((btn) => bindWeatherButton(btn, btn.closest("form")));
}

function initNowButtons(root = document) {
  root.querySelectorAll("button[data-now]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      if (!input) return;
      input.value = nowHHMM();
      input.dispatchEvent(new Event("input"));
    });
  });
}

/* ---------------- Contrôles tactiles (Puissance & Consigne) ---------------- */

function bindPowerPills(container, input) {
  if (!container || !input) return { sync() {} };
  const pills = container.querySelectorAll(".power-pill[data-p]");
  const sync = () => {
    const val = String(input.value ?? "");
    pills.forEach((p) => p.classList.toggle("active", p.dataset.p === val));
  };
  pills.forEach((p) => {
    p.addEventListener("click", () => {
      input.value = p.dataset.p;
      input.dispatchEvent(new Event("input"));
      sync();
    });
  });
  input.addEventListener("input", sync);
  sync();
  return { sync };
}

function bindTempStepper(container, input) {
  if (!container || !input) return { sync() {} };
  const valEl = container.querySelector(".step-val");
  const btnMinus = container.querySelector("[data-step='-']");
  const btnPlus = container.querySelector("[data-step='+']");
  const sync = () => {
    if (!valEl) return;
    valEl.textContent = input.value !== "" ? `${fmtFrNum(input.value, 1)}°` : "—";
  };
  const step = (delta) => {
    const cur = input.value !== "" && !isNaN(input.value) ? Number(input.value) : 20.5;
    const next = Math.max(10, Math.min(30, Number((cur + delta).toFixed(1))));
    input.value = next;
    input.dispatchEvent(new Event("input"));
    sync();
  };
  if (btnMinus) btnMinus.addEventListener("click", () => step(-0.5));
  if (btnPlus) btnPlus.addEventListener("click", () => step(0.5));
  input.addEventListener("input", sync);
  sync();
  return { sync };
}

/* ---------------- Relevé automatique SwitchBot (4 pièces + 2 extérieurs Sud/Nord) ---------------- */

async function fetchTemperatures() {
  const { data, error } = await db.functions.invoke("switchbot-temperatures");
  if (error) {
    let msg = error.message || "erreur inconnue";
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch (e) {}
    throw new Error(msg);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}

function extractSensorDetails(res) {
  const raw = (res && res.values) ? res.values : {};
  const rawHum = (res && res.humidity) ? res.humidity : {};
  const rawBat = (res && res.battery) ? res.battery : {};
  const pickTemp = (v) => {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "object") return v.temperature !== undefined && v.temperature !== null ? Number(v.temperature) : null;
    return isNaN(v) ? null : Number(v);
  };
  const pickMeta = (v, map, key, prop) => {
    if (v && typeof v === "object" && v[prop] !== undefined && v[prop] !== null) return Number(v[prop]);
    if (map && map[key] !== undefined && map[key] !== null) return Number(map[key]);
    return null;
  };

  const keys = [
    ["bas", ["bas"]],
    ["o", ["o"]],
    ["n", ["n"]],
    ["z", ["z"]],
    ["ext_sud", ["ext_sud", "sud", "extSud"]],
    ["ext_nord", ["ext_nord", "nord", "extNord"]],
  ];

  const values = {};
  const humidity = {};
  const battery = {};

  keys.forEach(([k, aliases]) => {
    let found = null, usedKey = k;
    for (const a of aliases) {
      if (raw[a] !== undefined && raw[a] !== null) { found = raw[a]; usedKey = a; break; }
    }
    values[k] = pickTemp(found);
    humidity[k] = pickMeta(found, rawHum, usedKey, "humidity");
    battery[k] = pickMeta(found, rawBat, usedKey, "battery");
  });

  // Détection automatique dans unmatched[] si la fonction Edge renvoie encore Ext Sud / Ext Nord non mappés
  const unmatched = (res && Array.isArray(res.unmatched)) ? res.unmatched : [];
  const stillUnmatched = [];
  unmatched.forEach((u) => {
    if (!u || !u.name) return;
    const norm = String(u.name).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const t = u.temperature !== undefined && u.temperature !== null ? Number(u.temperature) : null;
    if (values.ext_sud === null && t !== null && /\bsud\b/.test(norm)) {
      values.ext_sud = t;
      if (u.humidity !== undefined && u.humidity !== null) humidity.ext_sud = Number(u.humidity);
      if (u.battery !== undefined && u.battery !== null) battery.ext_sud = Number(u.battery);
    } else if (values.ext_nord === null && t !== null && /\bnord\b/.test(norm)) {
      values.ext_nord = t;
      if (u.humidity !== undefined && u.humidity !== null) humidity.ext_nord = Number(u.humidity);
      if (u.battery !== undefined && u.battery !== null) battery.ext_nord = Number(u.battery);
    } else {
      stillUnmatched.push(u);
    }
  });

  return { values, humidity, battery, unmatched: stillUnmatched, fetchedAt: new Date() };
}

function extractSensorValues(res) {
  return extractSensorDetails(res).values;
}

const TEMP_SENSORS_META = [
  ["bas", "Salon", (prefix) => `temp_${prefix}_bas`],
  ["o", "Ch. O", (prefix) => `temp_${prefix}_o`],
  ["n", "Ch. N", (prefix) => `temp_${prefix}_n`],
  ["z", "Ch. Z", (prefix) => `temp_${prefix}_z`],
  ["ext_sud", "Ext. Sud", (prefix) => (prefix === "arret" ? "temp_ext_sud_arret" : "temp_ext_sud_debut")],
  ["ext_nord", "Ext. Nord", (prefix) => (prefix === "arret" ? "temp_ext_nord_arret" : "temp_ext_nord_debut")],
];

function fillTemps(form, prefix, sensorVals) {
  const filled = [];
  TEMP_SENSORS_META.forEach(([k, label, fieldFn]) => {
    const input = form.querySelector(`[name="${fieldFn(prefix)}"]`);
    const v = sensorVals[k];
    if (input && v !== undefined && v !== null) {
      input.value = v;
      filled.push(`${label} ${fmtFrNum(v, 1)}°`);
    }
  });
  return filled;
}

function bindTempsButton(btn, form) {
  const groupTitle = btn.closest(".field-group-title");
  const status = (groupTitle && groupTitle.nextElementSibling && groupTitle.nextElementSibling.querySelector(".temps-status"))
    || (btn.parentElement && btn.parentElement.querySelector(".temps-status"));
  const label = btn.textContent;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Lecture capteurs…";
    if (status) { status.className = "temps-status"; status.textContent = ""; }
    try {
      const res = await fetchTemperatures();
      const values = extractSensorValues(res);
      const filled = fillTemps(form, btn.dataset.temps, values);
      if (status) {
        if (!filled.length) {
          status.textContent = "Aucun capteur reconnu (Salon, Chambre O/N/Z, Ext Sud, Ext Nord).";
        } else {
          const missing = TEMP_SENSORS_META.filter(([k]) => values[k] === null || values[k] === undefined).map(([, l]) => l);
          let msg = "Relevé : " + filled.join(" · ");
          if (missing.length) msg += " — absent : " + missing.join(", ");
          status.textContent = msg;
        }
      }
    } catch (e) {
      if (status) {
        status.className = "temps-status error";
        status.textContent = "Lecture impossible : " + e.message;
      }
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function initTempButtons(root) {
  root.querySelectorAll("button[data-temps]").forEach((btn) => bindTempsButton(btn, btn.closest("form")));
}

/* ---------------- Console du Foyer (#runningBox) ---------------- */

let runningElapsedTimer = null;

const FLAME_ICON_SVG = `<svg class="flame-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c4.4 0 7-3.2 7-7.2 0-3.2-1.8-6-4.2-8.4-.5 2-1.8 3.2-3 3.4.3-2.6-.7-5.6-3.3-7.8 0 3.3-2 5.4-3.3 7.6C4 11.4 5 15.8 5 15.8 5 19.3 8.1 22 12 22Z"/><path d="M12 22c-1.8 0-3-1.3-3-3.1 0-1.6 1-2.8 2.2-3.9.4 1.1 1.2 1.7 2 1.8.4 1 .8 1.5.8 2.1 0 1.8-.9 3.1-2 3.1Z"/></svg>`;

function renderRunningBox(openSessions, hooks) {
  const box = document.getElementById("runningBox");
  if (!box) return;
  if (box.querySelector(".stop-form")) return;
  if (runningElapsedTimer) { clearInterval(runningElapsedTimer); runningElapsedTimer = null; }
  box.innerHTML = "";
  if (!openSessions.length) {
    box.appendChild(buildQuickStartCard(hooks));
    return;
  }
  openSessions.forEach((s) => box.appendChild(buildRunningCard(s, hooks)));
  runningElapsedTimer = setInterval(() => {
    box.querySelectorAll(".hearth-card[data-date][data-allumage]").forEach((card) => {
      const el = card.querySelector(".hearth-timer");
      if (!el) return;
      const clk = elapsedClock({ date: card.dataset.date, allumage: card.dataset.allumage });
      if (clk) el.textContent = clk;
    });
  }, 1000);
}

function buildQuickStartCard(hooks) {
  const card = document.createElement("div");
  card.className = "hearth-card";
  const last = hooks && typeof hooks.getLastSettings === "function" ? hooks.getLastSettings() : null;
  let chosenP = last && last.puissance !== null && last.puissance !== undefined ? Number(last.puissance) : 3;
  let chosenT = last && last.temp_demandee !== null && last.temp_demandee !== undefined ? Number(last.temp_demandee) : 21;

  const lastClosed = last && last.lastClosed;
  const subParts = [];
  if (lastClosed) {
    subParts.push(`Dernière chauffe : ${fmtDate(lastClosed.date)} (${fmtHHMM(lastClosed.allumage)}–${fmtHHMM(lastClosed.arret)}${lastClosed.duree_label ? " · " + lastClosed.duree_label : ""})`);
  } else {
    subParts.push("Prêt à lancer une session avec relevé automatique des capteurs Sud & Nord");
  }

  card.innerHTML = `
    <div class="hearth-row">
      <div class="hearth-status">
        <div class="hearth-orb">${FLAME_ICON_SVG}</div>
        <div>
          <div class="hearth-title">Foyer au repos</div>
          <div class="hearth-meta">${escapeHtml(subParts.join(" · "))}</div>
          <div class="quick-start-status" aria-live="polite"></div>
        </div>
      </div>
      <div class="hearth-controls">
        <div class="hearth-inline-setting">
          <span class="hearth-inline-label">Puiss.</span>
          <div class="power-pills" role="group" aria-label="Puissance d'allumage">
            ${[1, 2, 3, 4, 5].map((p) => `<button type="button" class="power-pill${p === chosenP ? " active" : ""}" data-qp="${p}">P${p}</button>`).join("")}
          </div>
        </div>
        <div class="hearth-inline-setting">
          <span class="hearth-inline-label">Consigne</span>
          <div class="temp-stepper">
            <button type="button" data-qt="-" aria-label="Baisser la consigne">−</button>
            <span class="step-val" data-qt-val>${escapeHtml(fmtFrNum(chosenT, 1))}°</span>
            <button type="button" data-qt="+" aria-label="Augmenter la consigne">+</button>
          </div>
        </div>
        <button type="button" class="btn btn-quick-start">Allumer le poêle</button>
      </div>
    </div>
  `;

  card.querySelectorAll("[data-qp]").forEach((b) => {
    b.addEventListener("click", () => {
      chosenP = Number(b.dataset.qp);
      card.querySelectorAll("[data-qp]").forEach((x) => x.classList.toggle("active", x === b));
    });
  });

  const tValEl = card.querySelector("[data-qt-val]");
  card.querySelectorAll("[data-qt]").forEach((b) => {
    b.addEventListener("click", () => {
      const delta = b.dataset.qt === "+" ? 0.5 : -0.5;
      chosenT = Math.max(12, Math.min(28, Number((chosenT + delta).toFixed(1))));
      tValEl.textContent = `${fmtFrNum(chosenT, 1)}°`;
    });
  });

  const btn = card.querySelector(".btn-quick-start");
  const statusEl = card.querySelector(".quick-start-status");

  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Allumage…";
    statusEl.className = "quick-start-status";
    statusEl.textContent = "Lecture des capteurs intérieurs & extérieurs (Sud / Nord)…";
    try {
      const meteoCfg = loadMeteoConfig();
      const [tempsRes, weatherRes] = await Promise.allSettled([
        fetchTemperatures(),
        meteoCfg ? fetchOutdoorWeather(meteoCfg) : Promise.resolve(null),
      ]);

      const sensorVals = tempsRes.status === "fulfilled" ? extractSensorValues(tempsRes.value) : {};
      const weather = weatherRes.status === "fulfilled" ? weatherRes.value : null;

      const entry = {
        date: localTodayISO(),
        allumage: nowHHMM(),
        arret: null,
        duree_h: null,
        duree_label: null,
        puissance: chosenP,
        temp_demandee: chosenT,
        temp_ambiante_bas: sensorVals.bas ?? null,
        temp_ambiante_o: sensorVals.o ?? null,
        temp_ambiante_z: sensorVals.z ?? null,
        temp_ambiante_n: sensorVals.n ?? null,
        temp_ext_sud_debut: sensorVals.ext_sud ?? null,
        temp_ext_nord_debut: sensorVals.ext_nord ?? null,
        nettoyage: false,
        charge: false,
        commentaires: null,
      };
      // Si aucun capteur extérieur physique n'a répondu mais Open-Meteo est configuré, repli sur legacy
      if (entry.temp_ext_sud_debut === null && entry.temp_ext_nord_debut === null && weather && weather.temp !== null) {
        entry.temp_ext_debut = weather.temp;
      }

      const { error } = await saveSessionWithWeather("insert", entry);
      if (error) {
        console.error(error);
        statusEl.className = "quick-start-status error";
        statusEl.textContent = "Erreur lors de l'allumage : " + (error.message || "inconnue");
        hooks.notify("Erreur lors de l'allumage", true);
        return;
      }

      const inCount = ["bas", "o", "z", "n"].filter((k) => sensorVals[k] !== undefined && sensorVals[k] !== null).length;
      const details = [];
      if (inCount) details.push(`${inCount} pièce${inCount > 1 ? "s" : ""}`);
      if (sensorVals.ext_sud !== null && sensorVals.ext_sud !== undefined) details.push(`Sud ${fmtFrNum(sensorVals.ext_sud, 1)}°`);
      if (sensorVals.ext_nord !== null && sensorVals.ext_nord !== undefined) details.push(`Nord ${fmtFrNum(sensorVals.ext_nord, 1)}°`);
      if (!details.some((d) => d.startsWith("Sud") || d.startsWith("Nord")) && weather) details.push(`ext. ${fmtFrNum(weather.temp, 1)}°`);
      hooks.notify(`Poêle allumé (P${chosenP} · ${fmtFrNum(chosenT, 1)}°)${details.length ? " — " + details.join(" · ") : ""}`);
      await hooks.onChanged();
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  return card;
}

function buildRunningCard(s, hooks) {
  const card = document.createElement("div");
  card.className = "hearth-card is-running";
  card.dataset.date = s.date || "";
  card.dataset.allumage = fmtHHMM(s.allumage);
  const clk = elapsedClock(s);
  const ext = parseSessionOutdoorTemps(s);
  const meta = [];
  meta.push(`Allumé à ${fmtHHMM(s.allumage)} (${fmtDate(s.date)})`);
  if (s.puissance !== null && s.puissance !== undefined) meta.push(`P${s.puissance}`);
  if (s.temp_demandee !== null && s.temp_demandee !== undefined) meta.push(`Consigne ${fmtFrNum(s.temp_demandee, 1)}°`);
  if (s.temp_ambiante_bas !== null && s.temp_ambiante_bas !== undefined) meta.push(`Salon ${fmtFrNum(s.temp_ambiante_bas, 1)}°`);
  if (ext.sudDebut !== null) meta.push(`☀️ Sud ${fmtFrNum(ext.sudDebut, 1)}°`);
  if (ext.nordDebut !== null) meta.push(`❄️ Nord ${fmtFrNum(ext.nordDebut, 1)}°`);
  if (ext.sudDebut === null && ext.nordDebut === null && ext.legacyDebut !== null) meta.push(`Ext. ${fmtFrNum(ext.legacyDebut, 1)}°`);

  card.innerHTML = `
    <div class="hearth-row">
      <div class="hearth-status">
        <div class="hearth-orb">${FLAME_ICON_SVG}</div>
        <div>
          <div class="hearth-title">
            <span>Poêle en chauffe</span>
            ${clk ? `<span class="hearth-timer">${escapeHtml(clk)}</span>` : ""}
          </div>
          <div class="hearth-meta">${meta.map((m) => `<span>${escapeHtml(m)}</span>`).join("")}</div>
        </div>
      </div>
      <div class="hearth-controls">
        <button type="button" class="btn btn-stop">■ Arrêter le poêle</button>
      </div>
    </div>
  `;
  card.querySelector(".btn-stop").addEventListener("click", () => showStopForm(card, s, hooks));
  return card;
}

function showStopForm(card, s, hooks) {
  const ext = parseSessionOutdoorTemps(s);
  card.innerHTML = `
    <div class="hearth-status">
      <div class="hearth-orb">${FLAME_ICON_SVG}</div>
      <div>
        <div class="hearth-title">Arrêt de la session</div>
        <div class="hearth-meta"><span>Allumé à ${escapeHtml(fmtHHMM(s.allumage))} le ${escapeHtml(fmtDate(s.date))}</span></div>
      </div>
    </div>
    <form class="stop-form">
      <div class="form-grid cols-2">
        <div class="field"><label>Heure d'arrêt</label>
          <div class="time-now"><input type="time" name="arret" required><button type="button" class="btn-now">Maintenant</button></div>
        </div>
        <div class="field"><label>Durée calculée</label><div class="duree-display" data-role="duree"></div></div>
      </div>

      <div class="field-group-title">
        <span>Températures à l'arrêt (Intérieur + Ext. Sud/Nord)</span>
        <button type="button" class="btn secondary sm btn-temps" data-temps="arret">📡 Relever SwitchBot</button>
      </div>
      <div class="temps-row"><span class="temps-status" aria-live="polite"></span></div>

      <div class="facade-form-box sud">
        <div class="facade-form-tag">☀️ Côté Sud</div>
        <div class="form-grid cols-4" style="margin-bottom:0;">
          <div class="field"><label>Bas / Salon</label><input type="number" step="0.1" name="temp_arret_bas"></div>
          <div class="field"><label>Chambre O</label><input type="number" step="0.1" name="temp_arret_o"></div>
          <div class="field"><label>Chambre N</label><input type="number" step="0.1" name="temp_arret_n"></div>
          <div class="field"><label>Ext. Sud (°C)</label><input type="number" step="0.1" name="temp_ext_sud_arret" placeholder="thermo Sud"></div>
        </div>
      </div>

      <div class="facade-form-box nord">
        <div class="facade-form-tag">❄️ Côté Nord</div>
        <div class="form-grid cols-2" style="margin-bottom:0;">
          <div class="field"><label>Chambre Z</label><input type="number" step="0.1" name="temp_arret_z"></div>
          <div class="field"><label>Ext. Nord (°C)</label><input type="number" step="0.1" name="temp_ext_nord_arret" placeholder="thermo Nord"></div>
        </div>
      </div>

      <div class="field-group-title"><span>Actions effectuées</span></div>
      <div class="toggle-row">
        <button type="button" class="toggle-btn" data-role="nettoyage">🧹 Nettoyage</button>
        <button type="button" class="toggle-btn" data-role="charge">🔄 Charge granulés</button>
      </div>
      <label class="charge-stock-opt" data-role="deductWrap" style="display:none;">
        <input type="checkbox" data-role="deductCheck">
        <span>Déduire 1 sac du stock actuel</span>
      </label>

      <div class="field" style="margin-bottom:16px;"><label>Commentaires</label><textarea name="commentaires" placeholder="Notes sur la chauffe, la flamme, les granulés…"></textarea></div>
      <div class="btn-row">
        <button class="btn" type="submit">Valider l'arrêt</button>
        <button class="btn ghost" type="button" data-cancel>Annuler</button>
      </div>
    </form>
  `;

  const f = card.querySelector("form");
  initTempButtons(card);
  const tNet = card.querySelector('.toggle-btn[data-role="nettoyage"]');
  const tCharge = card.querySelector('.toggle-btn[data-role="charge"]');
  const deductWrap = card.querySelector('[data-role="deductWrap"]');
  const deductCheck = card.querySelector('[data-role="deductCheck"]');
  const dureeEl = card.querySelector('[data-role="duree"]');

  f.arret.value = nowHHMM();
  ["bas", "o", "z", "n"].forEach((k) => { f["temp_arret_" + k].value = s["temp_arret_" + k] ?? ""; });
  if (ext.sudArret !== null) f.temp_ext_sud_arret.value = ext.sudArret;
  if (ext.nordArret !== null) f.temp_ext_nord_arret.value = ext.nordArret;
  f.commentaires.value = ext.cleanComment || "";
  tNet.classList.toggle("active", !!s.nettoyage);
  tCharge.classList.toggle("active", !!s.charge);
  [tNet, tCharge].forEach((b) => b.addEventListener("click", () => b.classList.toggle("active")));

  bindChargeStockOption(tCharge, deductWrap, deductCheck, { defaultChecked: !s.charge });

  const updateDuree = () => {
    const d = computeDuration(s.allumage, f.arret.value);
    dureeEl.textContent = d.label ? `${d.label} (${d.h} h)` : "—";
  };
  f.arret.addEventListener("input", updateDuree);
  card.querySelector(".btn-now").addEventListener("click", () => { f.arret.value = nowHHMM(); updateDuree(); });
  updateDuree();

  card.querySelector("[data-cancel]").addEventListener("click", () => card.replaceWith(buildRunningCard(s, hooks)));

  onFormSubmit(f, async () => {
    const d = computeDuration(s.allumage, f.arret.value);
    const n = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
    const chargeOn = tCharge.classList.contains("active");
    const shouldDeduct = chargeOn && deductCheck.checked;
    const sudArret = n(f.temp_ext_sud_arret.value);
    const nordArret = n(f.temp_ext_nord_arret.value);
    const update = {
      arret: f.arret.value || null,
      duree_h: d.h,
      duree_label: d.label,
      temp_arret_bas: n(f.temp_arret_bas.value),
      temp_arret_o: n(f.temp_arret_o.value),
      temp_arret_z: n(f.temp_arret_z.value),
      temp_arret_n: n(f.temp_arret_n.value),
      temp_ext_sud_debut: ext.sudDebut,
      temp_ext_sud_arret: sudArret,
      temp_ext_nord_debut: ext.nordDebut,
      temp_ext_nord_arret: nordArret,
      temp_ext_debut: ext.legacyDebut,
      temp_ext_arret: ext.legacyArret,
      nettoyage: tNet.classList.contains("active"),
      charge: chargeOn,
      commentaires: f.commentaires.value || null,
    };
    const { error } = await saveSessionWithWeather("update", update, s.id);
    if (error) { console.error(error); hooks.notify("Erreur lors de l'arrêt de la session", true); return; }

    let msg = "Poêle arrêté ✓";
    if (shouldDeduct) {
      const res = await deductOneBagFromStock(localTodayISO());
      if (res.ok) msg += ` · −1 sac (stock : ${res.newStock})`;
      else msg += " · erreur déduction stock";
    }
    card.remove();
    hooks.notify(msg);
    await hooks.onChanged();
  });
}

// Anti double-envoi fiable : verrouille le formulaire pendant toute la durée de la promesse.
function onFormSubmit(form, handler) {
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (form.dataset.busy === "1") return;
    form.dataset.busy = "1";
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await handler(e);
    } finally {
      delete form.dataset.busy;
      if (btn) btn.disabled = false;
    }
  });
}
