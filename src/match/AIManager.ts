import * as THREE from 'three';
import { clamp, saturate } from '../core/math';
import { FORMATIONS } from '../data/formations';
import { playerOvr } from '../data/Database';
import { PITCH, TEAMMATE_PARAMS, type DiffParams, type TeamSide } from './constants';
import type { MatchPlayer } from './MatchPlayer';
import type { Match } from './Match';
import {
  chanceQuality, doClearance, doCross, doPass, doShoot, doSkill, doSlide, doTackle, laneClearance, pressureOn,
} from './PlayerActions';

interface Chase { player: MatchPlayer | null; point: THREE.Vector3; t: number; }

/**
 * AIManager: team shape (formation-relative positioning that shifts with the ball), pressing,
 * marking, defensive line, supporting runs, loose-ball chasing/interceptions and ball-carrier
 * decisions (shoot / pass / through ball / cross / dribble / skill / clear). AI updates are
 * staggered and throttled for mobile performance.
 */
export class AIManager {
  private shapeTimer: [number, number] = [0, 0.12];
  private chaseTimer = 0;
  chasers: [Chase, Chase] = [{ player: null, point: new THREE.Vector3(), t: 0 }, { player: null, point: new THREE.Vector3(), t: 0 }];
  pressers: [MatchPlayer[], MatchPlayer[]] = [[], []];
  lineX: [number, number] = [0, 0];
  private tacticTimer = 0;
  private tmp = new THREE.Vector3();
  private lastPasser: MatchPlayer | null = null;
  private lastPassTime = -10;

  constructor(private m: Match) {
    m.bus.on('kick', (e: { player: MatchPlayer; kind: string }) => {
      if (e.kind === 'pass' || e.kind === 'through' || e.kind === 'lofted') { this.lastPasser = e.player; this.lastPassTime = m.time; }
    });
  }

  params(team: TeamSide): DiffParams {
    return this.m.humanTeam === team ? TEAMMATE_PARAMS : this.m.diff;
  }

  /** Recompute both teams' shape immediately (used when setting up restarts). */
  forceShape() { this.computeShape(0); this.computeShape(1); this.shapeTimer = [0.25, 0.37]; }

  possessionTeam(): TeamSide | -1 {
    const b = this.m.ball;
    if (b.owner) return b.owner.team;
    if (b.lastTouch && this.m.time - b.lastKickTime < 2.5) return b.lastTouch.team;
    return -1;
  }

  update(dt: number) {
    const m = this.m;
    for (const t of [0, 1] as TeamSide[]) {
      this.shapeTimer[t] -= dt;
      if (this.shapeTimer[t] <= 0) { this.computeShape(t); this.shapeTimer[t] = 0.25; }
    }
    this.chaseTimer -= dt;
    if (this.chaseTimer <= 0) { this.computeChasers(); this.chaseTimer = 0.1; }
    this.tacticTimer -= dt;
    if (this.tacticTimer <= 0) { this.tacticTimer = 5; this.adjustTactics(); }

    const poss = this.possessionTeam();
    for (const p of m.players) {
      if (!p.onPitch || p.human) continue;
      if (p.isGK) continue; // GoalkeeperAI
      p.faceTarget = null;
      if (!p.canAct) { p.desiredVel.set(0, 0, 0); continue; }
      if (m.ball.owner === p) { this.carrier(p, dt); continue; }
      const ch = this.chasers[p.team];
      if (ch.player === p && !m.ball.owner && !m.ball.held) { this.chase(p, ch.point); continue; }
      if (poss === p.team) this.support(p, dt);
      else if (poss !== -1) this.defend(p, dt);
      else this.moveTo(p, p.homeX, p.homeZ, false);
    }
  }

