import { GAMES } from './games.js?v=8';
import { dayNumber } from '../daily/daily.js?v=2';
import { mountAccount } from './account.js?v=5';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (id) => document.getElementById(id);

const today = dayNumber();
const statsOf = (slug) => { try { return JSON.parse(localStorage.getItem(`kx.${slug}.stats`)) || null; } catch { return null; } };
const doneToday = (slug) => statsOf(slug)?.last === today;
const art = (slug) => `shared/art/${esc(slug)}.svg?v=1`;

const h = new Date().getHours();
$('hello').textContent = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
$('dayNo').textContent = `Day #${today}`;

// Today's dailies: what's left first, then what's done.
const dailies = GAMES.filter((g) => g.daily && !g.soon).sort((a, b) => doneToday(a.slug) - doneToday(b.slug));
$('dailies').innerHTML = dailies.map((g) => {
  const done = doneToday(g.slug);
  const streak = statsOf(g.slug)?.streak || 0;
  const label = done ? `Done${streak > 1 ? ` · ${streak} streak` : ''}` : 'Play today';
  return `<a class="daily ${done ? 'done' : 'todo'}" href="${esc(g.slug)}/"><img src="${art(g.slug)}" alt="" width="52" height="52"><b>${esc(g.name)}</b><span>${done ? '✓ ' : ''}${esc(label)}</span></a>`;
}).join('');

$('games').innerHTML = GAMES.map((g, i) => {
  const tags = (g.tags || []).map((t) => `<span class="ar-chip">${esc(t)}</span>`).join('');
  const inner = `
    <span class="g-art"><img src="${art(g.slug)}" alt="" loading="${i < 3 ? 'eager' : 'lazy'}" width="400" height="225"></span>
    <span class="g-body">
      <span class="g-name">${esc(g.name)}</span>
      <span class="g-blurb">${esc(g.blurb)}</span>
      <span class="g-foot"><span class="g-tags">${tags}</span>${g.soon ? '<span class="g-soon">Soon</span>' : '<span class="g-play" aria-hidden="true">Play</span>'}</span>
    </span>`;
  const cls = `g-card${i === 0 ? ' feat' : ''}`;
  return g.soon
    ? `<div class="${cls} soon" aria-disabled="true">${inner}</div>`
    : `<a class="${cls}" href="${esc(g.slug)}/" aria-label="Play ${esc(g.name)}">${inner}</a>`;
}).join('');

const live = GAMES.filter((g) => !g.soon).length;
$('gameCount').textContent = live;
$('gameCountLabel').textContent = live === 1 ? 'game live' : 'games live';

window.ArcadeTheme?.mount($('themeBtn'));
mountAccount($('hubAcct'));
