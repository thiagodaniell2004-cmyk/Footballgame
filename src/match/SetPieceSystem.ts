import * as THREE from 'three';
import { clamp } from '../core/math';
import { Ball } from './Ball';
import { BALL_R, PITCH, other, type Restart, type TeamSide } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';
import { doCross, doPass, doShoot, doThrow, doThrowIn, solveLaunch, type KickKind } from './PlayerActions';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * SetPieceSystem: positions both teams for every restart (kickoff, throw-in, corner, goal kick,
 * free kick incl. defensive wall, penalty), selects the taker, and executes the restart either from
 * human input (aim reticle, power, curve, chip) or AI decision-making. Also hosts the penalty
 * duel logic used by penalties in matches and by shoot-outs.
 */
export class SetPieceSystem {
  taker: MatchPlayer | null = null;
  restart: Restart | null = null;
  wall: MatchPlayer[] = [];
  direct = false;
  aiTimer = 0;
  /** Seconds a human taker may idle before the restart is taken automatically (AFK / stalling guard). */
  static readonly HUMAN_IDLE_LIMIT = 20;
  private humanIdle = 0;
  // human aiming state
  aim = { z: 0, y: 0.45 };      // goal-relative aim: z in -1..1, y in 0..1 of goal height
  curve = 0;                    // -2..2
  chip = false;
  lowCross = false;
  preview: THREE.Vector3[] = [];
  power = 0;
  // penalty duel
  pen = { stage: 'aim' as 'aim' | 'runup' | 'kicked', t: 0, power: 0, aimZ: 0, aimY: 0.4, chip: false, humanDive: null as null | { side: number; high: boolean; at: number }, strikeAt: 0, gkGuess: 0 };
  private tmp = new THREE.Vector3();

  constructor(private m: Match) {}

  get isHumanTaker() { return !!this.taker && this.taker.team === this.m.humanTeam; }

  // ---------------------------------------------------------------- setup
  setup(r: Restart) {
    const m = this.m;
    this.restart = r; this.wall = []; this.direct = false; this.preview = [];
    this.aim = { z: 0, y: 0.45 }; this.curve = 0; this.chip = false; this.lowCross = false; this.power = 0;
    m.offside.clear();
    m.ball.reset(r.x, r.z);
    for (const p of m.players) if (p.onPitch) { p.resetMatchState(); }
    const att = r.team, def = other(att);
    const adA = m.attackDir(att);
    // provisional possession for shape computation
    m.ball.lastTouch = m.teams[att].players.find((p) => p.onPitch) ?? null;
    m.ball.lastKickTime = m.time;
    m.ai.forceShape();
    for (const p of m.players) if (p.onPitch) { p.pos.set(p.homeX, 0, p.homeZ); p.heading = Math.atan2(-p.pos.z * 0.2, m.attackDir(p.team)); }

    switch (r.type) {
      case 'kickoff': this.setupKickoff(att); break;
      case 'throwIn': this.setupThrowIn(r); break;
      case 'corner': this.setupCorner(r); break;
      case 'goalKick': this.setupGoalKick(r); break;
      case 'freeKick': case 'indirectFreeKick': this.setupFreeKick(r); break;
      case 'penalty': this.setupPenalty(r.team, false); break;
      default: break;
    }
    // keep opponents 9.15m from the ball for kicks
    if (r.type !== 'throwIn' && r.type !== 'penalty') {
      for (const p of m.teams[def].players) {
        if (!p.onPitch || this.wall.includes(p) || (p.isGK && r.type !== 'kickoff')) continue;
        const dx = p.pos.x - r.x, dz = p.pos.z - r.z;
        const d = Math.hypot(dx, dz);
        if (d < 9.3) {
          const nx = d > 0.01 ? dx / d : -adA, nz = d > 0.01 ? dz / d : 0;
          p.pos.x = r.x + nx * 9.4; p.pos.z = r.z + nz * 9.4;
        }
      }
    }
    for (const p of m.players) {
      if (!p.onPitch) continue;
      p.pos.x = clamp(p.pos.x, -PITCH.HL - 1, PITCH.HL + 1);
      p.pos.z = clamp(p.pos.z, -PITCH.HW - 1, PITCH.HW + 1);
      if (p !== this.taker) p.faceTarget = m.ball.pos;
    }
    if (this.taker) {
      this.taker.setState('setPiece');
      this.taker.faceTarget = null;
    }
    this.humanIdle = 0;
    this.aiTimer = r.type === 'kickoff' ? 1.0 : r.type === 'penalty' ? 2.2 : 1.6 + Math.random() * 1.0;
    m.ball.lastTouch = this.taker;
  }

