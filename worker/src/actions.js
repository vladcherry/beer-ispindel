// Напоминания по рецепту: сухое охмеление, переход к следующему шагу плана, свои действия рецепта.
// Раз в час для каждой идущей партии с рецептом воркер разбирает замеры так же, как приложение
// (web/analysis.js), и проверяет действия рецепта (web/recipe.js). Каждое действие напоминает один раз;
// «Напомнить через 2 ч» — ещё раз. «Сделано» — из приложения или кнопкой прямо в уведомлении
// (подпись в уведомлении вместо ключа доступа: service worker ключей не знает).
// Состояние — action_state: (стик, партия, рецепт, действие) → когда напомнили, сделано, отложено до.
import "../../web/analysis.js";
import "../../web/recipe.js";
import { LIBRARY } from "./library.js";
import { compileFormula } from "./formula.js";
import { notify } from "./push.js";

const { Brew, Recipe } = globalThis;
const DAY = 86400e3;
const SNOOZE_MS = 2 * 3600e3;
const LANGS = ["en", "ru", "uk", "es"];
const BUTTONS = {
  en: ["Done", "Remind in 2 h"], ru: ["Сделано", "Напомнить через 2 ч"],
  uk: ["Зроблено", "Нагадати за 2 год"], es: ["Hecho", "Recordar en 2 h"],
};

