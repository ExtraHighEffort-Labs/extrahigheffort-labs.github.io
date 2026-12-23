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
