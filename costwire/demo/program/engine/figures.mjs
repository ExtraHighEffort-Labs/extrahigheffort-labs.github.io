// Turning charges into totals.
//
// Every number CostWire shows is a sum over the same list of cells, one per day, source, kind
// and class, after project shares and credits have been worked out. Grouping by project,
// provider, day or anything else only changes the key. That is what makes the parts add up to
// the whole on every screen, in the CLI and in every export.
//
//   gross    what was charged: usage, fees and tax, less refunds and discounts
//   credits  what promotions paid for: credits on the provider's bill, then the user's own
//   net      gross less credits: what is actually owed

export const CLASSES = ['reported', 'allocated', 'estimated', 'incomplete', 'manual'];

export class Figures {
  gross = 0n;
  credits = 0n; // negative or zero
  classes = {};

  add({ kind, class: name, amount, covered }) {
    if (kind === 'credit') this.credits += amount;
    else {
      this.gross += amount;
      this.classes[name] = (this.classes[name] ?? 0n) + amount;
    }
    if (covered) this.credits -= covered;
    return this;
  }

  merge(other) {
    this.gross += other.gross;
    this.credits += other.credits;
    for (const [name, amount] of Object.entries(other.classes)) this.classes[name] = (this.classes[name] ?? 0n) + amount;
    return this;
  }

  get net() {
    return this.gross + this.credits;
  }
}

/** Totals per unit. Different units are never added together. */
export class Totals {
  units = new Map();

  add(cell) {
    this.unit(cell.unit).add(cell);
    return this;
  }

  merge(other) {
    for (const [unit, figures] of other.units) this.unit(unit).merge(figures);
    return this;
  }

  unit(unit) {
    return at(this.units, unit, () => new Figures());
  }

  has(unit) {
    return this.units.has(unit);
  }
}

export function total(cells) {
  const totals = new Totals();
  for (const cell of cells) totals.add(cell);
  return totals;
}

/** What a key leads to in a map. The first time, that is made. */
export function at(map, key, make) {
  let found = map.get(key);
  if (found === undefined) map.set(key, (found = make()));
  return found;
}

/** Totals per key. `keyOf` may return undefined to leave a charge out. */
export function groupBy(cells, keyOf) {
  const groups = new Map();
  for (const cell of cells) {
    const key = keyOf(cell);
    if (key !== undefined) at(groups, key, () => new Totals()).add(cell);
  }
  return groups;
}

// What a charge can be picked by.
const FIELDS = {
  provider: (c) => c.provider,
  account: (c) => c.account,
  project: (c) => c.project,
  source: (c) => c.source,
  expense: (c) => c.expense ?? null,
  environment: (c) => c.environment ?? null,
  unit: (c) => c.unit,
  class: (c) => c.class,
  kind: (c) => c.kind,
};

/**
 * A test for charges matching a filter. Every field is optional and takes one value or several.
 * `project: [null]` selects unassigned spend. A charge that was converted is found by both of its
 * currencies: the one it is counted in, and the one it was charged in.
 */
export function matcher(filter = {}) {
  const tests = Object.entries(FIELDS).filter(([name]) => filter[name] != null).map(([name, read]) => {
    const wanted = new Set([].concat(filter[name]));
    return name === 'unit' ? (cell) => wanted.has(cell.unit) || wanted.has(cell.original?.unit) : (cell) => wanted.has(read(cell));
  });
  return (cell) => tests.every((fits) => fits(cell));
}
