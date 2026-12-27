// Bounded extraction of simple PDF text operators. No shell, remote services, renderers or active content.
// Output is an editable draft only. The user supplies the independent statement total and reviews each line.
import { UserError } from './errors.mjs';

const unsupported = () => { throw new UserError('No readable invoice text. Use an unencrypted text PDF, CSV or JSON. Scans and custom font maps need manual entry.'); };
function literal(text, start) {
  let out = '', depth = 1, i = start + 1;
  while (i < text.length && depth) {
    const c = text[i++];
    if (c === '\\') {
      const next = text[i++];
      if (/[0-7]/.test(next)) {
        let octal = next;
        while (octal.length < 3 && /[0-7]/.test(text[i])) octal += text[i++];
        out += String.fromCharCode(parseInt(octal, 8));
      } else if (next !== '\n' && next !== '\r') out += ({ n: '\n', t: '\t', r: '\r' })[next] ?? next;
    } else if (c === ')' && --depth === 0) break;
    else { if (c === '(') depth++; out += c; }
  }
  if (depth) unsupported();
  return { out, i };
}

function textBlocks(source) {
  const parts = [];
  let i = 0;
  while (i < source.length) {
    const a = source.indexOf('BT', i);
    if (a < 0) break;
    const b = source.indexOf('ET', a + 2);
    if (b < 0) break;
    const body = source.slice(a + 2, b);
    i = b + 2;
    let value = '';
    for (let j = 0; j < body.length;) {
      if (body[j] === '(') {
        const token = literal(body, j);
        j = token.i;
        value += token.out;
      } else if (body[j] === '<' && body[j + 1] !== '<') {
        const last = body.indexOf('>', j + 1);
        if (last < 0) break;
        const hex = body.slice(j + 1, last).replace(/\s/g, '');
        if (/^[a-fA-F0-9]+$/.test(hex)) value += Buffer.from(hex, 'hex').toString('latin1');
        j = last + 1;
      } else {
        if (['Tj', 'TJ', 'T*', 'Td', 'TD'].includes(body.slice(j, j + 2)) && value.trim()) {
          parts.push(value.trim()); value = '';
        }
        j++;
      }
    }
    if (value.trim()) parts.push(value.trim());
  }
  return parts;
}

function latin(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

// The installed app and the static demo both provide Web Streams.
async function unpack(data, max) {
  if (typeof DecompressionStream !== 'function') unsupported();
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    max -= value.length;
    if (max < 0) { await reader.cancel(); unsupported(); }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

export async function extractInvoice(buffer) {
  if (buffer.length > 4 * 1024 * 1024) unsupported();
  const input = latin(buffer);
  if (!input.startsWith('%PDF-') || /\/Encrypt\b/.test(input)) unsupported();
  const blocks = [];
  const mark = /\bstream\r?\n/g;
  let remaining = 8 * 1024 * 1024;
  let count = 0;
  for (let m; (m = mark.exec(input));) {
    if (++count > 256 || remaining < 1) unsupported();
    const end = input.indexOf('endstream', mark.lastIndex);
    if (end < 0) unsupported();
    const dictionary = input.slice(Math.max(0, m.index - 2048), m.index).split('endobj').at(-1);
    let data = buffer.subarray(mark.lastIndex, end);
    mark.lastIndex = end + 9;
    if (/\/Image\b/.test(dictionary)) continue;
    if (/\/FlateDecode\b/.test(dictionary)) {
      const length = /\/Length\s+(\d+)\s*(?=\/|>>)/.exec(dictionary)?.[1];
      if (length) data = data.subarray(0, Number(length));
      else if (data.at(-1) === 10) data = data.subarray(0, data.at(-2) === 13 ? -2 : -1);
      try { data = await unpack(data, remaining); } catch { unsupported(); }
    } else if (/\/Filter\b/.test(dictionary)) unsupported();
    remaining -= data.length;
    if (remaining < 0) unsupported();
    const text = textBlocks(latin(data)).join('\n');
    if (text) blocks.push(text);
  }
  const result = blocks.join('\n').replace(/[\x00-\x08\x0b-\x1f]/g, '').trim();
  if (!result || result.length > 1_000_000) unsupported();
  return result;
}
