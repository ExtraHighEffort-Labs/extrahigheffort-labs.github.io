// A key on its way from the page where it was pasted to the page that connects it. It lives in
// the memory of this window for as long as that takes: never in the address, never in storage.
let held = null;

/** @param {{ provider: string, type: string, name: string, values: object, options: object }} found */
export const hold = (found) => { held = found; };

/** What was held for this provider. It is only handed over once. */
export function take(provider) {
  const mine = held?.provider === provider ? held : null;
  held = null;
  return mine;
}
