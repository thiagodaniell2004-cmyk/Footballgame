import { Random } from '../core/Random';
import { GEN_PROFILE, overallFor } from '../data/positions';
import { ATTR_GROUPS, type AttrKey, type PlayerData } from '../data/types';
import { generatePlayer, playerOvr } from '../data/Database';

export type Intensity = 'light' | 'normal' | 'hard';
const OUTFIELD_KEYS = Object.entries(ATTR_GROUPS).filter(([g]) => g !== 'Goalkeeping').flatMap(([, k]) => k);

/** Attributes worth developing for a player's position (weighted by the position profile). */
function relevantKeys(p: PlayerData): AttrKey[] {
  if (p.position === 'GK') return [...ATTR_GROUPS.Goalkeeping, 'reactions', 'jumping'];
  const prof = GEN_PROFILE[p.position];
  return OUTFIELD_KEYS.filter((k) => (prof[k] ?? 0) >= 0);
}

/**
 * Weekly training. Growth is driven by the gap to potential, age (young players grow fastest),
 * intensity, form, and the chosen focus group. Hard training raises fatigue and injury risk.
 * Returns a short report of notable improvements.
 */
export function weeklyTraining(players: PlayerData[], intensity: Intensity, r: Random): { id: string; key: AttrKey; delta: number }[] {
  const report: { id: string; key: AttrKey; delta: number }[] = [];
  const iMul = intensity === 'light' ? 0.6 : intensity === 'hard' ? 1.45 : 1;
  for (const p of players) {
    if (p.injuryWeeks > 0) { p.fitness = Math.min(100, p.fitness + 8); continue; }
    const ovr = playerOvr(p);
    const gap = Math.max(0, p.potential - ovr);
    const ageF = p.age <= 20 ? 1.4 : p.age <= 23 ? 1.1 : p.age <= 27 ? 0.7 : p.age <= 30 ? 0.35 : 0.12;
    const formF = 0.8 + (p.form / 100) * 0.4;
    // expected attribute points gained this week
    const pts = gap * 0.045 * ageF * iMul * formF + (gap > 0 ? 0.08 : 0);
    let budget = pts;
    const focus = p.trainingFocus && ATTR_GROUPS[p.trainingFocus] ? ATTR_GROUPS[p.trainingFocus] : null;
    const keys = relevantKeys(p);
    while (budget > 0) {
      const chance = Math.min(1, budget);
      budget -= 1;
      if (!r.chance(chance)) continue;
      const k: AttrKey = focus && r.chance(0.7) ? r.pick(focus) : r.pick(keys);
      if (p.attrs[k] >= 97) continue;
      p.attrs[k] = Math.min(97, p.attrs[k] + 1);
      if (overallFor(p.attrs, p.position) > p.potential + 1) { p.attrs[k]--; continue; }
      report.push({ id: p.id, key: k, delta: 1 });
    }
    // fitness & injury risk
    p.fitness = Math.max(40, Math.min(100, p.fitness + (intensity === 'light' ? 14 : intensity === 'hard' ? 4 : 9)));
    if (intensity === 'hard' && r.chance(0.012)) p.injuryWeeks = r.int(1, 3);
  }
  return report;
}

/** Match performance → form and morale. */
export function applyMatchForm(p: PlayerData, rating: number, minutes: number, won: boolean | null) {
  if (minutes <= 0) { p.morale = Math.max(20, p.morale - (p.role === 'Star' || p.role === 'Important' ? 2 : 0.5)); return; }
  p.form = Math.max(10, Math.min(95, p.form * 0.7 + (50 + (rating - 6.5) * 18) * 0.3));
  p.morale = Math.max(10, Math.min(100, p.morale + (won === true ? 3 : won === false ? -2 : 0) + (rating >= 7.5 ? 2 : 0)));
  p.fitness = Math.max(35, p.fitness - minutes * 0.2);
}

/** End of season: ageing, decline of veterans, potential re-assessment. Returns retirees. */
export function seasonAgeing(players: PlayerData[], r: Random): PlayerData[] {
  const retired: PlayerData[] = [];
  for (const p of players) {
    p.age++;
    if (p.age >= 31) {
      const dec = (p.age - 30) * 0.8;
      const phys: AttrKey[] = ['acceleration', 'sprintSpeed', 'stamina', 'agility', 'balance', 'jumping', 'reactions'];
      for (const k of phys) p.attrs[k] = Math.max(15, Math.round(p.attrs[k] - dec - r.range(0, 1.5)));
      p.potential = Math.min(p.potential, playerOvr(p));
    }
    if (p.age >= 34 && r.chance((p.age - 33) * 0.3)) retired.push(p);
    p.contractYears = Math.max(0, p.contractYears - 1);
    p.stats = { apps: 0, goals: 0, assists: 0, yellow: 0, red: 0, ratingSum: 0, cleanSheets: 0, minutes: 0 };
    p.suspension = 0;
  }
  return retired;
}

/** Youth academy intake: young prospects with high potential. */
export function youthIntake(r: Random, count: number, quality: number): PlayerData[] {
  const out: PlayerData[] = [];
  for (let i = 0; i < count; i++) {
    const pos = r.pick(['CB', 'CM', 'ST', 'LW', 'RW', 'CAM', 'RB', 'LB', 'GK'] as const);
    const p = generatePlayer(r, pos, Math.round(48 + quality * 0.12 + r.range(0, 8)), r.int(16, 18));
    p.potential = Math.min(94, Math.round(playerOvr(p) + r.range(12, 30)));
    p.wage = 500; p.contractYears = 3; p.role = 'Prospect';
    out.push(p);
  }
  return out;
}
