import { app } from '../../game/App';
import { game } from '../../game/GameState';
import { h } from '../dom';
import { t } from '../i18n';
import { careerHub, careerSlots } from './CareerScreens';
import { customizeScreen } from './CustomizeScreens';
import { playScreen } from './PlayScreens';
import { profileScreen } from './ProfileScreen';
import { settingsScreen } from './SettingsScreen';
import { teamsScreen } from './TeamsScreen';
import { activeCareer } from '../../career/CareerManager';

export function mainMenu(): HTMLElement {
  const pr = game.profile;
  const tile = (icon: string, title: string, sub: string, on: () => void, hero = false) =>
    h('button.tile' + (hero ? '.hero' : ''), { onclick: on }, h('span.ic', null, icon), h('b', null, title), h('small', null, sub));
  return h('div.screen.transparent', null,
    h('div.main-menu', null,
      h('div', { style: { flex: '0 0 auto' } },
        h('div.logo', null, 'APEX', h('br'), h('span', null, 'FOOTBALL')),
        h('div.logo-sub', null, 'Mobile 3D Football'),
        h('div.dim', { style: { marginTop: '18px', fontSize: '13px' } }, `${pr.name} · ${pr.played} played · ${pr.wins}W ${pr.draws}D ${pr.losses}L`)),
      h('div.menu-tiles', null,
        tile('⚽', t('Play'), 'Kick-Off · Penalties · Free Kicks', () => app.show(playScreen), true),
        tile('🏆', t('Career'), activeCareer() ? 'Continue your season' : 'Manage a club', () => app.show(activeCareer() ? careerHub : careerSlots)),
        tile('🛡', t('Teams'), 'Squads & ratings', () => app.show(teamsScreen)),
        tile('🎨', t('Customize'), 'Player & team creator', () => app.show(customizeScreen)),
        tile('⚙', t('Settings'), 'Graphics · Controls · Audio', () => app.show(settingsScreen)),
        tile('👤', t('Profile'), 'Stats & history', () => app.show(profileScreen)),
      )));
}
