import { Random } from '../core/Random';
import { autoPickLineup, cloneWorld, playerOvr, teamRating, type World } from '../data/Database';
import type { Position } from '../data/types';
import type { Difficulty } from '../match/constants';
import type { MatchResult } from '../game/MatchSession';
import { game } from '../game/GameState';
import { saves } from '../save/SaveSystem';
import { applyMatchForm, seasonAgeing, weeklyTraining, youthIntake, type Intensity } from './Development';
import { computeTable, makeFixtures, type Fixture, type TableRow } from './League';
import { simulateMatch, type SimPlayerLine } from './MatchSim';
import { TransferManager } from './TransferManager';

export interface Objective { id: string; text: string; kind: 'position' | 'finance' | 'youth' | 'goals'; target: number; done?: boolean; }
export interface LedgerEntry { week: number; season: number; label: string; amount: number; }
export interface Msg { week: number; season: number; text: string; }

export interface CareerState {
  version: 1;
  slot: string;
  created: number;
  manager: string;
  clubId: string;
  season: number;
  week: number;
  world: World;
  fixtures: Fixture[];
  finances: { balance: number; transferBudget: number; wageBudget: number; ledger: LedgerEntry[] };
  training: { intensity: Intensity };
  objectives: Objective[];
  boardConfidence: number;
  trophies: { season: number; name: string }[];
  history: { seasons: { season: number; club: string; position: number; champion: string; topScorer: string }[]; transfers: { season: number; player: string; from: string; to: string; fee: number }[] };
  inbox: Msg[];
  news: Msg[];
  offers: { playerId: string; buyerId: string; fee: number; week: number }[];
  listed: string[];
  negotiations: Record<string, number>;
  scouting: { assignments: { id: string; position: Position | 'Any'; ageMax: number; weeksLeft: number }[]; found: string[] };
  difficulty: Difficulty;
  seasonOver: boolean;
  sacked: boolean;
  lastTraining: string[];
  youthMinutes: number;
}

export const SEASON_ROUNDS = 22;
const SLOTS = ['career1', 'career2', 'career3'];

let current: CareerState | null = null;
export function activeCareer(): CareerState | null { return current; }

/** Career save slots: metadata for the slot picker. */
export function careerSlotInfo(): { slot: string; info: string | null }[] {
  return SLOTS.map((slot) => {
    const m = saves.load<CareerState>(slot);
    if (!m.ok) return { slot, info: m.reason === 'corrupt' ? 'Corrupted save (backup unavailable)' : null };
    const c = m.data;
    return { slot, info: `${c.manager} · ${c.world.teams[c.clubId]?.name ?? '?'} · Season ${c.season}, week ${Math.min(c.week + 1, SEASON_ROUNDS)}` };
  });
}

export function loadCareer(slot: string): boolean {
  const r = saves.load<CareerState>(slot, (d) => d);
  if (!r.ok) return false;
  current = r.data;
  saves.save('careerActive', slot);
  return true;
}
export function restoreActiveCareer() {
  const a = saves.load<string>('careerActive');
  if (a.ok && a.data) loadCareer(a.data);
}
export function closeCareer() { current = null; saves.remove('careerActive'); }
export function deleteCareer(slot: string) { saves.remove(slot); if (current?.slot === slot) closeCareer(); }
export function saveCareer(): boolean { return current ? saves.save(current.slot, current) : false; }

function expectedRank(world: World, clubId: string): number {
  const ratings = Object.values(world.teams).map((t) => ({ id: t.id, r: teamRating(t, world.players) + t.reputation * 0.05 })).sort((a, b) => b.r - a.r);
  return ratings.findIndex((x) => x.id === clubId) + 1;
}

function makeObjectives(c: CareerState): Objective[] {
  const exp = expectedRank(c.world, c.clubId);
  const target = Math.min(12, Math.max(1, exp + (exp <= 2 ? 0 : 1)));
  const club = c.world.teams[c.clubId];
  return [
    { id: 'pos', kind: 'position', target, text: target === 1 ? 'Win the league title' : `Finish in the top ${target}` },
    { id: 'fin', kind: 'finance', target: 0, text: 'End the season with a positive bank balance' },
    { id: 'youth', kind: 'youth', target: 400, text: 'Give 400+ league minutes to players aged 21 or under' },
    { id: 'goals', kind: 'goals', target: Math.round(18 + (club.reputation - 50) * 0.4), text: `Score at least ${Math.round(18 + (club.reputation - 50) * 0.4)} league goals` },
  ];
}

