// A local counter. These buttons never call an agent, a shell or a network API.
(() => {
  const panel = document.getElementById('budget');
  const left = panel.querySelector('output');
  const meter = panel.querySelector('progress');
  const explanation = document.getElementById('explanation');
  const steps = {
    lead: 'The lead asks the model once.',
    retry: 'A retry needs another model request.',
    worker: 'The worker uses two requests from this same thread.'
  };
  let remaining = 5;
  panel.addEventListener('click', event => {
    const key = event.target.closest('button')?.value;
    if (!key) return;
    const cost = key === 'worker' ? 2 : 1;
    if (key === 'reset') {
      remaining = 5;
      explanation.textContent = 'New sample thread. Choose an action below.';
    } else if (cost > remaining) {
      explanation.textContent = remaining ? 'This example needs two requests. Try one lead request.' : 'The budget stops further requests. Reset to try again.';
    } else {
      remaining -= cost;
      explanation.textContent = steps[key] + (remaining === 0 ? ' The next request will stop here.' : '');
    }
    left.textContent = remaining + ' / 5';
    meter.value = remaining;
  });
  panel.querySelector('.choices').hidden = false;
})();