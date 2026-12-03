// Состояние напоминаний по рецепту (таблица action_state): (стик, партия, рецепт, действие) → когда
// напомнили, сделано, отложено до. Отдельно от actions.js: его читает GET /api/devices на каждом обновлении
// приложения, и тянуть туда разбор партии и правила рецептов незачем.

export async function stateOf(env, hash, batch, recipe) {
  const { results } = await env.DB.prepare("SELECT key, fired, done, snooze FROM action_state WHERE owner = ?1 AND batch_start = ?2 AND recipe = ?3")
    .bind(hash, batch, recipe).all();
  return Object.fromEntries(results.map((x) => [x.key, x]));
}

export const upsert = (env, hash, batch, recipe, key, fields) => {
  const cols = Object.keys(fields);
  return env.DB.prepare(
    `INSERT INTO action_state (owner, batch_start, recipe, key, ${cols.join(", ")}) VALUES (?1, ?2, ?3, ?4, ${cols.map((_, i) => "?" + (i + 5)).join(", ")})
     ON CONFLICT (owner, batch_start, recipe, key) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")}`
  ).bind(hash, batch, recipe, key, ...Object.values(fields)).run();
};

// Состояние действий текущей партии — в /api/devices: {key: {fired, done, snooze}}.
export async function actionsState(env, stick) {
  if (!stick.batch_start || !stick.recipe) return {};
  const st = await stateOf(env, stick.hash, stick.batch_start, stick.recipe);
  delete st._init;
  return Object.fromEntries(Object.entries(st).map(([k, v]) => [k, { fired: v.fired ?? null, done: v.done ?? null, snooze: v.snooze ?? null }]));
}
