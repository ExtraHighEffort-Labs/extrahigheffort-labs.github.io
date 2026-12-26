// Illustrative full days with one signup goal, confirmed coverage and $90 allocated per day.
(() => {
  const days = [
    ['Before · 3 server errors', '120 of 3,000 visits reached signup. With $90 in daily costs from CostWire, that’s about $0.75 per converted visit.'],
    ['Launch day · 84 server errors', 'Traffic rose, but signups halved. Check the release and the errors on /signup. With $90 in daily costs from CostWire, each converted visit cost about $1.50.'],
    ['After the fix · 2 server errors', 'Visits fell, yet 180 reached signup. The same $90 now works out to $0.50 per converted visit.']
  ];
  const get = id => document.getElementById(id);
  const marks = document.querySelectorAll('.bars i');
  const rows = document.querySelectorAll('tbody tr');
  function choices(id, selected, change) {
    const group = get(id);
    const buttons = [...group.querySelectorAll('button')];
    const select = index => {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
      change(index);
    };
    buttons.forEach((b,i) => b.addEventListener('click', () => select(i)));
    select(selected);
    group.hidden = false;
  }
  choices('pick', 1, index => {
    rows.forEach((row, i) => row.toggleAttribute('data-picked', index === i));
    marks.forEach((bar, i) => bar.toggleAttribute('data-picked', index === i));
    document.querySelector('.reading strong').textContent = days[index][0];
    document.querySelector('.reading p').textContent = days[index][1];
  });
  document.querySelector('.bars').hidden = false;
  document.querySelector('.axis').hidden = false;
  choices('view', 0, index => {
    const img = get('shot');
    img.src = index ? 'monitor.png' : 'overview.png';
    img.parentElement.href = img.src;
    img.alt = index ? 'Open a full-size web/stats monitor with sample uptime checks' : 'Open a full-size web/stats overview with sample traffic and sources';
  });
})();
