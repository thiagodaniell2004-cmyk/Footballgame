import * as THREE from 'three';
import { clamp, wrapAngle } from '../core/math';
import { PITCH, type Restart, type TeamSide } from './constants';
import type { AnimAction, AnimState } from './MatchPlayer';
import type { MatchPlayer } from './MatchPlayer';
import type { Foul } from './FoulSystem';
import { FOUL_NAMES } from './FoulSystem';
import type { Match } from './Match';

/** On-pitch referee actor (rendered with the same humanoid rig as players). */
export class RefereeActor {
  pos = new THREE.Vector3(-8, 0, -12);
  vel = new THREE.Vector3();
  heading = 0;
  sprinting = false;
  jumpY = 0;
  state = 'normal';
  anim: AnimState = { action: 'none', t: 0, dur: 0, variant: '', side: 1, loop: false };
  faceTarget: THREE.Vector3 | null = null;
  target = new THREE.Vector3();
  cardColor: 'yellow' | 'red' | null = null;
  play(action: AnimAction, dur: number, variant = '', side = 1) {
    this.anim.action = action; this.anim.t = 0; this.anim.dur = dur; this.anim.variant = variant; this.anim.side = side; this.anim.loop = false;
  }
  update(dt: number) {
    if (this.anim.action !== 'none') { this.anim.t += dt; if (this.anim.t >= this.anim.dur) { this.anim.action = 'none'; this.cardColor = null; } }
    const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z;
    const d = Math.hypot(dx, dz);
    const maxS = d > 12 ? 7 : d > 4 ? 4.5 : 2;
    this.sprinting = d > 12;
    const tvx = d > 0.4 ? (dx / d) * Math.min(maxS, d * 1.5) : 0;
    const tvz = d > 0.4 ? (dz / d) * Math.min(maxS, d * 1.5) : 0;
    const k = 1 - Math.exp(-3 * dt);
    this.vel.x += (tvx - this.vel.x) * k; this.vel.z += (tvz - this.vel.z) * k;
    this.pos.x += this.vel.x * dt; this.pos.z += this.vel.z * dt;
    let th: number | null = null;
    if (this.faceTarget) th = Math.atan2(this.faceTarget.z - this.pos.z, this.faceTarget.x - this.pos.x);
    else if (Math.hypot(this.vel.x, this.vel.z) > 0.5) th = Math.atan2(this.vel.z, this.vel.x);
    if (th !== null) this.heading = wrapAngle(this.heading + clamp(wrapAngle(th - this.heading), -6 * dt, 6 * dt));
  }
}

/**
 * RefereeSystem: rule decisions (fouls, advantage, cards, offside calls) and orchestration of the
 * referee actor (positioning, signals). Restarts are delegated to the Match via stopPlay().
 */
export class RefereeSystem {
  actor = new RefereeActor();
  advantage: { foul: Foul; until: number; team: TeamSide } | null = null;
  pendingCards: Foul[] = [];
  constructor(private m: Match) {}

  onFoul(f: Foul) {
    const m = this.m;
    if (m.phase !== 'play') return;
    if (this.advantage) { // a second foul during advantage: stop for the original if worse
      this.stopForFoul(f.severity > this.advantage.foul.severity ? f : this.advantage.foul);
      return;
    }
    m.stats.teams[f.offender.team].fouls++;
    m.bus.emit('foul', f);
    const victimTeam: TeamSide = f.offender.team === 0 ? 1 : 0;
    // Advantage: not for penalties or reds; the fouled team must keep the ball in a promising position
    const owner = m.ball.owner;
    const keeps = owner ? owner.team === victimTeam : (m.ball.lastTouch?.team === victimTeam && m.ball.speed > 4);
    const ad = m.attackDir(victimTeam);
    const promising = f.x * ad > -10;
    if (!f.penalty && f.card !== 'red' && keeps && promising && f.victim && f.victim.state !== 'fallen' && m.rng.next() < 0.85) {
      this.advantage = { foul: f, until: m.time + 2.6, team: victimTeam };
      if (f.card !== 'none') this.pendingCards.push(f);
      this.actor.play('advantage', 1.4);
      m.bus.emit('advantage', f);
      m.bus.emit('commentary', { key: 'advantage' });
      return;
    }
    this.stopForFoul(f);
  }