export function newCareer(slot: string, manager: string, clubId: string, difficulty: Difficulty): CareerState {
  const world = cloneWorld(game.world);
  for (const t of Object.values(world.teams)) autoPickLineup(t, world.players);
  const club = world.teams[clubId];
  const wageBill = club.playerIds.reduce((s, id) => s + (world.players[id]?.wage ?? 0), 0);
  const c: CareerState = {
    version: 1, slot, created: Date.now(), manager, clubId, season: 1, week: 0, world,
    fixtures: makeFixtures(Object.keys(world.teams), Date.now() >>> 0),
    finances: { balance: Math.round(club.budget * 1.6), transferBudget: club.budget, wageBudget: Math.round(wageBill * 1.12), ledger: [] },
    training: { intensity: 'normal' }, objectives: [], boardConfidence: 60, trophies: [],
    history: { seasons: [], transfers: [] }, inbox: [], news: [], offers: [], listed: [], negotiations: {},
    scouting: { assignments: [], found: [] }, difficulty, seasonOver: false, sacked: false, lastTraining: [], youthMinutes: 0,
  };
  c.objectives = makeObjectives(c);
  c.inbox.unshift({ week: 0, season: 1, text: `Welcome to ${club.name}, ${manager}! The board expects you to: ${c.objectives.map((o) => o.text.toLowerCase()).join('; ')}.` });
  current = c;
  saves.save('careerActive', slot);
  saveCareer();
  return c;
}

