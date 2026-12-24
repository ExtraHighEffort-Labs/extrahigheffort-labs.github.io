// Finding by name, the same way everywhere: accents and capitals do not matter.
const words = (text) => String(text).toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');

/** How well a name answers what was typed. Lower is better, null is not at all. */
export function fit(name, typed) {
  const n = words(name);
  const t = words(typed.trim());
  if (!t) return 0;
  if (n.startsWith(t)) return 1;
  if (n.split(/[\s./-]+/).some((w) => w.startsWith(t))) return 2;
  if (n.includes(t)) return 3;
  return t.split(/\s+/).every((w) => n.includes(w)) ? 4 : null;
}
