import { PITCH, other, type TeamSide } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';

/**
 * Penalty shoot-out: 5 kicks each (alternating), early finish when unreachable, then sudden death.
 * Kick outcome is resolved from ball state: goal / saved (held, slowed) / missed (out of play).
 */
export class Shootout {
  kicks: { team: TeamSide; scored: boolean; taker: string }[] = [];
  score: [number, number] = [0, 0];
  current: TeamSide = 0;
  resolveTimer = -1;
  resultTimer = -1;
  done = false;
  winner: TeamSide | -1 = -1;
  private takerIdx: [number, number] = [0, 0];
  private order: [MatchPlayer[], MatchPlayer[]] = [[], []];

  constructor(private m: Match) {}

  begin(first: TeamSide = 0) {
    const m = this.m;
    this.current = first;
    for (const t of [0, 1] as TeamSide[]) {
      this.order[t] = m.teams[t].players.filter((p) => p.onPitch && !p.isGK)
        .sort((a, b) => (b.data.attrs.finishing + b.data.attrs.reactions) - (a.data.attrs.finishing + a.data.attrs.reactions));
      const gk = m.goalkeeperOf(t);
      if (gk) this.order[t].push(gk);
    }
    this.next();
  }

  private next() {
    const m = this.m;
    const t = this.current;
    const list = this.order[t];
    const taker = list[this.takerIdx[t] % list.length];
    this.takerIdx[t]++;
    // all penalties at the same goal: team attacks toward +x
    m.forceAttackDir = t === 0 ? 1 : -1;
    m.phase = 'penalty';
    m.setPieces.restart = { type: 'penalty', team: t, x: 0, z: 0 };
    m.setPieces.setupPenalty(t, true, taker);
    this.resolveTimer = -1;
    m.bus.emit('shootoutNext', { team: t, taker });
  }

  onKickTaken() { this.resolveTimer = 0; }

  update(dt: number) {
    const m = this.m;
    if (this.done) return;
    if (this.resultTimer >= 0) {
      this.resultTimer += dt;
      if (this.resultTimer > 2.2) {
        this.resultTimer = -1;
        if (this.checkEnd()) return;
        this.current = other(this.current);
        this.next();
      }
      return;
    }
    if (this.resolveTimer < 0) return;
    this.resolveTimer += dt;
    const b = m.ball;
    const ad = m.attackDir(this.current);
    const gx = ad * PITCH.HL;
    const crossed = (b.pos.x - gx) * ad > 0.12;
    let outcome: boolean | null = null;
    if (crossed && Math.abs(b.pos.z) < PITCH.GOAL_HW && b.pos.y < PITCH.GOAL_H) outcome = true;
    else if (crossed) outcome = false;
    else if (b.held || (this.resolveTimer > 0.6 && b.speed < 1.5) || this.resolveTimer > 3.5) outcome = false;
    else if (b.lastTouch && b.lastTouch.isGK && b.vel.x * ad < 0) outcome = false;
    if (outcome !== null) {
      const taker = m.setPieces.taker;
      this.kicks.push({ team: this.current, scored: outcome, taker: taker?.name ?? '' });
      if (outcome) this.score[this.current]++;
      m.bus.emit(outcome ? 'shootoutGoal' : 'shootoutMiss', { team: this.current });
      if (outcome) m.bus.emit('goalSfx', {});
      this.resolveTimer = -1;
      this.resultTimer = 0;
    }
  }

  private checkEnd(): boolean {
    const taken: [number, number] = [0, 0];
    for (const k of this.kicks) taken[k.team]++;
    const [a, b] = this.score;
    const rem = [Math.max(0, 5 - taken[0]), Math.max(0, 5 - taken[1])];
    let end = false;
    if (taken[0] <= 5 && taken[1] <= 5) {
      if (a > b + rem[1] || b > a + rem[0]) end = true;
      else if (taken[0] === 5 && taken[1] === 5 && a !== b) end = true;
    } else if (taken[0] === taken[1] && a !== b) end = true;
    if (end) {
      this.done = true;
      this.winner = a > b ? 0 : 1;
      this.m.endMatch();
    }
    return end;
  }
}

/**
 * Free-kick challenge: 10 attempts from random positions 18–32 m out with a wall and keeper.
 * Points: goal 100, +50 top corner, +25 curled around the wall; on-target miss 10.
 */
export class FreeKickChallenge {
  attempt = 0;
  readonly total = 10;
  points = 0;
  goals = 0;
  lastResult = '';
  private resolveTimer = -1;
  private resultTimer = -1;
  done = false;
  constructor(private m: Match) {}

  begin() { this.next(); }

  private next() {
    const m = this.m;
    this.attempt++;
    const t = m.humanTeam as TeamSide;
    m.forceAttackDir = t === 0 ? 1 : -1;
    const ad = m.attackDir(t);
    const dist = m.rng.range(18, 31);
    const z = m.rng.range(-16, 16);
    const x = ad * (PITCH.HL - Math.sqrt(Math.max(1, dist * dist - z * z)));
    m.restartNow({ type: 'freeKick', team: t, x, z: z * 0.8 });
    this.resolveTimer = -1;
  }

  onKick() { this.resolveTimer = 0; }

  update(dt: number) {
    const m = this.m;
    if (this.done) return;
    if (this.resultTimer >= 0) {
      this.resultTimer += dt;
      if (this.resultTimer > 2.0) {
        this.resultTimer = -1;
        if (this.attempt >= this.total) { this.done = true; m.endMatch(); return; }
        this.next();
      }
      return;
    }
    if (this.resolveTimer < 0) return;
    this.resolveTimer += dt;
    const b = m.ball;
    const ad = m.attackDir(m.humanTeam as TeamSide);
    const gx = ad * PITCH.HL;
    const crossed = (b.pos.x - gx) * ad > 0.12;
    let res: string | null = null;
    if (crossed && Math.abs(b.pos.z) < PITCH.GOAL_HW && b.pos.y < PITCH.GOAL_H) {
      let pts = 100;
      if (b.pos.y > 1.6 && Math.abs(b.pos.z) > 2.4) pts += 50;
      if (Math.abs(b.spin.y) > 8) pts += 25;
      this.points += pts; this.goals++;
      res = `GOAL! +${pts}`;
      m.bus.emit('goalSfx', {});
    } else if (crossed) res = 'Missed';
    else if (b.held || b.lastTouch?.isGK) { res = 'Saved (+10)'; this.points += 10; }
    else if (this.resolveTimer > 4 || (this.resolveTimer > 1 && b.speed < 1)) res = 'Blocked';
    if (res) { this.lastResult = res; this.resolveTimer = -1; this.resultTimer = 0; m.bus.emit('fkResult', res); }
  }
}
