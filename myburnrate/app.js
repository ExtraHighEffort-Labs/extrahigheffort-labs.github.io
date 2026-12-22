'use strict';

const screenButton = document.querySelector('#switch');
const frame = document.querySelector('.frame');
const screenshot = frame.querySelector('img');
const overviewAlt = screenshot.alt;

screenButton.hidden = false;
screenButton.addEventListener('click', () => {
  const spend = frame.classList.toggle('spend');
  screenButton.textContent = spend ? 'Show Overview' : 'Show Spend';
  screenshot.alt = spend
    ? 'Sample Spend shows $127.34 at API rates, with a chart and breakdown by model.'
    : overviewAlt;
});

const pace = document.querySelector('#pace');
const reset = 134;
function forecast() {
  const multiple = pace.valueAsNumber / 100;
  const minutes = Math.round(70 / multiple);
  const gap = reset - minutes;
  const hour = Math.floor((140 + minutes) / 60);
  const minute = String((140 + minutes) % 60).padStart(2, '0');
  const label = minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
  document.querySelector('#left').value = label;
  document.querySelector('#factor').textContent = multiple + '×';
  pace.setAttribute('aria-valuetext', multiple + ' times the current pace');
  document.querySelector('progress').value = Math.min(reset, minutes);
  document.querySelector('#advice').textContent = gap > 0
    ? 'Switch at ' + hour + ':' + minute + ' PM for ' + gap + (gap === 1 ? ' minute.' : ' minutes.')
    : 'Your plan lasts until the 4:34 PM reset.';
}
pace.addEventListener('input', forecast);
forecast();
document.querySelector('#control').hidden = false;
document.querySelector('#prompt').hidden = false;

// Keep usable release links if the API is offline or rate-limited. Never navigate
// to a URL from the response. Build destinations from the pinned project and tag.
async function releaseLinks() {
  const project = 'ExtraHighEffort/myBurnRate';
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
  for (const link of document.querySelectorAll('[data-download]')) link.href = url(installer);
  document.querySelector('[data-wheel]').href = url(wheel);
  const notes = document.querySelector('[data-version]');
  notes.textContent = tag + ' release notes';
  notes.href = releases + '/tag/' + tag;
}
releaseLinks().catch(() => { /* Static links still lead to GitHub Releases. */ });
