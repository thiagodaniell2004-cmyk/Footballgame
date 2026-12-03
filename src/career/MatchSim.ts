import { Random } from '../core/Random';
import type { World } from '../data/Database';
import { FORMATIONS } from '../data/formations';
import { lineOf, overallFor } from '../data/positions';
import type { PlayerData, TeamData } from '../data/types';

/**
 * Fast statistical simulation for matches the user doesn't play (other fixtures, or "Simulate").
 * Goal expectancy from attack vs defence strength (lineup overalls by line, tactics, home advantage),
 * Poisson-sampled goals, scorers weighted by position & finishing, plus cards, injuries and ratings.
 */
export interface SimPlayerLine { id: string; minutes: number; rating: number; goals: number; assists: number; yellow: number; red: boolean; injuryWeeks: number; }
export interface SimResult { hg: number; ag: number; scorers: { id: string; team: 'h' | 'a'; minute: number }[]; lines: SimPlayerLine[]; }

function poisson(r: Random, lambda: number) {
  const L = Math.exp(-lambda); let k = 0, p = 1;
  do { k++; p *= r.next(); } while (p > L);
  return k - 1;
}

function strength(tm: TeamData, players: Record<string, PlayerData>) {
  const form = FORMATIONS[tm.formation] ?? FORMATIONS['4-4-2'];
  let att = 0, na = 0, def = 0, nd = 0, gk = 60;
  tm.lineup.forEach((id, i) => {
    const p = players[id]; if (!p) return;
    const pos = form.slots[i]?.pos ?? p.position;
    const o = overallFor(p.attrs, pos) * (0.85 + 0.15 * (p.fitness / 100)) + (p.form - 50) * 0.04;
    const ln = lineOf(pos);
    if (ln === 'GK') gk = o;
    else if (ln === 'DEF') { def += o; nd++; }
    else if (ln === 'MID') { att += o * 0.5; na += 0.5; def += o * 0.5; nd += 0.5; }
    else { att += o; na++; }
  });
  return { att: na ? att / na : 60, def: nd ? (def / nd) * 0.8 + gk * 0.2 : 60, n: tm.lineup.length };
}

export function simulateMatch(world: World, homeId: string, awayId: string, seed: number): SimResult {
  const r = new Random(seed);
  const H = world.teams[homeId], A = world.teams[awayId];
  const sh = strength(H, world.players), sa = strength(A, world.players);
  const ment = (t: TeamData) => t.tactics.mentality * 0.08;
  const lh = Math.max(0.15, 1.35 * Math.exp((sh.att - sa.def) * 0.055) * 1.1 * (1 + ment(H)) * (1 - ment(A) * 0.5));
  const la = Math.max(0.15, 1.15 * Math.exp((sa.att - sh.def) * 0.055) * 0.95 * (1 + ment(A)) * (1 - ment(H) * 0.5));
  const hg = Math.min(8, poisson(r, lh)), ag = Math.min(8, poisson(r, la));
  const lines = new Map<string, SimPlayerLine>();
  const mk = (id: string) => { const l: SimPlayerLine = { id, minutes: 90, rating: 6.4 + r.gauss(0, 0.45), goals: 0, assists: 0, yellow: 0, red: false, injuryWeeks: 0 }; lines.set(id, l); return l; };
  for (const id of [...H.lineup, ...A.lineup]) mk(id);
  // two subs each, ~65'
  for (const tm of [H, A]) for (const id of tm.bench.slice(1, 3)) { const l = mk(id); l.minutes = r.int(15, 30); l.rating = 6.3 + r.gauss(0, 0.3); }
  const scorers: SimResult['scorers'] = [];
  const pickScorer = (tm: TeamData) => {
    const w = tm.lineup.map((id) => { const p = world.players[id]; if (!p) return 0; const ln = lineOf(p.position); return (ln === 'ATT' ? 5 : ln === 'MID' ? 2.2 : ln === 'DEF' ? 0.6 : 0.02) * (0.5 + p.attrs.finishing / 100); });
    let tot = w.reduce((a, b) => a + b, 0), x = r.next() * tot;
    for (let i = 0; i < w.length; i++) { x -= w[i]; if (x <= 0) return tm.lineup[i]; }
    return tm.lineup[tm.lineup.length - 1];
  };
  const pickAssist = (tm: TeamData, not: string) => {
    if (r.chance(0.25)) return null;
    const c = tm.lineup.filter((id) => id !== not && world.players[id] && world.players[id].position !== 'GK');
    const w = c.map((id) => 0.5 + world.players[id].attrs.vision / 100 + (lineOf(world.players[id].position) === 'MID' ? 0.6 : 0));
    let x = r.next() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < c.length; i++) { x -= w[i]; if (x <= 0) return c[i]; }
    return null;
  };
  const goal = (tm: TeamData, side: 'h' | 'a') => {
    const s = pickScorer(tm); const l = lines.get(s)!; l.goals++; l.rating += 0.9;
    const a = pickAssist(tm, s); if (a) { const la2 = lines.get(a); if (la2) { la2.assists++; la2.rating += 0.5; } }
    scorers.push({ id: s, team: side, minute: r.int(1, 90) });
  };
  for (let i = 0; i < hg; i++) goal(H, 'h');
  for (let i = 0; i < ag; i++) goal(A, 'a');
  scorers.sort((a, b) => a.minute - b.minute);
  // result-based ratings
  for (const id of H.lineup) { const l = lines.get(id)!; l.rating += (hg - ag) * 0.15 - (lineOf(world.players[id]?.position ?? 'CM') !== 'ATT' ? ag * 0.12 : 0); }
  for (const id of A.lineup) { const l = lines.get(id)!; l.rating += (ag - hg) * 0.15 - (lineOf(world.players[id]?.position ?? 'CM') !== 'ATT' ? hg * 0.12 : 0); }
  // discipline & injuries
  for (const l of lines.values()) {
    if (r.chance(0.07)) l.yellow = 1;
    if (r.chance(0.006)) { l.red = true; l.rating -= 1; }
    if (r.chance(0.012)) l.injuryWeeks = r.int(1, 6);
    l.rating = Math.max(3, Math.min(10, Math.round(l.rating * 10) / 10));
  }
  return { hg, ag, scorers, lines: [...lines.values()] };
}
