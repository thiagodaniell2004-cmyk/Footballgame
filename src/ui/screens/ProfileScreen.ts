import { app } from '../../game/App';
import { game } from '../../game/GameState';
import { h, toast } from '../dom';
import { t } from '../i18n';
import { screen } from './common';

export function profileScreen(): HTMLElement {
  const pr = game.profile;
  const name = h('input', { type: 'text', value: pr.name, maxLength: 20 }) as HTMLInputElement;
  const winPct = pr.played ? Math.round((pr.wins / pr.played) * 100) : 0;
  const fav = h('select', null, game.teamList().map((tm) => h('option', { value: tm.id, selected: tm.id === pr.favoriteTeam }, tm.name))) as HTMLSelectElement;
  return screen(t('Profile'), h('div.content', null, h('div.cols', null,
    h('div.panel', null, h('h3', null, 'Manager profile'),
      h('label.row', null, h('span.lbl', null, 'Name'), name),
      h('label.row', null, h('span.lbl', null, 'Favourite team'), fav),
      h('div.btn-row', null, h('button.btn.primary', { onclick: () => { pr.name = name.value.trim().slice(0, 20) || 'Player'; pr.favoriteTeam = fav.value; game.saveProfile(); toast('Profile saved', 'good'); app.refresh(); } }, t('Save'))),
      h('h3', { style: { marginTop: '10px' } }, 'Lifetime stats'),
      h('div.kv', null,
        h('span', null, 'Matches'), h('b', null, String(pr.played)), h('span', null, 'W / D / L'), h('b', null, `${pr.wins} / ${pr.draws} / ${pr.losses} (${winPct}%)`),
        h('span', null, 'Goals for / against'), h('b', null, `${pr.goalsFor} / ${pr.goalsAgainst}`),
        h('span', null, 'Shootouts won'), h('b', null, `${pr.shootoutWins} / ${pr.shootouts}`),
        h('span', null, 'Free kick best'), h('b', null, `${pr.fkBest} pts (${pr.fkAttempts} attempts)`),
        h('span', null, 'Playing since'), h('b', null, new Date(pr.created).toLocaleDateString()))),
    h('div.panel', null, h('h3', null, 'Recent results'),
      pr.history.length ? h('table', null, pr.history.map((r) => h('tr', null, h('td.dim', null, new Date(r.date).toLocaleDateString()), h('td', null, r.home), h('td.num', null, `${r.score[0]} - ${r.score[1]}`), h('td', null, r.away), h('td.dim', null, r.mode === 'match' ? '' : r.mode === 'shootout' ? 'Pens' : 'FK')))) : h('p.dim', null, 'No matches played yet.')))));
}