// ------------------------------------------------------------------ queries
export const career = {
  get s(): CareerState { if (!current) throw new Error('no career'); return current; },
  rng(): Random { return new Random(((current!.season * 1000 + current!.week) * 7919 + current!.created) >>> 0); },
  transfers(): TransferManager { return new TransferManager(this.s, new Random((Date.now() ^ this.s.created) >>> 0)); },
  club() { return this.s.world.teams[this.s.clubId]; },
  table(): TableRow[] { return computeTable(Object.keys(this.s.world.teams), this.s.fixtures); },
  position(): number { return this.table().findIndex((r) => r.teamId === this.s.clubId) + 1; },
  nextFixture(): Fixture | null { return this.s.fixtures.find((f) => f.round === this.s.week && (f.home === this.s.clubId || f.away === this.s.clubId)) ?? null; },
  clubFixtures(): Fixture[] { return this.s.fixtures.filter((f) => f.home === this.s.clubId || f.away === this.s.clubId).sort((a, b) => a.round - b.round); },
  wageBill(): number { return this.club().playerIds.reduce((s, id) => s + (this.s.world.players[id]?.wage ?? 0), 0); },
  leagueGoals(): number { let g = 0; for (const f of this.s.fixtures) if (f.played) { if (f.home === this.s.clubId) g += f.hg; if (f.away === this.s.clubId) g += f.ag; } return g; },

  /** Ensure the user's XI has no injured/suspended players before a match; returns replaced names. */
  validateLineup(): string[] {
    const s = this.s, club = this.club(), w = s.world;
    const bad = club.lineup.filter((id) => { const p = w.players[id]; return !p || p.injuryWeeks > 0 || p.suspension > 0; });
    if (!bad.length && club.lineup.length === 11) return [];
    const names = bad.map((id) => w.players[id]?.lastName ?? '?');
    // replace each unavailable player with the best available bench/reserve player for that slot
    const avail = club.playerIds.filter((id) => { const p = w.players[id]; return p && p.injuryWeeks <= 0 && p.suspension <= 0 && !club.lineup.includes(id); });
    club.lineup = club.lineup.map((id) => {
      if (!bad.includes(id)) return id;
      const old = w.players[id];
      const pickIdx = avail.map((x) => w.players[x]).sort((a, b) => (Number(b.position === old?.position) * 10 + playerOvr(b)) - (Number(a.position === old?.position) * 10 + playerOvr(a)))[0];
      if (!pickIdx) return id;
      avail.splice(avail.indexOf(pickIdx.id), 1);
      return pickIdx.id;
    });
    club.bench = club.bench.filter((id) => !club.lineup.includes(id) && w.players[id] && w.players[id].injuryWeeks <= 0 && w.players[id].suspension <= 0);
    for (const id of avail) { if (club.bench.length >= 7) break; if (!club.bench.includes(id) && !club.lineup.includes(id)) club.bench.push(id); }
    return names;
  },

  // ------------------------------------------------------------------ advancing
  /** Play the current round. `userResult` comes from a played match; null = simulate the user's game too. */
  completeRound(userResult: MatchResult | null): { fixture: Fixture | null; summary: string } {
    const s = this.s, w = s.world;
    const r = this.rng();
    const tm = this.transfers();
    const fixtures = s.fixtures.filter((f) => f.round === s.week && !f.played);
    const played = new Set<string>();
    let userFixture: Fixture | null = null;
    for (const f of fixtures) {
      const isUser = f.home === s.clubId || f.away === s.clubId;
      // AI clubs field their best available XI
      for (const id of [f.home, f.away]) if (id !== s.clubId) autoPickLineup(w.teams[id], w.players);
      played.add(f.home); played.add(f.away);
      if (isUser && userResult && !userResult.abandoned) {
        f.hg = userResult.score[0]; f.ag = userResult.score[1];
        f.scorers = userResult.goals.map((g) => {
          const pl = userResult.players.find((x) => x.name.endsWith(g.scorer) && x.team === g.team) ?? userResult.players.find((x) => x.team === g.team);
          return { id: pl?.id ?? '', team: g.team === 0 ? 'h' : 'a', minute: g.minute } as const;
        });
        f.played = true;
        this.applyLines(userResult.players.map((l) => ({ id: l.id, minutes: Math.max(1, l.minutes), rating: l.rating, goals: l.goals, assists: l.assists, yellow: l.yellow, red: l.red, injuryWeeks: l.injured ? r.int(1, 4) : 0 })), f);
      } else if (isUser && userResult && userResult.abandoned) {
        // forfeit
        const userHome = f.home === s.clubId;
        f.hg = userHome ? 0 : 3; f.ag = userHome ? 3 : 0; f.played = true;
      } else {
        const sim = simulateMatch(w, f.home, f.away, (r.next() * 1e9) >>> 0);
        f.hg = sim.hg; f.ag = sim.ag; f.scorers = sim.scorers; f.played = true;
        this.applyLines(sim.lines, f);
      }
      if (isUser) userFixture = f;
    }
    // suspensions served by teams that played this round
    for (const p of Object.values(w.players)) {
      if (p.teamId && played.has(p.teamId) && p.suspension > 0 && !(p as any)._justSuspended) p.suspension--;
      delete (p as any)._justSuspended;
    }
    this.weekly(r, tm);
    s.week++;
    let summary = '';
    if (userFixture) {
      const home = w.teams[userFixture.home], away = w.teams[userFixture.away];
      summary = `${home.name} ${userFixture.hg} - ${userFixture.ag} ${away.name}`;
      s.news.unshift({ week: s.week, season: s.season, text: `Result: ${summary}` });
    }
    if (s.week >= SEASON_ROUNDS) s.seasonOver = true;
    s.inbox = s.inbox.slice(0, 40); s.news = s.news.slice(0, 40); s.finances.ledger = s.finances.ledger.slice(-80);
    saveCareer();
    return { fixture: userFixture, summary };
  },

  applyLines(lines: SimPlayerLine[], f: Fixture) {
    const w = this.s.world;
    for (const l of lines) {
      const p = w.players[l.id];
      if (!p) continue;
      const side = p.teamId === f.home ? 'h' : p.teamId === f.away ? 'a' : null;
      const won = side === null ? null : side === 'h' ? (f.hg > f.ag ? true : f.hg < f.ag ? false : null) : (f.ag > f.hg ? true : f.ag < f.hg ? false : null);
      if (l.minutes > 0) {
        p.stats.apps++; p.stats.minutes += l.minutes; p.stats.goals += l.goals; p.stats.assists += l.assists; p.stats.ratingSum += l.rating;
        const conceded = side === 'h' ? f.ag : f.hg;
        if (conceded === 0 && l.minutes >= 60 && (p.position === 'GK' || ['CB', 'LB', 'RB'].includes(p.position))) p.stats.cleanSheets++;
        if (p.teamId === this.s.clubId && p.age <= 21) this.s.youthMinutes += l.minutes;
      }
      if (l.yellow) { p.stats.yellow += l.yellow; if (p.stats.yellow % 5 === 0) { p.suspension += 1; (p as any)._justSuspended = true; if (p.teamId === this.s.clubId) this.s.inbox.unshift({ week: this.s.week, season: this.s.season, text: `${p.lastName} is suspended for 1 match (5 yellow cards).` }); } }
      if (l.red) { p.stats.red++; const ban = l.yellow >= 2 ? 1 : 2; p.suspension += ban; (p as any)._justSuspended = true; if (p.teamId === this.s.clubId) this.s.inbox.unshift({ week: this.s.week, season: this.s.season, text: `${p.lastName} is suspended for ${ban} match${ban > 1 ? 'es' : ''} (red card).` }); }
      if (l.injuryWeeks > 0) { p.injuryWeeks = Math.max(p.injuryWeeks, l.injuryWeeks); if (p.teamId === this.s.clubId) this.s.inbox.unshift({ week: this.s.week, season: this.s.season, text: `${p.firstName} ${p.lastName} is injured and will be out for ${l.injuryWeeks} week${l.injuryWeeks > 1 ? 's' : ''}.` }); }
      applyMatchForm(p, l.rating, l.minutes, won);
    }
  },

  weekly(r: Random, tm: TransferManager) {
    const s = this.s, w = s.world, club = this.club();
    // training (user club: chosen intensity; AI clubs: normal)
    const clubPlayers = club.playerIds.map((id) => w.players[id]).filter(Boolean);
    const rep = weeklyTraining(clubPlayers, s.training.intensity, r);
    s.lastTraining = rep.slice(0, 12).map((x) => `${w.players[x.id].lastName}: +1 ${x.key}`);
    for (const t of Object.values(w.teams)) if (t.id !== s.clubId) weeklyTraining(t.playerIds.map((id) => w.players[id]).filter(Boolean), 'normal', r);
    // injuries heal
    for (const p of Object.values(w.players)) if (p.injuryWeeks > 0) { p.injuryWeeks--; if (p.injuryWeeks === 0 && p.teamId === s.clubId) s.inbox.unshift({ week: s.week, season: s.season, text: `${p.lastName} has recovered from injury.` }); }
    // finances
    const wages = this.wageBill();
    const fx = s.fixtures.find((f) => f.round === s.week && f.home === s.clubId);
    const gate = fx ? Math.round(club.capacity * (0.55 + club.reputation / 250) * 28) : 0;
    const sponsor = Math.round(club.reputation * 2500);
    const tv = Math.round(150000 + club.reputation * 3000);
    const f = s.finances;
    f.balance += gate + sponsor + tv - wages;
    f.ledger.push({ week: s.week, season: s.season, label: 'Wages', amount: -wages });
    if (gate) f.ledger.push({ week: s.week, season: s.season, label: 'Matchday income', amount: gate });
    f.ledger.push({ week: s.week, season: s.season, label: 'Sponsorship & TV', amount: sponsor + tv });
    // scouting
    for (const a of s.scouting.assignments) {
      a.weeksLeft--;
      if (a.weeksLeft <= 0) {
        const found = tm.market().filter((p) => (a.position === 'Any' || p.position === a.position) && p.age <= a.ageMax && !s.scouting.found.includes(p.id))
          .sort((x, y) => (y.potential - x.potential) + r.range(-6, 6)).slice(0, 4);
        for (const p of found) { p.scouted = true; s.scouting.found.unshift(p.id); }
        s.inbox.unshift({ week: s.week, season: s.season, text: `Scout report (${a.position}, age ≤ ${a.ageMax}): ${found.map((p) => `${p.firstName} ${p.lastName} (${p.position}, pot. ${p.potential})`).join(', ') || 'no suitable players found'}.` });
      }
    }
    s.scouting.assignments = s.scouting.assignments.filter((a) => a.weeksLeft > 0);
    s.scouting.found = s.scouting.found.slice(0, 30);
    // market activity
    tm.weeklyIncomingBids();
    tm.aiTransfers();
    // expire stale offers
    s.offers = s.offers.filter((o) => s.week - o.week < 2);
    if (s.week === 2) s.inbox.unshift({ week: s.week, season: s.season, text: 'The summer transfer window closes after this week.' });
    if (s.week === 10) s.inbox.unshift({ week: s.week, season: s.season, text: 'The winter transfer window opens next week (weeks 12–14).' });
    // contract warnings
    if (s.week === SEASON_ROUNDS - 4) {
      const exp = club.playerIds.map((id) => w.players[id]).filter((p) => p && p.contractYears <= 1);
      if (exp.length) s.inbox.unshift({ week: s.week, season: s.season, text: `Contracts expiring this summer: ${exp.map((p) => p.lastName).join(', ')}. Renew them in Squad or they will leave.` });
    }
  },

  /** End of season: awards, prize money, objectives & board, ageing, youth, contracts, new fixtures. */
  endSeason(): { position: number; champion: string; objectives: { text: string; done: boolean }[]; prize: number; retired: string[]; youth: string[]; left: string[]; sacked: boolean; topScorer: string } {
    const s = this.s, w = s.world, club = this.club();
    const table = this.table();
    const position = table.findIndex((t) => t.teamId === s.clubId) + 1;
    const champion = w.teams[table[0].teamId].name;
    if (position === 1) s.trophies.push({ season: s.season, name: 'League Champions' });
    // top scorer
    const scorers = Object.values(w.players).filter((p) => p.teamId).sort((a, b) => b.stats.goals - a.stats.goals);
    const ts = scorers[0];
    const topScorer = ts ? `${ts.firstName} ${ts.lastName} (${w.teams[ts.teamId!]?.short ?? ''}, ${ts.stats.goals})` : '—';
    if (ts && ts.teamId === s.clubId) s.trophies.push({ season: s.season, name: `Golden Boot: ${ts.lastName}` });
    const prize = Math.round((13 - position) * 900000 * (0.6 + club.reputation / 120));
    s.finances.balance += prize;
    s.finances.ledger.push({ week: s.week, season: s.season, label: `League prize money (${position}${['st', 'nd', 'rd'][position - 1] ?? 'th'})`, amount: prize });
    // objectives
    const results = s.objectives.map((o) => {
      let done = false;
      if (o.kind === 'position') done = position <= o.target;
      if (o.kind === 'finance') done = s.finances.balance > 0;
      if (o.kind === 'youth') done = s.youthMinutes >= o.target;
      if (o.kind === 'goals') done = this.leagueGoals() >= o.target;
      return { text: o.text, done, weight: o.kind === 'position' ? 3 : 1 };
    });
    const score = results.reduce((a, x) => a + (x.done ? x.weight : -x.weight * 0.8), 0);
    s.boardConfidence = Math.max(0, Math.min(100, s.boardConfidence + score * 6));
    const sacked = s.boardConfidence < 15;
    s.sacked = sacked;
    s.history.seasons.push({ season: s.season, club: club.name, position, champion, topScorer });
    // reputation drift
    for (const t of Object.values(w.teams)) { const pos = table.findIndex((x) => x.teamId === t.id) + 1; t.reputation = Math.max(30, Math.min(99, Math.round(t.reputation + (6.5 - pos) * 0.6))); }
    // ageing, retirements
    const r = this.rng();
    const all = Object.values(w.players);
    const retiredP = seasonAgeing(all, r);
    const retired: string[] = [];
    for (const p of retiredP) {
      if (p.isCustom) continue;
      if (p.teamId) { const t = w.teams[p.teamId]; if (t) t.playerIds = t.playerIds.filter((id) => id !== p.id); }
      w.freeAgents = w.freeAgents.filter((id) => id !== p.id);
      if (p.teamId === s.clubId) retired.push(`${p.firstName} ${p.lastName}`);
      delete w.players[p.id];
    }
    // contracts: AI clubs renew automatically; the user's expired contracts leave
    const left: string[] = [];
    for (const t of Object.values(w.teams)) {
      for (const id of [...t.playerIds]) {
        const p = w.players[id]; if (!p || p.contractYears > 0) continue;
        if (t.id === s.clubId) { t.playerIds = t.playerIds.filter((x) => x !== id); p.teamId = null; w.freeAgents.push(id); left.push(`${p.firstName} ${p.lastName}`); }
        else p.contractYears = r.int(1, 3);
      }
    }
    // youth intake (all clubs, user gets a report) + keep squads at a healthy size
    const youth: string[] = [];
    for (const t of Object.values(w.teams)) {
      const kids = youthIntake(r, t.id === s.clubId ? 3 : 2, t.reputation);
      for (const k of kids) {
        k.teamId = t.id; w.players[k.id] = k; t.playerIds.push(k.id);
        const used = new Set(t.playerIds.map((id) => w.players[id]?.number));
        let n = 30; while (used.has(n)) n++; k.number = n;
        if (t.id === s.clubId) youth.push(`${k.firstName} ${k.lastName} (${k.position}, ${k.age}, pot. ${k.potential})`);
      }
      autoPickLineup(t, w.players);
    }
    // new season
    s.season++;
    s.week = 0;
    s.seasonOver = false;
    s.youthMinutes = 0;
    s.fixtures = makeFixtures(Object.keys(w.teams), (s.created + s.season * 104729) >>> 0);
    s.finances.transferBudget = Math.max(500000, Math.round((club.reputation * 60000 + Math.max(0, s.finances.balance) * 0.3) / 100000) * 100000);
    s.finances.wageBudget = Math.round(this.wageBill() * 1.15);
    s.objectives = makeObjectives(s);
    s.negotiations = {};
    s.offers = [];
    s.inbox.unshift({ week: 0, season: s.season, text: `Season ${s.season} begins. Board objectives: ${s.objectives.map((o) => o.text.toLowerCase()).join('; ')}.` });
    saveCareer();
    return { position, champion, objectives: results.map(({ text, done }) => ({ text, done })), prize, retired, youth, left, sacked, topScorer };
  },
};
