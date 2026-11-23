// Полином плотности по наклону, как в приложении: числа, tilt (t), + - * / ^ и скобки.
// В воркере нельзя new Function, поэтому — маленький разбор выражения. null — формулы нет или она неверна.
export function compileFormula(src) {
  if (!src || !src.trim()) return null;
  const s = src.replace(/tilt/gi, "t").replace(/\s+/g, "");
  if (!/^[0-9t.+\-*/^()eE]+$/.test(s)) return null;
  const tokens = s.match(/\d*\.?\d+(?:[eE][+-]?\d+)?|\d+\.|t|[+\-*/^()]/g);
  if (!tokens || tokens.join("") !== s) return null;
  let i = 0;
  const peek = () => tokens[i], take = () => tokens[i++];
  // expr: term (± term)*; term: power (*/ power)*; power: unary (^ power)?; unary: -unary | primary
  const expr = () => { let f = term(); while (peek() === "+" || peek() === "-") { const op = take(), a = f, b = term(); f = op === "+" ? (t) => a(t) + b(t) : (t) => a(t) - b(t); } return f; };
  const term = () => { let f = power(); while (peek() === "*" || peek() === "/") { const op = take(), a = f, b = power(); f = op === "*" ? (t) => a(t) * b(t) : (t) => a(t) / b(t); } return f; };
  const power = () => { const a = unary(); if (peek() === "^") { take(); const b = power(); return (t) => a(t) ** b(t); } return a; };
  const unary = () => { if (peek() === "-") { take(); const a = unary(); return (t) => -a(t); } if (peek() === "+") { take(); return unary(); } return primary(); };
  const primary = () => {
    const tok = take();
    if (tok === "t") return (t) => t;
    if (tok === "(") { const f = expr(); if (take() !== ")") throw new Error("bracket"); return f; }
    const v = Number(tok);
    if (tok == null || !Number.isFinite(v)) throw new Error("number");
    return () => v;
  };
  try {
    const f = expr();
    if (i !== tokens.length || !Number.isFinite(f(25))) return null;
    return f;
  } catch { return null; }
}
