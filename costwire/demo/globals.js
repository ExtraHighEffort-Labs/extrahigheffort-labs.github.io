// What Node has and a browser does not, as far as CostWire uses it when it runs as the demo.

const utf8 = new TextEncoder();
const LATIN = 0x8000;

/** Bytes that can be written as text. */
class Buffer extends Uint8Array {
  static from(value, encoding = 'utf8') {
    if (typeof value !== 'string') return new Buffer(value);
    if (encoding === 'hex') return new Buffer(value.match(/../g)?.map((pair) => parseInt(pair, 16)) ?? []);
    if (encoding.startsWith('base64')) return new Buffer([...atob(value.replaceAll('-', '+').replaceAll('_', '/'))].map((c) => c.charCodeAt(0)));
    return new Buffer(utf8.encode(value));
  }

  static concat(parts) {
    const all = new Buffer(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }

  static byteLength(text) {
    return utf8.encode(text).length;
  }

  toString(encoding = 'utf8') {
    if (encoding === 'hex') return Array.from(this, (byte) => byte.toString(16).padStart(2, '0')).join('');
    if (!encoding.startsWith('base64')) return new TextDecoder().decode(this);
    let text = '';
    for (let at = 0; at < this.length; at += LATIN) text += String.fromCharCode(...this.subarray(at, at + LATIN));
    const packed = btoa(text);
    return encoding === 'base64' ? packed : packed.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }
}

globalThis.Buffer = Buffer;
globalThis.process = { platform: 'browser', env: {}, versions: {}, pid: 1, emitWarning() {} };
// SQLite can keep its files in a browser. The demo keeps nothing.
globalThis.sqlite3ApiConfig = { disable: { vfs: { kvvfs: true, opfs: true, 'opfs-sahpool': true, 'opfs-wl': true } } };
