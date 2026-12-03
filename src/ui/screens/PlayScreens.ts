import { app } from '../../game/App';
import { game } from '../../game/GameState';
import type { MatchResult } from '../../game/MatchSession';
import { teamRating } from '../../data/Database';
import type { Kit, TeamData } from '../../data/types';
import { DIFFICULTIES } from '../../match/constants';
import type { MatchConfig, MatchMode } from '../../match/Match';
import { settings } from '../../save/Settings';
import { badgeSVG, kitSVG } from '../badge';
import { clear, h, segmented, slider } from '../dom';
import { t } from '../i18n';
import { colorDist, screen } from './common';

/** Pick kits that don't clash: away team switches to its away kit if colours are too close. */
export function chooseKits(home: TeamData, away: TeamData): [Kit, Kit] {
  const hk = home.home;
  let ak = away.home;
  if (colorDist(hk.shirt, ak.shirt) < 90 || colorDist(hk.shorts, ak.shorts) < 40 && colorDist(hk.shirt, ak.shirt) < 130) ak = away.away;
  if (colorDist(hk.shirt, ak.shirt) < 70) ak = { ...away.away, shirt: colorDist(hk.shirt, '#ffffff') > 150 ? '#ffffff' : '#1d1d1d' };
  return [hk, ak];
}

export function quickMatchConfig(homeId: string, awayId: string, mode: MatchMode = 'match'): MatchConfig {
  const w = game.world;
  const home = w.teams[homeId] ?? Object.values(w.teams)[0];
  const away = w.teams[awayId] ?? Object.values(w.teams)[1];
  const [hk, ak] = chooseKits(home, away);
  return { home, away, players: w.players, humanTeam: 0, difficulty: settings.data.difficulty, halfLength: settings.data.halfLength, mode, homeKit: hk, awayKit: ak };
}

const setup = { home: 't0', away: 't1', side: 0 as 0 | 1 | -1, homeKit: 'auto' as 'auto' | 'home' | 'away', awayKit: 'auto' as 'auto' | 'home' | 'away' };

export function playScreen(): HTMLElement {
  const tile = (icon: string, title: string, sub: string, mode: MatchMode) =>
    h('button.tile', { onclick: () => app.show(() => kickoffScreen(mode)) }, h('span.ic', null, icon), h('b', null, title), h('small', null, sub));
  return screen(t('Play'), h('div.content', null,
    h('div.menu-tiles', { style: { marginTop: '4vh' } },
      tile('⚽', t('Kick-Off'), 'Full match vs AI with all rules', 'match'),
      tile('🥅', t('Penalty Shootout'), 'Take and save penalties', 'shootout'),
      tile('🎯', t('Free Kick Challenge'), '10 free kicks, score points', 'freeKickChallenge'))), { transparent: true });
}

function teamSelector(label: string, get: () => string, setv: (id: string) => void, rerender: () => void): HTMLElement {
  const teams = game.teamList();
  const cur = game.world.teams[get()];
  const idx = teams.findIndex((x) => x.id === cur.id);
  const step = (d: number) => { setv(teams[(idx + d + teams.length) % teams.length].id); rerender(); };
  const b = h('div', { html: badgeSVG(cur.badge) });
  return h('div.side', null, h('div.dim', null, label), b,
    h('div', { style: { fontWeight: '800', fontSize: '18px' } }, cur.name),
    h('div.dim', { style: { fontSize: '12px' } }, `${cur.stadium} · ${cur.formation}`),
    h('div', null, h('span.ovr.ovr-silver', null, String(teamRating(cur, game.world.players))), ' ', h('span.dim', { style: { fontSize: '12px' } }, 'Rating')),
    h('div.arrows', null, h('button.btn.small', { onclick: () => step(-1) }, '◀'), h('button.btn.small', { onclick: () => step(1) }, '▶')));
}

export function kickoffScreen(mode: MatchMode): HTMLElement {
  const root = h('div.content');
  const render = () => {
    clear(root);
    if (setup.home === setup.away) setup.away = game.teamList().find((x) => x.id !== setup.home)!.id;
    const w = game.world;
    const home = w.teams[setup.home], away = w.teams[setup.away];
    let [hk, ak] = chooseKits(home, away);
    if (setup.homeKit !== 'auto') hk = home[setup.homeKit];
    if (setup.awayKit !== 'auto') ak = away[setup.awayKit];
    root.append(
      h('div.panel', null, h('div.vs', null,
        teamSelector(t('Home'), () => setup.home, (id) => (setup.home = id), render),
        h('div', { style: { textAlign: 'center' } }, h('div.vs-x', null, 'VS'), h('div', { html: kitSVG(hk, 54) + kitSVG(ak, 54) })),
        teamSelector(t('Away'), () => setup.away, (id) => (setup.away = id), render))),
      h('div.panel', null,
        mode !== 'freeKickChallenge' ? segmented('You control', [{ v: 0, l: home.short + ' (Home)' }, { v: 1, l: away.short + ' (Away)' }, ...(mode === 'match' ? [{ v: -1, l: 'Spectate AI vs AI' }] : [])], setup.side as any, (v) => (setup.side = v as any)) : '',
        segmented('Home kit', [{ v: 'auto', l: 'Auto' }, { v: 'home', l: 'Home' }, { v: 'away', l: 'Away' }], setup.homeKit, (v) => { setup.homeKit = v; render(); }),
        segmented('Away kit', [{ v: 'auto', l: 'Auto' }, { v: 'home', l: 'Home' }, { v: 'away', l: 'Away' }], setup.awayKit, (v) => { setup.awayKit = v; render(); }),
        segmented(t('Difficulty'), DIFFICULTIES.map((d) => ({ v: d, l: d })), settings.data.difficulty, (v) => settings.set('difficulty', v)),
        mode === 'match' ? slider(t('Half Length'), settings.data.halfLength, 2, 10, 1, (v) => settings.set('halfLength', v), (v) => v + ' min') : ''),
      h('div.btn-row', null, h('button.btn.primary', { style: { fontSize: '17px', padding: '12px 30px' }, onclick: () => {
        const cfg: MatchConfig = {
          home, away, players: w.players, humanTeam: mode === 'freeKickChallenge' ? 0 : setup.side, difficulty: settings.data.difficulty,
          halfLength: settings.data.halfLength, mode, homeKit: hk, awayKit: ak,
        };
        app.startMatch(cfg, (r) => onExhibitionDone(r, home, away, cfg.humanTeam));
      } }, t('Start Match') + ' ▸')));
  };
  render();
  const title = mode === 'match' ? t('Kick-Off') : mode === 'shootout' ? t('Penalty Shootout') : t('Free Kick Challenge');
  return screen(title, root);
}

function onExhibitionDone(r: MatchResult, home: TeamData, away: TeamData, side: 0 | 1 | -1) {
  if (!r.abandoned) {
    game.recordMatch(home.name, away.name, r.mode === 'shootout' && r.shootoutScore ? r.shootoutScore : r.score, side, r.mode);
    const pr = game.profile;
    if (r.mode === 'shootout' && side !== -1) { pr.shootouts++; if (r.shootoutWinner === side) pr.shootoutWins++; }
    if (r.fk) { pr.fkAttempts++; pr.fkBest = Math.max(pr.fkBest, r.fk.points); }
    game.saveProfile();
  }
  app.refresh();
}
