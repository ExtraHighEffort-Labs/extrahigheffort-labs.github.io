(() => {
  'use strict';
  const project = 'ExtraHighEffort-Labs/zcode-acp';
  const base = 'https://github.com/' + project + '/releases';
  // API failure leaves a dated compatibility label and working Releases links.
  async function latest() {
    const response = await fetch('https://api.github.com/repos/' + project + '/releases/latest', {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', priority: 'low'
    });
    if (!response.ok) return;
    const r = await response.json();
    const tag = r.tag_name;
    if (r.draft !== false || r.prerelease !== false || typeof tag !== 'string' ||
        !/^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(tag) ||
        r.html_url !== base + '/tag/' + tag || !Array.isArray(r.assets)) return;
    const v = tag.slice(1);
    // Keep the static version when a stale cached API response predates it.
    const current = document.querySelectorAll('[data-z-version]')[0]?.textContent;
    if (current && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(current)) {
      const floor = current.slice(1).split('.').map(Number);
      const parts = v.split('.').map(Number);
      const i = parts.findIndex((n, index) => n !== floor[index]);
      if (i >= 0 && parts[i] < floor[i]) return;
    }
    const stem = 'zcode-acp-' + v + '-win32-x64';
    const setup = stem + '-Setup.exe', zip = stem + '.zip';
    const files = {setup, zip, setupSum: setup + '.sha256', zipSum: zip + '.sha256'};
    const url = name => base + '/download/' + tag + '/' + name;
    for (const name of Object.values(files)) {
      const matches = r.assets.filter(a => a?.name === name);
      const a = matches[0];
      if (matches.length !== 1 || a.state !== 'uploaded' || a.browser_download_url !== url(name) ||
          !/^sha256:[a-f0-9]{64}$/.test(a.digest) || !Number.isSafeInteger(a.size) || a.size <= 0) return;
    }
    for (const item of document.querySelectorAll('[data-z-version]')) item.textContent = tag;
    for (const link of document.querySelectorAll('[data-z-file]')) {
      const name = files[link.dataset.zFile];
      if (name) link.href = url(name);
    }
    for (const el of document.querySelectorAll('[data-z-name]')) el.textContent = setup;
    for (const link of document.querySelectorAll('[data-z-notes]')) link.href = base + '/tag/' + tag;
  }
  latest().catch(() => {});
})();