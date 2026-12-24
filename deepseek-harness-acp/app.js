'use strict';

// Without JavaScript, every example and both install commands remain readable.
for (const group of document.querySelectorAll('.choices')) {
  const choices = group.querySelectorAll('button');
  const select = active => {
    for (const button of choices) {
      button.setAttribute('aria-pressed', String(button === active));
      document.getElementById(button.getAttribute('aria-controls')).hidden = button !== active;
    }
  };
  for (const button of choices) {
    button.addEventListener('click', () => {
      select(button);
      if (group.closest('#install')) document.querySelector('#copy-status').textContent = '';
    });
  }
  select(choices[0]);
  group.hidden = false;
}

const decision = document.querySelector('#decision');
decision.hidden = false;
for (const choice of decision.querySelectorAll('button')) {
  choice.addEventListener('click', () => {
    document.querySelector('#result').textContent = choice.dataset.answer === 'allow'
      ? 'Approved for one run. This demo stops before execution.'
      : 'Declined. The test command stays blocked.';
  });
}

if (navigator.clipboard?.writeText) {
  for (const box of document.querySelectorAll('.command')) {
    const copy = box.querySelector('button');
    const beta = box.closest('#beta');
    const status = document.querySelector(beta ? '#beta-status' : '#copy-status');
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      const command = box.querySelector('code');
      try {
        await navigator.clipboard.writeText(command.textContent);
        status.textContent = beta ? 'Beta prompt copied. Paste into your coding agent.' : 'Command copied.';
      } catch {
        window.getSelection()?.selectAllChildren(command);
        status.textContent = beta ? 'Copy the selected beta prompt manually.' : 'Copy the selected command manually.';
      }
    });
  }
}
