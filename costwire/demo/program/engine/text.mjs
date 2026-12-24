// Bytes → text. The page and the command line read files with this, so both see the same words.

// What the old Windows code page has where Latin-1 has control characters, from 0x80 to 0x9F.
// Written out because Node 22 decodes these as Latin-1, and the euro sign is one of them.
const WINDOWS = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * Exports come in whatever an office program saved: UTF-8, UTF-16 with a mark in front, or the
 * old Windows code page, where ä and € are single bytes that are not valid UTF-8.
 *
 * @param {Uint8Array} bytes
 */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes).replace(/[\u0080-\u009f]/g, (c) => WINDOWS[c.charCodeAt(0) - 0x80]);
  }
}
