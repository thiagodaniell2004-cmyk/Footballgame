import { app } from '../../game/App';
import { game } from '../../game/GameState';
import { BOOT_COLORS, HAIR_COLORS, SKIN_TONES, autoPickLineup, playerOvr } from '../../data/Database';
import { BODY_TYPES, CELEBRATIONS, CELEBRATION_LABELS, FACIAL_HAIR, HAIR_STYLES, POSITIONS, type BadgeShape, type BadgeSymbol, type Kit, type PlayerData, type TeamData } from '../../data/types';
import { Preview3D } from '../../render/Preview3D';
import { clearKitCache } from '../../render/KitAtlas';
import { badgeSVG, kitSVG } from '../badge';
import { clear, colorPicker, confirmDialog, h, segmented, select, slider, toast } from '../dom';
import { t } from '../i18n';
import { ovrTag } from '../TeamPanels';
import { screen } from './common';

export function customizeScreen(): HTMLElement {
  const cp = game.customPlayerId ? game.world.players[game.customPlayerId] : null;
  const tile = (icon: string, title: string, sub: string, on: () => void) => h('button.tile', { onclick: on }, h('span.ic', null, icon), h('b', null, title), h('small', null, sub));
  return screen(t('Customize'), h('div.content', null,
    h('div.menu-tiles', { style: { marginTop: '4vh' } },
      tile('🧍', 'Player Creator', cp ? `${cp.firstName} ${cp.lastName} · ${playerOvr(cp)} OVR` : 'Create your own player', () => app.show(playerCreator)),
      tile('🛡', 'Team Editor', 'Name, badge, kits, stadium', () => app.show(teamPicker)),
      tile('↺', 'Reset Teams', 'Restore default teams', () => confirmDialog('Reset all teams', 'This restores every team (names, kits, badges, squads) to default and removes your custom player. Career saves are not affected.', () => { game.resetWorld(); clearKitCache(); toast('Teams reset', 'good'); app.refresh(); })))), { transparent: true });
}

// ------------------------------------------------------------------ player creator
const HAIR_LABEL: Record<string, string> = { buzz: 'Buzz', short: 'Short', quiff: 'Quiff', afro: 'Afro', long: 'Long', bald: 'Bald', mohawk: 'Mohawk', bun: 'Bun' };

