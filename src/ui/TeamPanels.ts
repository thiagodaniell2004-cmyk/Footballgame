import { playerOvr, shortName } from '../data/Database';
import { FORMATIONS, FORMATION_IDS } from '../data/formations';
import { lineOf } from '../data/positions';
import type { PlayerData, Tactics, TeamData } from '../data/types';
import { clear, h, ovrClass, slider } from './dom';
import { t } from './i18n';

export const posTag = (p: string) => h('span.pos.' + lineOf(p as any), null, p);
export const ovrTag = (o: number) => h('span.ovr.' + ovrClass(o), null, String(o));

/** Formation picker + pitch board where tapping two players swaps them (lineup ↔ lineup or lineup ↔ bench). */
export function formationPanel(team: TeamData, players: Record<string, PlayerData>, onChange: (formationChanged: boolean) => void, opts: { allowSwap?: boolean; lockIds?: Set<string> } = {}): HTMLElement {
  const root = h('div');
  let sel: { list: 'lineup' | 'bench'; i: number } | null = null;
  const render = () => {
    clear(root);
    const form = FORMATIONS[team.formation] ?? FORMATIONS['4-4-2'];
    root.appendChild(h('div.seg', { style: { marginBottom: '8px' } }, FORMATION_IDS.map((id) =>
      h('button.seg-btn' + (id === team.formation ? '.on' : ''), { onclick: () => { team.formation = id; onChange(true); render(); } }, id))));
    const board = h('div.pitch-board');
    form.slots.forEach((s, i) => {
      const p = players[team.lineup[i]];
      if (!p) return;
      // board: own goal at left; x along length, z across
      const dot = h('div.dot' + (sel && sel.list === 'lineup' && sel.i === i ? '.sel' : ''), {
        style: { left: `${4 + s.x * 1.25 * 88}%`, top: `${50 + s.z * 42}%` },
        onclick: () => tap('lineup', i),
      }, h('i', null, String(p.number)), h('span', null, `${s.pos} ${p.lastName}`));
      board.appendChild(dot);
    });
    root.appendChild(board);
    if (opts.allowSwap !== false) {
      root.appendChild(h('h3', { style: { marginTop: '8px' } }, 'Bench'));
      const tb = h('table', null, h('tr', null, h('th', null, 'Pos'), h('th', null, 'Name'), h('th.num', null, 'OVR'), h('th.num', null, 'Fit')));
      team.bench.forEach((id, i) => {
        const p = players[id]; if (!p) return;
        tb.appendChild(h('tr.click' + (sel && sel.list === 'bench' && sel.i === i ? '.sel' : ''), { onclick: () => tap('bench', i) },
          h('td', null, posTag(p.position)), h('td', null, shortName(p)), h('td.num', null, ovrTag(playerOvr(p))), h('td.num', null, Math.round(p.fitness) + '%')));
      });
      root.appendChild(tb);
      root.appendChild(h('p.dim', { style: { fontSize: '12px' } }, 'Tap a player, then another, to swap positions.'));
    }
  };
  const tap = (list: 'lineup' | 'bench', i: number) => {
    if (opts.allowSwap === false && list === 'bench') return;
    if (!sel) { sel = { list, i }; render(); return; }
    if (sel.list === list && sel.i === i) { sel = null; render(); return; }
    const a = sel.list === 'lineup' ? team.lineup : team.bench;
    const b = list === 'lineup' ? team.lineup : team.bench;
    const lock = opts.lockIds;
    if (lock && (sel.list !== list) && (lock.has(a[sel.i]) || lock.has(b[i]))) { sel = null; render(); return; }
    [a[sel.i], b[i]] = [b[i], a[sel.i]];
    sel = null;
    onChange(false);
    render();
  };
  render();
  return root;
}

const MENT = ['Ultra Defensive', 'Defensive', 'Balanced', 'Attacking', 'Ultra Attacking'];
export function tacticsPanel(tac: Tactics, onChange: () => void): HTMLElement {
  return h('div', null,
    slider('Mentality', tac.mentality, -2, 2, 1, (v) => { tac.mentality = v; onChange(); }, (v) => MENT[v + 2]),
    slider('Pressing', tac.pressing, 0, 100, 5, (v) => { tac.pressing = v; onChange(); }),
    slider('Width', tac.width, 0, 100, 5, (v) => { tac.width = v; onChange(); }),
    slider('Tempo', tac.tempo, 0, 100, 5, (v) => { tac.tempo = v; onChange(); }),
    slider('Defensive Line', tac.defLine, 0, 100, 5, (v) => { tac.defLine = v; onChange(); }),
    h('p.dim', { style: { fontSize: '12px' } }, 'Mentality shifts team shape & risk; pressing sets how many players press and how high; width spreads attackers; tempo affects pass/dribble choices; defensive line sets depth.'),
  );
}

/** In-match substitutions panel. */
export function subsPanel(opts: {
  onPitch: { id: string; name: string; pos: string; stamina: number; ovr: number; yellow: boolean; injured: boolean; obj: any }[];
  bench: PlayerData[]; used: number; max: number; pending: Set<any>;
  onSub: (offObj: any, on: PlayerData) => void;
}): HTMLElement {
  const root = h('div');
  let off: any = null;
  const render = () => {
    clear(root);
    root.appendChild(h('p', null, `${t('Substitutions')}: ${opts.used}/${opts.max}`, opts.used >= opts.max ? h('span.tag', null, 'No subs left') : null));
    const cols = h('div.cols');
    const t1 = h('table', null, h('tr', null, h('th', null, 'On pitch'), h('th.num', null, 'OVR'), h('th.num', null, 'Stamina')));
    for (const p of opts.onPitch) {
      t1.appendChild(h('tr.click' + (off === p.obj ? '.sel' : ''), { onclick: () => { off = p.obj; render(); } },
        h('td', null, posTag(p.pos), ' ', p.name, p.yellow ? h('span.tag', { style: { background: '#f4c20d', color: '#000' } }, 'Y') : null, p.injured ? h('span.tag.bad', null, '✚') : null, opts.pending.has(p.obj) ? h('span.tag', null, 'sub pending') : null),
        h('td.num', null, ovrTag(p.ovr)), h('td.num', null, h('div.bar', { style: { width: '60px', display: 'inline-block' } }, h('i', { style: { width: Math.round(p.stamina * 100) + '%', background: p.stamina < 0.4 ? '#ff5a5a' : '' } })))));
    }
    const t2 = h('table', null, h('tr', null, h('th', null, 'Bench'), h('th.num', null, 'OVR')));
    for (const b of opts.bench) {
      t2.appendChild(h('tr.click', { onclick: () => { if (off && opts.used < opts.max) { opts.onSub(off, b); off = null; render(); } } },
        h('td', null, posTag(b.position), ' ', shortName(b)), h('td.num', null, ovrTag(playerOvr(b)))));
    }
    cols.append(h('div', null, t1), h('div', null, t2));
    root.appendChild(cols);
    root.appendChild(h('p.dim', { style: { fontSize: '12px' } }, off ? 'Now choose a bench player to bring on.' : 'Select the player to take off, then the replacement. Subs happen at the next stoppage.'));
  };
  render();
  return root;
}
