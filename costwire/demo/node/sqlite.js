// node:sqlite, on top of the SQLite that its authors compile for browsers. Only what CostWire
// uses: exec, prepare, and running a statement with values in order, for objects or for arrays.
import start from '../sqlite/index.mjs';

const { capi, oo1 } = await start();

class Statement {
  #db;
  #statement;
  #columns;
  #arrays = false;

  constructor(db, statement) {
    this.#db = db;
    this.#statement = statement;
    this.#columns = statement.columnCount ? statement.getColumnNames([]) : [];
  }

  #begin(values) {
    const statement = this.#statement;
    statement.reset();
    if (!statement.parameterCount) return;
    statement.clearBindings();
    for (const [i, value] of values.entries()) {
      if (value !== null && !['string', 'number', 'bigint'].includes(typeof value)) throw new TypeError(`Provided value cannot be bound to SQLite parameter ${i + 1}.`);
      statement.bind(i + 1, value);
    }
  }

  setReturnArrays(on) {
    this.#arrays = on;
  }

  #row() {
    const row = this.#arrays ? [] : Object.create(null);
    for (const [i, name] of this.#columns.entries()) {
      const value = this.#statement.get(i);
      if (typeof value === 'bigint') throw new RangeError(`Value is too large to be represented as a JavaScript number: ${value}`);
      row[this.#arrays ? i : name] = value;
    }
    return row;
  }

  run(...values) {
    this.#begin(values);
    while (this.#statement.step());
    this.#statement.reset();
    return { changes: this.#db.changes(), lastInsertRowid: Number(capi.sqlite3_last_insert_rowid(this.#db)) };
  }

  get(...values) {
    this.#begin(values);
    const row = this.#statement.step() ? this.#row() : undefined;
    this.#statement.reset();
    return row;
  }

  * iterate(...values) {
    this.#begin(values);
    try {
      while (this.#statement.step()) yield this.#row();
    } finally {
      this.#statement.reset();
    }
  }

  all(...values) {
    return [...this.iterate(...values)];
  }
}

export class DatabaseSync {
  #db;

  constructor(file) {
    if (file !== ':memory:') throw new Error('The demo has no files.');
    this.#db = new oo1.DB(file);
  }

  get isOpen() {
    return this.#db.isOpen();
  }

  exec(sql) {
    this.#db.exec(sql);
  }

  prepare(sql) {
    return new Statement(this.#db, this.#db.prepare(sql));
  }

  close() {
    this.#db.close();
  }
}

export const backup = async () => { throw new Error('The demo has no files.'); };
