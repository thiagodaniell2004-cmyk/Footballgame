/** Per-team match statistics shown in HUD, pause menu, half-time and full-time screens. */
export interface TeamStats {
  possessionTime: number; shots: number; shotsOnTarget: number; passes: number; passesCompleted: number;
  fouls: number; yellow: number; red: number; corners: number; offsides: number; tackles: number; saves: number;
  xg: number;
}
export const emptyTeamStats = (): TeamStats => ({
  possessionTime: 0, shots: 0, shotsOnTarget: 0, passes: 0, passesCompleted: 0, fouls: 0, yellow: 0, red: 0,
  corners: 0, offsides: 0, tackles: 0, saves: 0, xg: 0,
});

export interface GoalEvent { team: 0 | 1; scorer: string; assist?: string; minute: number; ownGoal?: boolean; penalty?: boolean; }
export interface CardEvent { team: 0 | 1; player: string; card: 'yellow' | 'red'; minute: number; }

export class MatchStats {
  teams: [TeamStats, TeamStats] = [emptyTeamStats(), emptyTeamStats()];
  goals: GoalEvent[] = [];
  cards: CardEvent[] = [];
  subs: { team: 0 | 1; off: string; on: string; minute: number }[] = [];
  possessionPct(team: 0 | 1): number {
    const a = this.teams[0].possessionTime, b = this.teams[1].possessionTime;
    const tot = a + b;
    if (tot < 0.01) return 50;
    return Math.round(((team === 0 ? a : b) / tot) * 100);
  }
  passAcc(team: 0 | 1): number {
    const t = this.teams[team];
    return t.passes ? Math.round((t.passesCompleted / t.passes) * 100) : 0;
  }
}
