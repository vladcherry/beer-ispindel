/* recipe.js — рецепты: проверка формата (v1), текущий шаг плана брожения, сахар для розлива.
   Обычный скрипт: в приложении — глобальный Recipe, в воркере и в scripts/check-recipes.mjs —
   тот же объект через globalThis (один набор правил для файлов библиотеки и для D1). */
(() => {
  const STAGES = ["lag", "active", "slowing", "checking", "done", "ready"];
  const ID = /^[a-z0-9-]{1,40}$/;
  const LANGS = ["en", "ru", "uk", "es"];
  const HOP_USE = ["boil", "first_wort", "whirlpool", "dry", "mash"];

  // Текст на нужном языке: строка — как есть, объект — язык, затем en, затем ru.
  function loc(v, lang) {
    if (v == null) return "";
    if (typeof v === "string") return v;
    return v[lang] || v.en || v.ru || Object.values(v).find((x) => typeof x === "string") || "";
  }

  const isNum = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
  const isText = (v, max = 120) => (typeof v === "string" && v.trim().length > 0 && v.length <= max) ||
    (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 &&
      Object.entries(v).every(([k, s]) => LANGS.includes(k) && typeof s === "string" && s.length <= max) && Object.values(v).some((s) => s.trim()));

  // Ошибки рецепта (пустой массив — всё хорошо). styleIds — известные стили (в воркере их нет — только шаблон).
  function check(r, styleIds) {
    const err = [];
    const need = (ok, msg) => { if (!ok) err.push(msg); return ok; };
    if (!need(r && typeof r === "object" && !Array.isArray(r), "not an object")) return err;
    need(r.v === 1, "v must be 1");
    need(typeof r.id === "string" && ID.test(r.id), "bad id");
    if (need(typeof r.style === "string" && ID.test(r.style), "bad style") && styleIds) need(styleIds.includes(r.style), `unknown style ${r.style}`);
    need(isText(r.name, 80), "bad name");
    need(isNum(r.batch_l, 1, 200), "batch_l 1–200 L");
    if (need(isNum(r.og, 0.5, 40), "og 0.5–40 °P") & need(isNum(r.fg, -3, 30), "fg -3–30 °P")) need(r.og > r.fg, "og must be above fg");
    for (const [k, lo, hi] of [["abv", 0, 20], ["ibu", 0, 150], ["ebc", 0, 200], ["efficiency", 0.3, 1], ["boil_min", 0, 240]]) {
      if (r[k] != null) need(isNum(r[k], lo, hi), `${k} ${lo}–${hi}`);
    }
    if (r.water != null) {
      if (need(typeof r.water === "object", "bad water")) {
        for (const k of ["mash_l", "sparge_l", "preboil_l"]) if (r.water[k] != null) need(isNum(r.water[k], 0, 400), `water.${k} 0–400 L`);
      }
    }
    const list = (k, fn) => {
      if (r[k] == null) return;
      if (!need(Array.isArray(r[k]) && r[k].length <= 30, `${k} must be a list`)) return;
      r[k].forEach((x, i) => { if (need(x && typeof x === "object", `${k}[${i}] bad`)) fn(x, `${k}[${i}]`); });
    };
    list("fermentables", (x, p) => { need(isText(x.name), `${p}.name`); need(isNum(x.kg, 0.001, 100), `${p}.kg 0–100`); });
    list("hops", (x, p) => {
      need(isText(x.name), `${p}.name`); need(isNum(x.g, 0.1, 2000), `${p}.g 0–2000`);
      // Когда класть сухой хмель: при плотности, на N-й день или на стадии (по умолчанию — на затухании).
      if (x.at_plato != null) need(isNum(x.at_plato, -3, 40), `${p}.at_plato`);
      if (x.at_day != null) need(isNum(x.at_day, 0, 60), `${p}.at_day 0–60`);
      if (x.at_stage != null) need(STAGES.includes(x.at_stage), `${p}.at_stage`);
      if (x.alpha != null) need(isNum(x.alpha, 0, 25), `${p}.alpha 0–25 %`);
      need(HOP_USE.includes(x.use), `${p}.use`);
      if (x.min != null) need(isNum(x.min, 0, 240), `${p}.min 0–240`);
      if (x.days != null) need(isNum(x.days, 0, 30), `${p}.days 0–30`);
    });
    list("other", (x, p) => { need(isText(x.name), `${p}.name`); if (x.g != null) need(isNum(x.g, 0, 5000), `${p}.g 0–5000`); });
    list("mash", (x, p) => { need(isNum(x.temp, 20, 100), `${p}.temp 20–100 °C`); need(isNum(x.min, 0, 300), `${p}.min 0–300`); });
    if (r.yeast != null) need(r.yeast && isText(r.yeast.name), "yeast.name");
    if (need(Array.isArray(r.fermentation) && r.fermentation.length >= 1 && r.fermentation.length <= 10, "fermentation: 1–10 steps")) {
      r.fermentation.forEach((x, i) => {
        const p = `fermentation[${i}]`;
        if (!need(x && typeof x === "object", `${p} bad`)) return;
        need(Array.isArray(x.temp) && x.temp.length === 2 && isNum(x.temp[0], -5, 40) && isNum(x.temp[1], -5, 40) && x.temp[0] <= x.temp[1], `${p}.temp [lo, hi] °C`);
        const u = x.until, keys = u && typeof u === "object" ? Object.keys(u) : [];
        need(keys.length === 1 && ((keys[0] === "stage" && STAGES.includes(u.stage)) || (keys[0] === "plato" && isNum(u.plato, -3, 40)) ||
          (keys[0] === "days" && isNum(u.days, 0, 365))), `${p}.until: {stage} | {plato} | {days}`);
        if (x.note != null) need(isText(x.note, 300), `${p}.note`);
      });
    }
    if (r.priming != null) {
      need(r.priming && isNum(r.priming.vol_co2, 0.5, 5), "priming.vol_co2 0.5–5");
      if (r.priming && r.priming.sugar != null) need(["sucrose", "dextrose"].includes(r.priming.sugar), "priming.sugar");
    }
    if (r.notes != null) need(isText(r.notes, 2000), "notes");
    if (r.actions != null && need(Array.isArray(r.actions) && r.actions.length <= 20, "actions must be a list (≤ 20)")) {
      r.actions.forEach((a, i) => {
        if (!need(a && typeof a === "object", `actions[${i}] bad`)) return;
        need(isText(a.text, 300), `actions[${i}].text`);
        need(whenOk(a.when, r.actions.length), `actions[${i}].when: {stage} | {plato} | {days} | {before_end_h} | {after, days}`);
      });
    }
    // Засыпь правдоподобна для такой плотности: при 75 % эффективности 1 кг солода даёт ≈ 0,6 кг экстракта.
    if (!err.length && r.fermentables && r.fermentables.length) {
      const kg = r.fermentables.reduce((s, x) => s + x.kg, 0);
      const extract = r.og / 100 * r.batch_l * (1 + r.og / 250);
      need(kg >= extract * 0.8 && kg <= extract * 3, `fermentables ${kg.toFixed(2)} kg don't fit og ${r.og} °P for ${r.batch_l} L`);
    }
    return err;
  }

  // Условие действия: стадия, плотность, день от начала партии, за N часов до конца брожения
  // или через N дней после другого действия (after — номер действия в actions или ключ).
  function whenOk(w, n) {
    if (!w || typeof w !== "object" || Array.isArray(w)) return false;
    const k = Object.keys(w).sort().join(",");
    if (k === "stage") return STAGES.includes(w.stage);
    if (k === "plato") return isNum(w.plato, -3, 40);
    if (k === "days") return isNum(w.days, 0, 365);
    if (k === "before_end_h") return isNum(w.before_end_h, 0, 336);
    if (k === "after,days") return isNum(w.days, 0, 60) && ((Number.isInteger(w.after) && w.after >= 0 && w.after < (n ?? 20)) || (typeof w.after === "string" && /^[a-z0-9]{1,12}$/.test(w.after)));
    return false;
  }

  // Действия по рецепту, о которых стоит напомнить во время брожения: переход к следующему шагу плана,
  // сухое охмеление (хмель с одинаковым временем — одним действием) и его окончание, свои действия рецепта.
  // key — устойчивый в пределах рецепта: по нему сервер и приложение помнят, что уже напомнили и что сделано.
  function actions(r) {
    const out = [], steps = (r && r.fermentation) || [];
    steps.forEach((s, i) => {
      if (i > 0) out.push({ key: "step" + i, kind: "step", when: { ...steps[i - 1].until }, temp: s.temp, note: s.note || null });
    });
    const groups = new Map();
    for (const h of (r && r.hops) || []) {
      if (h.use !== "dry") continue;
      const when = h.at_plato != null ? { plato: h.at_plato } : h.at_day != null ? { days: h.at_day } : h.at_stage ? { stage: h.at_stage } : { stage: "slowing" };
      const days = h.days ?? 3, k = JSON.stringify(when) + "|" + days;
      if (!groups.has(k)) groups.set(k, { when, days, hops: [] });
      groups.get(k).hops.push({ name: loc(h.name, "en"), g: h.g });
    }
    [...groups.values()].forEach((g, j, all) => {
      out.push({ key: "hop" + j, kind: "hop", when: g.when, hops: g.hops, days: g.days, n: all.length > 1 ? j + 1 : null });
      out.push({ key: "hop" + j + "x", kind: "hopOut", when: { after: "hop" + j, days: g.days }, hops: g.hops, days: g.days, n: all.length > 1 ? j + 1 : null });
    });
    ((r && r.actions) || []).forEach((a, i) => {
      const when = a.when && Number.isInteger(a.when.after) ? { after: "act" + a.when.after, days: a.when.days } : a.when;
      out.push({ key: "act" + i, kind: "custom", when, text: a.text });
    });
    return out;
  }

  // Пора ли действию. ctx: {stage, gravity (°P), days (от начала партии), now, ready: {lo} | null,
  // state: {key: {fired, done}}} — fired/done из базы (для «через N дней после»).
  function actionDue(a, ctx) {
    const w = a.when || {}, si = (s) => STAGES.indexOf(s);
    if (w.after != null) {
      const b = ctx.state && ctx.state[w.after], t0 = b && (b.done || b.fired);
      return t0 != null && ctx.now - t0 >= w.days * 86400e3;
    }
    if (w.stage) return ctx.stage != null && si(ctx.stage) >= si(w.stage);
    if (w.plato != null) return ctx.gravity != null && ctx.gravity <= w.plato;
    if (w.days != null) return ctx.days != null && ctx.days >= w.days;
    if (w.before_end_h != null) return (ctx.stage != null && si(ctx.stage) >= si("done")) || (!!ctx.ready && ctx.now >= ctx.ready.lo - w.before_end_h * 3600e3);
    return false;
  }

  // Текст напоминания на языке: {title, body}. Один словарь для push (воркер) и для приложения.
  const ACT_TEXT = {
    en: { step: ["Recipe step: {t}", "Set {t}."], hop: ["Dry hop{n}", "Add {hops}. Keep for {days} d."], hopOut: ["Dry hop{n} is done", "{hops}: {days} d have passed — take the hops out or bottle."], custom: ["Recipe step", ""], g: "g", d: "d" },
    ru: { step: ["Шаг рецепта: {t}", "Выставь {t}."], hop: ["Сухое охмеление{n}", "Добавь {hops}. Держать {days} дн."], hopOut: ["Сухое охмеление{n} — время вышло", "{hops}: прошло {days} дн. — достань хмель или разливай."], custom: ["Пора по рецепту", ""], g: "г", d: "дн." },
    uk: { step: ["Крок рецепта: {t}", "Встанови {t}."], hop: ["Сухе охмелення{n}", "Додай {hops}. Тримати {days} дн."], hopOut: ["Сухе охмелення{n} — час минув", "{hops}: минуло {days} дн. — дістань хміль або розливай."], custom: ["Час за рецептом", ""], g: "г", d: "дн." },
    es: { step: ["Paso de la receta: {t}", "Pon {t}."], hop: ["Dry hop{n}", "Añade {hops}. Déjalo {days} d."], hopOut: ["Dry hop{n}: tiempo cumplido", "{hops}: han pasado {days} d; saca el lúpulo o embotella."], custom: ["Toca hacer algo de la receta", ""], g: "g", d: "d" },
  };
  function actionText(a, lang) {
    const T = ACT_TEXT[lang] || ACT_TEXT.en;
    const num = (v) => { const s = String(Math.round(v * 10) / 10); return lang === "en" ? s : s.replace(".", ","); };
    const fill = (str) => str.replace(/\{(\w+)\}/g, (_, k) =>
      k === "t" ? (a.temp[0] === a.temp[1] ? `${num(a.temp[0])} °C` : `${num(a.temp[0])}–${num(a.temp[1])} °C`)
      : k === "hops" ? a.hops.map((h) => `${h.name} ${num(h.g)} ${T.g}`).join(", ")
      : k === "days" ? num(a.days) : k === "n" ? (a.n ? " " + a.n : "") : "");
    const [title, body] = T[a.kind] || T.custom;
    // У шага — заметка рецепта вместо «Выставь …» (температура уже в заголовке).
    if (a.kind === "step" && loc(a.note, lang)) return { title: fill(title), body: loc(a.note, lang) };
    return { title: fill(title), body: [fill(body), a.kind === "custom" ? loc(a.text, lang) : ""].filter(Boolean).join(" ").trim() };
  }

  const summary = (r) => ({ id: r.id, style: r.style, name: r.name, og: r.og, fg: r.fg, abv: r.abv ?? null, ibu: r.ibu ?? null, ebc: r.ebc ?? null,
    tags: Array.isArray(r.tags) ? r.tags : undefined, base: r.origin && r.origin.base || undefined });

  // Норма температуры для оповещений — от минимума до максимума всех шагов брожения.
  function range(r) {
    const steps = (r && r.fermentation) || [];
    if (!steps.length) return null;
    return [Math.min(...steps.map((x) => x.temp[0])), Math.max(...steps.map((x) => x.temp[1]))];
  }

  // Текущий шаг — первый, условие которого ещё не выполнено (после последнего — последний).
  // at: {stage, gravity, days} — стадия из анализа, текущая плотность °P, дни от старта партии.
  function stepIndex(r, at) {
    const steps = (r && r.fermentation) || [];
    const reached = (u) => {
      if (u.stage) return at.stage != null && STAGES.indexOf(at.stage) >= STAGES.indexOf(u.stage);
      if (u.plato != null) return at.gravity != null && at.gravity <= u.plato;
      if (u.days != null) return at.days != null && at.days >= u.days;
      return false;
    };
    const i = steps.findIndex((x) => !reached(x.until));
    return i < 0 ? steps.length - 1 : i;
  }

  // Сахар для розлива. Остаточный CO₂ при температуре пива T (°C), затем граммы сахарозы на литр;
  // декстрозы нужно на 10 % больше.
  function residualCO2(tc) {
    const f = tc * 9 / 5 + 32;
    return 3.0378 - 0.050062 * f + 0.00026555 * f * f;
  }
  function priming({ vol, tc, liters, sugar }) {
    const perL = Math.max(0, (vol - residualCO2(tc)) * 3.82) * (sugar === "dextrose" ? 1.1 : 1);
    return { residual: residualCO2(tc), perL, total: perL * liters, bottle: (l) => perL * l, thick: vol > 3.3 };
  }

  globalThis.Recipe = { STAGES, loc, check, summary, range, stepIndex, priming, residualCO2, actions, actionDue, actionText };
})();
