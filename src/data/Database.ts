import { Random } from '../core/Random';
import { FORMATIONS } from './formations';
import { MANAGER_NAMES, NATIONS, FIRST_NAMES, LAST_NAMES } from './names';
import { GEN_PROFILE, overallFor } from './positions';
import {
  type Appearance, type Attributes, type AttrKey, type Badge, type Kit, type PlayerData, type Position, type TeamData,
  CELEBRATIONS, HAIR_STYLES, FACIAL_HAIR, BODY_TYPES, emptyStats,
} from './types';

/**
 * The "world": all teams and players. Quick matches use a default world; Career Mode keeps its own
 * persistent copy inside the save file. Real licensed teams could be added by supplying TeamData/PlayerData
 * JSON in the same shape (see README "Adding real teams").
 */
export interface World { teams: Record<string, TeamData>; players: Record<string, PlayerData>; freeAgents: string[]; seed: number; }

export const SKIN_TONES = ['#f6d7c3', '#eac09f', '#d7a27c', '#b97f57', '#8d5a3b', '#6b4127', '#4a2c1a'];
export const HAIR_COLORS = ['#1b1210', '#3b2516', '#6b4423', '#a0702f', '#d9b36a', '#e8e0cf', '#8b2c16', '#2b2b2b'];
export const BOOT_COLORS = ['#111111', '#ffffff', '#e23b2e', '#1d6fe0', '#f2c12e', '#13b36b', '#ff6ec7', '#ff7a00'];

const ATTR_KEYS: AttrKey[] = [
  'acceleration', 'sprintSpeed', 'finishing', 'shotPower', 'longShots', 'positioning', 'shortPassing', 'longPassing',
  'crossing', 'vision', 'dribbling', 'ballControl', 'agility', 'balance', 'reactions', 'strength', 'stamina', 'jumping',
  'heading', 'defAwareness', 'tackling', 'interceptions', 'gkDiving', 'gkHandling', 'gkKicking', 'gkReflexes', 'gkPositioning',
];

let idCounter = 0;
export const newId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(idCounter++).toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;

export function randomAppearance(r: Random): Appearance {
  const skin = r.pick(SKIN_TONES);
  const darkSkin = SKIN_TONES.indexOf(skin) >= 4;
  return {
    skin,
    hair: r.pick(darkSkin ? ['buzz', 'afro', 'short', 'bald', 'mohawk'] as const : HAIR_STYLES),
    hairColor: darkSkin ? r.pick(HAIR_COLORS.slice(0, 2)) : r.pick(HAIR_COLORS),
    facialHair: r.chance(0.55) ? 'none' : r.pick(FACIAL_HAIR),
    height: Math.round(r.gauss(181, 6)),
    build: r.pick(BODY_TYPES),
    boots: r.pick(BOOT_COLORS),
    gloves: r.chance(0.08),
    gloveColor: '#222222',
    headband: r.chance(0.08),
    sleeves: r.chance(0.15),
    wristband: r.chance(0.15),
  };
}

