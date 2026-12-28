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

// An illustrative 2:20–4:34 PM window. Adjust only Claude Code's pace.
// The second input is the sample Codex time available at the handoff.
const startMinute = 2 * 60 + 20;
const resetMinute = 4 * 60 + 34;
const windowMinutes = resetMinute - startMinute;
const sampleMinutes = 70;
const pace = document.querySelector('#pace');
const settings = document.querySelector('#settings');
const forecast = document.querySelector('.forecast');
const artwork = forecast.querySelector('.effort');
const timeline = forecast.querySelector('.timeline');

function clockTime(minute) {
  return Math.floor(minute / 60) + ':' + String(minute % 60).padStart(2, '0');
}

function duration(minutes) {
  return minutes + (minutes === 1 ? ' minute' : ' minutes');
}

function showForecast() {
  const multiple = pace.valueAsNumber / 100;
  const available = settings.querySelector('input[name="reserve"]:checked').value;
  const remaining = Math.round(sampleMinutes / multiple);
  const primary = Math.min(windowMinutes, remaining);
  const gap = windowMinutes - primary;
  const unknown = gap > 0 && available === 'unknown';
  const backup = available === 'unknown' ? 0 : Math.min(gap, Number(available));
  const rest = gap - backup;
  const cutoff = clockTime(startMinute + primary);

  document.querySelector('#clock').textContent = cutoff;
  document.querySelector('#prediction').textContent = gap
    ? 'Claude runs out around' : 'Claude Code resets at';
  timeline.style.setProperty('--primary', (primary / windowMinutes * 100) + '%');
  timeline.style.setProperty('--backup', (backup / windowMinutes * 100) + '%');
  document.querySelector('#left').textContent = gap ? primary + ' min' : 'until reset';
  document.querySelector('#covered').hidden = !backup;
  document.querySelector('#fill').textContent = backup + ' min';
  document.querySelector('#remainder').hidden = !rest;
  document.querySelector('#uncovered-label').textContent = unknown ? 'Unknown' : 'Gap';
  document.querySelector('#uncovered').textContent = rest + ' min';

  const state = !gap ? 'clear' : unknown ? 'unknown' : rest ? 'short' : 'covered';
  const messages = {
    clear: remaining + ' min left. No switch needed.',
    covered: 'Codex covers the ' + gap + '-minute gap.',
    short: 'Codex is ' + duration(rest) + ' short.',
    unknown: gap + ' min gap. No Codex reading.',
  };
  forecast.dataset.state = state;
  forecast.querySelector('.symbol').textContent = {clear:'✓', covered:'✓', short:'!', unknown:'?'}[state];
  document.querySelector('#advice').textContent = messages[state];

  document.querySelector('#factor').textContent = multiple + '×';
  const description = gap ? 'Claude runs out around ' + cutoff + ' PM' : 'Claude Code lasts until reset';
  pace.setAttribute('aria-valuetext', multiple + ' times the usual pace. ' + description);
  const position = (pace.valueAsNumber - Number(pace.min)) / (Number(pace.max) - Number(pace.min));
  pace.style.setProperty('--fill', (position * 100) + '%');
  artwork.style.setProperty('--angle', ((multiple - 1) * 175) + 'deg');
}

pace.addEventListener('input', showForecast);
settings.addEventListener('change', event => {
  if (event.target.name === 'reserve') showForecast();
});
document.querySelector('#restore').addEventListener('click', () => {
  pace.value = pace.defaultValue;
  settings.querySelector('input[name="reserve"][checked]').checked = true;
  showForecast();
});
window.addEventListener('pageshow', showForecast);
showForecast();
settings.hidden = false;
