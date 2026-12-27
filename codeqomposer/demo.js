// A scripted walkthrough with three invented projects. Runs locally, touches no files.
(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const view = el('view'), bar = el('filters'), state = el('state'), cue = el('cue');
  let step = 'list', filter = 'all', done = false, answer = '';
  const tasks = [
    ['Setlist', 'Fix the countdown', 'S', 'What should the timer do when it reaches zero?'],
    ['Box Office', 'Review ticket prices', 'B', 'Checking the totals for the early ticket discount.'],
    ['Side A', 'Sort the playlist', 'A', 'Checking the sort order when two songs share a title.']
  ];
  const action = (id, title, cls = 'do') => '<button class="' + cls + '" type="button" data-action="' + id + '">' + title + '</button>';
  function show(focus) {
    let message = '', body = '';
    const list = step === 'list';
    bar.hidden = !list;
    el('reset').hidden = false;
    if (list) {
      for (const b of bar.querySelectorAll('button')) {
        b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
        const count = b.dataset.filter === 'work' ? 2 : Number(!done) + (b.dataset.filter === 'all' ? 2 : 0);
        b.querySelector('span').textContent = String(count);
      }
      tasks.forEach(([project, task, letter], i) => {
        const group = i ? 'work' : 'ask';
        if ((!i && done) || (filter !== 'all' && filter !== group)) return;
        const label = '<span class="token" aria-hidden="true">' + letter + '</span>' +
          '<span class="description"><strong>' + task + '</strong><small>' + project + '</small></span>' +
          '<span class="status">' + (i ? 'Working' : 'Needs you') + '</span>';
        body += action('task' + i, label, 'row ' + group);
      });
      if (!body) body = '<h3>Nothing waiting on you.</h3><p>The other two chats are still working.</p>';
      if (done) body += '<div class="buttons">' + action('history', 'Show settled · 1', 'alt') + '</div>';
      message = done ? 'Setlist settled. Two chats still working.' : filter === 'work' ? 'Two chats are working. One needs you.' : 'One decision waiting across three projects.';
      cue.textContent = done ? 'Choose Show settled to find the chat again, then Unsettle to bring it back.' :
        filter === 'ask' ? 'Open the Setlist chat to answer the question.' : 'Choose Needs you to find the waiting chat.';
    } else {
      const i = step === 'task1' ? 1 : step === 'task2' ? 2 : 0;
      const [project, task, , detail] = tasks[i];
      body = '<div class="rail">' + action('back', '← Conversations', 'back') + '<strong>' + project + '</strong></div>';
      if (i) {
        body += '<h3>' + task + '</h3><p>' + detail + '</p><div class="buttons">' + (done ? action('list', 'Back to active chats') : action('waiting', 'Find the waiting chat')) + '</div>';
        message = 'Working · No decision needed here.';
        cue.textContent = done ? 'Nothing needs your input right now.' : 'This agent can keep going. Look for the chat that needs a decision.';
      } else if (step === 'task0') {
        body += '<h3>The timer reads −1 second.</h3><p>Stop at zero or start another round?</p><div class="buttons">' +
          action('stop', 'Stop at zero') + action('loop', 'Start another round', 'alt') + '</div>';
        message = 'Setlist · Waiting for your answer.';
        cue.textContent = 'Choose how the timer should behave. You’ll see a different change for each answer.';
      } else if (step === 'diff') {
        const stop = answer === 'stop';
        const code = stop ? 'Math.max(0, seconds - 1)' : 'seconds > 0 ? seconds - 1 : 60';
        body += '<h3>Changes · timer.js</h3><pre><span class="del">− return seconds - 1;</span><span class="add">+ return ' +
          code + ';</span></pre><p class="result">At zero, the next tick reads ' + (stop ? '00:00' : '01:00') + '.</p>' +
          '<div class="buttons">' + action('settle', 'Settle chat') + action('task0', 'Change answer','alt') + '</div>';
        cue.textContent = 'Read the diff before you settle the chat. Settling clears the conversation from the active list. It doesn’t commit code.';
        message = 'Illustrated change · One file, one line.';
      } else if (step === 'history') {
        body += '<h3>History · Setlist</h3><p>Fix the countdown · Settled</p><div class="buttons">' + action('unsettle', 'Unsettle') + '</div>';
        message = 'One settled conversation.';
        cue.textContent = 'Choose Unsettle to reopen the change.';
      } else {
        body += '<h3>Setlist settled. ✓</h3><p>Two chats are still working. Your timer change stays in the project.</p>' +
          '<div class="buttons">' + action('list', 'See active chats') + action('unsettle', 'Unsettle', 'alt') + '</div>';
        message = 'No more decisions waiting.';
        cue.textContent = 'You’re caught up. Open the active list or bring the settled chat back.';
      }
    }
    view.innerHTML = body;
    state.textContent = message;
    if (focus) {
      const dest = view.querySelector('.do,.ask') || bar.querySelector('[aria-pressed=true]');
      if (dest) dest.focus({preventScroll:true});
    }
  }
  el('screen').addEventListener('click', event => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.id === 'reset') {
      step = 'list'; filter = 'all'; done = false; answer = '';
      show(false); bar.querySelector('button').focus({preventScroll:true}); return;
    }
    if (b.dataset.filter) {filter = b.dataset.filter; show(false); return}
    const a = b.dataset.action;
    if (!a) return;
    if (a === 'back' || a === 'list') {step = 'list'; filter = 'all'}
    else if (a === 'waiting') {step = 'list'; filter = 'ask'}
    else if (a === 'stop' || a === 'loop') {answer = a; step = 'diff'}
    else if (a === 'settle') {done = true; step = 'settled'}
    else if (a === 'unsettle') {done = false; step = 'diff'}
    else if (a === 'task0' && answer && step === 'list') step='diff';
    else step = a;
    show(true);
  });
  show(false);
  for (const copy of document.querySelectorAll('[data-copy]')) {
    const prompt = el(copy.dataset.copy);
    const hint = copy.parentElement.querySelector('[role=status]');
    copy.hidden = false;
    copy.addEventListener('click', async () => {
      hint.textContent = '';
      const editable = prompt instanceof HTMLTextAreaElement;
      const text = editable ? prompt.value : prompt.textContent;
      try {
        await navigator.clipboard.writeText(text);
        if (!editable || text === prompt.value) hint.textContent = 'Copied.';
      } catch {
        if (editable) {
          prompt.focus();
          prompt.select();
        } else {
          const selected = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(prompt);
          selected.removeAllRanges();
          selected.addRange(range);
        }
        hint.textContent = 'Text selected. Copy it manually.';
      }
    });
  }
})();
