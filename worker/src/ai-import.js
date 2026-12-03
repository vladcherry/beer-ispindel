// Рецепты из файла (POST /api/ai/import). Отдельный модуль: он тянет правила рецептов (web/recipe.js),
// а index.js подключает его только на этот запрос — обычным запросам этот код не нужен.
import "../../web/recipe.js";
import { ENGINES, LANGS, DAY, dayStart, api, usedToday, config, errorText } from "./ai.js";

// Приложение присылает текст файла (md, txt; из pdf текст достаёт браузер), язык и id известных стилей.
// Сначала модель перечисляет рецепты в тексте, затем каждый рецепт разбирается отдельным запросом
// (параллельно, с одним и тем же началом промта — DeepSeek кэширует его) в формат v1 и проверяется
// правилами web/recipe.js; при ошибках — одна попытка исправить. В лимит идёт как один вопрос.
const IMPORT_MAX_TEXT = 40000;
const IMPORT_MAX_RECIPES = 8;

function importPrompt(lang, styles, file) {
  const L = LANGS[lang];
  return `You convert homebrew beer recipes from a user's file into the JSON format of a fermentation app. The file «${file}» is below.
Write all user-facing text (names, notes) in ${L}, translating if needed; keep product names (malts, hops, yeast) as written. Reply ONLY with JSON.
Recipe JSON, format v1 (units: °P, °C, L, kg, g):
{"v":1,"id":"latin-kebab-case","style":one of ${JSON.stringify(styles)} (closest match),"name":{"${lang}":"...","en":"..."},"batch_l":L,"efficiency":0.72,"boil_min":60,"og":°P,"fg":°P,"abv":%,"ibu":n,"ebc":n,
"water":{"mash_l":L,"sparge_l":L,"preboil_l":L},
"fermentables":[{"name":{"${lang}":"...","en":"..."},"kg":n,"type":"grain|adjunct|sugar"}],
"hops":[{"name":"product name","g":n,"alpha":%,"use":"boil|first_wort|whirlpool|dry","min":n (boil, whirlpool),"days":n (dry: how long it stays),"at_day":n | "at_plato":n | "at_stage":"active|slowing|checking|done" (dry: when to add — one of them)}],
"other":[{"name":{"${lang}":"..."},"g":n,"use":"mash|boil|bottling","min":n?}],
"yeast":{"name":"product name","amount":"1 × 11.5 g"},"mash":[{"temp":°C,"min":n}],
"fermentation":[{"until":{"stage":"lag|active|slowing|checking|done|ready"} or {"plato":n} or {"days":n},"temp":[lo,hi],"note":{"${lang}":"..."}}],
"priming":{"vol_co2":n,"sugar":"sucrose|dextrose"},"notes":{"${lang}":"..."},
"actions":[{"when":{"stage":"..."} or {"plato":n} or {"days":n (day from the start)} or {"before_end_h":n (hours before fermentation ends, e.g. 24 for "a day before bottling")} or {"after":i (index in this list),"days":n},"text":{"${lang}":"short imperative ≤200 chars"}}]}
Rules:
- Take numbers from the file; do not invent a different recipe. Convert units: SG to °P (°P = 259 − 259/SG), °F to °C, lb/oz to kg/g, gal to L. For a range take the middle.
- batch_l is the volume into the fermenter if the file gives it, otherwise the final volume.
- If OG, FG, IBU, colour or ABV are missing, estimate them (IBU by Tinseth, colour in EBC); og > fg.
- Priming: if the file gives sugar in g/L, convert it to vol_co2 = 0.86 + g/L ÷ 3.82 (sucrose; for dextrose divide g/L by 1.1 first).
- 1-4 fermentation steps in order; until "done" for the last active step unless the file says otherwise.
- A variant of a recipe (e.g. "variant without lactose", "alternative with oats") is a SEPARATE recipe. Never mix a variant's ingredients or steps into the main recipe: the main recipe uses only its main version.
- Process details that do not fit the fields (mash steps rationale, dry-hop timing, serving advice) go briefly into step notes (≤300 chars each) and "notes" (≤1500 chars).
- Actions: things the brewer must do during fermentation or right before bottling that the app should remind about (e.g. cold-brew coffee a day before bottling, add vanilla at the end, take the hops out). Dry hops go to "hops" with their timing, temperature changes go to "fermentation" steps — never repeat those as actions. No actions for brew day.
- Ignore shopping lists, prices and shop names.`;
}

