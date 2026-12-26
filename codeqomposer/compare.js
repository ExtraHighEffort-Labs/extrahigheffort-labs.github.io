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
  const range = el('mix');
  const views = decks.querySelectorAll('[data-split]');
  const pins = el('parts').querySelectorAll('[data-pin]');
  const markers = decks.querySelectorAll('.marker');
  const picked = new Set();
  const instructions = {
    pool: 'Turn the record into a blue swimming pool with a swimmer circling the label.',
    headline: 'Use “Fresh wax.” as the headline.'
  };

  function split(value) {
    range.value = value;
    decks.style.setProperty('--split', value + '%');
    decks.querySelector('.divider').hidden = value === 0 || value === 100;
    const view = value === 0 || value === 100 ? value : 50;
    for (const button of views) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.split) === view));
    }
    range.setAttribute('aria-valuetext', value === 0 ? 'Codex only' : value === 100 ?
      'Claude only' : value + '% Claude, ' + (100 - value) + '% Codex');
  }

  function showPins() {
    const order = Array.from(picked);
    pins.forEach((button, index) => {
      const n = order.indexOf(button.dataset.pin);
      button.setAttribute('aria-pressed', String(n >= 0));
      button.querySelector('.pin-action').textContent = n < 0 ? '+ Pin' : '✓ Pinned';
      markers[index].hidden = n < 0;
      markers[index].textContent = String(n + 1);
    });
    el('review').disabled = !picked.size;
    el('pin-count').textContent = ['Pin one or both to start.', '1 part pinned.', 'Both parts pinned.'][picked.size];
  }

  range.addEventListener('input', () => split(range.valueAsNumber));
  for (const button of views) {
    button.addEventListener('click', () => split(Number(button.dataset.split)));
  }
  pins.forEach(button => {
    button.addEventListener('click', () => {
      const pin = button.dataset.pin;
      if (picked.has(pin)) picked.delete(pin);
      else picked.add(pin);
      split(pin === 'pool' ? 100 : 0);
      showPins();
    });
  });
  el('review').addEventListener('click', () => {
    if (!picked.size) return;
    const notes = Array.from(picked, key => instructions[key]);
    el('draft-text').textContent = el('shop-brief').textContent + '\n\n' + notes.join('\n');
    el('parts').hidden = true;
    el('draft').hidden = false;
    el('draft').querySelector('h3').focus();
  });
  el('edit-pins').addEventListener('click', () => {
    el('draft').hidden = true;
    el('parts').hidden = false;
    el('draft').querySelector('[role=status]').textContent = '';
    pins[0].focus();
  });

  decks.classList.add('interactive');
  decks.querySelector('.deck-switch').hidden = false;
  range.hidden = el('mix-help').hidden = el('parts').hidden = false;
  split(50);
  showPins();
})();