  // ---------------------------------------------------------------- shape
  private computeShape(t: TeamSide) {
    const m = this.m;
    const team = m.teams[t];
    const form = team.formation;
    const tac = team.tactics;
    const ad = m.attackDir(t);
    const prm = this.params(t);
    const poss = this.possessionTeam();
    const attacking = poss === t;
    const bxRel = (m.ball.pos.x * ad + PITCH.HL) / PITCH.L;
    const bz = m.ball.pos.z;
    const oppLine = m.offside.secondLastDefenderX(t === 0 ? 1 : 0) * ad;
    let defSum = 0, defN = 0;
    for (const p of team.players) {
      if (!p.onPitch) continue;
      const slot = form.slots[p.slot] ?? form.slots[0];
      let x: number, width: number;
      if (attacking) {
        x = 0.1 + slot.x * 0.66 + (bxRel - 0.35) * 0.52 + tac.mentality * 0.03;
        width = 0.78 + (tac.width / 100) * 0.3;
      } else {
        x = 0.13 + slot.x * 0.55 + (bxRel - 0.42) * 0.55 - (1 - tac.defLine / 100) * 0.08 + tac.mentality * 0.02;
        width = 0.5 + (tac.width / 100) * 0.12;
      }
      if (p.isGK) x = 0.02;
      x = clamp(x, 0.02, 0.9);
      let z = slot.z * width * PITCH.HW + bz * (attacking ? 0.22 : 0.42);
      let wx = ad * (x * PITCH.L - PITCH.HL);
      // strikers play on the shoulder of the last defender to stretch the defence
      if (attacking && p.line === 'ATT' && bxRel > 0.3) wx = ad * Math.max(wx * ad, oppLine - 1.2);
      // attackers hold the offside line unless on a run
      if (attacking && p.line !== 'DEF' && p.runUntil < m.time) {
        // imperfect line awareness (worse at lower difficulty): attackers sometimes drift a step offside
        const slack = (1 - prm.lane) * 3.2 * Math.sin(m.time * 0.6 + p.idx * 1.7) - 0.35;
        const limit = Math.max(oppLine + slack, m.ball.pos.x * ad);
        if (wx * ad > limit) wx = limit * ad;
      }
      // defenders don't drop deeper than needed when the ball is far away
      p.homeX = wx;
      p.homeZ = clamp(z, -PITCH.HW + 2, PITCH.HW - 2);
      if (p.line === 'DEF') { defSum += wx * ad; defN++; }
    }
    // coordinated back line (offside trap discipline depends on difficulty)
    if (defN > 0) {
      const line = defSum / defN;
      this.lineX[t] = line * ad;
      for (const p of team.players) if (p.line === 'DEF' && p.onPitch) {
        p.homeX = ad * (p.homeX * ad * (1 - prm.shape) + line * prm.shape);
      }
    }
    // pressers: closest outfield players by time-to-reach the ball
    const ballP = m.ball.owner ? m.ball.owner.pos : m.ball.pos;
    const cands = team.players.filter((p) => p.onPitch && !p.isGK && !p.human);
    cands.sort((a, b) => a.timeToReach(ballP.x, ballP.z) - b.timeToReach(ballP.x, ballP.z));
    const n = Math.max(1, prm.pressers + (tac.pressing > 72 ? 1 : 0) - (tac.pressing < 30 ? 1 : 0));
    this.pressers[t] = cands.slice(0, n);
  }

  // ---------------------------------------------------------------- loose ball
  private computeChasers() {
    const m = this.m;
    const b = m.ball;
    for (const t of [0, 1] as TeamSide[]) {
      const ch = this.chasers[t];
      ch.player = null;
      if (b.owner || b.held || m.phase !== 'play') continue;
      let best: MatchPlayer | null = null, bestT = 99;
      const pt = new THREE.Vector3();
      for (const p of m.teams[t].players) {
        if (!p.onPitch || !p.canAct || p.human) continue;
        if (p.isGK) continue;
        for (let tt = 0.05; tt <= 3.0; tt += 0.15) {
          b.predict(tt, this.tmp);
          if (this.tmp.y > 2.4) continue;
          const need = p.timeToReach(this.tmp.x, this.tmp.z);
          if (need <= tt + 0.05) {
            if (tt < bestT) { bestT = tt; best = p; pt.copy(this.tmp); }
            break;
          }
        }
      }
      if (!best) {
        // nobody can intercept in 3s: nearest to the resting point
        b.predict(3, this.tmp);
        let bd = 1e9;
        for (const p of m.teams[t].players) {
          if (!p.onPitch || p.isGK || p.human) continue;
          const d = Math.hypot(p.pos.x - this.tmp.x, p.pos.z - this.tmp.z);
          if (d < bd) { bd = d; best = p; }
        }
        pt.copy(this.tmp); bestT = 3;
      }
      // the intended receiver gets priority if roughly as fast
      for (const p of m.teams[t].players) {
        if (p.expectingPass && !p.human && p.onPitch && best && p !== best) {
          b.predict(Math.min(bestT + 0.4, 3), this.tmp);
          if (p.timeToReach(this.tmp.x, this.tmp.z) < bestT + 0.6) { best = p; pt.copy(this.tmp); }
        }
      }
      ch.player = best; ch.point.copy(pt); ch.t = bestT;
    }
  }

