// The parts of node:crypto that the demo reaches. Browsers have SHA-256 as well, but only as a
// promise, and a report wants its code at once.

const K = new Uint32Array(64);
const START = new Uint32Array(8);
{
  // The first 32 bits behind the point of the roots of the first primes, as the standard says.
  const part = (x) => Math.floor((x - Math.floor(x)) * 2 ** 32);
  for (let n = 2, found = 0; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (!prime) continue;
    if (found < 8) START[found] = part(Math.sqrt(n));
    K[found++] = part(Math.cbrt(n));
  }
}
const turn = (x, by) => (x >>> by) | (x << (32 - by));

function sha256(message) {
  const length = message.length;
  const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
  padded.set(message);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 2 ** 29));
  view.setUint32(padded.length - 4, (length << 3) >>> 0);
  const state = START.slice();
  const w = new Uint32Array(64);
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15];
      const b = w[i - 2];
      w[i] = w[i - 16] + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + w[i - 7] + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const one = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [h, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
    }
    for (const [i, value] of [a, b, c, d, e, f, g, h].entries()) state[i] += value;
  }
  const out = Buffer.from(new Uint8Array(32));
  const written = new DataView(out.buffer);
  for (const [i, value] of state.entries()) written.setUint32(i * 4, value);
  return out;
}

const written = (bytes, encoding) => (encoding ? bytes.toString(encoding) : bytes);
const only = (name) => { if (name !== 'sha256') throw new Error(`The demo has no ${name}.`); };

function collect(finish) {
  const parts = [];
  const self = {
    update(part) {
      parts.push(typeof part === 'string' ? Buffer.from(part) : part);
      return self;
    },
    digest: (encoding) => written(finish(Buffer.concat(parts)), encoding),
  };
  return self;
}

export function createHash(name) {
  only(name);
  return collect(sha256);
}

export function createHmac(name, key) {
  only(name);
  const bytes = typeof key === 'string' ? Buffer.from(key) : key;
  const block = new Uint8Array(64);
  block.set(bytes.length > 64 ? sha256(bytes) : bytes);
  return collect((message) => sha256(Buffer.concat([block.map((b) => b ^ 0x5c), sha256(Buffer.concat([block.map((b) => b ^ 0x36), message]))])));
}

export const randomBytes = (count) => Buffer.from(crypto.getRandomValues(new Uint8Array(count)));
/** The browser's own function for this only exists on pages that came over HTTPS. */
export const randomUUID = () => {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
};
export const timingSafeEqual = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);
export const sign = () => { throw new Error('The demo signs nothing.'); };