/** Generate a player around a target overall for a position. */
export function generatePlayer(r: Random, pos: Position, targetOvr: number, age?: number): PlayerData {
  const attrs = {} as Attributes;
  const prof = GEN_PROFILE[pos];
  for (const k of ATTR_KEYS) {
    let base = targetOvr - 8 + r.gauss(0, 7) + (prof[k] ?? 0);
    if (k.startsWith('gk') && pos !== 'GK') base = r.range(8, 22);
    attrs[k] = Math.round(Math.max(10, Math.min(97, base)));
  }
  // Calibrate so the overall lands near the target
  for (let iter = 0; iter < 6; iter++) {
    const ovr = overallFor(attrs, pos);
    const diff = targetOvr - ovr;
    if (Math.abs(diff) < 1) break;
    for (const k of ATTR_KEYS) {
      if (k.startsWith('gk') && pos !== 'GK') continue;
      attrs[k] = Math.round(Math.max(10, Math.min(97, attrs[k] + diff)));
    }
  }
  const a = age ?? Math.round(Math.max(17, Math.min(36, r.gauss(26, 4))));
  const ovr = overallFor(attrs, pos);
  const potential = Math.min(96, Math.max(ovr, Math.round(ovr + Math.max(0, (27 - a) * r.range(1.2, 3.2)) + r.range(0, 4))));
  const alt: Position[] = [];
  const altMap: Partial<Record<Position, Position[]>> = {
    CB: ['CDM'], LB: ['LM', 'RB'], RB: ['RM', 'LB'], CDM: ['CM', 'CB'], CM: ['CDM', 'CAM'], CAM: ['CM', 'CF'],
    LM: ['LW', 'LB'], RM: ['RW', 'RB'], LW: ['LM', 'ST'], RW: ['RM', 'ST'], ST: ['CF'], CF: ['ST', 'CAM'],
  };
  if (altMap[pos] && r.chance(0.6)) alt.push(r.pick(altMap[pos]!));
  const p: PlayerData = {
    id: newId('p'),
    firstName: r.pick(FIRST_NAMES),
    lastName: r.pick(LAST_NAMES),
    age: a,
    nation: r.pick(NATIONS),
    position: pos,
    altPositions: alt,
    number: 0,
    foot: r.chance(0.24) ? 'L' : 'R',
    attrs,
    potential,
    appearance: randomAppearance(r),
    celebration: r.pick(CELEBRATIONS),
    teamId: null,
    wage: 0,
    contractYears: r.int(1, 5),
    form: 50, morale: 65, fitness: 100, injuryWeeks: 0, suspension: 0,
    stats: emptyStats(),
    role: 'Rotation',
  };
  if (pos === 'LB' || pos === 'LM' || pos === 'LW') p.foot = r.chance(0.7) ? 'L' : 'R';
  p.wage = wageFor(p);
  return p;
}

export function playerOvr(p: PlayerData): number { return overallFor(p.attrs, p.position); }

/** Market value in currency units, driven by overall, age and potential. */
export function playerValue(p: PlayerData): number {
  const ovr = playerOvr(p);
  const base = Math.pow(1.17, ovr - 50) * 120000;
  const ageMul = p.age <= 21 ? 1.5 : p.age <= 25 ? 1.25 : p.age <= 29 ? 1.0 : p.age <= 32 ? 0.6 : 0.3;
  const potMul = 1 + Math.max(0, p.potential - ovr) / 40;
  const contractMul = p.contractYears <= 1 ? 0.7 : 1;
  return Math.round((base * ageMul * potMul * contractMul) / 10000) * 10000;
}
export function wageFor(p: PlayerData): number {
  const ovr = playerOvr(p);
  return Math.round((Math.pow(1.12, ovr - 50) * 1500) / 100) * 100;
}

const TEAM_DEFS: { name: string; short: string; city: string; colors: [string, string, string]; pattern: Kit['pattern']; shape: Badge['shape']; symbol: Badge['symbol']; rep: number; stadium: string }[] = [
  { name: 'Northport Mariners', short: 'NPM', city: 'Northport', colors: ['#0f3d8a', '#ffffff', '#f2c12e'], pattern: 'plain', shape: 'shield', symbol: 'anchor', rep: 82, stadium: 'Harbour Park' },
  { name: 'Redcliffe United', short: 'RCU', city: 'Redcliffe', colors: ['#c8102e', '#ffffff', '#111111'], pattern: 'plain', shape: 'crest', symbol: 'flame', rep: 85, stadium: 'The Furnace' },
  { name: 'Valemont Athletic', short: 'VAL', city: 'Valemont', colors: ['#0b7a3e', '#ffffff', '#0b7a3e'], pattern: 'hoops', shape: 'circle', symbol: 'tree', rep: 74, stadium: 'Oakfield Ground' },
  { name: 'Skyhaven City', short: 'SKY', city: 'Skyhaven', colors: ['#6cabdd', '#ffffff', '#1c2c5b'], pattern: 'plain', shape: 'circle', symbol: 'wing', rep: 88, stadium: 'Skyline Arena' },
  { name: 'Ironbridge Rovers', short: 'IRO', city: 'Ironbridge', colors: ['#4a4a4a', '#f28c28', '#111111'], pattern: 'stripes', shape: 'hex', symbol: 'tower', rep: 70, stadium: 'Foundry Lane' },
  { name: 'Goldcrest FC', short: 'GOL', city: 'Goldcrest', colors: ['#f2c12e', '#111111', '#111111'], pattern: 'plain', shape: 'shield', symbol: 'crown', rep: 78, stadium: 'Crown Stadium' },
  { name: 'Stormfield Wanderers', short: 'STW', city: 'Stormfield', colors: ['#3b1f6b', '#ffffff', '#c0c0c0'], pattern: 'sash', shape: 'diamond', symbol: 'bolt', rep: 72, stadium: 'Thunder Road' },
  { name: 'Coastline Albion', short: 'COA', city: 'Coastline', colors: ['#00a3ad', '#ffffff', '#00a3ad'], pattern: 'stripes', shape: 'circle', symbol: 'wave', rep: 68, stadium: 'Seafront Park' },
  { name: 'Kingsmoor Town', short: 'KGT', city: 'Kingsmoor', colors: ['#ffffff', '#0a1f44', '#0a1f44'], pattern: 'plain', shape: 'crest', symbol: 'star', rep: 66, stadium: 'Moorside' },
  { name: 'Emberton Forge', short: 'EMB', city: 'Emberton', colors: ['#7a1f1f', '#8ec5ff', '#ffffff'], pattern: 'halves', shape: 'hex', symbol: 'flame', rep: 64, stadium: 'Anvil Park' },
  { name: 'Westbrook Rangers', short: 'WBR', city: 'Westbrook', colors: ['#1a1a1a', '#ffffff', '#ffffff'], pattern: 'stripes', shape: 'shield', symbol: 'star', rep: 76, stadium: 'Brook Field' },
  { name: 'Sunvale Olympic', short: 'SUN', city: 'Sunvale', colors: ['#ff7a00', '#1d1d1d', '#ffffff'], pattern: 'plain', shape: 'circle', symbol: 'ball', rep: 62, stadium: 'Solar Bowl' },
];