export function playerCreator(): HTMLElement {
  const p = game.ensureCustomPlayer();
  const team = () => (p.teamId ? game.world.teams[p.teamId] : null);
  const preview = new Preview3D();
  const refresh3D = () => { const tm = team(); preview.setPlayer(p.appearance, tm ? (p.position === 'GK' ? tm.gkKit : tm.home) : DEFAULT_KIT, p.number, p.position === 'GK'); };
  refresh3D();
  const ap = p.appearance;
  let tab = 'Identity';
  const tabs = h('div.tabs');
  const body = h('div.content');
  const save = () => { game.saveWorld(); };
  const upd = () => { save(); refresh3D(); };
  const renderTabs = () => { clear(tabs); for (const x of ['Identity', 'Look', 'Gear', 'Celebration']) tabs.appendChild(h('button.tab' + (x === tab ? '.on' : ''), { onclick: () => { tab = x; renderTabs(); render(); } }, x)); };
  const render = () => {
    clear(body);
    const pnl = h('div.panel');
    body.appendChild(pnl);
    if (tab === 'Identity') {
      const fn = h('input', { type: 'text', value: p.firstName, maxLength: 14 }) as HTMLInputElement;
      const ln = h('input', { type: 'text', value: p.lastName, maxLength: 16 }) as HTMLInputElement;
      fn.addEventListener('change', () => { p.firstName = fn.value.trim() || 'Alex'; save(); });
      ln.addEventListener('change', () => { p.lastName = ln.value.trim() || 'Rivera'; save(); });
      pnl.append(
        h('label.row', null, h('span.lbl', null, 'First name'), fn),
        h('label.row', null, h('span.lbl', null, 'Last name'), ln),
        slider('Shirt number', p.number, 1, 99, 1, (v) => { p.number = v; upd(); }),
        select('Position', POSITIONS.map((x) => ({ v: x, l: x })), p.position, (v) => { p.position = v as any; const tm = team(); if (tm) autoPickLineup(tm, game.world.players); upd(); }),
        segmented('Preferred foot', [{ v: 'R', l: 'Right' }, { v: 'L', l: 'Left' }], p.foot, (v) => { p.foot = v as any; save(); }),
        select('Team', game.teamList().map((tm) => ({ v: tm.id, l: tm.name })), p.teamId ?? '', (v) => { game.assignCustomToTeam(v); upd(); }),
        h('p.dim', { style: { fontSize: '12px' } }, `Overall ${playerOvr(p)} · Potential ${p.potential}. Your player joins the chosen team's squad and appears in Kick-Off matches (and can be signed in Career mode).`));
    } else if (tab === 'Look') {
      pnl.append(
        segmented('Hair', HAIR_STYLES.map((x) => ({ v: x, l: HAIR_LABEL[x] })), ap.hair, (v) => { ap.hair = v; upd(); }),
        colorPicker('Hair colour', ap.hairColor, (v) => { ap.hairColor = v; upd(); }, HAIR_COLORS),
        colorPicker('Skin tone', ap.skin, (v) => { ap.skin = v; upd(); }, SKIN_TONES),
        segmented('Facial hair', FACIAL_HAIR.map((x) => ({ v: x, l: x[0].toUpperCase() + x.slice(1) })), ap.facialHair, (v) => { ap.facialHair = v; upd(); }),
        slider('Height', ap.height, 160, 205, 1, (v) => { ap.height = v; upd(); }, (v) => v + ' cm'),
        segmented('Body type', BODY_TYPES.map((x) => ({ v: x, l: x[0].toUpperCase() + x.slice(1) })), ap.build, (v) => { ap.build = v; upd(); }));
    } else if (tab === 'Gear') {
      pnl.append(
        colorPicker('Boots', ap.boots, (v) => { ap.boots = v; upd(); }, BOOT_COLORS),
        segmented('Gloves', [{ v: 'off', l: 'None' }, { v: 'on', l: 'Gloves' }], ap.gloves ? 'on' : 'off', (v) => { ap.gloves = v === 'on'; upd(); }),
        colorPicker('Glove colour', ap.gloveColor, (v) => { ap.gloveColor = v; upd(); }, ['#111111', '#ffffff', '#1d6fe0', '#e23b2e', '#f2c12e']),
        segmented('Sleeves', [{ v: 'off', l: 'Short' }, { v: 'on', l: 'Long' }], ap.sleeves ? 'on' : 'off', (v) => { ap.sleeves = v === 'on'; upd(); }),
        segmented('Headband', [{ v: 'off', l: 'No' }, { v: 'on', l: 'Yes' }], ap.headband ? 'on' : 'off', (v) => { ap.headband = v === 'on'; upd(); }),
        segmented('Wristband', [{ v: 'off', l: 'No' }, { v: 'on', l: 'Yes' }], ap.wristband ? 'on' : 'off', (v) => { ap.wristband = v === 'on'; upd(); }),
        h('p.dim', { style: { fontSize: '12px' } }, 'Kit colours come from your team (edit them in the Team Editor).'));
    } else {
      pnl.append(h('div.seg', null, CELEBRATIONS.map((c) => h('button.seg-btn' + (p.celebration === c ? '.on' : ''), { onclick: () => { p.celebration = c; save(); preview.play('celebrate', c === 'kneeSlide' || c === 'cornerRun' ? 3 : 2.6, c); render(); } }, CELEBRATION_LABELS[c]))),
        h('p.dim', { style: { fontSize: '12px' } }, 'Tap to preview. Your player performs this celebration after scoring.'));
    }
  };
  renderTabs(); render();
  const wrap = h('div.cols', { style: { flex: '1', minHeight: '0' } }, h('div.preview3d', null, preview.canvas), h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: '0' } }, tabs, body));
  return screen('Player Creator', wrap, { right: ovrTag(playerOvr(p)) });
}
const DEFAULT_KIT: Kit = { shirt: '#ffffff', shorts: '#1d1d1d', socks: '#ffffff', trim: '#2fe08c', pattern: 'plain' };

