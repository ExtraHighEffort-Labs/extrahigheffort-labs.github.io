// Which color stands for what. A provider keeps its color wherever it is drawn; a project has
// the one its owner chose. Two things in one chart never share a color.

const ORDER = ['blue', 'orange', 'teal', 'yellow', 'pink', 'green', 'purple', 'red'];
const OWN = { openai: 'blue', anthropic: 'orange', twilio: 'teal', openrouter: 'yellow', minimax: 'pink', vast: 'green', deepseek: 'purple', aws: 'red', elevenlabs: 'indigo', digitalocean: 'lime', fixed: 'brown', none: 'gray' };
const CLASSES = { reported: 'blue', allocated: 'teal', estimated: 'yellow', manual: 'brown', incomplete: 'red' };

/**
 * What the bars of a chart are split into, with a color each, or null for bars of one piece.
 * The series says which parts it has, the biggest first; the rows know what they are called.
 * @param {string} group
 * @param {{ parts?: string[] }} series
 * @param {{ key: string, name: string, color?: string }[]} rows
 */
export function partsOf(group, series, rows) {
  const chosen = (series.parts ?? []).map((key) => rows.find((row) => row.key === key));
  if (chosen.length < 2) return null;
  const taken = new Set();
  const wish = (row) => (group === 'project' ? (row.key === 'none' ? 'gray' : row.color) : group === 'provider' ? OWN[row.key] : group === 'class' ? CLASSES[row.key] : null);
  const colors = chosen.map((row) => { const c = wish(row); if (!c || taken.has(c)) return null; taken.add(c); return c; });
  return chosen.map((row, i) => {
    const color = colors[i] ?? ORDER.find((c) => !taken.has(c)) ?? 'gray';
    taken.add(color);
    return { key: row.key, name: row.name, color: `var(--c-${color})` };
  });
}