const ALT_KITS = ['#ffffff', '#111111', '#e9e3c9', '#7b2cbf', '#13b36b', '#e23b2e', '#1d6fe0'];

function contrast(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return l > 0.55 ? '#111111' : '#ffffff';
}

const SQUAD_TEMPLATE: Position[] = [
  'GK', 'GK', 'CB', 'CB', 'CB', 'CB', 'LB', 'LB', 'RB', 'RB', 'CDM', 'CDM', 'CM', 'CM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST', 'ST', 'CF',
];

export function generateWorld(seed = 1337): World {
  const r = new Random(seed);
  const world: World = { teams: {}, players: {}, freeAgents: [], seed };
  TEAM_DEFS.forEach((d, i) => {
    const id = `t${i}`;
    const [c1, c2, c3] = d.colors;
    const altShirt = ALT_KITS.find((c) => c !== c1 && c !== c2) ?? '#ffffff';
    const team: TeamData = {
      id, name: d.name, short: d.short, city: d.city,
      home: { shirt: c1, shorts: c2 === '#ffffff' && c1 === '#ffffff' ? '#0a1f44' : c2, socks: c1, trim: c3, pattern: d.pattern },
      away: { shirt: altShirt, shorts: contrast(altShirt) === '#ffffff' ? altShirt : '#1d1d1d', socks: altShirt, trim: c1, pattern: 'plain' },
      gkKit: { shirt: r.pick(['#2fbf4a', '#f2e12e', '#ff6ec7', '#7b2cbf', '#ff7a00']), shorts: '#1d1d1d', socks: '#1d1d1d', trim: '#ffffff', pattern: 'plain' },
      badge: { shape: d.shape, symbol: d.symbol, primary: c1, secondary: c2 === c1 ? c3 : c2 },
      formation: r.pick(['4-4-2', '4-3-3', '4-2-3-1', '3-5-2', '4-1-2-1-2', '4-3-3']),
      tactics: { mentality: 0, pressing: r.int(35, 75), width: r.int(40, 70), tempo: r.int(40, 75), defLine: r.int(35, 70) },
      manager: MANAGER_NAMES[i % MANAGER_NAMES.length],
      stadium: d.stadium,
      capacity: Math.round((18000 + d.rep * 500) / 1000) * 1000,
      playerIds: [], lineup: [], bench: [],
      reputation: d.rep,
      budget: Math.round(Math.pow(1.09, d.rep - 50) * 1_500_000 / 100000) * 100000,
      wageBudget: 0,
    };
    const teamOvr = 56 + (d.rep - 60) * 0.8;
    let num = 1;
    const used = new Set<number>();
    for (const pos of SQUAD_TEMPLATE) {
      const p = generatePlayer(r, pos, Math.round(teamOvr + r.gauss(0, 4)));
      p.teamId = id;
      // classic numbers for some positions
      const pref: Partial<Record<Position, number[]>> = { GK: [1, 13], CB: [4, 5, 15, 3], LB: [3, 12], RB: [2, 22], CDM: [6, 16], CM: [8, 14, 18], CAM: [10], LM: [11], RM: [7], LW: [11, 17], RW: [7, 19], ST: [9, 20], CF: [21] };
      let n = (pref[pos] ?? []).find((x) => !used.has(x));
      while (n === undefined || used.has(n)) n = num++;
      used.add(n); p.number = n;
      world.players[p.id] = p;
      team.playerIds.push(p.id);
    }
    autoPickLineup(team, world.players);
    team.wageBudget = Math.round(team.playerIds.reduce((s, pid) => s + world.players[pid].wage, 0) * 1.1);
    world.teams[id] = team;
  });
  // Free agents / transfer pool
  for (let i = 0; i < 30; i++) {
    const pos = r.pick(SQUAD_TEMPLATE);
    const p = generatePlayer(r, pos, Math.round(r.range(52, 76)));
    p.contractYears = 0;
    world.players[p.id] = p;
    world.freeAgents.push(p.id);
  }
  return world;
}

