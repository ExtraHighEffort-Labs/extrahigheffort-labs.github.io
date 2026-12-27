// Runs before anything is drawn. The page is the one CostWire serves; here its questions go to a
// worker (server.js) instead of over the network.
(() => {
  const root = document.documentElement;
  const base = new URL(document.currentScript.src).pathname.replace(/\/boot\.js$/, '');
  root.dataset.base = base;
  if (window.top === window) root.dataset.leave = base.replace(/[^/]+$/, '');
  try {
    const wanted = localStorage.getItem('costwire:theme');
    if (wanted === 'light' || wanted === 'dark') document.querySelector('meta[name="color-scheme"]').content = wanted;
  } catch {
    // Storage is switched off: follow the system.
  }

  const waiting = new Map();
  let last = 0;
  const worker = new Worker(`${base}/server.js`, { type: 'module' });
  const ready = new Promise((resolve) => {
    worker.addEventListener('message', ({ data }) => {
      if (data.ready) resolve();
      waiting.get(data.id)?.(data);
      waiting.delete(data.id);
    });
  });
  ready.then(() => document.getElementById('starting')?.remove());
  // Without the worker nothing is ever answered, and this stays on the empty page.
  worker.addEventListener('error', () => {
    const note = document.getElementById('starting');
    if (!note) return;
    note.classList.add('failed');
    note.textContent = 'The demo does not start in this browser. It needs one from 2024 or later, with WebAssembly.';
  });

  const web = window.fetch;
  window.fetch = async (address, options = {}) => {
    const { pathname, search } = new URL(address, location.href);
    if (!pathname.startsWith(`${base}/api/`)) return web(address, options);
    const { method = 'GET', body } = options;
    await ready;
    const id = ++last;
    const answer = await new Promise((resolve) => {
      waiting.set(id, resolve);
      worker.postMessage({ id, method, body, url: `${pathname.slice(base.length)}${search}` });
    });
    return new Response(answer.body, { status: answer.status, headers: { 'content-type': answer.type, ...(answer.name ? { 'content-disposition': answer.name } : {}) } });
  };

  // A file to save is a plain link in the page, and there is no server behind it here.
  addEventListener('click', async (event) => {
    const link = event.target.closest?.('a[download]');
    if (!link?.pathname.startsWith(`${base}/api/`)) return;
    event.preventDefault();
    const answer = await window.fetch(link.href);
    const file = URL.createObjectURL(await answer.blob());
    Object.assign(document.createElement('a'), { href: file, download: /filename="([^"]+)"/.exec(answer.headers.get('content-disposition'))?.[1] ?? '' }).click();
    setTimeout(() => URL.revokeObjectURL(file), 60_000);
  }, true);
})();