  stopForFoul(f: Foul) {
    const m = this.m;
    this.advantage = null;
    const victimTeam: TeamSide = f.offender.team === 0 ? 1 : 0;
    const cards = [...this.pendingCards];
    if (f.card !== 'none' && !cards.includes(f)) cards.push(f);
    this.pendingCards = [];
    let restart: Restart;
    if (f.penalty) {
      const ad = m.attackDir(victimTeam);
      restart = { type: 'penalty', team: victimTeam, x: ad * (PITCH.HL - PITCH.PEN_SPOT), z: 0, reason: FOUL_NAMES[f.type] };
      m.bus.emit('commentary', { key: 'penalty', vars: { team: m.teams[victimTeam].data.name }, priority: 2 });
    } else {
      restart = {
        type: f.type === 'handball' || f.severity > 0.2 ? 'freeKick' : 'freeKick',
        team: victimTeam,
        x: clamp(f.x, -PITCH.HL + 1, PITCH.HL - 1), z: clamp(f.z, -PITCH.HW + 0.5, PITCH.HW - 0.5),
        reason: FOUL_NAMES[f.type],
      };
      m.bus.emit('commentary', { key: 'foul', vars: { player: f.offender.name } });
    }
    this.actor.play(f.penalty ? 'point' : 'whistle', 1.2, '', 1);
    this.actor.faceTarget = new THREE.Vector3(f.x, 0, f.z);
    if (f.victim && f.severity > 0.35 && f.victim.state !== 'fallen') {
      f.victim.setState('fallen', 1.2 + f.severity); f.victim.play('fall', 1.2 + f.severity);
    }
    // injuries from heavy fouls
    if (f.victim && f.severity > 0.62 && m.rng.next() < 0.18) {
      f.victim.injured = true;
      m.bus.emit('injury', f.victim);
      m.bus.emit('commentary', { key: 'injury', vars: { player: f.victim.name } });
    }
    m.stopPlay('foul', restart, { cards: cards.map((c) => ({ player: c.offender, card: c.card as 'yellow' | 'red' })), foul: f });
  }

  onOffside(p: MatchPlayer) {
    const m = this.m;
    if (m.phase !== 'play') return;
    const defTeam: TeamSide = p.team === 0 ? 1 : 0;
    m.stats.teams[p.team].offsides++;
    m.bus.emit('offside', p);
    m.bus.emit('commentary', { key: 'offside', vars: { player: p.name } });
    this.actor.play('point', 1.2, '', 1);
    m.stopPlay('offside', { type: 'indirectFreeKick', team: defTeam, x: clamp(p.pos.x, -PITCH.HL + 1, PITCH.HL - 1), z: clamp(p.pos.z, -PITCH.HW + 1, PITCH.HW - 1), reason: 'Offside' }, {});
  }

  update(dt: number) {
    const m = this.m;
    const b = m.ball.pos;
    // Diagonal system: stay ~14m from ball, offset toward the left-wing diagonal relative to play
    if (m.phase === 'play' || m.phase === 'kickoff' || m.phase === 'throwIn' || m.phase === 'goalKick' || m.phase === 'corner' || m.phase === 'freeKick') {
      const side = b.x > 0 ? 1 : -1;
      this.actor.target.set(clamp(b.x - side * 9, -PITCH.HL + 8, PITCH.HL - 8), 0, clamp(b.z * 0.4 - side * 11, -PITCH.HW + 4, PITCH.HW - 4));
      if (this.actor.anim.action === 'none') this.actor.faceTarget = b.clone();
      if (m.phase === 'freeKick' || m.phase === 'corner') this.actor.target.set(clamp(b.x - Math.sign(b.x || 1) * 12, -40, 40), 0, clamp(b.z * 0.5, -25, 25));
    }
    if (m.phase === 'penalty') {
      const ad = Math.sign(b.x || 1);
      this.actor.target.set(b.x - ad * 3, 0, 9);
      this.actor.faceTarget = b.clone();
    }
    // keep the referee out of the ball's way
    const dx = this.actor.pos.x - b.x, dz = this.actor.pos.z - b.z;
    if (Math.hypot(dx, dz) < 3 && m.phase === 'play') this.actor.target.set(this.actor.pos.x + dx * 2, 0, this.actor.pos.z + dz * 2);
    this.actor.update(dt);

    // Advantage resolution
    if (this.advantage && m.phase === 'play') {
      const adv = this.advantage;
      const owner = m.ball.owner;
      const lost = owner ? owner.team !== adv.team : (m.ball.lastTouch?.team !== adv.team && m.time - m.ball.lastKickTime < 0.5);
      if (lost && m.time < adv.until - 0.8) {
        // possession lost quickly: bring it back for the free kick
        this.stopForFoul(adv.foul);
      } else if (m.time >= adv.until) {
        this.advantage = null; // advantage realised; any card will be shown at the next stoppage
      }
    }
  }

  /** At the next stoppage show any cards deferred by advantage. */
  flushPendingCards(): { player: MatchPlayer; card: 'yellow' | 'red' }[] {
    const out = this.pendingCards.map((f) => ({ player: f.offender, card: f.card as 'yellow' | 'red' }));
    this.pendingCards = [];
    this.advantage = null;
    return out;
  }
}
