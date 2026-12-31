'use strict';

// Keep usable release links if the API is offline or rate-limited. Never navigate
// to a URL from the response. Build destinations from the pinned project and tag.
async function releaseLinks() {
  const project = 'ExtraHighEffort-Labs/myBurnRate';
  const releases = 'https://github.com/' + project + '/releases';
  const response = await fetch('https://api.github.com/repos/' + project + '/releases/latest', {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', priority: 'low'
  });
  if (!response.ok) return;
  const data = await response.json();
  if (data.draft !== false || data.prerelease !== false || !Array.isArray(data.assets)) return;
  const tag = data.tag_name;
  const stable = /^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
  if (typeof tag !== 'string' || !stable.test(tag) || data.html_url !== releases + '/tag/' + tag) return;
  const version = document.querySelector('[data-burnrate-version]');
  if (!version) return;
  const v = tag.slice(1);
  // Ignore an older cached response. Compare numeric components so 0.7.10 follows 0.7.9.
  if (stable.test(version.textContent)) {
    const floor = version.textContent.slice(1).split('.').map(Number);
    const parts = v.split('.').map(Number);
    const i = parts.findIndex((n, index) => n !== floor[index]);
    if (i !== -1 && parts[i] < floor[i]) return;
  }
  const installer = 'myBurnRate_' + v + '_x64-setup.exe';
  const wheel = 'burnrate-' + v + '-py3-none-any.whl';
  const url = name => releases + '/download/' + tag + '/' + name;
  for (const name of [installer, wheel, installer + '.sig', wheel + '.sig', 'SHA256SUMS']) {
    const matches = data.assets.filter(a => a?.name === name);
    const asset = matches[0];
    if (matches.length !== 1 || asset.state !== 'uploaded' || asset.browser_download_url !== url(name) ||
        !Number.isSafeInteger(asset.size) || asset.size <= 0 || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) return;
  }
  version.textContent = tag;
  const notes = document.querySelector('[data-version]');
  if (!notes) return; // The Labs home page only shows the version.
  for (const link of document.querySelectorAll('[data-download]')) link.href = url(installer);
  document.querySelector('[data-wheel]').href = url(wheel);
  notes.href = releases + '/tag/' + tag;
}
releaseLinks().catch(() => { /* Static links still lead to GitHub Releases. */ });