// ------------------------------------------------------------------ team editor
function teamPicker(): HTMLElement {
  const grid = h('div.grid-teams');
  for (const tm of game.teamList()) grid.appendChild(h('button.team-card', { onclick: () => app.show(() => teamEditor(tm.id)) }, h('span', { html: badgeSVG(tm.badge) }), h('b', null, tm.name)));
  return screen('Team Editor', h('div.content', null, grid));
}

const SHAPES: BadgeShape[] = ['shield', 'circle', 'hex', 'diamond', 'crest'];
const SYMBOLS: BadgeSymbol[] = ['star', 'crown', 'bolt', 'ball', 'wave', 'tower', 'wing', 'flame', 'anchor', 'tree'];
const PATTERNS: Kit['pattern'][] = ['plain', 'stripes', 'hoops', 'sash', 'halves'];

function kitEditor(label: string, k: Kit, onChange: () => void): HTMLElement {
  const prev = h('div', { html: kitSVG(k, 64) });
  const ch = () => { prev.innerHTML = kitSVG(k, 64); onChange(); };
  return h('div.panel', null, h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, prev, h('h3', null, label)),
    colorPicker('Shirt', k.shirt, (v) => { k.shirt = v; ch(); }),
    colorPicker('Shorts', k.shorts, (v) => { k.shorts = v; ch(); }),
    colorPicker('Socks', k.socks, (v) => { k.socks = v; ch(); }),
    colorPicker('Trim / pattern', k.trim, (v) => { k.trim = v; ch(); }),
    segmented('Pattern', PATTERNS.map((x) => ({ v: x, l: x[0].toUpperCase() + x.slice(1) })), k.pattern, (v) => { k.pattern = v; ch(); }));
}

function teamEditor(id: string): HTMLElement {
  const tm: TeamData = game.world.teams[id];
  const save = () => { tm.isCustomized = true; clearKitCache(); game.saveWorld(); };
  const badgeBox = h('div', { html: badgeSVG(tm.badge) });
  (badgeBox.firstChild as SVGElement).style.width = (badgeBox.firstChild as SVGElement).style.height = '90px';
  const rb = () => { badgeBox.innerHTML = badgeSVG(tm.badge); (badgeBox.firstChild as SVGElement).style.width = (badgeBox.firstChild as SVGElement).style.height = '90px'; save(); };
  const txt = (label: string, val: string, max: number, set: (v: string) => void) => {
    const i = h('input', { type: 'text', value: val, maxLength: max }) as HTMLInputElement;
    i.addEventListener('change', () => { const v = i.value.trim(); if (v) { set(v); save(); } });
    return h('label.row', null, h('span.lbl', null, label), i);
  };
  return screen('Edit ' + tm.name, h('div.content', null, h('div.cols', null,
    h('div', null,
      h('div.panel', null, h('h3', null, 'Identity'),
        txt('Team name', tm.name, 24, (v) => (tm.name = v)),
        txt('Short name (3)', tm.short, 3, (v) => (tm.short = v.toUpperCase())),
        txt('City', tm.city, 20, (v) => (tm.city = v)),
        txt('Stadium name', tm.stadium, 28, (v) => (tm.stadium = v)),
        txt('Manager', tm.manager, 20, (v) => (tm.manager = v))),
      h('div.panel', null, h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } }, badgeBox, h('h3', null, 'Badge')),
        segmented('Shape', SHAPES.map((x) => ({ v: x, l: x })), tm.badge.shape, (v) => { tm.badge.shape = v; rb(); }),
        segmented('Symbol', SYMBOLS.map((x) => ({ v: x, l: x })), tm.badge.symbol, (v) => { tm.badge.symbol = v; rb(); }),
        colorPicker('Primary', tm.badge.primary, (v) => { tm.badge.primary = v; rb(); }),
        colorPicker('Secondary', tm.badge.secondary, (v) => { tm.badge.secondary = v; rb(); }))),
    h('div', null, kitEditor('Home kit', tm.home, save), kitEditor('Away kit', tm.away, save), kitEditor('Goalkeeper kit', tm.gkKit, save)))));
}
export type { PlayerData };
