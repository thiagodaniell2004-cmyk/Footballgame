import { app } from '../../game/App';
import { game } from '../../game/GameState';
import { autoPickLineup, fullName, playerOvr, playerValue, teamRating } from '../../data/Database';
import { faceStats } from '../../data/positions';
import { ATTR_GROUPS, ATTR_LABELS, type PlayerData, type TeamData } from '../../data/types';
import { badgeSVG, kitSVG } from '../badge';
import { clear, h, money } from '../dom';
import { t } from '../i18n';
import { formationPanel, ovrTag, posTag, tacticsPanel } from '../TeamPanels';
import { screen } from './common';
import type { World } from '../../data/Database';

/** Browse all teams; tap to see squad, formation and tactics (editable, saved). */
export function teamsScreen(): HTMLElement {
  const grid = h('div.grid-teams');
  for (const tm of game.teamList()) {
    grid.appendChild(h('button.team-card', { onclick: () => app.show(() => teamDetail(tm.id, game.world, () => game.saveWorld())) },
      h('span', { html: badgeSVG(tm.badge) }),
      h('div', { style: { flex: '1', textAlign: 'left' } }, h('b', null, tm.name), h('div.dim', { style: { fontSize: '11px' } }, `${tm.city} · ${tm.formation}`)),
      ovrTag(teamRating(tm, game.world.players))));
  }
  return screen(t('Teams'), h('div.content', null, grid));
}

export function teamDetail(teamId: string, world: World, onSave: () => void, opts: { editable?: boolean } = {}): HTMLElement {
  const tm = world.teams[teamId];
  const editable = opts.editable !== false;
  let tab = 'Squad';
  const tabs = h('div.tabs');
  const body = h('div.content');
  const renderTabs = () => {
    clear(tabs);
    for (const x of ['Squad', 'Formation', 'Tactics', 'Club']) tabs.appendChild(h('button.tab' + (x === tab ? '.on' : ''), { onclick: () => { tab = x; renderTabs(); render(); } }, t(x)));
  };
  const render = () => {
    clear(body);
    if (tab === 'Squad') body.appendChild(squadTable(tm, world.players, (p) => app.show(() => playerCard(p))));
    else if (tab === 'Formation') {
      body.appendChild(h('div.btn-row', { style: { justifyContent: 'flex-start', marginTop: '0' } }, editable ? h('button.btn.small', { onclick: () => { autoPickLineup(tm, world.players); onSave(); render(); } }, 'Auto-pick best XI') : null));
      body.appendChild(formationPanel(tm, world.players, (fc) => { if (fc) autoPickLineup(tm, world.players); onSave(); }, { allowSwap: editable }));
    } else if (tab === 'Tactics') body.appendChild(h('div.panel', null, tacticsPanel(tm.tactics, onSave)));
    else body.appendChild(clubInfo(tm, world));
  };
  renderTabs(); render();
  return screen(tm.name, [tabs, body], { right: h('span', { html: badgeSVG(tm.badge) }) });
}

function clubInfo(tm: TeamData, world: World): HTMLElement {
  return h('div.cols', null,
    h('div.panel', null, h('h3', null, 'Club'), h('div.kv', null,
      h('span', null, 'City'), h('b', null, tm.city), h('span', null, 'Stadium'), h('b', null, `${tm.stadium} (${tm.capacity.toLocaleString()})`),
      h('span', null, 'Manager'), h('b', null, tm.manager), h('span', null, 'Reputation'), h('b', null, String(tm.reputation)),
      h('span', null, 'Rating'), h('b', null, String(teamRating(tm, world.players))), h('span', null, 'Squad size'), h('b', null, String(tm.playerIds.length)),
      h('span', null, 'Transfer budget'), h('b', null, money(tm.budget)))),
    h('div.panel', null, h('h3', null, t('Kit')), h('div', { html: kitSVG(tm.home, 80) + kitSVG(tm.away, 80) + kitSVG(tm.gkKit, 80) }), h('div.dim', { style: { fontSize: '12px' } }, 'Home · Away · Goalkeeper')));
}