export async function aiImport(request, env, stick, json, cors) {
  let b;
  try { b = await request.json(); } catch { return json({ error: "bad json" }, 400, cors); }
  const lang = LANGS[b.lang] ? b.lang : "en";
  const styles = Array.isArray(b.styles) ? b.styles.filter((s) => typeof s === "string" && /^[a-z0-9-]{1,40}$/.test(s)).slice(0, 80) : [];
  const file = String(b.file || "file").replace(/[\r\n«»]/g, " ").slice(0, 80);
  const text = String(b.text || "").replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 30) return json({ error: "the file has no text", code: "empty" }, 400, cors);
  const c = await config(env, stick), now = Date.now();
  if (!c.ai_key || !ENGINES[c.ai_engine || ""]) return json({ error: "AI is not set up", code: "off" }, 400, cors);
  const limit = c.ai_limit ?? 10, used = await usedToday(env, stick, now);
  if (used >= limit) return json({ error: "daily limit reached", code: "limit", resetAt: dayStart(now) + DAY }, 429, cors);

  const head = [
    { role: "system", content: importPrompt(lang, styles, file) },
    { role: "user", content: "FILE:\n" + text.slice(0, IMPORT_MAX_TEXT) },
  ];
  const tokens = { in: 0, out: 0 };
  // Разбор на deepseek-chat: JSON-режим и предсказуемое время ответа.
  const call = async (msgs, max) => {
    const res = await fetch(api(env) + "/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.ai_key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "deepseek-chat", messages: msgs, max_tokens: max, temperature: 0.2, response_format: { type: "json_object" }, stream: false }),
    });
    if (!res.ok) throw Object.assign(new Error(`DeepSeek ${res.status}: ${await errorText(res)}`), { upstream: true });
    const data = await res.json(), u = data.usage || {};
    tokens.in += u.prompt_tokens || 0; tokens.out += u.completion_tokens || 0;
    return String(data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || "");
  };
  // JSON из ответа: целиком или первый {...} (если модель обернула его в текст или ```json).
  const parse = (s) => {
    try { return JSON.parse(s); } catch { /* ниже */ }
    const m = String(s).match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* не JSON */ } }
    return null;
  };
  const tidy = (r) => {
    if (!r || typeof r !== "object") return r;
    r.v = 1;
    r.id = String(r.id || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 34) || "recipe";
    if (r.og > r.fg && !(r.abv > 0)) delete r.abv;
    // Тексты: строка → объект на языке ответа, слишком длинные — обрезаем (не повод браковать рецепт).
    const txt = (v, max) => {
      if (typeof v === "string") v = { [lang]: v };
      if (!v || typeof v !== "object") return undefined;
      const o = {};
      for (const [k, s] of Object.entries(v)) if (LANGS[k] && typeof s === "string" && s.trim()) o[k] = s.trim().slice(0, max);
      return Object.keys(o).length ? o : undefined;
    };
    r.name = txt(r.name, 80) || { [lang]: "Recipe" };
    if ("notes" in r) r.notes = txt(r.notes, 2000);
    if (Array.isArray(r.fermentation)) r.fermentation.forEach((s) => { if (s && "note" in s) s.note = txt(s.note, 300); });
    for (const k of ["fermentables", "other"]) if (Array.isArray(r[k])) r[k].forEach((x) => { if (x && typeof x.name === "string") x.name = x.name.slice(0, 120); else if (x) x.name = txt(x.name, 120); });
    if (Array.isArray(r.actions)) r.actions.forEach((x) => { if (x) x.text = txt(x.text, 300); });
    for (const k of ["fermentables", "hops", "other", "mash", "actions"]) if (r[k] == null || (Array.isArray(r[k]) && !r[k].length)) delete r[k];
    return r;
  };
  const check = (r) => globalThis.Recipe.check(tidy(r), styles.length ? styles : null);

  let found, results;
  try {
    // 1. Какие рецепты есть в файле.
    const list = parse(await call(head.concat({ role: "user", content:
      `List the beer recipes in the file: {"recipes":[{"title":"name as in the file"}],"say":"one short sentence in ${LANGS[lang]} if there are none"}. ` +
      `A described variant of a recipe is its own entry right after it, titled "<recipe> — <variant>" in ${LANGS[lang]}. At most ${IMPORT_MAX_RECIPES}.` }), 500)) || {};
    found = (Array.isArray(list.recipes) ? list.recipes : []).map((x) => String(x && x.title || "").trim().slice(0, 120)).filter(Boolean).slice(0, IMPORT_MAX_RECIPES);
    if (!found.length) {
      const say = typeof list.say === "string" ? list.say.slice(0, 300) : "";
      await log(`📄 ${file}`, say || "—");
      return json({ recipes: [], say, ...left() }, 200, cors);
    }
    // 2. Каждый рецепт — отдельно и параллельно.
    results = await Promise.all(found.map(async (title, i) => {
      const ask = head.concat({ role: "user", content: `Convert recipe ${i + 1} of ${found.length}, «${title}», to the recipe JSON. Use the file's common conditions (volume, efficiency, water, yeast handling, priming) where they apply. ` +
        `If it is a variant, take the main recipe and apply exactly the variant's changes (removed and added ingredients, mash temperature, priming, extra steps), recompute OG/FG/ABV/IBU, and name it after the variant. ` +
        `If it is a main recipe, leave out everything that belongs only to its variants. All recipes in this file: ${found.map((x) => `«${x}»`).join(", ")}. Reply with the recipe object only.` });
      let raw = await call(ask, 3500), r = parse(raw);
      if (r && r.recipe && typeof r.recipe === "object") r = r.recipe;
      let err = r ? check(r) : ["reply is not valid JSON"];
      if (err.length) {
        raw = await call(ask.concat({ role: "assistant", content: raw.slice(0, 8000) },
          { role: "user", content: "Fix these problems and reply with the full recipe JSON again: " + err.join("; ") }), 3500);
        r = parse(raw);
        if (r && r.recipe && typeof r.recipe === "object") r = r.recipe;
        err = r ? check(r) : ["reply is not valid JSON"];
      }
      return err.length ? { title, errors: err.slice(0, 4) } : { title, recipe: r };
    }));
  } catch (e) {
    if (e.upstream) return json({ error: e.message, code: "upstream" }, 502, cors);
    throw e;
  }
  await log(`📄 ${file}`, results.map((x) => (x.recipe ? "✓ " : "✗ ") + (x.recipe ? globalThis.Recipe.loc(x.recipe.name, lang) : x.title)).join("\n"));
  return json({ recipes: results, ...left() }, 200, cors);

  function left() { return { ts: now, left: Math.max(0, limit - used - 1), limit }; }
  async function log(question, answer) {
    await env.DB.prepare(
      `INSERT INTO ai_log (token_hash, batch_start, ts, key_hash, user_agent, question, answer, lang, tokens_in, tokens_out)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
    ).bind(stick.hash, c.batch_start ?? null, now, stick.keyHash, (request.headers.get("User-Agent") || "").slice(0, 300),
      question, answer, lang, tokens.in || null, tokens.out || null).run();
  }
}
