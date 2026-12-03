import type { Attributes, AttrKey, Position } from './types';

/** Weights used to compute a player's overall rating in a given position. */
const W: Record<Position, Partial<Record<AttrKey, number>>> = {
  GK: { gkDiving: 0.24, gkHandling: 0.22, gkKicking: 0.06, gkReflexes: 0.24, gkPositioning: 0.18, reactions: 0.06 },
  CB: { defAwareness: 0.2, tackling: 0.17, interceptions: 0.13, heading: 0.1, strength: 0.12, jumping: 0.05, shortPassing: 0.06, reactions: 0.07, sprintSpeed: 0.05, ballControl: 0.05 },
  LB: { sprintSpeed: 0.1, acceleration: 0.07, stamina: 0.08, crossing: 0.1, defAwareness: 0.13, tackling: 0.14, interceptions: 0.12, shortPassing: 0.08, ballControl: 0.08, reactions: 0.1 },
  RB: { sprintSpeed: 0.1, acceleration: 0.07, stamina: 0.08, crossing: 0.1, defAwareness: 0.13, tackling: 0.14, interceptions: 0.12, shortPassing: 0.08, ballControl: 0.08, reactions: 0.1 },
  CDM: { shortPassing: 0.14, longPassing: 0.1, interceptions: 0.14, defAwareness: 0.12, tackling: 0.12, strength: 0.08, stamina: 0.07, ballControl: 0.1, reactions: 0.07, vision: 0.06 },
  CM: { shortPassing: 0.17, longPassing: 0.13, vision: 0.13, ballControl: 0.14, dribbling: 0.07, interceptions: 0.05, stamina: 0.06, reactions: 0.08, longShots: 0.05, positioning: 0.06, tackling: 0.06 },
  CAM: { shortPassing: 0.16, vision: 0.14, ballControl: 0.15, dribbling: 0.13, agility: 0.04, finishing: 0.07, longShots: 0.05, positioning: 0.09, reactions: 0.07, acceleration: 0.04, shotPower: 0.06 },
  LM: { crossing: 0.1, dribbling: 0.14, ballControl: 0.13, shortPassing: 0.11, sprintSpeed: 0.07, acceleration: 0.07, vision: 0.07, positioning: 0.08, reactions: 0.07, stamina: 0.06, finishing: 0.06, longPassing: 0.04 },
  RM: { crossing: 0.1, dribbling: 0.14, ballControl: 0.13, shortPassing: 0.11, sprintSpeed: 0.07, acceleration: 0.07, vision: 0.07, positioning: 0.08, reactions: 0.07, stamina: 0.06, finishing: 0.06, longPassing: 0.04 },
  LW: { dribbling: 0.16, ballControl: 0.14, acceleration: 0.07, sprintSpeed: 0.06, agility: 0.05, finishing: 0.1, crossing: 0.09, shortPassing: 0.09, vision: 0.06, positioning: 0.09, reactions: 0.06, longShots: 0.03 },
  RW: { dribbling: 0.16, ballControl: 0.14, acceleration: 0.07, sprintSpeed: 0.06, agility: 0.05, finishing: 0.1, crossing: 0.09, shortPassing: 0.09, vision: 0.06, positioning: 0.09, reactions: 0.06, longShots: 0.03 },
  ST: { finishing: 0.19, positioning: 0.14, heading: 0.1, shotPower: 0.1, ballControl: 0.1, dribbling: 0.07, sprintSpeed: 0.05, acceleration: 0.05, reactions: 0.08, strength: 0.05, longShots: 0.03, shortPassing: 0.04 },
  CF: { finishing: 0.12, positioning: 0.13, ballControl: 0.15, dribbling: 0.14, shortPassing: 0.09, vision: 0.08, shotPower: 0.05, longShots: 0.05, reactions: 0.09, acceleration: 0.05, agility: 0.05 },
};