  private nearestTo(team: TeamSide, x: number, z: number, filter: (p: MatchPlayer) => boolean = () => true) {
    let best: MatchPlayer | null = null, bd = 1e9;
    for (const p of this.m.teams[team].players) {
      if (!p.onPitch || !filter(p)) continue;
      const d = Math.hypot(p.pos.x - x, p.pos.z - z);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }
  private bestBy(team: TeamSide, score: (p: MatchPlayer) => number, filter: (p: MatchPlayer) => boolean = (p) => !p.isGK) {
    let best: MatchPlayer | null = null, bs = -1e9;
    for (const p of this.m.teams[team].players) { if (!p.onPitch || !filter(p)) continue; const s = score(p); if (s > bs) { bs = s; best = p; } }
    return best;
  }

  private setupKickoff(team: TeamSide) {
    const m = this.m;
    for (const p of m.players) {
      if (!p.onPitch) continue;
      const ad = m.attackDir(p.team);
      // stay in own half; opponents outside the centre circle
      if (p.pos.x * ad > -0.5) p.pos.x = -ad * 0.5 - ad * Math.random() * 3;
      if (p.team !== team && Math.hypot(p.pos.x, p.pos.z) < PITCH.CIRCLE_R + 0.3) {
        const a = Math.atan2(p.pos.z, p.pos.x);
        p.pos.x = Math.cos(a) * (PITCH.CIRCLE_R + 0.5); p.pos.z = Math.sin(a) * (PITCH.CIRCLE_R + 0.5);
        if (p.pos.x * ad > 0) p.pos.x = -p.pos.x;
      }
    }
    const ad = m.attackDir(team);
    const fw = m.teams[team].players.filter((p) => p.onPitch && (p.line === 'ATT' || p.line === 'MID')).sort((a, b) => Math.hypot(a.pos.x, a.pos.z) - Math.hypot(b.pos.x, b.pos.z));
    this.taker = fw[0] ?? m.teams[team].players.find((p) => p.onPitch && !p.isGK) ?? null;
    if (this.taker) { this.taker.pos.set(-ad * 0.6, 0, 0.3); this.taker.heading = ad > 0 ? 0 : Math.PI; }
    const mate = fw[1];
    if (mate) mate.pos.set(-ad * 1.0, 0, 6);
    m.ball.reset(0, 0);
  }

  private setupThrowIn(r: Restart) {
    const m = this.m;
    const side = Math.sign(r.z);
    this.taker = this.nearestTo(r.team, r.x, r.z, (p) => !p.isGK);
    if (this.taker) { this.taker.pos.set(r.x, 0, side * (PITCH.HW + 0.4)); this.taker.heading = Math.atan2(-side, 0); }
    m.ball.pos.set(r.x, 2.1, side * (PITCH.HW + 0.4));
    m.ball.vel.set(0, 0, 0);
    // a couple of teammates show for the ball
    let n = 0;
    for (const p of m.teams[r.team].players) {
      if (p === this.taker || p.isGK || !p.onPitch) continue;
      const d = Math.hypot(p.pos.x - r.x, p.pos.z - r.z);
      if (d < 30 && n < 2) { p.pos.set(r.x + (n === 0 ? 6 : -5) * m.attackDir(r.team), 0, side * (PITCH.HW - 7 - n * 4)); n++; }
    }
  }

  private setupCorner(r: Restart) {
    const m = this.m;
    const att = r.team, def = other(att);
    const ad = m.attackDir(att);
    const gx = ad * PITCH.HL;
    const sz = Math.sign(r.z);
    m.ball.reset(ad * (PITCH.HL - 0.4), sz * (PITCH.HW - 0.4));
    this.taker = this.bestBy(att, (p) => p.data.attrs.crossing + (p.line === 'ATT' ? -5 : 0));
    if (this.taker) { this.taker.pos.set(m.ball.pos.x + ad * 1.2, 0, m.ball.pos.z + sz * 1.2); }
    const spots = [[-3, -3], [-6, 0], [-4, 3.5], [-11, -1], [-9, 5], [-16, 2]];
    const attackers = m.teams[att].players.filter((p) => p.onPitch && !p.isGK && p !== this.taker && p.line !== 'DEF' || (p.role === 'CB' && p.onPitch && p !== this.taker))
      .sort((a, b) => b.data.attrs.heading - a.data.attrs.heading).slice(0, 6);
    attackers.forEach((p, i) => { const s = spots[i]; p.pos.set(gx + ad * s[0], 0, s[1] * -sz + m.rng.gauss(0, 0.6)); });
    const defenders = m.teams[def].players.filter((p) => p.onPitch && !p.isGK);
    defenders.sort((a, b) => b.data.attrs.heading - a.data.attrs.heading);
    attackers.forEach((a, i) => {
      const d = defenders[i];
      if (d) d.pos.set(a.pos.x - ad * 0.9, 0, a.pos.z * 0.9);
    });
    const posts = defenders.slice(attackers.length, attackers.length + 2);
    posts.forEach((d, i) => d.pos.set(gx - ad * 0.6, 0, (i === 0 ? 1 : -1) * (PITCH.GOAL_HW - 0.4)));
    const gk = m.goalkeeperOf(def);
    if (gk) gk.pos.set(gx - ad * 0.8, 0, sz * 0.5);
    m.stats.teams[att].corners++;
  }

  private setupGoalKick(r: Restart) {
    const m = this.m;
    const ad = m.attackDir(r.team);
    const gx = -ad * PITCH.HL;
    const z = Math.sign(r.z || 1) * 5;
    m.ball.reset(gx + ad * 5.5, z);
    this.taker = m.goalkeeperOf(r.team);
    if (this.taker) this.taker.pos.set(gx + ad * 4.2, 0, z * 0.8);
    // opponents outside the box
    for (const p of m.teams[other(r.team)].players) {
      if (!p.onPitch) continue;
      if (Math.abs(p.pos.x - gx) < PITCH.BOX_D + 1 && Math.abs(p.pos.z) < PITCH.BOX_HW + 1) p.pos.x = gx + ad * (PITCH.BOX_D + 1.5);
    }
  }

  private setupFreeKick(r: Restart) {
    const m = this.m;
    const att = r.team, def = other(att);
    const ad = m.attackDir(att);
    const gx = ad * PITCH.HL;
    const dist = Math.hypot(gx - r.x, r.z);
    const angle = Math.abs(Math.atan2(r.z, Math.abs(gx - r.x)));
    this.direct = r.type === 'freeKick' && dist < 33 && angle < 1.0;
    m.ball.reset(r.x, r.z);
    this.taker = this.direct ? this.bestBy(att, (p) => p.data.attrs.longShots * 0.5 + p.data.attrs.ballControl * 0.3 + p.data.attrs.shotPower * 0.2)
      : this.bestBy(att, (p) => p.data.attrs.longPassing + p.data.attrs.crossing * 0.5 - Math.hypot(p.pos.x - r.x, p.pos.z - r.z) * 0.8, (p) => !p.isGK || dist > 70);
    // move the taker behind the ball
    const toGoal = new THREE.Vector3(gx - r.x, 0, -r.z).normalize();
    if (this.taker) { this.taker.pos.set(r.x - toGoal.x * 1.4, 0, r.z - toGoal.z * 1.4); this.taker.heading = Math.atan2(toGoal.z, toGoal.x); }
    if (this.direct || dist < 40) {
      // defensive wall
      const n = dist < 20 ? 5 : dist < 25 ? 4 : dist < 30 ? 3 : 2;
      const cands = m.teams[def].players.filter((p) => p.onPitch && !p.isGK).sort((a, b) => Math.hypot(a.pos.x - r.x, a.pos.z - r.z) - Math.hypot(b.pos.x - r.x, b.pos.z - r.z));
      // wall covers the near-post side
      const nearPostZ = Math.sign(r.z || 1) * PITCH.GOAL_HW * 0.6;
      const wdir = new THREE.Vector3(gx - r.x, 0, nearPostZ - r.z).normalize();
      const perp = new THREE.Vector3(-wdir.z, 0, wdir.x);
      const cx = r.x + wdir.x * 9.15, cz = r.z + wdir.z * 9.15;
      for (let i = 0; i < n && i < cands.length; i++) {
        const off = (i - (n - 1) / 2) * 0.62;
        cands[i].pos.set(cx + perp.x * off, 0, cz + perp.z * off);
        cands[i].faceTarget = m.ball.pos;
        cands[i].heading = Math.atan2(-wdir.z, -wdir.x);
        this.wall.push(cands[i]);
      }
      const gk = m.goalkeeperOf(def);
      if (gk) gk.pos.set(gx - ad * 0.8, 0, -Math.sign(r.z || 1) * 0.9);
      // attackers lurk around the box edge
      let k = 0;
      for (const p of m.teams[att].players) {
        if (p === this.taker || p.isGK || !p.onPitch || p.line === 'DEF' && k > 2) continue;
        if (Math.abs(gx - p.pos.x) < 30 && k < 4) { p.pos.set(gx - ad * (12 + k * 2), 0, (k - 1.5) * 6); k++; }
      }
      // offside-legal: attackers can't be beyond the second-last defender
    }
  }

  setupPenalty(team: TeamSide, shootout: boolean, taker?: MatchPlayer) {
    const m = this.m;
    const def = other(team);
    const ad = m.attackDir(team);
    const gx = ad * PITCH.HL;
    const spot = gx - ad * PITCH.PEN_SPOT;
    m.ball.reset(spot, 0);
    this.taker = taker ?? this.bestBy(team, (p) => p.data.attrs.finishing * 0.6 + p.data.attrs.reactions * 0.2 + p.data.attrs.shotPower * 0.2);
    if (this.taker) { this.taker.pos.set(spot - ad * 2.2, 0, -0.8); this.taker.heading = ad > 0 ? 0 : Math.PI; }
    const gk = m.goalkeeperOf(def);
    if (gk) { gk.pos.set(gx - ad * 0.15, 0, 0); gk.heading = ad > 0 ? Math.PI : 0; gk.setState('setPiece'); gk.play('gkReady', 9, '', 1, true); }
    // everyone else outside the box behind the ball
    let i = 0;
    for (const p of m.players) {
      if (!p.onPitch || p === this.taker || p === gk) continue;
      if (shootout) {
        p.pos.set(0, 0, -6 + (i % 11) * 1.2 * (p.team === 0 ? 1 : -1) * 0.5 + (p.team === 0 ? -3 : 3));
        p.pos.x = (i % 2 ? 1 : -1) * 1.5 + (p.team === 0 ? -1 : 1) * 2;
        p.pos.z = ((i % 11) - 5) * 1.3;
      } else {
        p.pos.set(gx - ad * (PITCH.BOX_D + 2 + (i % 3) * 1.5), 0, ((i % 9) - 4) * 3.5);
      }
      p.faceTarget = m.ball.pos;
      i++;
    }
    this.pen = { stage: 'aim', t: 0, power: 0, aimZ: 0, aimY: 0.4, chip: false, humanDive: null, strikeAt: 0, gkGuess: 0 };
    if (gk && def === m.humanTeam) gk.human = true; // human keeper dives manually
  }

  // ---------------------------------------------------------------- update
  update(dt: number) {
    const m = this.m;
    if (!this.taker || !this.restart) return;
    const r = this.restart;
    // hold the ball in place (throw-ins: above the taker's head)
    if (r.type === 'throwIn') { m.ball.pos.set(this.taker.pos.x, 2.1, this.taker.pos.z); m.ball.vel.set(0, 0, 0); this.taker.play('throwIn', 10, 'hold', 1, true); }
    else if (r.type !== 'penalty' || this.pen.stage === 'aim') { m.ball.vel.set(0, 0, 0); }
    for (const p of m.players) if (p.onPitch && p.state !== 'dive') { p.desiredVel.set(0, 0, 0); }

    if (r.type === 'penalty') { this.updatePenalty(dt); return; }

    if (this.isHumanTaker) {
      const B = m.input.buttons;
      const active = B.a.held || B.b.held || B.c.held || B.d.held || B.e.held || Math.hypot(m.input.move.x, m.input.move.y) > 0.2;
      this.humanIdle = active ? 0 : this.humanIdle + dt;
      if (this.humanIdle > SetPieceSystem.HUMAN_IDLE_LIMIT) { this.executeAI(); return; }
      this.updateHuman(dt);
    } else {
      this.aiTimer -= dt;
      if (this.aiTimer <= 0) this.executeAI();
    }
  }

  private updateHuman(dt: number) {
    const m = this.m;
    const inp = m.input;
    const hc = m.humanCtl!;
    const r = this.restart!;
    const t = this.taker!;
    const dir = hc.stickWorld();
    const mag = Math.min(1, dir.length());
    const B = inp.buttons;
    const aimDir = mag > 0.25 ? dir.clone() : null;
    if (r.type === 'freeKick' && this.direct) {
      // aim reticle on the goal: lateral by stick X component along goal, height by the other axis
      const ad = m.attackDir(t.team);
      this.aim.z = clamp(this.aim.z + dir.z * dt * 1.2, -1.4, 1.4);
      this.aim.y = clamp(this.aim.y + dir.x * ad * dt * 0.9, 0, 1.3);
      if (B.e.pressed) this.curve = this.curve >= 2 ? -2 : this.curve + 1;
      if (B.b.held) this.power = clamp(B.b.holdTime / 1.1, 0, 1);
      this.computeFKPreview();
      if (B.b.released) { this.executeDirectFK(this.power, false); return; }
    } else if (B.b.held) this.power = clamp(B.b.holdTime / 1.0, 0, 1);
    if (r.type === 'throwIn') {
      if (B.a.released) { doThrowIn(m, t, aimDir, 0.3); this.finish('throwIn'); }
      else if (B.d.released) { doThrowIn(m, t, aimDir, 1); this.finish('throwIn'); }
      return;
    }
    if (r.type === 'corner') {
      if (B.e.pressed) this.lowCross = !this.lowCross;
      if (B.a.released) { doPass(m, t, aimDir, 0.3, 'ground', 1); this.finish('corner'); }
      else if (B.d.released) {
        if (aimDir) doPass(m, t, aimDir, hc.power(B.d.releasedHold, 1), 'lofted', 1);
        else doCross(m, t, hc.power(B.d.releasedHold, 1), 1, this.lowCross);
        this.finish('corner');
      }
      return;
    }
    if (r.type === 'goalKick') {
      if (B.a.released) { doPass(m, t, aimDir, 0.5, 'ground', 1); this.finish('goalKick'); }
      else if (B.b.released) { doPass(m, t, aimDir ?? new THREE.Vector3(m.attackDir(t.team), 0, 0), 1, 'lofted', 1); this.finish('goalKick'); }
      return;
    }
    if (r.type === 'kickoff') {
      if (B.a.released || B.b.released) { doPass(m, t, aimDir ?? new THREE.Vector3(-m.attackDir(t.team), 0, 0.3), 0.3, 'ground', 1); this.finish('kickoff'); }
      return;
    }
    // indirect / non-direct free kick
    if (B.a.released) { doPass(m, t, aimDir, hc.power(B.a.releasedHold, 1), 'ground', 1); this.finish('freeKick'); }
    else if (B.d.released) {
      const nearBox = Math.abs(m.attackDir(t.team) * PITCH.HL - t.pos.x) < 40;
      if (nearBox && !aimDir) doCross(m, t, hc.power(B.d.releasedHold, 1), 1);
      else doPass(m, t, aimDir, hc.power(B.d.releasedHold, 1), 'lofted', 1);
      this.finish('freeKick');
    } else if (B.b.released && r.type === 'freeKick') {
      doShoot(m, t, { aimZ: hc.aimZ(dir, mag), power: hc.power(B.b.releasedHold, 0.9), kind: 'normal' }); this.finish('freeKick');
    }
  }

  /** Velocity & spin for a direct free kick from aim/power/curve. */
  private fkLaunch(power: number) {
    const m = this.m;
    const t = this.taker!;
    const ad = m.attackDir(t.team);
    const gx = ad * PITCH.HL;
    const b = m.ball.pos;
    const target = new THREE.Vector3(gx, 0.2 + this.aim.y * (PITCH.GOAL_H + 0.3), this.aim.z * (PITCH.GOAL_HW + 0.3));
    const dir = new THREE.Vector3(target.x - b.x, 0, target.z - b.z).normalize();
    const spin = new THREE.Vector3().addScaledVector(UP, this.curve * -ad * 11).addScaledVector(dir.clone().cross(UP), -5);
    // horizontal speed 14–23 m/s: enough arc to clear a jumping wall at 9.15 m and dip under the bar
    const vh = 14 + power * (6 + t.a('shotPower') * 3);
    // launch toward the reticle WITHOUT spin compensation so curve is the player's job
    const v = solveLaunch(b, target, vh, new THREE.Vector3(), 2);
    return { v, spin };
  }

  computeFKPreview() {
    const { v, spin } = this.fkLaunch(Math.max(0.5, this.power || 0.6));
    const diffFrac = this.m.previewLength;
    const pts = Ball.simulate(this.m.ball.pos, v, spin, 2.2, 40);
    this.preview = pts.slice(0, Math.max(2, Math.floor(pts.length * diffFrac)));
  }

  private executeDirectFK(power: number, ai: boolean) {
    const m = this.m;
    const t = this.taker!;
    let { v, spin } = this.fkLaunch(power);
    // execution error from attributes (curve skill = ball control + long shots)
    const skill = t.a('longShots') * 0.5 + t.a('ballControl') * 0.3 + t.a('shotPower') * 0.2;
    const err = (0.01 + (1 - skill) * 0.04) * (1 + Math.pow(power, 3) * 0.8) * (ai ? m.diff.exec : 1);
    const ang = m.rng.gauss(0, err);
    const c = Math.cos(ang), s = Math.sin(ang);
    v = new THREE.Vector3(v.x * c - v.z * s, v.y * (1 + m.rng.gauss(0, err * 1.5)), v.x * s + v.z * c);
    m.ball.kick(v, spin, t, m.time);
    t.noTouchUntil = m.time + 0.3;
    t.setState('kick', 0.35); t.play('kick', 0.5);
    m.registerKick(t, 'freeKick', null, v.length());
    m.onShot(t, v);
    this.finish('freeKick');
  }

  private executeAI() {
    const m = this.m;
    const r = this.restart!;
    const t = this.taker!;
    const ad = m.attackDir(t.team);
    switch (r.type) {
      case 'kickoff': {
        const mates = m.teams[t.team].players.filter((p) => p !== t && p.onPitch && !p.isGK && (p.pos.x * ad) < 0).sort((a, b) => Math.hypot(a.pos.x, a.pos.z) - Math.hypot(b.pos.x, b.pos.z));
        const q = mates[0];
        doPass(m, t, q ? new THREE.Vector3(q.pos.x - t.pos.x, 0, q.pos.z - t.pos.z) : new THREE.Vector3(-ad, 0, 0), 0.3, 'ground', 1);
        this.finish('kickoff'); break;
      }
      case 'throwIn': doThrowIn(m, t, null, 0.5); this.finish('throwIn'); break;
      case 'corner':
        if (Math.random() < 0.15) doPass(m, t, null, 0.3, 'ground', m.diff.exec);
        else doCross(m, t, 0.75, m.diff.exec, Math.random() < 0.2);
        this.finish('corner'); break;
      case 'goalKick': {
        const short = Math.random() < 0.4;
        if (short) doPass(m, t, null, 0.4, 'ground', 1); else doThrow(m, t, null, true);
        this.finish('goalKick'); break;
      }
      default: {
        const gx = ad * PITCH.HL;
        const dist = Math.hypot(gx - r.x, r.z);
        if (this.direct && r.type === 'freeKick' && dist < 30) {
          const gk = m.goalkeeperOf(other(t.team));
          const side = gk && gk.pos.z > 0 ? -1 : 1;
          this.aim.z = side * m.rng.range(0.55, 0.9);
          this.aim.y = m.rng.range(0.45, 0.85);
          // curl it around the wall: curve toward the aimed side from the near-post wall
          this.curve = -side * ad * Math.sign(ad) * (Math.random() < 0.5 ? 1 : 2) * (Math.sign(r.z || 1) === side ? 1 : -1);
          this.curve = clamp(Math.round(this.curve), -2, 2);
          // AI solves for a curved trajectory reaching the target
          const power = m.rng.range(0.6, 0.85);
          const { spin } = this.fkLaunch(power);
          const target = new THREE.Vector3(gx, 0.2 + this.aim.y * (PITCH.GOAL_H + 0.3), this.aim.z * (PITCH.GOAL_HW - 0.3));
          let v = solveLaunch(m.ball.pos, target, 14 + power * 8, spin, 3);
          const err = (0.012 + (1 - t.a('longShots')) * 0.05) * m.diff.exec;
          const ang = m.rng.gauss(0, err);
          v = new THREE.Vector3(v.x * Math.cos(ang) - v.z * Math.sin(ang), v.y * (1 + m.rng.gauss(0, err)), v.x * Math.sin(ang) + v.z * Math.cos(ang));
          m.ball.kick(v, spin, t, m.time);
          t.noTouchUntil = m.time + 0.3; t.setState('kick', 0.35); t.play('kick', 0.5);
          m.registerKick(t, 'freeKick', null, v.length());
          m.onShot(t, v);
          this.finish('freeKick');
        } else if (Math.abs(gx - r.x) < 35) { doCross(m, t, 0.75, m.diff.exec); this.finish('freeKick'); }
        else { doPass(m, t, null, 0.6, Math.random() < 0.5 ? 'lofted' : 'ground', m.diff.exec); this.finish('freeKick'); }
      }
    }
  }

  /** Restart taken: ball is in play. */
  finish(kind: string) {
    const m = this.m;
    for (const p of m.players) {
      if (!p.onPitch) continue;
      if (p.state === 'setPiece') p.setState('normal');
      if (p.anim.loop) p.anim.action = 'none';
      p.faceTarget = null;
    }
    this.preview = [];
    this.wall = [];
    m.ball.lastTouch = this.taker;
    m.phase = 'play';
    m.bus.emit('restartTaken', { kind, taker: this.taker });
    this.restart = null;
  }

  // ---------------------------------------------------------------- penalties
  private updatePenalty(dt: number) {
    const m = this.m;
    const t = this.taker!;
    const pen = this.pen;
    const ad = m.attackDir(t.team);
    const gx = ad * PITCH.HL;
    const gk = m.goalkeeperOf(other(t.team));
    pen.t += dt;
    const inp = m.input;
    const hc = m.humanCtl;
    // an idle human shooter is replaced by the AI routine after the idle limit
    const humanShooter = t.team === m.humanTeam && !!hc && !(pen.stage === 'aim' && pen.t > SetPieceSystem.HUMAN_IDLE_LIMIT && pen.power === 0);
    const humanKeeper = !!gk && gk.team === m.humanTeam && !!hc;

    if (pen.stage === 'aim') {
      if (humanShooter) {
        const dir = hc!.stickWorld();
        pen.aimZ = clamp(pen.aimZ + dir.z * dt * 1.6, -1.25, 1.25);
        pen.aimY = clamp(pen.aimY + dir.x * ad * dt * 1.2, 0.05, 1.25);
        if (inp.buttons.e.pressed) pen.chip = !pen.chip;
        if (inp.buttons.b.held) pen.power = clamp(inp.buttons.b.holdTime / 1.0, 0, 1);
        if (inp.buttons.b.released) { pen.stage = 'runup'; pen.t = 0; t.setState('kick', 1.2); }
        this.aim.z = pen.aimZ; this.aim.y = pen.aimY; this.power = pen.power; this.chip = pen.chip;
      } else if (pen.t > 1.6 + Math.random() * 0.02) {
        // AI shooter picks a spot; composure via finishing/reactions
        const r = Math.random();
        pen.aimZ = r < 0.42 ? -m.rng.range(0.45, 0.95) : r < 0.84 ? m.rng.range(0.45, 0.95) : m.rng.range(-0.25, 0.25);
        pen.aimY = m.rng.range(0.1, 0.75);
        pen.power = m.rng.range(0.55, 0.85);
        pen.chip = Math.random() < 0.04;
        pen.stage = 'runup'; pen.t = 0; t.setState('kick', 1.2);
      }
      // human keeper can pre-commit
      if (humanKeeper) this.readKeeperInput(gx, ad);
      return;
    }
    if (pen.stage === 'runup') {
      // short run-up toward the ball
      const spot = m.ball.pos;
      const k = Math.min(1, pen.t / 0.75);
      t.pos.x = spot.x - ad * (2.2 - 1.9 * k) ; t.pos.z = -0.8 + 0.6 * k;
      t.vel.set(ad * 3, 0, 0);
      if (pen.t > 0.55 && t.anim.action !== 'kick') t.play('kick', 0.5);
      if (humanKeeper) this.readKeeperInput(gx, ad);
      if (pen.t >= 0.75) this.strikePenalty(t, gk, gx, ad, humanShooter, humanKeeper);
      return;
    }
  }

  private readKeeperInput(gx: number, ad: number) {
    const m = this.m;
    const hc = m.humanCtl!;
    if (this.pen.humanDive) return;
    if (m.input.buttons.a.pressed) {
      const dir = hc.stickWorld();
      const side = Math.abs(dir.z) < 0.25 ? 0 : Math.sign(dir.z);
      const high = dir.x * ad > 0.4;
      this.pen.humanDive = { side, high, at: m.time };
    }
  }

  private strikePenalty(t: MatchPlayer, gk: MatchPlayer | null, gx: number, ad: number, humanShooter: boolean, humanKeeper: boolean) {
    const m = this.m;
    const pen = this.pen;
    pen.stage = 'kicked';
    pen.strikeAt = m.time;
    // AI shooter reacts to an early keeper move by going the other way
    if (!humanShooter && humanKeeper && pen.humanDive && pen.humanDive.side !== 0 && m.time - pen.humanDive.at > 0.35 && Math.random() < 0.6) {
      pen.aimZ = -pen.humanDive.side * Math.abs(pen.aimZ || 0.7);
    }
    const power = clamp(pen.power, 0.15, 1);
    // error: composure & finishing, overhit risk above 0.85 power
    const skill = t.a('finishing') * 0.7 + t.a('reactions') * 0.3;
    const err = (0.03 + (1 - skill) * 0.12) * (humanShooter ? 1 : m.diff.exec);
    let tz = pen.aimZ * PITCH.GOAL_HW + m.rng.gauss(0, err * 3);
    let ty = 0.15 + pen.aimY * (PITCH.GOAL_H - 0.2) + m.rng.gauss(0, err * 2) + (power > 0.88 ? (power - 0.88) * 9 * Math.random() : 0);
    let vh = 14 + power * 16;
    let spin = new THREE.Vector3();
    if (pen.chip) { vh = 10.5; ty = Math.min(ty, 1.9); tz = clamp(tz, -1, 1) * 0.5; }
    const target = new THREE.Vector3(gx, ty, tz);
    const v = solveLaunch(m.ball.pos, target, vh, spin, 2);
    m.ball.kick(v, spin, t, m.time);
    t.noTouchUntil = m.time + 0.5;
    m.registerKick(t, 'penalty', null, v.length());
    m.onShot(t, v);
    // ---- keeper
    if (gk) {
      gk.anim.action = 'none';
      let side = 0, high = false, delay = 0.05;
      if (humanKeeper) {
        const hd = pen.humanDive;
        if (hd) { side = hd.side; high = hd.high; delay = Math.max(0.02, hd.at - m.time + 0.05); }
        else side = 0;
        // late input after the kick is still possible within the flight
        (gk as any).penaltyLateDive = !hd;
      } else {
        // AI keeper guesses; better keepers read the shooter more often
        const read = 0.3 + gk.a('gkReflexes') * 0.15 + gk.a('gkPositioning') * 0.1 - m.diff.gkReact;
        const actual = Math.abs(pen.aimZ) < 0.3 ? 0 : Math.sign(pen.aimZ);
        if (Math.random() < read) side = actual; else side = [-1, 0, 1][Math.floor(Math.random() * 3)];
        if (side === 0 && Math.random() < 0.6) side = Math.random() < 0.5 ? -1 : 1;
        high = ty > 1.4 && Math.random() < 0.5;
        delay = 0.05 + (1 - gk.a('gkReflexes')) * 0.08;
      }
      this.pen.gkGuess = side;
      (gk as any).penaltyMode = true;
      m.after(Math.max(0, delay), () => this.keeperDive(gk, side, high, gx));
    }
    if (gk && !humanKeeper) gk.human = false;
    // ball now live
    for (const p of m.players) if (p.onPitch && p.state === 'setPiece') p.setState('normal');
    m.phase = m.mode === 'shootout' ? 'shootout' : 'play';
    m.bus.emit('restartTaken', { kind: 'penalty', taker: t });
    if (m.mode === 'shootout') m.shootout.onKickTaken();
  }

  keeperDive(gk: MatchPlayer, side: number, high: boolean, gx: number) {
    const m = this.m;
    if (gk.state === 'dive') return;
    if (side === 0) { gk.play('catch', 0.7); return; }
    const out = -Math.sign(gx);
    gk.setState('dive', 1.1);
    const facingSide = side * out * -1;
    gk.play('dive', 1.2, high ? 'high' : 'mid', facingSide);
    gk.vel.set(0, 0, side * (5.2 + gk.a('gkDiving') * 2.3));
    (gk as any).diveReach = 1.9 + gk.a('gkDiving') * 1.5;
    (gk as any).diveTargetY = high ? 1.9 : 0.9;
  }

  /** Human keeper can still dive after the kick if they had not committed (late = less reach). */
  updateLateDive() {
    const m = this.m;
    if (this.pen.stage !== 'kicked') return;
    const gk = m.goalkeeperOf(other(this.taker?.team ?? 0));
    if (!gk || !(gk as any).penaltyLateDive) return;
    if (m.input.buttons.a.pressed && m.humanCtl) {
      const dir = m.humanCtl.stickWorld();
      const side = Math.abs(dir.z) < 0.25 ? 0 : Math.sign(dir.z);
      (gk as any).penaltyLateDive = false;
      const ad = m.attackDir(this.taker!.team);
      this.keeperDive(gk, side, dir.x * ad > 0.4, ad * PITCH.HL);
    }
  }
}

export type { KickKind };
export { BALL_R };
