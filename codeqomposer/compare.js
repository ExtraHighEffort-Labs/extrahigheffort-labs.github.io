// A local illustration using two finished designs. Nothing here sends a request to a model.
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const film = el('session-video');
  const play = el('play-session');
  const help = el('play-help');
  if (film.canPlayType('video/mp4')) {
    // Keep the browser controls and keyboard playback if scripts are unavailable.
    const reveal = () => {
      film.controls = true;
      play.hidden = true;
    };
    film.controls = false;
    play.hidden = false;
    film.addEventListener('play', reveal);
    film.addEventListener('playing', () => { help.hidden = true; });
    film.addEventListener('error', () => {
      reveal();
      help.hidden = false;
    });
    play.addEventListener('click', () => {
      reveal();
      film.focus({preventScroll: true});
      film.play().catch(() => {
        if (film.paused) help.hidden = false;
      });
    });
  } else {
    help.hidden = false;
  }

  const decks = document.querySelector('.decks');
  const views = decks.querySelectorAll('[data-view]');
  const sleeves = {a: decks.querySelector('.a'), b: decks.querySelector('.b')};
  const names = {a: 'A · Claude', b: 'B · Codex'};
  const range = el('mix');
  const place = el('place-pin');
  const parts = el('parts');
  const review = el('review');
  const draft = el('draft');
  const prompt = el('draft-text');
  const pins = [];
  const examples = {
    pool: {side: 'a', x: 74, y: 40, note: 'Keep the pool with the swimmer circling the record.'},
    headline: {side: 'b', x: 71, y: 20, note: 'Use “Fresh wax.” as the headline.'}
  };
  let nextId = 0;
  let reviewedSource = '';
  let cursor = {x: 50, y: 50};

  // Switching snapshots or adding a pin never writes to the slider.
  function slide() {
    const value = range.valueAsNumber;
    decks.style.setProperty('--split', value + '%');
    decks.querySelector('.divider').hidden = range.hidden || value === 0 || value === 100;
    range.setAttribute('aria-valuetext', value + '% Claude, ' + (100 - value) + '% Codex');
  }
  function position(element, {x, y}) {
    element.style.setProperty('--x', x + '%');
    element.style.setProperty('--y', y + '%');
  }
  function setView(mode) {
    decks.dataset.mode = mode;
    for (const button of views) button.setAttribute('aria-pressed', String(button.dataset.view === mode));
    const single = mode === 'a' || mode === 'b';
    for (const [side, sleeve] of Object.entries(sleeves)) {
      sleeve.hidden = single && mode !== side;
      sleeve.querySelector('figcaption').hidden = mode !== 'split';
    }
    range.hidden = mode !== 'slider';
    slide();
    place.hidden = !single || parts.hidden;
    for (const pin of pins) pin.marker.disabled = place.hidden;
    el('show-both').hidden = !pins.length || mode === 'split';
    if (!place.hidden) {
      place.setAttribute('aria-label', 'Place a pin on ' + names[mode]);
      cursor = {x: 50, y: 50};
      position(place.firstElementChild, cursor);
    }
    el('mix-help').textContent = mode === 'slider' ? 'Drag the divider or use the arrow keys.' :
      parts.hidden ? 'Choose Edit parts to change your pins.' :
      single ? 'Tap a spot to pin it, or use the arrow keys and Enter.' :
      'Choose A or B to pin a detail.';
  }
  range.addEventListener('input', slide);
  views.forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
  el('show-both').addEventListener('click', () => {
    setView('split');
    decks.querySelector('[data-view="split"]').focus();
  });

  const extras = el('extras');
  function selectedExtras() {
    return [...extras.querySelectorAll('input:checked, select')].filter(field => field.value);
  }
  function updateReview() {
    const count = selectedExtras().length;
    extras.querySelector('summary span').textContent = count ? ' (' + count + ')' : '';
    const missing = pins.findIndex(pin => !pin.note.value.trim());
    review.disabled = (!pins.length && !count) || missing !== -1;
    el('note-hint').textContent = missing !== -1 ? 'Add a note to pin ' + (missing + 1) + '.' :
      !pins.length && !count ? 'Pin a detail to get started.' : '';
  }
  extras.addEventListener('change', updateReview);

  function numberPins() {
    pins.forEach(({marker, row, side}, i) => {
      const n = i + 1;
      marker.textContent = n;
      marker.setAttribute('aria-label', 'Edit pin ' + n + ' on ' + names[side]);
      row.querySelector('b').textContent = n;
      row.querySelector('label').textContent = 'Pin ' + n + ' · ' + names[side] + ' · v1';
      row.querySelector('.locate').setAttribute('aria-label', 'Show pin ' + n + ' on ' + names[side]);
      row.querySelector('.remove-pin').setAttribute('aria-label', 'Remove pin ' + n);
    });
    const versions = new Set(pins.map(pin => pin.side)).size;
    el('pin-count').textContent = pins.length ? pins.length + (pins.length === 1 ? ' pin' : ' pins') +
      ' · ' + versions + (versions === 1 ? ' version' : ' versions') : '';
    el('show-both').hidden = !pins.length || decks.dataset.mode === 'split';
    updateReview();
  }

  // Centre the 3× thumbnail on the chosen spot, clamping the crop at image edges.
  function crop(value) {
    return Math.max(0, Math.min(100, (3 * value - 50) / 2)) + '%';
  }
  function addPin({side, x, y, note = ''}, shortcut) {
    const row = el('pin-row').content.firstElementChild.cloneNode(true);
    const input = row.querySelector('textarea');
    const locate = row.querySelector('.locate');
    const marker = document.createElement('button');
    const pin = {side, x, y, row, marker, note: input};
    input.id = 'note-' + ++nextId;
    input.value = note;
    row.querySelector('label').htmlFor = input.id;
    input.addEventListener('input', updateReview);
    locate.classList.add(side);
    locate.style.backgroundPosition = crop(x) + ' ' + crop(y);
    locate.addEventListener('click', () => {
      setView(side);
      marker.focus();
    });
    marker.type = 'button';
    marker.className = 'marker';
    marker.disabled = place.hidden;
    position(marker, pin);
    marker.addEventListener('click', () => input.focus());
    input.addEventListener('focus', () => marker.classList.add('editing'));
    input.addEventListener('blur', () => marker.classList.remove('editing'));
    row.querySelector('.remove-pin').addEventListener('click', () => {
      const index = pins.indexOf(pin);
      pins.splice(index, 1);
      marker.remove();
      row.remove();
      if (shortcut) shortcut.hidden = false;
      numberPins();
      (shortcut || pins[index]?.note || pins[index - 1]?.note || parts.querySelector('[data-pin]')).focus();
    });
    if (shortcut) shortcut.hidden = true;
    pins.push(pin);
    sleeves[side].querySelector('figcaption').before(marker);
    el('notes').append(row);
    numberPins();
    // Leave quick picks ready to use without raising the on-screen keyboard.
    if (shortcut) locate.focus({preventScroll: true});
    else input.focus();
  }
  for (const button of parts.querySelectorAll('[data-pin]')) {
    button.addEventListener('click', () => addPin(examples[button.dataset.pin], button));
  }
  const clamp = value => Math.max(0, Math.min(100, Math.round(value)));
  place.addEventListener('keydown', event => {
    const step = event.shiftKey ? 10 : 1;
    const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
    const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    cursor = {x: clamp(cursor.x + dx), y: clamp(cursor.y + dy)};
    position(place.firstElementChild, cursor);
    el('mix-help').textContent = 'Across ' + cursor.x + '%, down ' + cursor.y + '%. Enter to pin.';
  });
  place.addEventListener('click', event => {
    const rect = place.getBoundingClientRect();
    const point = event.detail === 0 ? cursor : {
      x: clamp(100 * (event.clientX - rect.left) / rect.width),
      y: clamp(100 * (event.clientY - rect.top) / rect.height)
    };
    addPin({side: decks.dataset.mode, ...point});
  });

  function combinedPrompt() {
    const notes = pins.map(({side, x, y, note}, index) =>
      '#' + (index + 1) + ' · ' + names[side] + ' · v1 · (' + x + '%, ' + y + '%)\n' + note.value.trim());
    const references = selectedExtras().map(field => names[field.value] + ' · ' +
      (field.matches('select') ? field.name : 'Example reply\n' + field.labels[0].querySelector('span span').textContent));
    return [el('shop-brief').textContent, ...notes, ...references].join('\n\n');
  }
  function updateCopy() {
    draft.querySelector('[data-copy]').disabled = !prompt.value.trim();
    draft.querySelector('[role=status]').textContent = '';
  }
  prompt.addEventListener('input', updateCopy);
  review.addEventListener('click', () => {
    const source = combinedPrompt();
    if (reviewedSource !== source) prompt.value = source;
    reviewedSource = source;
    updateCopy();
    parts.hidden = true;
    draft.hidden = false;
    setView(decks.dataset.mode);
    draft.querySelector('h3').focus();
  });
  el('edit-pins').addEventListener('click', () => {
    draft.hidden = true;
    parts.hidden = false;
    setView(decks.dataset.mode);
    review.focus();
  });

  decks.querySelector('.deck-switch').hidden = false;
  el('mix-help').hidden = parts.hidden = false;
  setView('slider');
  updateReview();
})();