export function overallFor(a: Attributes, pos: Position): number {
  const w = W[pos];
  let sum = 0, tw = 0;
  for (const k in w) { const wk = w[k as AttrKey]!; sum += a[k as AttrKey] * wk; tw += wk; }
  return Math.round(Math.max(1, Math.min(99, sum / tw)));
}

/** Six "face" stats for cards. */
export function faceStats(a: Attributes) {
  const avg = (...v: number[]) => Math.round(v.reduce((s, x) => s + x, 0) / v.length);
  return {
    PAC: avg(a.acceleration, a.sprintSpeed),
    SHO: avg(a.finishing, a.shotPower, a.longShots, a.positioning),
    PAS: avg(a.shortPassing, a.longPassing, a.crossing, a.vision),
    DRI: avg(a.dribbling, a.ballControl, a.agility, a.balance),
    DEF: avg(a.defAwareness, a.tackling, a.interceptions, a.heading),
    PHY: avg(a.strength, a.stamina, a.jumping),
  };
}

/** Group used for line logic (defence/midfield/attack). */
export function lineOf(pos: Position): 'GK' | 'DEF' | 'MID' | 'ATT' {
  if (pos === 'GK') return 'GK';
  if (pos === 'CB' || pos === 'LB' || pos === 'RB') return 'DEF';
  if (pos === 'ST' || pos === 'CF' || pos === 'LW' || pos === 'RW') return 'ATT';
  return 'MID';
}

/** Attribute emphasis profile when generating players for a position. */
export const GEN_PROFILE: Record<Position, Partial<Record<AttrKey, number>>> = {
  GK: { gkDiving: 12, gkHandling: 12, gkKicking: 5, gkReflexes: 12, gkPositioning: 10, reactions: 6, jumping: 4, strength: 2,
    finishing: -40, dribbling: -30, tackling: -35, crossing: -30, sprintSpeed: -15, acceleration: -15, shotPower: -10, heading: -20, longShots: -35 },
  CB: { defAwareness: 10, tackling: 10, interceptions: 8, heading: 8, strength: 9, jumping: 6, dribbling: -12, finishing: -25, crossing: -15, agility: -8, longShots: -15 },
  LB: { sprintSpeed: 6, acceleration: 6, stamina: 7, crossing: 5, tackling: 5, defAwareness: 3, finishing: -18, heading: -5 },
  RB: { sprintSpeed: 6, acceleration: 6, stamina: 7, crossing: 5, tackling: 5, defAwareness: 3, finishing: -18, heading: -5 },
  CDM: { interceptions: 9, tackling: 8, defAwareness: 8, shortPassing: 5, strength: 5, stamina: 5, finishing: -12, dribbling: -4 },
  CM: { shortPassing: 8, longPassing: 6, vision: 6, ballControl: 5, stamina: 5, finishing: -5 },
  CAM: { vision: 9, shortPassing: 8, dribbling: 7, ballControl: 8, agility: 5, finishing: 3, tackling: -15, defAwareness: -15, strength: -5 },
  LM: { crossing: 8, sprintSpeed: 6, acceleration: 6, dribbling: 5, stamina: 6, defAwareness: -8, tackling: -6 },
  RM: { crossing: 8, sprintSpeed: 6, acceleration: 6, dribbling: 5, stamina: 6, defAwareness: -8, tackling: -6 },
  LW: { acceleration: 9, sprintSpeed: 8, dribbling: 9, agility: 8, finishing: 4, crossing: 4, defAwareness: -18, tackling: -18, strength: -6, heading: -8 },
  RW: { acceleration: 9, sprintSpeed: 8, dribbling: 9, agility: 8, finishing: 4, crossing: 4, defAwareness: -18, tackling: -18, strength: -6, heading: -8 },
  ST: { finishing: 11, positioning: 10, shotPower: 7, heading: 5, strength: 3, defAwareness: -22, tackling: -22, interceptions: -18 },
  CF: { finishing: 7, positioning: 8, ballControl: 8, dribbling: 7, vision: 4, defAwareness: -20, tackling: -20, interceptions: -15 },
};
