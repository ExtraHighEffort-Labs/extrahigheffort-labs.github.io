'use strict';

// Without JavaScript the page shows December 15 and the usual pace, and the demo opens as a page of its own.

// The demo is a whole program of about 1 MB, so it loads only when somebody starts it.
const view = document.querySelector('#view');
const start = view.querySelector('.button');
const roomy = matchMedia('(min-width:43.01rem)');
start.addEventListener('click', event => {
  if (!roomy.matches || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  if (view.querySelector('iframe')) return;
  start.textContent = 'Starting…';
  const frame = document.createElement('iframe');
  frame.title = 'CostWire demo';
  frame.src = start.href;
  view.prepend(frame);
  // The picture stays in front until the demo has drawn its first page, or says why it cannot.
  const giveUp = performance.now() + 15000;
  const waiting = setInterval(() => {
    if (!frame.contentDocument?.querySelector('#app h1, #starting.failed') && performance.now() < giveUp) return;
    clearInterval(waiting);
    view.classList.add('running');
    frame.focus();
  }, 100);
});

// What each app cost on each day of the demo, in dollars after credits.
const days = {
  12: ['Saturday', { Kitebook: 6.76, Inkwren: 5.64, Clayframe: 5.01, Mossgrid: 1.94, 'No app yet': 1.59, 'Recipe box': .3 }],
  13: ['Sunday', { Kitebook: 6.69, Clayframe: 4.33, Inkwren: 3.51, 'No app yet': 1.87, Mossgrid: 1.8, 'Recipe box': .36 }],
  14: ['Monday', { Inkwren: 7.3, Clayframe: 6.77, Kitebook: 3.01, Mossgrid: 2.41, 'No app yet': .83, 'Recipe box': .13 }],
  15: ['Tuesday', { Clayframe: 65.47, Inkwren: 8.56, Kitebook: 3.38, Mossgrid: 2.94, 'No app yet': .84, 'Recipe box': .16 }],
  16: ['Wednesday', { Inkwren: 10.41, Clayframe: 6.71, Kitebook: 3.96, Mossgrid: 2.94, 'No app yet': .88, 'Recipe box': .14 }],
  17: ['Thursday', { Inkwren: 7.56, Clayframe: 7.42, Kitebook: 3.5, Mossgrid: 3.02, 'No app yet': .83, 'Recipe box': .14 }]
};
const rows = document.querySelector('#apps').children;
const who = document.querySelector('#who');
const jump = who.textContent;
const buttons = document.querySelectorAll('.days button');
for (const button of buttons) {
  button.disabled = false;
  button.setAttribute('aria-pressed', String(button.value === '15'));
  button.addEventListener('click', () => {
    for (const other of buttons) other.setAttribute('aria-pressed', String(other === button));
    const [weekday, costs] = days[button.value];
    const apps = Object.entries(costs);
    document.querySelector('#day').textContent = weekday + ', December ' + button.value;
    apps.forEach(([name, cost], i) => {
      rows[i].dataset.app = name;
      rows[i].firstChild.data = name + ' ';
      rows[i].querySelector('progress').value = cost;
      rows[i].querySelector('span').textContent = '$' + cost.toFixed(2);
    });
    who.textContent = button.value === '15' ? jump : 'A usual day. ' + apps[0][0] + ' cost the most.';
  });
}

// The same sums as in CostWire: what is left divided by a usual day, and for the budget
// what is spent, what is still due, and a usual day for each day until December 31.
const pace = document.querySelector('#pace');
const now = Date.UTC(2026, 11, 18, 15, 30);
const date = days => new Date(now + days * 864e5).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
const dollars = amount => '$' + amount.toFixed(2);
function forecast() {
  const multiple = pace.valueAsNumber / 100;
  const runway = 28.9 / (1.612956714 * multiple);
  const month = 127.873858 + 46.000012 + 10.694910427 * multiple * (13 + 8.5 / 24);
  document.querySelector('#factor').textContent = multiple + '×';
  pace.setAttribute('aria-valuetext', multiple + ' times the usual pace');
  document.querySelector('#left').value = Math.floor(runway) + ' days';
  document.querySelector('#advice').textContent = 'Empty around ' + date(runway) + '.';
  document.querySelector('#runway').value = runway;
  document.querySelector('#expected').setAttribute('width', month - 127.87);
  document.querySelector('#over').textContent = 'About ' + dollars(month) + ' by December 31. '
    + (month > 280 ? 'That is ' + dollars(month - 280) + ' too much.' : 'That leaves ' + dollars(280 - month) + '.');
}
pace.addEventListener('input', forecast);
forecast();
document.querySelector('#control').hidden = false;