/** Pick the best XI for the team's formation plus a 7-man bench. */
export function autoPickLineup(team: TeamData, players: Record<string, PlayerData>): void {
  const form = FORMATIONS[team.formation] ?? FORMATIONS['4-4-2'];
  const available = team.playerIds.map((id) => players[id]).filter((p) => p && p.injuryWeeks <= 0 && p.suspension <= 0);
  const pool = available.length >= 11 ? available : team.playerIds.map((id) => players[id]).filter(Boolean);
  const used = new Set<string>();
  const lineup: string[] = [];
  for (const slot of form.slots) {
    let best: PlayerData | null = null; let bestScore = -1;
    for (const p of pool) {
      if (used.has(p.id)) continue;
      let s = overallFor(p.attrs, slot.pos);
      if (p.position === slot.pos) s += 6; else if (p.altPositions.includes(slot.pos)) s += 3;
      if (slot.pos === 'GK' && p.position !== 'GK') s -= 40;
      if (slot.pos !== 'GK' && p.position === 'GK') s -= 40;
      s += (p.fitness - 100) * 0.15 + (p.form - 50) * 0.05;
      if (s > bestScore) { bestScore = s; best = p; }
    }
    if (best) { used.add(best.id); lineup.push(best.id); }
  }
  team.lineup = lineup;
  const rest = pool.filter((p) => !used.has(p.id)).sort((a, b) => playerOvr(b) - playerOvr(a));
  const bench: string[] = [];
  const gk = rest.find((p) => p.position === 'GK');
  if (gk) bench.push(gk.id);
  for (const p of rest) { if (bench.length >= 7) break; if (!bench.includes(p.id)) bench.push(p.id); }
  team.bench = bench;
  // squad roles
  const sorted = [...team.playerIds].map((id) => players[id]).filter(Boolean).sort((a, b) => playerOvr(b) - playerOvr(a));
  sorted.forEach((p, i) => { p.role = p.age <= 20 && p.potential - playerOvr(p) > 8 ? 'Prospect' : i < 3 ? 'Star' : i < 11 ? 'Important' : i < 17 ? 'Rotation' : 'Sporadic'; });
}

export function teamRating(team: TeamData, players: Record<string, PlayerData>): number {
  const form = FORMATIONS[team.formation] ?? FORMATIONS['4-4-2'];
  const ids = team.lineup.length === 11 ? team.lineup : team.playerIds.slice(0, 11);
  let s = 0;
  ids.forEach((id, i) => { const p = players[id]; if (p) s += overallFor(p.attrs, form.slots[i]?.pos ?? p.position); });
  return Math.round(s / Math.max(1, ids.length));
}

export function cloneWorld(w: World): World { return JSON.parse(JSON.stringify(w)); }
export const fullName = (p: PlayerData) => `${p.firstName} ${p.lastName}`;
export const shortName = (p: PlayerData) => `${p.firstName[0]}. ${p.lastName}`;
