import { autoPickLineup, cloneWorld, generatePlayer, generateWorld, type World } from '../data/Database';
import type { PlayerData, TeamData } from '../data/types';
import { Random } from '../core/Random';
import { saves } from '../save/SaveSystem';

export interface Profile {
  name: string;
  created: number;
  played: number; wins: number; draws: number; losses: number; goalsFor: number; goalsAgainst: number;
  shootouts: number; shootoutWins: number;
  fkBest: number; fkAttempts: number;
  favoriteTeam: string;
  history: { date: number; home: string; away: string; score: [number, number]; mode: string }[];
}

const newProfile = (): Profile => ({
  name: 'Player', created: Date.now(), played: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0,
  shootouts: 0, shootoutWins: 0, fkBest: 0, fkAttempts: 0, favoriteTeam: 't0', history: [],
});

/**
 * Global persistent state outside career mode: the editable "exhibition" world (teams can be
 * customised and a custom player created) and the profile with lifetime statistics.
 */
class GameStateStore {
  world!: World;
  profile!: Profile;
  customPlayerId: string | null = null;

  load() {
    const w = saves.load<World>('world');
    if (w.ok && w.data && w.data.teams && Object.keys(w.data.teams).length >= 2) this.world = w.data;
    else this.world = generateWorld(1337);
    const p = saves.load<Profile>('profile');
    this.profile = p.ok ? { ...newProfile(), ...p.data } : newProfile();
    const cp = saves.load<string | null>('customPlayer');
    this.customPlayerId = cp.ok ? cp.data : null;
    if (this.customPlayerId && !this.world.players[this.customPlayerId]) this.customPlayerId = null;
  }
  saveWorld() { return saves.save('world', this.world); }
  saveProfile() { return saves.save('profile', this.profile); }

  resetWorld() { this.world = generateWorld(1337); this.customPlayerId = null; saves.save('customPlayer', null); this.saveWorld(); }

  teamList(w: World = this.world): TeamData[] { return Object.values(w.teams); }

  /** Create (or return) the user's custom player; he joins the favourite team's squad. */
  ensureCustomPlayer(): PlayerData {
    if (this.customPlayerId) return this.world.players[this.customPlayerId];
    const p = generatePlayer(new Random(Date.now() >>> 0), 'ST', 74, 21);
    p.firstName = 'Alex'; p.lastName = 'Rivera'; p.number = 99; p.isCustom = true;
    this.world.players[p.id] = p;
    this.customPlayerId = p.id;
    this.assignCustomToTeam(this.profile.favoriteTeam);
    saves.save('customPlayer', p.id);
    this.saveWorld();
    return p;
  }

  assignCustomToTeam(teamId: string) {
    const p = this.customPlayerId ? this.world.players[this.customPlayerId] : null;
    if (!p) return;
    for (const t of Object.values(this.world.teams)) {
      if (t.playerIds.includes(p.id)) { t.playerIds = t.playerIds.filter((x) => x !== p.id); autoPickLineup(t, this.world.players); }
    }
    const t = this.world.teams[teamId];
    if (!t) return;
    p.teamId = teamId;
    t.playerIds.push(p.id);
    autoPickLineup(t, this.world.players);
  }

  recordMatch(home: string, away: string, score: [number, number], humanSide: 0 | 1 | -1, mode: string) {
    const pr = this.profile;
    if (mode === 'match' && humanSide !== -1) {
      pr.played++;
      const gf = score[humanSide], ga = score[1 - humanSide];
      pr.goalsFor += gf; pr.goalsAgainst += ga;
      if (gf > ga) pr.wins++; else if (gf === ga) pr.draws++; else pr.losses++;
    }
    pr.history.unshift({ date: Date.now(), home, away, score, mode });
    pr.history = pr.history.slice(0, 30);
    this.saveProfile();
  }

  cloneWorld() { return cloneWorld(this.world); }
}
export const game = new GameStateStore();
