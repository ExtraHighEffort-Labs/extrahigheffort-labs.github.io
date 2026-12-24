'use strict';

const picks = [...document.querySelectorAll('.options input')];
const toggle = document.querySelector('#toggle');
const save = document.querySelector('#save');

function updateKit() {
  const count = picks.filter(pick => pick.checked).length;
  for (const pick of picks) {
    document.getElementById(pick.value).hidden = !pick.checked;
  }
  document.querySelector('#count').textContent = count + (count === 1 ? ' tool selected' : ' tools selected');
  document.querySelector('#empty').hidden = count !== 0;
  save.hidden = count === 0;
  toggle.textContent = count === picks.length ? 'Clear all' : 'Select all';
}

for (const pick of picks) {
  pick.hidden = false;
  pick.addEventListener('change', updateKit);
}
toggle.hidden = false;
toggle.addEventListener('click', () => {
  const all = picks.every(pick => pick.checked);
  for (const pick of picks) pick.checked = !all;
  updateKit();
});

save.addEventListener('click', () => {
  const guide = ['EffortKit | ExtraHighEffort Labs', 'Install each tool separately using the links below.'];
  for (const step of document.querySelectorAll('#setup li:not([hidden])')) {
    const link = step.querySelector('a');
    const url = new URL(link.getAttribute('href'), document.querySelector('link[rel="canonical"]').href);
    guide.push('', link.textContent.replace(' →', ''), step.querySelector('span').textContent, url.href);
    if (step.id === 'z') {
      url.hash = 'compatibility';
      guide.push('Check Desktop compatibility before updating', url.href);
    }
    if (step.id === 'deep') {
      url.hash = 'interactive';
      guide.push('Steering, branching and usage', url.href);
    }
  }
  const download = document.createElement('a');
  download.href = URL.createObjectURL(new Blob([guide.join('\n') + '\n'], {type:'text/plain;charset=utf-8'}));
  download.download = 'EffortKit-setup.txt';
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 1000);
});
window.addEventListener('pageshow', updateKit);
updateKit();