export function squadTable(tm: TeamData, players: Record<string, PlayerData>, onClick: (p: PlayerData) => void, extra?: (p: PlayerData) => HTMLElement | string): HTMLElement {
  const tb = h('table', null, h('tr', null, h('th', null, '#'), h('th', null, 'Pos'), h('th', null, 'Name'), h('th.num', null, 'Age'), h('th.num', null, 'OVR'), h('th.num', null, 'POT'), h('th.num', null, 'Value'), h('th', null, 'Status'), extra ? h('th', null, '') : null));
  const ps = tm.playerIds.map((id) => players[id]).filter(Boolean);
  const order = ['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'CF', 'ST'];
  ps.sort((a, b) => order.indexOf(a.position) - order.indexOf(b.position) || playerOvr(b) - playerOvr(a));
  for (const p of ps) {
    const xi = tm.lineup.includes(p.id) ? 'XI' : tm.bench.includes(p.id) ? 'SUB' : '';
    const status = [xi && h('span.tag', null, xi), p.injuryWeeks > 0 && h('span.tag.bad', null, `Inj ${p.injuryWeeks}w`), p.suspension > 0 && h('span.tag.bad', null, `Susp ${p.suspension}`), p.isCustom && h('span.tag.good', null, 'You')];
    tb.appendChild(h('tr.click', { onclick: () => onClick(p) }, h('td', null, String(p.number)), h('td', null, posTag(p.position)), h('td', null, fullName(p)),
      h('td.num', null, String(p.age)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num.dim', null, String(p.potential)), h('td.num', null, money(playerValue(p))), h('td', null, status), extra ? h('td', null, extra(p)) : null));
  }
  return tb;
}

export function playerCard(p: PlayerData, actions?: HTMLElement): HTMLElement {
  const fs = faceStats(p.attrs);
  const groups = Object.entries(ATTR_GROUPS).filter(([g]) => g !== 'Goalkeeping' || p.position === 'GK');
  return screen(fullName(p), h('div.content', null,
    h('div.cols', null,
      h('div.panel', null,
        h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center', marginBottom: '8px' } }, h('span.ovr.' + (playerOvr(p) >= 75 ? 'ovr-gold' : 'ovr-silver'), { style: { fontSize: '26px', padding: '6px 10px' } }, String(playerOvr(p))), posTag(p.position), h('div', null, h('b', null, fullName(p)), h('div.dim', { style: { fontSize: '12px' } }, `#${p.number} · ${p.age} yrs · ${p.nation} · ${p.foot === 'L' ? 'Left' : 'Right'} foot`))),
        h('div.kv', null,
          ...Object.entries(fs).flatMap(([k, v]) => [h('span', null, k), h('b', null, String(v))]),
          h('span', null, 'Potential'), h('b', null, String(p.potential)),
          h('span', null, 'Value'), h('b', null, money(playerValue(p))), h('span', null, 'Wage'), h('b', null, money(p.wage) + '/wk'),
          h('span', null, 'Contract'), h('b', null, p.contractYears + ' yrs'), h('span', null, 'Form · Morale · Fitness'), h('b', null, `${Math.round(p.form)} · ${Math.round(p.morale)} · ${Math.round(p.fitness)}%`),
          h('span', null, 'Alt. positions'), h('b', null, p.altPositions.join(', ') || '—'),
          h('span', null, 'Season'), h('b', null, `${p.stats.apps} apps · ${p.stats.goals} G · ${p.stats.assists} A · avg ${p.stats.apps ? (p.stats.ratingSum / p.stats.apps).toFixed(2) : '—'}`)),
        actions ?? null),
      h('div.panel', null, ...groups.map(([g, keys]) => h('div', { style: { marginBottom: '6px' } }, h('h3', null, g),
        ...keys.map((k) => h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' } }, h('span', { style: { width: '110px' } }, ATTR_LABELS[k]), h('div.bar', { style: { flex: '1' } }, h('i', { style: { width: p.attrs[k] + '%', background: p.attrs[k] >= 80 ? '#2fe08c' : p.attrs[k] >= 65 ? '#c6e04a' : p.attrs[k] >= 50 ? '#ffb340' : '#ff5a5a' } })), h('b', { style: { width: '24px', textAlign: 'right' } }, String(p.attrs[k]))))))))));
}
