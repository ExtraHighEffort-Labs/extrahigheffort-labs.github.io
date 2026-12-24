const wait = (ms, value) => new Promise((resolve) => { globalThis.setTimeout(resolve, ms, value); });
export { wait as setTimeout };
