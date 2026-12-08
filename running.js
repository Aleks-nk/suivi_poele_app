/* Session en cours — encadré « Poêle allumé » + mini-formulaire d'arrêt.
   Partagé par index.html et ajouter.html.
   Dépend de : db (supabase-config.js), computeDuration() et fmtDate() définies dans la page.
   Une session est « en cours » quand elle a une heure d'allumage mais pas d'heure d'arrêt. */

function nowHHMM() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function isOpenSession(s) {
  return !!(s && s.allumage && !s.arret);
}

function elapsedLabel(s) {
  const start = new Date(`${s.date}T${s.allumage}:00`);
  const diff = Math.floor((Date.now() - start.getTime()) / 60000);
  if (isNaN(diff) || diff < 0) return "";
  const h = Math.floor(diff / 60), m = diff % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}` : `${m} min`;
}

async function fetchOpenSessions() {
  const { data, error } = await db.from("sessions").select("*")
    .is("arret", null).not("allumage", "is", null)
    .order("date", { ascending: false }).order("allumage", { ascending: false });
  if (error) { console.error(error); return []; }
  return data;
}

// Boutons « Maintenant » à côté des champs heure (attribut data-now)
function initNowButtons() {
  document.querySelectorAll("button[data-now]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = btn.parentElement.querySelector("input");
      input.value = nowHHMM();
      input.dispatchEvent(new Event("input"));
    });
  });
}

function renderRunningBox(openSessions, hooks) {
  const box = document.getElementById("runningBox");
  if (!box) return;
  if (box.querySelector(".stop-form")) return; // arrêt en cours de saisie : on ne l'écrase pas
  box.innerHTML = "";
  openSessions.forEach((s) => box.appendChild(buildRunningCard(s, hooks)));
}

function buildRunningCard(s, hooks) {
  const card = document.createElement("div");
  card.className = "running-card";
  const since = elapsedLabel(s);
  const meta = [];
  if (s.puissance) meta.push(`Puissance ${s.puissance}`);
  if (s.temp_demandee !== null && s.temp_demandee !== undefined) meta.push(`demandée ${s.temp_demandee}°`);
  if (s.temp_ambiante_bas !== null && s.temp_ambiante_bas !== undefined) meta.push(`ambiante ${s.temp_ambiante_bas}°`);
  card.innerHTML = `
    <div class="running-head">
      <span class="running-dot"></span>
      <span>Poêle allumé depuis <b>${s.allumage}</b></span>
      <span class="running-since">${fmtDate(s.date)}${since ? " · " + since : ""}</span>
    </div>
    ${meta.length ? `<div class="running-meta">${meta.join(" · ")}</div>` : ""}
    <button type="button" class="btn btn-stop">■ Arrêter le poêle</button>
  `;
  card.querySelector(".btn-stop").addEventListener("click", () => showStopForm(card, s, hooks));
  return card;
}

function showStopForm(card, s, hooks) {
  card.innerHTML = `
    <div class="running-head">
      <span class="running-dot"></span>
      <span>Arrêt du poêle — allumé à <b>${s.allumage}</b> le ${fmtDate(s.date)}</span>
    </div>
    <form class="stop-form">
      <div class="form-grid">
        <div class="field"><label>Heure d'arrêt</label>
          <div class="time-now"><input type="time" name="arret" required><button type="button" class="btn-now">Maintenant</button></div>
        </div>
        <div class="field"><label>Durée (calculée)</label><div class="duree-display" data-role="duree"></div></div>
      </div>
      <div class="field-group-title">Températures à l'arrêt</div>
      <div class="temps-row"><button type="button" class="btn secondary btn-temps" data-temps="arret">📡 Récupérer les températures</button><span class="temps-status" aria-live="polite"></span></div>
      <div class="form-grid">
        <div class="field"><label>Bas / général</label><input type="number" step="0.1" name="temp_arret_bas"></div>
        <div class="field"><label>Chambre O</label><input type="number" step="0.1" name="temp_arret_o"></div>
        <div class="field"><label>Chambre Z</label><input type="number" step="0.1" name="temp_arret_z"></div>
        <div class="field"><label>Chambre N</label><input type="number" step="0.1" name="temp_arret_n"></div>
      </div>
      <div class="field-group-title">Actions</div>
      <div class="toggle-row">
        <button type="button" class="toggle-btn" data-role="nettoyage">🧹 Nettoyage</button>
        <button type="button" class="toggle-btn" data-role="charge">🔄 Charge granulés</button>
      </div>
      <div class="field" style="margin-bottom:14px;"><label>Commentaires</label><textarea name="commentaires" placeholder="Notes libres…"></textarea></div>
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
  const dureeEl = card.querySelector('[data-role="duree"]');

  f.arret.value = nowHHMM();
  ["bas", "o", "z", "n"].forEach((k) => { f["temp_arret_" + k].value = s["temp_arret_" + k] ?? ""; });
  f.commentaires.value = s.commentaires || "";
  tNet.classList.toggle("active", !!s.nettoyage);
  tCharge.classList.toggle("active", !!s.charge);
  [tNet, tCharge].forEach((b) => b.addEventListener("click", () => b.classList.toggle("active")));

  const updateDuree = () => {
    const d = computeDuration(s.allumage, f.arret.value);
    dureeEl.textContent = d.label ? `${d.label} (${d.h} h)` : "—";
  };
  f.arret.addEventListener("input", updateDuree);
  card.querySelector(".btn-now").addEventListener("click", () => { f.arret.value = nowHHMM(); updateDuree(); });
  updateDuree();

  card.querySelector("[data-cancel]").addEventListener("click", () => card.replaceWith(buildRunningCard(s, hooks)));

  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button[type="submit"]');
    btn.disabled = true;
    const d = computeDuration(s.allumage, f.arret.value);
    const n = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
    const update = {
      arret: f.arret.value || null,
      duree_h: d.h,
      duree_label: d.label,
      temp_arret_bas: n(f.temp_arret_bas.value),
      temp_arret_o: n(f.temp_arret_o.value),
      temp_arret_z: n(f.temp_arret_z.value),
      temp_arret_n: n(f.temp_arret_n.value),
      nettoyage: tNet.classList.contains("active"),
      charge: tCharge.classList.contains("active"),
      commentaires: f.commentaires.value || null,
    };
    const { error } = await db.from("sessions").update(update).eq("id", s.id);
    btn.disabled = false;
    if (error) { console.error(error); hooks.notify("Erreur lors de l'arrêt de la session", true); return; }
    card.remove();
    hooks.notify("Poêle arrêté ✓");
    hooks.onChanged();
  });
}

