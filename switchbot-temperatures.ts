// Supabase Edge Function : switchbot-temperatures
// Lit la température de tes capteurs SwitchBot et la renvoie au site (utilisateur connecté uniquement).
// Les clés SwitchBot restent dans les "Secrets" Supabase : SWITCHBOT_TOKEN et SWITCHBOT_SECRET.

import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

// --- core:start ---
const API = "https://api.switch-bot.com/v1.1";

const norm = (s: string) =>
  (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const round1 = (v: number) => Math.round(Number(v) * 10) / 10;

// Appareils SwitchBot qui mesurent une température
function isTempDevice(type: string) {
  return /^(Meter|WoIOSensor|Hub 2|Hub 3)/i.test(type || "");
}

// Associe le nom donné dans l'app SwitchBot à un emplacement du site
function slotFor(name: string): string | null {
  const n = norm(name);
  const room = n.match(/chambre\s*([ozn])\b/);
  if (room) return room[1];
  if (/\bext/.test(n)) {
    if (/nord/.test(n)) return "ext_nord";
    if (/\bsud\b/.test(n)) return "ext_sud";
    if (/devant/.test(n)) return "ext_devant";
    if (/derriere/.test(n)) return "ext_derriere";
    return "ext";
  }
  if (/salon|sejour|\bbas\b/.test(n)) return "bas";
  return null;
}

function buildReadings(devices: any[]) {
  const values: Record<string, number> = {};
  const used: Record<string, string> = {};
  const unmatched: any[] = [];
  const hubs: any[] = [];
  for (const d of devices) {
    if (d.temperature === undefined || d.temperature === null) {
      unmatched.push({ name: d.name, type: d.type, reason: "pas de température" });
      continue;
    }
    const slot = slotFor(d.name);
    if (!slot) {
      if (/^Hub (2|3)/i.test(d.type)) hubs.push(d);
      else unmatched.push({ name: d.name, type: d.type, temperature: d.temperature, reason: "nom non reconnu" });
      continue;
    }
    if (slot in values) {
      unmatched.push({ name: d.name, type: d.type, temperature: d.temperature, reason: "doublon de " + slot });
      continue;
    }
    values[slot] = round1(d.temperature);
    used[slot] = d.name;
  }
  // Un Hub 2 / Hub 3 non renommé sert de capteur du salon
  if (!("bas" in values) && hubs.length) {
    const h = hubs.shift();
    values.bas = round1(h.temperature);
    used.bas = h.name;
  }
  hubs.forEach((h) => unmatched.push({ name: h.name, type: h.type, temperature: h.temperature, reason: "nom non reconnu" }));
  return { values, used, unmatched };
}

// Requête signée (API SwitchBot v1.1) : sign = base64(HMAC-SHA256(secret, token + t + nonce))
async function signedGet(path: string, token: string, secret: string, fetchFn: any = fetch) {
  const t = Date.now().toString();
  const nonce = crypto.randomUUID();
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token + t + nonce));
  const sign = btoa(String.fromCharCode(...new Uint8Array(sig)));
  const res = await fetchFn(API + path, {
    headers: { Authorization: token, sign, t, nonce, "Content-Type": "application/json" },
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.statusCode !== 100) {
    throw new Error(`SwitchBot ${res.status} ${(json && json.message) || ""}`.trim());
  }
  return json.body;
}

async function readAll(token: string, secret: string, fetchFn: any = fetch) {
  const list = await signedGet("/devices", token, secret, fetchFn);
  const candidates = (list.deviceList || []).filter((d: any) => isTempDevice(d.deviceType));
  const errors: string[] = [];
  const devices = (await Promise.all(candidates.map(async (d: any) => {
    try {
      const st = await signedGet(`/devices/${d.deviceId}/status`, token, secret, fetchFn);
      return { name: d.deviceName, type: d.deviceType, temperature: st.temperature, humidity: st.humidity };
    } catch (e) {
      errors.push(`${d.deviceName}: ${(e as Error).message}`);
      return null;
    }
  }))).filter(Boolean);
  return { ...buildReadings(devices as any[]), errors };
}
// --- core:end ---

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const json = (obj: unknown, status = 200) =>
    new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });

  try {
    // Réservé aux personnes connectées au site
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
    const { data, error } = await supa.auth.getUser(jwt);
    if (error || !data?.user) return json({ error: "Connexion requise" }, 401);

    const token = Deno.env.get("SWITCHBOT_TOKEN");
    const secret = Deno.env.get("SWITCHBOT_SECRET");
    if (!token || !secret) {
      return json({ error: "Secrets SWITCHBOT_TOKEN et SWITCHBOT_SECRET non configurés dans Supabase" }, 500);
    }

    const result = await readAll(token, secret);
    return json({ ...result, fetched_at: new Date().toISOString() });
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
});
