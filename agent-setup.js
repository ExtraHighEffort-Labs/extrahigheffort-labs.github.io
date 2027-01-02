// Prepare plain text only. Nothing runs on this page except the copy action.
(() => {
  'use strict';

  const host = document.querySelector('[data-agent-setup]');
  if (!host) return;

  const mode = host.dataset.agentSetup;
  const tools = {
    burn: ['myBurnRate', 'myBurnRate'],
    wire: ['CostWire', 'costwire'],
    deep: ['DeepSeek Harness ACP', 'deepseek-harness-acp'],
    z: ['ZCode ACP', 'zcode-acp'],
    stats: ['web/stats', 'Web-Stats'],
    render: ['RenderHaus', 'RenderHaus'],
  };
  const origin = 'https://github.com/ExtraHighEffort-Labs/';
  const kit = mode === 'kit';
  const list = ids => ids.map(id => tools[id][0]).join(', ');

  function buildPrompt(ids) {
    if (mode === 'qchat') {
      return 'Install QomposerChat v0.1.2 for my Windows x64 user from ' + origin + 'QomposerChat/releases/tag/v0.1.2. ' +
        'Follow the Windows guide at that tag. Verify install.ps1, the Windows ZIP and SHA256SUMS.txt against the guide. Stop on a mismatch. ' +
        'Ask before changing an existing install or my PATH. Use the checked local files without admin rights or policy changes. ' +
        'Confirm qomposerchat --version reports v0.1.2 (build 6dcad29ac5f8840f). Show me how to start project chat on 127.0.0.1 with a separate home. ' +
        'Leave my accounts and profiles alone. Do not start a server or send model requests.';
    }
    const all = mode === 'home';
    const first = all
      ? 'Help me set up EffortKit. Ask which tools I want (' + list(ids) + ') and install only those.'
      : 'Set up ' + list(ids) + ' on this computer.';
    const fixed = {wire: 'v0.1.12', stats: 'v0.2.0', deep: 'v0.0.105', render: 'v1.2.0a'};
    const sources = ids.map(id => origin + tools[id][1] +
      (fixed[id] ? '/releases/tag/' + fixed[id] : '')).join('\n');
    return first + '\n' + sources + '\n\n' +
      'Check my OS and follow each official README. Verify checksums before installing. ' +
      (ids.some(id => !fixed[id]) ? 'Use the latest stable GitHub release for tools without a pinned version. ' : '') +
      (ids.includes('render') ? 'If RenderHaus is selected, use public beta v1.2.0a. Match RenderHaus-1.2.0a.zip to SHA256SUMS.txt or stop. Check Node.js 24, npm, FFmpeg and ffprobe. Extract to a new folder. Run npm ci and npm run studio. Check http://127.0.0.1:4310/studio locally. Keep it on loopback. Ask before updating an existing studio, connecting MCP or recording. ' : '') +
      (ids.includes('stats') ? 'If web/stats is selected, use v0.2.0. Verify the release key against the Labs fingerprint at https://extrahigheffort-labs.github.io/keys/web-stats-0.2.0.txt and check the signed manifest and all five files. Stop on a mismatch. Start with a local sample demo on Node 24.16+ (24.x). Ask before upgrading or connecting real sites. Back up before the schema 6 upgrade. Delivery is optional. Keep codes private. ' : '') +
      (ids.includes('deep') ? 'For DeepSeek Harness ACP use stable v0.0.105. Check existing Harness installations first. Stop and back up the whole Harness home before changing versions. Ask before switching to Harness 0.4.0-rc.1 because it can upgrade saved workspaces. You can keep a compatible 0.3.x installation. Confirm billing and run --print-config and --doctor. ' : '') +
      (ids.includes('burn') ? 'For myBurnRate, use stable v0.7.1 or later. Before upgrading, back up with the service stopped and update any self-hosted hub first. On Windows x64 show me the forecast and Overview → Plan a workload. Linux has a basic Python 3.12 view only. ' : '') +
      (ids.includes('wire') ? 'For CostWire use GitHub release v0.1.12 and check SHA256SUMS. It follows v0.1.110 and uses the same database format. Ask before upgrading and verify a backup first. Keep any pre-conversion backup from older versions. ' : '') +
      (ids.includes('z') ? 'For ZCode ACP, prefer Windows x64 Setup. Verify its own .sha256 file and use the runtime it finds. Add an argument in T3 only if Setup shows one. Check /compatibility locally. ' : '') +
      'Keep my settings. Leave sign-in and API keys to me. Verify locally without paid requests, then show me how to start.';
  }

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'button agent-copy';
  copy.textContent = 'Copy setup prompt';
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden', 'true');
  copy.append(icon);

  const info = document.createElement('div');
  info.className = 'agent-info';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  const preview = document.createElement('button');
  preview.type = 'button';
  preview.className = 'agent-view';
  const text = document.createElement('textarea');
  text.id = 'agent-text';
  text.readOnly = true;
  text.rows = 6;
  text.hidden = true;
  text.setAttribute('aria-label', 'Setup prompt for your coding agent');
  preview.setAttribute('aria-controls', text.id);
  info.append(status, preview);

  // Leave the existing links and their release metadata intact.
  host.querySelector('.button')?.classList.remove('button');
  host.prepend(copy);
  host.after(info, text);

  let timeout;
  let revision = 0;
  function expand(open) {
    text.hidden = !open;
    preview.setAttribute('aria-expanded', String(open));
    preview.textContent = open ? 'Hide prompt' : 'View prompt';
  }

  function reset() {
    clearTimeout(timeout);
    copy.removeAttribute('data-copied');
    status.textContent = 'Paste into your coding agent.';
  }

  function update() {
    const ids = kit ? [...document.querySelectorAll('.options input:checked')].map(el => el.value)
      : mode === 'home' ? Object.keys(tools) : [mode];
    revision++;
    reset();
    host.hidden = info.hidden = !ids.length;
    text.value = ids.length ? buildPrompt(ids) : '';
    if (!ids.length) expand(false);
  }

  preview.addEventListener('click', () => {
    if (!text.hidden) reset();
    expand(text.hidden);
  });
  copy.addEventListener('click', async () => {
    const request = ++revision;
    clearTimeout(timeout);
    try {
      await navigator.clipboard.writeText(text.value);
      if (request !== revision) return;
      copy.setAttribute('data-copied', '');
      status.textContent = 'Copied! Paste into your coding agent.';
      timeout = setTimeout(reset, 4000);
    } catch {
      if (request !== revision) return;
      copy.removeAttribute('data-copied');
      expand(true);
      text.focus();
      text.select();
      status.textContent = 'Copy the selected text manually.';
    }
  });

  if (kit) {
    document.querySelector('.options').addEventListener('change', update);
    document.querySelector('#toggle').addEventListener('click', update);
    window.addEventListener('pageshow', update);
  }
  expand(false);
  update();
})();