// Anti double-envoi : ignore un 2e envoi du même formulaire pendant que le 1er est en cours.
// À brancher AVANT le gestionnaire d'envoi principal du formulaire.
function guardDoubleSubmit(form, ms = 3000) {
  if (!form) return;
  form.addEventListener("submit", (e) => {
    if (form.dataset.busy === "1") { e.preventDefault(); e.stopImmediatePropagation(); return; }
    form.dataset.busy = "1";
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    setTimeout(() => { delete form.dataset.busy; if (btn) btn.disabled = false; }, ms);
  });
}

/* ---------------- Relevé automatique des températures (capteurs SwitchBot) ---------------- */

// Appelle la fonction Supabase « switchbot-temperatures » (voir switchbot-temperatures.ts)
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

const TEMP_ROOMS = [["bas", "salon"], ["o", "chambre O"], ["z", "chambre Z"], ["n", "chambre N"]];

// Remplit temp_<prefix>_bas / o / z / n (prefix = "ambiante" ou "arret") ; renvoie les pièces remplies
function fillTemps(form, prefix, values) {
  const filled = [];
  TEMP_ROOMS.forEach(([k, label]) => {
    const input = form.querySelector(`[name="temp_${prefix}_${k}"]`);
    const v = values[k];
    if (input && v !== undefined && v !== null) {
      input.value = v;
      filled.push(`${label} ${String(v).replace(".", ",")}°`);
    }
  });
  return filled;
}

function bindTempsButton(btn, form) {
  const status = btn.parentElement.querySelector(".temps-status");
  const label = btn.textContent;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Lecture des capteurs…";
    status.className = "temps-status";
    status.textContent = "";
    try {
      const res = await fetchTemperatures();
      const values = res.values || {};
      const filled = fillTemps(form, btn.dataset.temps, values);
      if (!filled.length) {
        status.textContent = "Aucun capteur reconnu. Nomme-les « Chambre O », « Chambre Z », « Chambre N » et « Salon » dans l'app SwitchBot.";
      } else {
        const missing = TEMP_ROOMS.filter(([k]) => values[k] === undefined).map(([, l]) => l);
        let msg = "Relevé : " + filled.join(" · ");
        if (missing.length) msg += " — non trouvé : " + missing.join(", ");
        const ignored = (res.unmatched || []).map((u) => u.name).slice(0, 3);
        if (ignored.length) msg += " — ignoré : " + ignored.join(", ");
        status.textContent = msg;
      }
    } catch (e) {
      status.className = "temps-status error";
      status.textContent = "Lecture impossible : " + e.message;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function initTempButtons(root) {
  root.querySelectorAll("button[data-temps]").forEach((btn) => bindTempsButton(btn, btn.closest("form")));
}