const toC = (v, u) => v == null ? null : u === "F" ? (v - 32) * 5 / 9 : u === "K" ? v - 273.15 : v;
const platoFromSG = (sg) => -616.868 + 1111.14 * sg - 630.272 * sg ** 2 + 135.997 * sg ** 3;
const plausible = (g) => g != null && Number.isFinite(g) && g > -2 && g < 35;
function median(arr) {
  const a = arr.filter((x) => x != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export async function loadStickRecipe(env, hash, ref) {
  const [kind, id] = String(ref || "").split(":");
  if (kind === "lib") return LIBRARY[id] || null;
  if (kind !== "my") return null;
  const row = await env.DB.prepare("SELECT json FROM recipes WHERE owner = ?1 AND id = ?2").bind(hash, id).first();
  return row ? JSON.parse(row.json) : null;
}

// Стадия, плотность и прогноз партии — как в приложении: полином стика, единицы, калибровка, анализ.
async function batchContext(env, s, now) {
  const dev = await env.DB.prepare("SELECT device FROM latest WHERE owner = ?1 ORDER BY ts DESC LIMIT 1").bind(s.hash).first();
  if (!dev) return null;
  const { results } = await env.DB.prepare(
    "SELECT ts, angle, gravity, temperature, temp_units FROM readings WHERE owner = ?1 AND device = ?2 AND ts >= ?3 ORDER BY ts"
  ).bind(s.hash, dev.device, s.batch_start).all();
  const f = compileFormula(s.formula), off = s.t_offset || 0;
  const rows = results.map((r) => {
    const tc = toC(r.temperature, r.temp_units);
    return { ts: r.ts, g: f && r.angle != null ? f(r.angle) : r.gravity, temperature: tc == null ? null : tc + off };
  });
  let units = s.units === "SG" || s.units === "P" ? s.units : null;
  if (!units) { const m = median(rows.slice(0, 12).map((r) => r.g)); units = m != null && m > 0.95 && m < 1.25 ? "SG" : "P"; }
  if (units === "SG") rows.forEach((r) => { if (r.g != null) r.g = platoFromSG(r.g); });
  const valid = rows.filter((r) => plausible(r.g));
  const og = s.og_manual ?? median(valid.slice(0, 6).map((r) => r.g));
  const a = Brew.analyze({
    rows: rows.map((r) => ({ ts: r.ts, g: plausible(r.g) ? r.g : null, temperature: r.temperature })),
    now, batchStart: s.batch_start, og, fgManual: s.fg_target ?? null, marks: s.stage_marks ? JSON.parse(s.stage_marks) : [],
    style: s.style ? Brew.byId[s.style] || null : null,
  });
  return { device: dev.device, stage: a.stage || null, gravity: median(valid.slice(-5).map((r) => r.g)), days: (now - s.batch_start) / DAY, ready: a.ready || null };
}

async function stateOf(env, hash, batch, recipe) {
  const { results } = await env.DB.prepare("SELECT key, fired, done, snooze FROM action_state WHERE owner = ?1 AND batch_start = ?2 AND recipe = ?3")
    .bind(hash, batch, recipe).all();
  return Object.fromEntries(results.map((x) => [x.key, x]));
}
const upsert = (env, hash, batch, recipe, key, fields) => {
  const cols = Object.keys(fields);
  return env.DB.prepare(
    `INSERT INTO action_state (owner, batch_start, recipe, key, ${cols.join(", ")}) VALUES (?1, ?2, ?3, ?4, ${cols.map((_, i) => "?" + (i + 5)).join(", ")})
     ON CONFLICT (owner, batch_start, recipe, key) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}`
  ).bind(hash, batch, recipe, key, ...Object.values(fields)).run();
};

// ---------- Подпись кнопок в уведомлении ----------
async function ackKey(env) {
  let row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'ack'").first();
  if (!row) {
    const raw = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('ack', ?1)").bind(raw).run();
    row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'ack'").first();
  }
  return crypto.subtle.importKey("raw", new TextEncoder().encode(row.v), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
async function sign(env, s, b, r, k) {
  const mac = await crypto.subtle.sign("HMAC", await ackKey(env), new TextEncoder().encode(`${s}|${b}|${r}|${k}`));
  return btoa(String.fromCharCode(...new Uint8Array(mac).slice(0, 18))).replace(/\+/g, "-").replace(/\//g, "_");
}

async function remind(env, s, a, device) {
  const texts = Object.fromEntries(LANGS.map((l) => [l, Recipe.actionText(a, l)]));
  const params = { name: device, k: a.key, title: Object.fromEntries(LANGS.map((l) => [l, texts[l].title])), body: Object.fromEntries(LANGS.map((l) => [l, texts[l].body])) };
  const sig = await sign(env, s.id, s.batch_start, s.recipe, a.key);
  await notify(env, { hash: s.hash, id: s.id }, "action", "action", params, "action-" + a.key, (sub) => ({
    actions: [{ action: "done", title: BUTTONS[sub.lang]?.[0] || BUTTONS.en[0] }, { action: "snooze", title: BUTTONS[sub.lang]?.[1] || BUTTONS.en[1] }],
    ack: { s: s.id, b: s.batch_start, r: s.recipe, k: a.key, sig },
    url: `./?stick=${encodeURIComponent(s.id)}&act=${encodeURIComponent(a.key)}`,
  }));
}

// Раз в час (из onSchedule): все идущие, не остановленные партии с рецептом.
export async function checkActions(env, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `SELECT hash, id, batch_start, recipe, formula, units, style, fg_target, og_manual, stage_marks, t_offset FROM tokens
     WHERE batch_start IS NOT NULL AND batch_start < ?1 AND batch_end IS NULL AND recipe IS NOT NULL`
  ).bind(now).all();
  for (const s of results) {
    try { await checkStick(env, s, now); } catch (e) { console.error("actions", s.id, e); }
  }
}

export async function checkStick(env, s, now) {
  const recipe = await loadStickRecipe(env, s.hash, s.recipe);
  const list = recipe ? Recipe.actions(recipe) : [];
  if (!list.length) return;
  const state = await stateOf(env, s.hash, s.batch_start, s.recipe);
  const ctx = await batchContext(env, s, now);
  if (!ctx) return;
  // Первая проверка партии (рецепт привязали не сразу): то, что уже пора, отмечаем без уведомлений —
  // в приложении оно видно, а пачка запоздалых пушей ни к чему.
  const quiet = !state._init;
  for (const a of list) {
    const st = state[a.key];
    if (st && st.done) continue;
    if (st && st.fired) {
      if (st.snooze && now >= st.snooze) {
        await upsert(env, s.hash, s.batch_start, s.recipe, a.key, { fired: now, snooze: null });
        await remind(env, s, a, ctx.device);
      }
      continue;
    }
    if (!Recipe.actionDue(a, { ...ctx, now, state })) continue;
    await upsert(env, s.hash, s.batch_start, s.recipe, a.key, { fired: now });
    state[a.key] = { fired: now };
    if (!quiet) await remind(env, s, a, ctx.device);
  }
  if (quiet) await upsert(env, s.hash, s.batch_start, s.recipe, "_init", { fired: now });
}

// Состояние действий текущей партии — в /api/devices: {key: {fired, done, snooze}}.
export async function actionsState(env, stick) {
  if (!stick.batch_start || !stick.recipe) return {};
  const st = await stateOf(env, stick.hash, stick.batch_start, stick.recipe);
  delete st._init;
  return Object.fromEntries(Object.entries(st).map(([k, v]) => [k, { fired: v.fired ?? null, done: v.done ?? null, snooze: v.snooze ?? null }]));
}

async function apply(env, hash, batch, recipe, key, op, now) {
  if (op === "done") await upsert(env, hash, batch, recipe, key, { done: now, snooze: null });
  else if (op === "undo") await upsert(env, hash, batch, recipe, key, { done: null });
  else if (op === "snooze") await upsert(env, hash, batch, recipe, key, { fired: now, snooze: now + SNOOZE_MS });
}
const KEY = /^[a-z0-9]{1,12}$/;
const OPS = ["done", "undo", "snooze"];

// POST /api/actions {key, op} — из приложения, с ключом доступа.
export async function actionsApi(request, env, stick, json, cors) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad json" }, 400, cors); }
  if (!KEY.test(b.key || "") || !OPS.includes(b.op)) return json({ error: "bad action" }, 400, cors);
  if (!stick.batch_start || !stick.recipe) return json({ error: "no batch with a recipe" }, 409, cors);
  await apply(env, stick.hash, stick.batch_start, stick.recipe, b.key, b.op, Date.now());
  return json({ ok: true, actions: await actionsState(env, stick) }, 200, cors);
}

// POST /api/actions/ack {s, b, r, k, sig, op} — кнопка в уведомлении (service worker, без ключа доступа).
export async function ackApi(request, env, json, cors) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad json" }, 400, cors); }
  if (!KEY.test(b.k || "") || !["done", "snooze"].includes(b.op) || typeof b.s !== "string" || !Number.isInteger(b.b) || typeof b.r !== "string") return json({ error: "bad ack" }, 400, cors);
  if (b.sig !== await sign(env, b.s, b.b, b.r, b.k)) return json({ error: "bad signature" }, 403, cors);
  const t = await env.DB.prepare("SELECT hash FROM tokens WHERE id = ?1").bind(b.s).first();
  if (!t) return json({ error: "no such stick" }, 404, cors);
  await apply(env, t.hash, b.b, b.r, b.k, b.op, Date.now());
  return json({ ok: true }, 200, cors);
}
