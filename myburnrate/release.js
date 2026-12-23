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
  if (typeof data.tag_name !== 'string' || !/^v\d+\.\d+\.\d+$/.test(data.tag_name)) return;
  const tag = data.tag_name;
  const v = tag.slice(1);
  const installer = 'myBurnRate_' + v + '_x64-setup.exe';
  const wheel = 'burnrate-' + v + '-py3-none-any.whl';
  const url = name => releases + '/download/' + tag + '/' + name;
  if (![installer, wheel, installer + '.sig', wheel + '.sig', 'SHA256SUMS'].every(name =>
    data.assets.some(a => a.name === name && a.state === 'uploaded' && a.browser_download_url === url(name))
  )) return;
  document.querySelector('[data-burnrate-version]').textContent = tag;
  const notes = document.querySelector('[data-version]');
  if (!notes) return; // The Labs home page only shows the version.
  for (const link of document.querySelectorAll('[data-download]')) link.href = url(installer);
  document.querySelector('[data-wheel]').href = url(wheel);
  notes.href = releases + '/tag/' + tag;
}
releaseLinks().catch(() => { /* Static links still lead to GitHub Releases. */ });