  private chase(p: MatchPlayer, pt: THREE.Vector3) {
    const dx = pt.x - p.pos.x, dz = pt.z - p.pos.z;
    const d = Math.hypot(dx, dz);
    const sp = d > 1.5 ? p.sprintMax() : Math.max(1, d * 3);
    p.sprinting = d > 4;
    p.desiredVel.set((dx / (d || 1)) * sp, 0, (dz / (d || 1)) * sp);
    p.faceTarget = d < 3 ? this.m.ball.pos : null;
  }

  moveTo(p: MatchPlayer, x: number, z: number, urgent: boolean) {
    const dx = x - p.pos.x, dz = z - p.pos.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.6) { p.desiredVel.set(0, 0, 0); p.sprinting = false; p.faceTarget = this.m.ball.pos; return; }
    const sp = urgent || d > 14 ? p.sprintMax() : Math.min(p.jogMax(), 1 + d * 0.6);
    p.sprinting = urgent || d > 14;
    if (p.stamina < 30) p.sprinting = false;
    p.desiredVel.set((dx / d) * sp, 0, (dz / d) * sp);
    if (d < 6) p.faceTarget = this.m.ball.pos;
  }

  // ---------------------------------------------------------------- off-ball attacking support
  private support(p: MatchPlayer, dt: number) {
    const m = this.m;
    const prm = this.params(p.team);
    const ad = m.attackDir(p.team);
    const carrier = m.ball.owner;
    if (p.runUntil > m.time) {
      this.moveTo(p, p.runTarget.x, p.runTarget.z, true);
      return;
    }
    p.aiTimer -= dt;
    if (p.aiTimer <= 0) {
      p.aiTimer = 0.45 + Math.random() * 0.3;
      p.aiTarget.set(p.homeX, 0, p.homeZ);
      if (carrier && carrier !== p) {
        const dc = Math.hypot(carrier.pos.x - p.pos.x, carrier.pos.z - p.pos.z);
        // forward runs in behind
        const carrierRel = (carrier.pos.x * ad + PITCH.HL) / PITCH.L;
        const runner = p.line === 'ATT' || (p.line === 'MID' && m.teams[p.team].tactics.mentality >= 0 && Math.random() < 0.4) || (p.line === 'DEF' && (p.role === 'LB' || p.role === 'RB') && m.teams[p.team].tactics.mentality > 0 && Math.random() < 0.3);
        if (runner && carrierRel > 0.35 && dc < 40 && Math.random() < prm.runs * 0.35) {
          const oppLine = m.offside.secondLastDefenderX(p.team === 0 ? 1 : 0);
          p.runTarget.set(clamp(oppLine + ad * m.rng.range(8, 16), -PITCH.HL + 6, PITCH.HL - 6), 0, clamp(p.pos.z * 0.7 + m.rng.gauss(0, 6), -PITCH.HW + 4, PITCH.HW - 4));
          p.runUntil = m.time + 2.4;
          return;
        }
        // find an open spot near the shape position with a clear passing lane
        if (dc < 35) {
          let best = -1e9;
          for (let i = 0; i < 7; i++) {
            const ang = (i / 7) * Math.PI * 2;
            const r = i === 0 ? 0 : 5;
            const cx = clamp(p.homeX + Math.cos(ang) * r, -PITCH.HL + 2, PITCH.HL - 2);
            const cz = clamp(p.homeZ + Math.sin(ang) * r, -PITCH.HW + 1.5, PITCH.HW - 1.5);
            let near = 99;
            for (const o of m.opponentsOf(p)) near = Math.min(near, Math.hypot(o.pos.x - cx, o.pos.z - cz));
            const lane = laneClearance(m, p.team, carrier.pos.x, carrier.pos.z, cx, cz);
            const dcar = Math.hypot(carrier.pos.x - cx, carrier.pos.z - cz);
            let s = Math.min(near, 8) * 0.25 + Math.min(lane, 5) * 0.35 * prm.lane + (cx * ad) * 0.02;
            if (dcar < 7) s -= 1.5;
            if (dcar > 30) s -= 1;
            if (m.offside.secondLastDefenderX(p.team === 0 ? 1 : 0) * ad < cx * ad) s -= 3;
            if (s > best) { best = s; p.aiTarget.set(cx, 0, cz); }
          }
        }
      }
    }
    this.moveTo(p, p.aiTarget.x, p.aiTarget.z, false);
  }

  // ---------------------------------------------------------------- defending
  private defend(p: MatchPlayer, dt: number) {
    const m = this.m;
    const prm = this.params(p.team);
    const carrier = m.ball.owner;
    const ownGoalX = -m.attackDir(p.team) * PITCH.HL;
    let pressIdx = this.pressers[p.team].indexOf(p);
    // human "Team Press" button sends the nearest teammate to press the carrier
    const hc = m.humanCtl;
    if (hc && p.team === m.humanTeam) {
      if (hc.teamPressActive && hc.teamPresser() === p) pressIdx = 0;
      else if (pressIdx === 0 && hc.controlled) {
        // the user is the primary presser when close; AI teammate then cuts a lane instead
        const c = hc.controlled;
        if (Math.hypot(c.pos.x - m.ball.pos.x, c.pos.z - m.ball.pos.z) < 15) pressIdx = 1;
      }
    }
    if (carrier && pressIdx === 0) {
      // primary presser: get goal-side, jockey, then tackle
      const gx = ownGoalX - carrier.pos.x, gz = 0 - carrier.pos.z;
      const gl = Math.hypot(gx, gz) || 1;
      const contain = 1.4 + (1 - prm.press) * 1.6;
      const tx = carrier.pos.x + (gx / gl) * contain + carrier.vel.x * 0.25;
      const tz = carrier.pos.z + (gz / gl) * contain + carrier.vel.z * 0.25;
      const d = Math.hypot(carrier.pos.x - p.pos.x, carrier.pos.z - p.pos.z);
      this.moveTo(p, tx, tz, d > 4);
      p.faceTarget = m.ball.pos;
      p.aiTimer -= dt;
      if (d < 2.1 && p.aiTimer <= 0) {
        p.aiTimer = 0.3;
        const chance = prm.press * (0.25 + p.a('tackling') * 0.3) * (carrier.evadeUntil > m.time ? 0.3 : 1);
        if (Math.random() < chance) doTackle(m, p);
      }
      // beaten: recovering slide tackle (risky)
      const goalSide = (p.pos.x - carrier.pos.x) * Math.sign(ownGoalX - carrier.pos.x) > 0;
      if (!goalSide && d < 3.2 && d > 1.2 && carrier.speed > 4 && Math.random() < 0.02 * prm.press) {
        const lead = m.ball.pos.clone().addScaledVector(carrier.vel, 0.25).sub(p.pos);
        doSlide(m, p, lead);
      }
      return;
    }
    if (carrier && pressIdx > 0) {
      // secondary pressers cut the nearest passing lane
      let bestQ: MatchPlayer | null = null, bd = 1e9;
      for (const q of m.teammatesOf(carrier)) {
        if (q === carrier || q.isGK) continue;
        const d = Math.hypot(q.pos.x - carrier.pos.x, q.pos.z - carrier.pos.z);
        if (d < bd && d > 4) { bd = d; bestQ = q; }
      }
      if (bestQ) {
        const f = 0.45 + prm.lane * 0.25;
        this.moveTo(p, carrier.pos.x + (bestQ.pos.x - carrier.pos.x) * f, carrier.pos.z + (bestQ.pos.z - carrier.pos.z) * f, true);
        return;
      }
    }
    // marking: most dangerous attacker near my zone, goal-side
    p.aiTimer -= dt;
    if (p.aiTimer <= 0) {
      p.aiTimer = 0.4;
      let best: MatchPlayer | null = null, bs = 1e9;
      for (const o of m.opponentsOf(p)) {
        if (o.isGK || o === carrier) continue;
        const dz = Math.hypot(o.pos.x - p.homeX, o.pos.z - p.homeZ);
        if (dz > 14) continue;
        const danger = Math.abs(ownGoalX - o.pos.x) * 0.5;
        if (dz + danger < bs) { bs = dz + danger; best = o; }
      }
      p.markId = best ? best.idx : -1;
    }
    let tx = p.homeX, tz = p.homeZ;
    if (p.markId >= 0) {
      const o = m.players[p.markId];
      if (o && o.onPitch) {
        const gx = ownGoalX - o.pos.x, gz = -o.pos.z;
        const gl = Math.hypot(gx, gz) || 1;
        const mx = o.pos.x + (gx / gl) * 1.8 + o.vel.x * 0.3, mz = o.pos.z + (gz / gl) * 1.8 + o.vel.z * 0.3;
        const ballD = Math.hypot(m.ball.pos.x - p.pos.x, m.ball.pos.z - p.pos.z);
        const tight = saturate(1.2 - ballD / 35) * (0.5 + prm.shape * 0.5);
        tx = tx + (mx - tx) * tight; tz = tz + (mz - tz) * tight;
      }
    }
    // never let the back line drop behind the keeper / be caught too high
    this.moveTo(p, tx, tz, Math.hypot(tx - p.pos.x, tz - p.pos.z) > 8);
  }

  // ---------------------------------------------------------------- ball carrier
  private carrier(p: MatchPlayer, dt: number) {
    const m = this.m;
    const prm = this.params(p.team);
    const ad = m.attackDir(p.team);
    const gx = ad * PITCH.HL;
    const pressure = pressureOn(m, p);
    p.aiDecisionTimer -= dt;
    const urgent = pressure > 0.55 && p.aiDecisionTimer > 0.25;
    if (p.aiDecisionTimer > 0 && !urgent) { this.dribbleMove(p); return; }
    // reaction-time gate: AI can't act before having had the ball a moment (first touch)
    if (m.time - p.gainedAt < 0.18) { this.dribbleMove(p); return; }
    p.aiDecisionTimer = prm.reaction * (0.7 + Math.random() * 0.6);

    const noise = () => m.rng.gauss(0, prm.noise);
    const relX = (p.pos.x * ad + PITCH.HL) / PITCH.L;
    const distGoal = Math.hypot(gx - p.pos.x, p.pos.z);
    type Opt = { s: number; run: () => void };
    const opts: Opt[] = [];

    // shoot
    if (distGoal < 34) {
      const q = chanceQuality(m, p);
      const s = q * 14 + (q < prm.shotSelect ? -1.8 : 0.9) + (distGoal < 12 ? 1 : 0) + (distGoal < 22 ? 0.7 : 0);
      opts.push({ s: s + noise(), run: () => {
        const power = clamp(0.45 + distGoal / 40, 0.5, 0.95);
        const kind = distGoal > 18 && p.a('ballControl') > 0.7 && Math.random() < 0.4 ? 'finesse' : (distGoal < 14 && Math.random() < 0.15 && this.gkOffLine(p) ? 'chip' : 'normal');
        doShoot(m, p, { aimZ: null, power, kind, errMul: prm.exec });
      } });
    }
    // passes
    const oppLine = m.offside.secondLastDefenderX(p.team === 0 ? 1 : 0) * ad;
    for (const q of m.teammatesOf(p)) {
      if (q === p || !q.onPitch || !q.canAct) continue;
      const d = Math.hypot(q.pos.x - p.pos.x, q.pos.z - p.pos.z);
      if (d < 4 || d > 48) continue;
      const lane = laneClearance(m, p.team, p.pos.x, p.pos.z, q.pos.x, q.pos.z);
      let qNear = 99;
      for (const o of m.opponentsOf(p)) qNear = Math.min(qNear, Math.hypot(o.pos.x - q.pos.x, o.pos.z - q.pos.z));
      const progress = (q.pos.x - p.pos.x) * ad;
      const offside = q.pos.x * ad > oppLine && q.pos.x * ad > p.pos.x * ad && q.pos.x * ad > 0;
      // a defender near the lane has more time to step across the longer the pass is
      const need = 1.6 + d * 0.06;
      let s = 0.25 + progress / 18 + Math.min(qNear, 6) / 6 * 0.6 - (lane < need ? (need - lane) * 1.3 * prm.lane : 0) + pressure * 0.7;
      if (d > 30) s -= 0.25 * (1 - p.a('longPassing'));
      if (q.isGK) s -= 0.6;
      if (offside && m.rng.next() < 0.35 + prm.lane * 0.6) s -= 3; // passer may not spot the offside
      if (this.lastPasser === q && m.time - this.lastPassTime < 2) s -= 0.4;
      // finishing position bonus
      if (Math.hypot(gx - q.pos.x, q.pos.z) < 18) s += 0.4;
      const isRunner = q.runUntil > m.time;
      opts.push({ s: s + noise(), run: () => {
        const dir = new THREE.Vector3(q.pos.x - p.pos.x, 0, q.pos.z - p.pos.z);
        const lofted = lane < 1.2 && d > 18;
        doPass(m, p, dir, clamp(d / 40, 0.2, 1), lofted ? 'lofted' : 'ground', prm.exec);
      } });
      if (isRunner && lane > 1.0) {
        const ts = 0.2 + progress / 16 + Math.min(lane, 4) * 0.2 + p.a('vision') * 0.4 - (lane < need + 0.5 ? (need + 0.5 - lane) * 1.3 * prm.lane : 0) - (offside ? 3 * prm.lane : 0);
        opts.push({ s: ts + noise(), run: () => doPass(m, p, new THREE.Vector3(q.pos.x - p.pos.x, 0, q.pos.z - p.pos.z), clamp(d / 35, 0.3, 0.9), 'through', prm.exec) });
      }
    }
    // cross
    if (relX > 0.72 && Math.abs(p.pos.z) > 13) {
      let inBox = 0;
      for (const q of m.teammatesOf(p)) if (Math.abs(gx - q.pos.x) < 18 && Math.abs(q.pos.z) < 16 && q !== p) inBox++;
      if (inBox > 0) opts.push({ s: 0.5 + inBox * 0.35 + p.a('crossing') * 0.6 + noise(), run: () => doCross(m, p, 0.7, prm.exec, Math.random() < 0.25) });
    }
    // clearance under pressure in own third
    if (relX < 0.25 && pressure > 0.4) opts.push({ s: pressure * 1.6 + noise(), run: () => doClearance(m, p) });
    // dribble
    const space = this.spaceAhead(p);
    opts.push({ s: 0.35 + Math.min(space, 12) / 12 * (0.5 + p.a('dribbling')) - pressure * 0.9 + noise(), run: () => {} });

    opts.sort((a, b) => b.s - a.s);
    opts[0].run();
    if (m.ball.owner === p) {
      // skill move when a defender is right in front
      const def = this.nearestOpp(p);
      if (def && def.d < 2.4 && p.a('dribbling') > 0.6 && Math.random() < 0.3 * (0.5 + prm.lane * 0.5)) {
        const r = -Math.sin(p.heading) * (def.p.pos.x - p.pos.x) + Math.cos(p.heading) * (def.p.pos.z - p.pos.z);
        doSkill(m, p, r > 0 ? -1 : 1);
      }
      this.dribbleMove(p);
    }
  }

  private gkOffLine(p: MatchPlayer): boolean {
    const gk = this.m.goalkeeperOf(p.team === 0 ? 1 : 0);
    if (!gk) return false;
    return Math.abs(gk.pos.x - this.m.attackDir(p.team) * PITCH.HL) > 5;
  }

  private nearestOpp(p: MatchPlayer) {
    let best: MatchPlayer | null = null, bd = 1e9;
    for (const o of this.m.opponentsOf(p)) {
      const d = Math.hypot(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
      if (d < bd) { bd = d; best = o; }
    }
    return best ? { p: best, d: bd } : null;
  }

  /** Free space in front of the carrier toward goal. */
  private spaceAhead(p: MatchPlayer): number {
    const m = this.m;
    const ad = m.attackDir(p.team);
    let min = 30;
    for (const o of m.opponentsOf(p)) {
      const dx = (o.pos.x - p.pos.x) * ad;
      if (dx < -1) continue;
      const lat = Math.abs(o.pos.z - p.pos.z);
      if (lat > 6 + dx * 0.3) continue;
      min = Math.min(min, Math.hypot(dx, lat));
    }
    return min;
  }

  /** Dribble steering: toward goal with avoidance of defenders and touchlines. */
  private dribbleMove(p: MatchPlayer) {
    const m = this.m;
    const ad = m.attackDir(p.team);
    const gx = ad * PITCH.HL;
    let dx = gx - p.pos.x, dz = clamp(-p.pos.z, -8, 8) * 0.6;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    let ax = 0, az = 0;
    for (const o of m.opponentsOf(p)) {
      const ox = o.pos.x - p.pos.x, oz = o.pos.z - p.pos.z;
      const d = Math.hypot(ox, oz);
      if (d > 7 || d < 0.01) continue;
      const front = (ox * dx + oz * dz) / d;
      if (front < -0.2) continue;
      const w = (7 - d) / 7 * (0.6 + front);
      ax -= (ox / d) * w; az -= (oz / d) * w;
    }
    // touchline avoidance
    if (p.pos.z > PITCH.HW - 5) az -= (p.pos.z - (PITCH.HW - 5)) * 0.4;
    if (p.pos.z < -PITCH.HW + 5) az += (-PITCH.HW + 5 - p.pos.z) * 0.4;
    if (Math.abs(p.pos.x) > PITCH.HL - 4) ax -= Math.sign(p.pos.x) * 0.8;
    let vx = dx + ax * 1.3, vz = dz + az * 1.3;
    const vl = Math.hypot(vx, vz) || 1;
    vx /= vl; vz /= vl;
    const space = this.spaceAhead(p);
    p.sprinting = space > 6 && p.stamina > 35;
    const sp = p.sprinting ? p.sprintMax() : p.jogMax() * 0.9;
    p.desiredVel.set(vx * sp, 0, vz * sp);
  }

  // ---------------------------------------------------------------- team management
  private adjustTactics() {
    const m = this.m;
    for (const t of [0, 1] as TeamSide[]) {
      if (t === m.humanTeam) continue;
      const team = m.teams[t];
      const diff = m.score[t] - m.score[t === 0 ? 1 : 0];
      const minute = m.minute;
      const base = team.baseMentality;
      if (minute > 60 && diff < 0) team.tactics.mentality = clamp(base + (minute > 78 ? 2 : 1), -2, 2);
      else if (minute > 70 && diff > 0) team.tactics.mentality = clamp(base - 1, -2, 2);
      else team.tactics.mentality = base;
      // substitutions: tired or injured players, from minute 55
      // tactical subs: thresholds rise late in the game; at most 3 non-injury changes, spaced out
      const tr = team as any;
      const thr = minute >= 78 ? 92 : minute >= 66 ? 80 : 62;
      const canTactical = (tr.aiSubs ?? 0) < Math.min(3, m.maxSubs) && minute - (tr.aiLastSub ?? -99) >= 6;
      if (minute >= 55 && team.subsUsed < m.maxSubs) {
        const tired = team.players.filter((p) => p.onPitch && !p.isGK && (p.injured || (canTactical && p.stamina < thr))).sort((a, b) => Number(b.injured) - Number(a.injured) || a.stamina - b.stamina)[0];
        const wantSub = tired && (tired.injured || Math.random() < 0.6);
        if (wantSub && !tired.injured) { tr.aiSubs = (tr.aiSubs ?? 0) + 1; tr.aiLastSub = minute; }
        if (wantSub) {
          const repl = team.bench.filter((b) => b.position !== 'GK').sort((a, b) => {
            const sa = (a.position === tired.role ? 8 : 0) + playerOvr(a), sb = (b.position === tired.role ? 8 : 0) + playerOvr(b);
            return sb - sa;
          })[0];
          if (repl && !m.pendingSubs.some((s) => s.off === tired)) m.requestSub(t, tired, repl);
        }
      }
    }
  }
}
