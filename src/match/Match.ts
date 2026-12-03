import * as THREE from 'three';
import { EventBus } from '../core/EventBus';
import { Random } from '../core/Random';
import { clamp } from '../core/math';
import type { Input } from '../core/Input';
import { FORMATIONS, type Formation } from '../data/formations';
import type { Kit, PlayerData, TeamData, Tactics } from '../data/types';
import { Ball } from './Ball';
import {
  BALL_R, DIFF_PARAMS, PITCH, other,
  type DiffParams, type Difficulty, type MatchPhase, type Restart, type TeamSide,
} from './constants';
import { MatchPlayer } from './MatchPlayer';
import { AIManager } from './AIManager';
import { GoalkeeperAI } from './Goalkeeper';
import { RefereeSystem } from './RefereeSystem';
import { FoulSystem } from './FoulSystem';
import { OffsideSystem } from './OffsideSystem';
import { SetPieceSystem } from './SetPieceSystem';
import { MatchStats } from './MatchStats';
import { Commentary } from './Commentary';
import { Replay } from './Replay';
import { HumanController } from './HumanController';
import { Shootout, FreeKickChallenge } from './Modes';
import { chanceQuality, doCross, doHeaderDirected, doShoot, doPass, type KickKind } from './PlayerActions';

export type MatchMode = 'match' | 'shootout' | 'freeKickChallenge';

export interface MatchConfig {
  home: TeamData;
  away: TeamData;
  players: Record<string, PlayerData>;
  humanTeam: TeamSide | -1;
  difficulty: Difficulty;
  halfLength: number;          // real minutes per half
  mode?: MatchMode;
  homeKit?: Kit; awayKit?: Kit;
  maxSubs?: number;
  offside?: boolean;
  strictness?: number;
  previewLength?: number;      // free-kick aim-line length fraction (assist)
  skipIntro?: boolean;
  replays?: boolean;
  autoSwitch?: boolean;
  seed?: number;
}

export class TeamRuntime {
  players: MatchPlayer[] = [];
  bench: PlayerData[] = [];
  subsUsed = 0;
  formation: Formation;
  tactics: Tactics;
  baseMentality: number;
  constructor(public side: TeamSide, public data: TeamData, public kit: Kit, public gkKit: Kit) {
    this.formation = FORMATIONS[data.formation] ?? FORMATIONS['4-4-2'];
    this.tactics = { ...data.tactics };
    this.baseMentality = data.tactics.mentality;
  }
  get formationId() { return this.data.formation; }
  get name() { return this.data.name; }
}

interface Cutscene { type: 'intro' | 'goal' | 'replay' | 'card' | 'halftime' | 'fulltime' | 'penalty' | 'foul'; t: number; dur: number; data?: any; onDone?: () => void; }

/**
 * MatchManager. Owns all match state and systems and advances the simulation. Rendering, audio and UI
 * observe it through `bus` events and by reading state; they never mutate rules directly.
 */
export class Match {
  bus = new EventBus();
  rng: Random;
  ball = new Ball();
  players: MatchPlayer[] = [];
  teams: [TeamRuntime, TeamRuntime];
  phase: MatchPhase = 'intro';
  phaseTime = 0;
  half = 1;
  clock = 0;
  addedTime: [number, number] = [0, 0];
  addedAnnounced = false;
  score: [number, number] = [0, 0];
  time = 0;
  stats = new MatchStats();
  diff: DiffParams;
  difficulty: Difficulty;
  humanTeam: TeamSide | -1;
  humanCtl: HumanController | null = null;
  ai: AIManager;
  gkAI: GoalkeeperAI;
  referee: RefereeSystem;
  fouls: FoulSystem;
  offside: OffsideSystem;
  setPieces: SetPieceSystem;
  replay = new Replay(26);
  commentary: Commentary;
  mode: MatchMode;
  shootout: Shootout;
  fkChallenge: FreeKickChallenge;
  forceAttackDir: number | null = null;
  maxSubs: number;
  previewLength: number;
  replaysEnabled: boolean;
  pendingSubs: { team: TeamSide; off: MatchPlayer; on: PlayerData }[] = [];
  lastKickKind: KickKind | null = null;
  cutscene: Cutscene | null = null;
  paused = false;
  ended = false;
  halfLength: number;
  kickoffTeam: TeamSide = 0;
  goalInfo: { team: TeamSide; scorer: MatchPlayer | null; ownGoal: boolean; replayStarted: boolean } | null = null;
  private timers: { at: number; fn: () => void }[] = [];
  private pendingRestart: Restart | null = null;
  private stopTimer = 0;
  private pendingCards: { player: MatchPlayer; card: 'yellow' | 'red' }[] = [];
  private pendingPass: { from: MatchPlayer; team: TeamSide; time: number } | null = null;
  private assistCand: { player: MatchPlayer; time: number } | null = null;
  private lastShot: { player: MatchPlayer; time: number } | null = null;
  private stoppages = 0;
  private onPitch: [MatchPlayer[], MatchPlayer[]] = [[], []];
  private tmp = new THREE.Vector3();
  readonly refActorIndex: number;

  constructor(public cfg: MatchConfig, public input: Input) {
    this.rng = new Random(cfg.seed ?? (Date.now() >>> 0));
    this.mode = cfg.mode ?? 'match';
    this.difficulty = cfg.difficulty;
    this.diff = DIFF_PARAMS[cfg.difficulty];
    this.humanTeam = cfg.humanTeam;
    this.maxSubs = cfg.maxSubs ?? 5;
    this.halfLength = cfg.halfLength;
    this.previewLength = cfg.previewLength ?? 0.6;
    this.replaysEnabled = cfg.replays ?? true;
    this.teams = [
      new TeamRuntime(0, cfg.home, cfg.homeKit ?? cfg.home.home, cfg.home.gkKit),
      new TeamRuntime(1, cfg.away, cfg.awayKit ?? cfg.away.away, cfg.away.gkKit),
    ];
    for (const tr of this.teams) {
      const ids = tr.data.lineup.length === 11 ? tr.data.lineup : tr.data.playerIds.slice(0, 11);
      ids.forEach((id, slot) => {
        const pd = cfg.players[id];
        if (!pd) return;
        const role = tr.formation.slots[slot]?.pos ?? pd.position;
        const mp = new MatchPlayer(pd, tr.side, slot, role);
        mp.idx = this.players.length;
        this.players.push(mp);
        tr.players.push(mp);
      });
      tr.bench = (tr.data.bench ?? []).map((id) => cfg.players[id]).filter(Boolean);
    }
    this.refActorIndex = this.players.length;
    this.rebuildRosters();
    this.ai = new AIManager(this);
    this.gkAI = new GoalkeeperAI(this);
    this.fouls = new FoulSystem(this);
    this.fouls.strictness = cfg.strictness ?? 1;
    this.referee = new RefereeSystem(this);
    this.offside = new OffsideSystem(this);
    this.offside.enabled = cfg.offside ?? true;
    this.setPieces = new SetPieceSystem(this);
    this.commentary = new Commentary(this.bus);
    this.commentary.ctx = { stadium: cfg.home.stadium, home: cfg.home.name, away: cfg.away.name };
    this.shootout = new Shootout(this);
    this.fkChallenge = new FreeKickChallenge(this);
    if (this.humanTeam !== -1) {
      this.humanCtl = new HumanController(this, input, this.humanTeam);
      this.humanCtl.autoSwitch = cfg.autoSwitch ?? true;
    }
    this.ball.events = {
      onBounce: (s) => this.bus.emit('ballBounce', s),
      onPost: (s) => { this.bus.emit('post', s); this.bus.emit('commentary', { key: 'post', priority: 2 }); },
      onNet: (s) => this.bus.emit('net', s),
    };
    this.bus.on('restartTaken', (e: { kind: string }) => {
      if (e.kind === 'corner' || e.kind === 'throwIn' || e.kind === 'goalKick') this.offside.clear();
      if (this.mode === 'freeKickChallenge' && e.kind === 'freeKick') {
        this.fkChallenge.onKick();
        for (const w of this.setPieces.wall) { /* wall jumps */ }
      }
      if (e.kind === 'freeKick') {
        // the wall jumps
        for (const p of this.players) if ((p as any).inWall) { p.setState('header', 0.55); p.play('header', 0.55); (p as any).inWall = false; (p as any).wallUntil = this.time + 1.2; }
      }
    });
    // initial layout
    if (this.mode === 'match') {
      if (cfg.skipIntro) this.setupRestart({ type: 'kickoff', team: 0, x: 0, z: 0 });
      else this.startIntro();
    } else if (this.mode === 'shootout') {
      this.layoutLineup();
      this.phase = 'penalty';
      this.shootout.begin(0);
    } else {
      this.fkChallenge.begin();
    }
  }

  // ------------------------------------------------------------------ helpers
  attackDir(t: TeamSide): number {
    if (this.forceAttackDir !== null) return t === 0 ? this.forceAttackDir : -this.forceAttackDir;
    const base = t === 0 ? 1 : -1;
    return this.half === 1 ? base : -base;
  }
  get minute(): number { return Math.floor(this.clock / 60); }
  get clockText(): string {
    const m = Math.floor(this.clock / 60), s = Math.floor(this.clock % 60);
    const limit = this.half === 1 ? 45 : 90;
    if (m >= limit) return `${limit}+${m - limit + 1}'`;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  get timeScale(): number { return 2700 / (this.halfLength * 60); }
  rebuildRosters() {
    for (const t of [0, 1] as TeamSide[]) this.onPitch[t] = this.teams[t].players.filter((p) => p.onPitch);
  }
  teamsPlayers(t: TeamSide) { return this.onPitch[t]; }
  teammatesOf(p: MatchPlayer) { return this.onPitch[p.team]; }
  opponentsOf(p: MatchPlayer) { return this.onPitch[other(p.team)]; }
  goalkeeperOf(t: TeamSide): MatchPlayer | null { return this.onPitch[t].find((p) => p.isGK) ?? null; }
  /** Schedule a callback in game time (respects pause). */
  after(sec: number, fn: () => void) { this.timers.push({ at: this.time + sec, fn }); }
  replayActors() { return [...this.players, this.referee.actor as any]; }

  // ------------------------------------------------------------------ main loop
  update(dt: number) {
    if (this.paused) return;
    dt = Math.min(dt, 1 / 20);
    this.time += dt;
    this.phaseTime += dt;
    this.commentary.tick(dt);
    if (this.timers.length) {
      const due = this.timers.filter((t) => t.at <= this.time);
      this.timers = this.timers.filter((t) => t.at > this.time);
      for (const t of due) t.fn();
    }
    switch (this.phase) {
      case 'intro': this.updateIntro(dt); break;
      case 'play': this.stepPlay(dt); break;
      case 'kickoff': case 'throwIn': case 'corner': case 'goalKick': case 'freeKick': case 'penalty':
        this.stepSetPiece(dt); break;
      case 'stopped': this.stepStopped(dt); break;
      case 'cutscene': this.stepCutscene(dt); break;
      case 'goal': this.stepGoal(dt); break;
      case 'shootout': this.stepShootout(dt); break;
      case 'halftime': case 'fulltime': this.stepBreak(dt); break;
    }
    if (this.phase !== 'goal' || !this.replay.playing) this.replay.record(this, dt);
  }

  private moveAll(dt: number) {
    for (const p of this.players) {
      if (!p.active && p.state !== 'offPitch') continue;
      p.updateMovement(dt, this.ball.owner === p && !this.ball.held);
      if (p.onPitch) {
        p.pos.x = clamp(p.pos.x, -PITCH.HL - 4, PITCH.HL + 4);
        p.pos.z = clamp(p.pos.z, -PITCH.HW - 3, PITCH.HW + 3);
      }
    }
  }

  private advanceClock(dt: number) {
    if (this.mode !== 'match') return;
    this.clock += dt * this.timeScale;
    const end = this.half === 1 ? 2700 : 5400;
    if (!this.addedAnnounced && this.clock >= end - 30) {
      const mins = clamp(Math.round(1 + this.stoppages / 6 + (this.score[0] + this.score[1]) * 0.3 + this.rng.next() * 1.5), 1, 6);
      this.addedTime[this.half - 1] = mins * 60;
      this.addedAnnounced = true;
      this.bus.emit('addedTime', mins);
    }
  }

  private checkHalfEnd() {
    if (this.mode !== 'match') return;
    const end = (this.half === 1 ? 2700 : 5400) + this.addedTime[this.half - 1];
    if (this.clock < end) return;
    // don't blow in the middle of a dangerous attack
    const owner = this.ball.owner;
    if (owner && this.phase === 'play') {
      const goalD = Math.abs(this.attackDir(owner.team) * PITCH.HL - owner.pos.x);
      if (goalD < 25 && this.clock < end + 20) return;
    }
    if (this.half === 1) this.startHalftime(); else this.endMatch();
  }

  private stepPlay(dt: number) {
    this.advanceClock(dt);
    this.humanCtl?.update(dt);
    if (this.mode === 'freeKickChallenge') {
      for (const p of this.players) if (!p.isGK && p.onPitch && p.state === 'normal') p.desiredVel.set(0, 0, 0);
      this.gkAI.update(dt);
    } else {
      this.ai.update(dt);
      this.gkAI.update(dt);
    }
    if (this.lastKickKind === 'penalty' && this.time - this.setPieces.pen.strikeAt < 1.2) this.setPieces.updateLateDive();
    this.moveAll(dt);
    this.updateSlides();
    this.updateOwnedBall(dt);
    this.ball.update(dt);
    this.resolveContacts(dt);
    this.separatePlayers();
    if (this.mode === 'freeKickChallenge') this.fkChallenge.update(dt);
    else this.checkBallState();
    this.referee.update(dt);
    const owner = this.ball.owner;
    if (owner) this.stats.teams[owner.team].possessionTime += dt;
    for (const p of this.players) if (p.onPitch) p.stats.minutes += dt * this.timeScale / 60;
    if (this.phase === 'play') this.checkHalfEnd();
  }

  private stepSetPiece(dt: number) {
    if (this.phase !== 'penalty') this.advanceClock(dt * 0.5);
    this.setPieces.update(dt);
    // keep the control context current so touch buttons show set-piece actions
    if (this.humanCtl) this.humanCtl.context = this.humanCtl.computeContext();
    // non-takers drift slightly into position
    this.moveAll(dt);
    if (this.phase !== 'penalty') this.updateOwnedBall(dt);
    if (this.phase === 'penalty' || this.phase === 'play' || this.phase === 'shootout') this.ball.update(dt);
    this.referee.update(dt);
  }

  private stepShootout(dt: number) {
    this.setPieces.updateLateDive();
    this.moveAll(dt);
    this.ball.update(dt);
    for (const t of [0, 1] as TeamSide[]) {
      const gk = this.goalkeeperOf(t);
      if (gk && !this.ball.held && !this.ball.owner) this.gkAI.trySave(gk, dt);
    }
    if (this.ball.held && this.ball.owner) this.ball.pos.copy(this.ball.owner.pos).add(this.tmp.set(Math.cos(this.ball.owner.heading) * 0.35, 1.1, Math.sin(this.ball.owner.heading) * 0.35));
    this.referee.update(dt);
    this.shootout.update(dt);
  }

  private stepStopped(dt: number) {
    this.stopTimer -= dt;
    for (const p of this.players) if (p.onPitch && p.state !== 'fallen' && p.state !== 'getup') { p.desiredVel.multiplyScalar(0.9); p.sprinting = false; }
    this.moveAll(dt);
    if (!this.ball.owner) this.ball.update(dt);
    this.referee.update(dt);
    if (this.stopTimer <= 0) this.proceedAfterStop();
  }

  private stepCutscene(dt: number) {
    const c = this.cutscene;
    this.moveAll(dt);
    this.referee.update(dt);
    if (!c) { this.phase = 'stopped'; return; }
    c.t += dt;
    if (c.type === 'card') {
      // referee walks to the player and shows the card
      const p: MatchPlayer = c.data.player;
      const r = this.referee.actor;
      r.target.set(p.pos.x + 1.6, 0, p.pos.z + 0.6);
      r.faceTarget = p.pos;
      p.faceTarget = r.pos;
      p.desiredVel.set(0, 0, 0);
      if (c.t > 0.9 && !c.data.shown) {
        c.data.shown = true;
        r.cardColor = c.data.card;
        r.play('card', 1.8, c.data.card);
        p.play(c.data.card === 'red' ? 'dejected' : 'wave', 2.0);
        this.bus.emit('cardShown', { player: p, card: c.data.card, second: c.data.second });
      }
    }
    if (c.t >= c.dur) {
      this.cutscene = null;
      c.onDone?.();
    }
  }

  private stepBreak(dt: number) {
    this.moveAll(dt);
    this.referee.update(dt);
    if (this.cutscene) {
      this.cutscene.t += dt;
      if (this.cutscene.t >= this.cutscene.dur) { const c = this.cutscene; this.cutscene = null; c.onDone?.(); }
    }
  }

  // ------------------------------------------------------------------ ball ownership & contacts
  private updateOwnedBall(dt: number) {
    const b = this.ball;
    const o = b.owner;
    if (!o) return;
    if (b.held) {
      b.pos.copy(o.pos).add(this.tmp.set(Math.cos(o.heading) * 0.35, 1.1 + o.jumpY, Math.sin(o.heading) * 0.35));
      b.vel.set(0, 0, 0);
      // GK can't carry the ball out of the box
      const gx = -this.attackDir(o.team) * PITCH.HL;
      const out = -Math.sign(gx);
      if ((o.pos.x - gx) * out > PITCH.BOX_D - 0.5) o.pos.x = gx + out * (PITCH.BOX_D - 0.5);
      return;
    }
    if (!o.onPitch || o.state === 'fallen' || o.state === 'getup' || o.state === 'dive' || o.state === 'slide') {
      b.owner = null; b.vel.multiplyScalar(0.5);
      return;
    }
    if (this.phase === 'play') o.updateDribble(b, dt, this.time, () => this.rng.next());
  }

  loseBall(owner: MatchPlayer, to: MatchPlayer | null, _how: string) {
    const b = this.ball;
    if (b.owner !== owner) return;
    b.owner = null; b.held = false;
    owner.noTouchUntil = this.time + 0.45;
    if (to) this.gainPossession(to);
  }

  gainPossession(p: MatchPlayer, anim: 'trap' | null = null) {
    const b = this.ball;
    if (this.offside.onTouch(p)) return;
    b.owner = p; b.held = false;
    b.lastTouch = p;
    b.vel.set(0, 0, 0);
    p.gainedAt = this.time;
    p.aiDecisionTimer = Math.min(p.aiDecisionTimer, 0.25);
    for (const q of this.players) q.expectingPass = false;
    if (anim) p.play(anim, 0.35);
    p.queuedAction = null;
    this.onPossession(p);
  }

  onPossession(p: MatchPlayer) {
    const pp = this.pendingPass;
    if (pp) {
      if (pp.team === p.team && pp.from !== p) {
        pp.from.stats.passesCompleted++;
        this.stats.teams[p.team].passesCompleted++;
        this.assistCand = { player: pp.from, time: this.time };
      } else if (pp.team !== p.team && !p.isGK) {
        p.stats.interceptions++;
      }
      this.pendingPass = null;
    }
    if (this.assistCand && this.assistCand.player.team !== p.team) this.assistCand = null;
    this.bus.emit('possession', { player: p });
  }

  registerKick(p: MatchPlayer, kind: KickKind, receiver: MatchPlayer | null, speed: number) {
    this.lastKickKind = kind;
    this.ball.lastTouch = p;
    const passLike = kind === 'pass' || kind === 'through' || kind === 'lofted' || kind === 'cross' || kind === 'throw' || kind === 'throwIn' || kind === 'punt';
    if (passLike) {
      this.pendingPass = { from: p, team: p.team, time: this.time };
      p.stats.passes++;
      this.stats.teams[p.team].passes++;
    } else this.pendingPass = null;
    this.offside.onKick(p, kind);
    this.bus.emit('kick', { player: p, kind, receiver, speed });
  }

  onShot(p: MatchPlayer, v: THREE.Vector3) {
    const t = this.stats.teams[p.team];
    t.shots++;
    p.stats.shots++;
    const q = Math.min(0.9, chanceQuality(this, p) * 0.9);
    t.xg += q;
    // on-target check with the analytic flight to the goal line
    const ad = this.attackDir(p.team);
    const gx = ad * PITCH.HL;
    const tt = (gx - this.ball.pos.x) / (v.x || 1e-3);
    if (tt > 0) {
      const z = this.ball.pos.z + v.z * tt, y = this.ball.pos.y + v.y * tt - 4.9 * tt * tt;
      if (Math.abs(z) < PITCH.GOAL_HW + 0.3 && y < PITCH.GOAL_H + 0.3 && y > -0.5) { t.shotsOnTarget++; p.stats.shotsOnTarget++; }
    }
    this.lastShot = { player: p, time: this.time };
    this.bus.emit('shot', { player: p, power: v.length() });
  }

  /** Slide tackles: ball-first contact is clean, body-first contact is a foul. */
  private updateSlides() {
    for (const p of this.players) {
      if (p.state !== 'slide' || (p as any).slideResolved || p.stateTime > 0.6) continue;
      const fx = p.pos.x + p.slideDir.x * 0.8, fz = p.pos.z + p.slideDir.z * 0.8;
      const b = this.ball;
      const owner = b.owner;
      const db = Math.hypot(b.pos.x - fx, b.pos.z - fz);
      if (db < 0.75 && b.pos.y < 0.5) {
        (p as any).slideResolved = true;
        if (owner && owner.team !== p.team) {
          this.loseBall(owner, null, 'slide');
          p.stats.tacklesWon++;
          if (owner.speed > 4 && this.rng.next() < 0.4) { owner.setState('fallen', 0.9); owner.play('fall', 0.9); }
          // ball-first, but from behind can still be a foul
          const behind = Math.cos(Math.atan2(owner.pos.z - p.pos.z, owner.pos.x - p.pos.x) - owner.heading) > 0.6;
          if (behind) this.fouls.challengeContact(p, owner, 'slideBehind', { wonBall: true, slide: true });
          this.bus.emit('commentary', { key: 'tackle', vars: { player: p.name } });
        }
        if (!b.owner) {
          b.vel.set(p.slideDir.x * this.rng.range(6, 10) + this.rng.gauss(0, 2), 0.6, p.slideDir.z * this.rng.range(6, 10) + this.rng.gauss(0, 2));
          b.lastTouch = p; b.lastKickTime = this.time;
          this.offside.onTouch(p);
        }
        continue;
      }
      // body contact with an opponent before the ball
      for (const o of this.opponentsOf(p)) {
        if (o.state === 'fallen' || !o.onPitch) continue;
        const d = Math.hypot(o.pos.x - fx, o.pos.z - fz);
        if (d < 0.7) {
          (p as any).slideResolved = true;
          o.setState('fallen', 1.1); o.play('fall', 1.1);
          if (b.owner === o) this.loseBall(o, null, 'slideFoul');
          const behind = Math.cos(Math.atan2(o.pos.z - p.pos.z, o.pos.x - p.pos.x) - o.heading) > 0.5;
          this.fouls.challengeContact(p, o, behind ? 'slideBehind' : p.speed > 6 ? 'reckless' : 'lateTackle', { missedBall: true, slide: true, late: 0.3 });
          break;
        }
      }
    }
  }

  private resolveContacts(_dt: number) {
    const b = this.ball;
    if (b.owner || b.held) return;
    // keepers first
    for (const t of [0, 1] as TeamSide[]) {
      const gk = this.goalkeeperOf(t);
      if (gk && gk.onPitch && this.gkAI.trySave(gk, _dt)) return;
    }
    let best: MatchPlayer | null = null, bestD = 1e9;
    for (const p of this.players) {
      if (!p.onPitch || p.noTouchUntil > this.time) continue;
      if (p.state === 'fallen' || p.state === 'getup' || p.state === 'injured' || p.state === 'slide') continue;
      const dh = Math.hypot(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
      const reach = 0.62 + p.a('reactions') * 0.18 + (p.state === 'tackle' ? 0.35 : 0);
      if (dh > reach) continue;
      // wall players jump on the spot, arms down, without a run-up: less reach than an attacking header
      const wallPen = (p as any).wallUntil > this.time ? 0.4 : 0;
      const maxH = 2.0 + p.a('jumping') * 0.55 + p.jumpY + (p.data.appearance.height - 180) / 100 - wallPen;
      if (b.pos.y > maxH) continue;
      // contested: prefer the closer, with a ball-control tiebreak
      const score = dh - p.a('ballControl') * 0.15 - p.a('strength') * 0.05;
      if (score < bestD) { bestD = score; best = p; }
    }
    if (!best) return;
    this.touch(best);
  }

  private touch(p: MatchPlayer) {
    const b = this.ball;
    const by = b.pos.y;
    const rel = this.tmp.copy(b.vel).sub(p.vel).length();
    const speed = b.speed;
    const prevTouch = b.lastTouch;
    // human first-time actions
    if (p.human && p.queuedAction && this.humanCtl && p.canAct && by < 2.6) {
      if (this.offside.onTouch(p)) return;
      this.humanCtl.executeQueued(p);
      return;
    }
    if (by < 0.95) {
      // feet
      const limit = 9 + p.a('ballControl') * 15 + p.a('reactions') * 3;
      // AI first-time finish in the box
      if (!p.human && p.canAct && speed > 7 && prevTouch && prevTouch.team === p.team) {
        const ad = this.attackDir(p.team);
        const dGoal = Math.hypot(ad * PITCH.HL - p.pos.x, p.pos.z);
        if (dGoal < 15 && prevTouch && prevTouch.team === p.team && this.rng.next() < 0.55) {
          if (this.offside.onTouch(p)) return;
          doShoot(this, p, { aimZ: null, power: 0.7, kind: by > 0.35 ? 'volley' : 'normal', errMul: this.ai.params(p.team).exec * 1.15 });
          return;
        }
      }
      if (rel < limit && p.canAct) {
        // heavy first touch for fast balls with poor control
        const hard = rel / limit;
        if (hard > 0.7 && this.rng.next() > p.a('ballControl') + 0.15) {
          if (this.offside.onTouch(p)) return;
          const f = p.forward();
          b.vel.set(f.x * rel * 0.3 + this.rng.gauss(0, 1.5), 0.3, f.z * rel * 0.3 + this.rng.gauss(0, 1.5));
          b.lastTouch = p; b.lastKickTime = this.time;
          p.noTouchUntil = this.time + 0.3;
          this.pendingPass = null;
          return;
        }
        this.gainPossession(p, 'trap');
        b.pos.y = BALL_R;
        return;
      }
      this.deflect(p, 0.35);
      return;
    }
    if (by < 1.75) {
      if (this.fouls.checkHandball(p, by - p.jumpY, speed)) { return; }
      if (rel < 13 + p.a('ballControl') * 6 && p.canAct) {
        // chest / thigh control
        this.gainPossession(p, 'trap');
        b.pos.y = BALL_R;
        return;
      }
      this.deflect(p, 0.3);
      return;
    }
    // header zone
    if (!p.canAct && p.state !== 'header') { this.deflect(p, 0.4); return; }
    if (this.offside.onTouch(p)) return;
    const ad = this.attackDir(p.team);
    const gx = ad * PITCH.HL;
    const dGoal = Math.hypot(gx - p.pos.x, p.pos.z);
    const ownGoalD = Math.hypot(-gx - p.pos.x, p.pos.z);
    if (dGoal < 18 && Math.abs(p.pos.z) < 16) {
      doShoot(this, p, { aimZ: null, power: 0.6, kind: 'header', errMul: p.human ? 1 : this.ai.params(p.team).exec });
    } else if (ownGoalD < 25) {
      // defensive clearance header: up and away
      doHeaderDirected(this, p, this.tmp.set(ad, 0, Math.sign(p.pos.z || 1) * 0.6), 13 + p.a('heading') * 6, 5);
    } else {
      // header pass toward a teammate in front
      let best: MatchPlayer | null = null, bs = -1e9;
      for (const q of this.teammatesOf(p)) {
        if (q === p) continue;
        const dx = q.pos.x - p.pos.x, dz = q.pos.z - p.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 4 || d > 20) continue;
        const s = (dx * ad) * 0.1 - d * 0.05;
        if (s > bs) { bs = s; best = q; }
      }
      const dir = best ? this.tmp.set(best.pos.x - p.pos.x, 0, best.pos.z - p.pos.z) : this.tmp.set(ad, 0, 0);
      doHeaderDirected(this, p, dir, best ? Math.min(14, 5 + dir.length() * 0.6) : 11, 2.5);
    }
  }

  private deflect(p: MatchPlayer, keep: number) {
    const b = this.ball;
    if (this.offside.onTouch(p)) return;
    const nx = b.pos.x - p.pos.x, nz = b.pos.z - p.pos.z;
    const n = Math.hypot(nx, nz) || 1;
    const vn = (b.vel.x * nx + b.vel.z * nz) / n;
    if (vn < 0) { b.vel.x -= (1 + keep) * vn * (nx / n); b.vel.z -= (1 + keep) * vn * (nz / n); }
    b.vel.multiplyScalar(0.6);
    b.vel.x += p.vel.x * 0.4 + this.rng.gauss(0, 1); b.vel.z += p.vel.z * 0.4 + this.rng.gauss(0, 1);
    b.lastTouch = p; b.lastKickTime = this.time;
    p.noTouchUntil = this.time + 0.25;
    this.pendingPass = null;
    this.bus.emit('deflect', p);
  }

  private separatePlayers() {
    const arr = this.players;
    for (let i = 0; i < arr.length; i++) {
      const a = arr[i];
      if (!a.onPitch) continue;
      for (let j = i + 1; j < arr.length; j++) {
        const c = arr[j];
        if (!c.onPitch) continue;
        const dx = c.pos.x - a.pos.x, dz = c.pos.z - a.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.5 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const push = (0.71 - d) * 0.5;
        if (push <= 0) continue;
        const sa = a.data.attrs.strength, sc = c.data.attrs.strength;
        const wa = sc / (sa + sc), wc = sa / (sa + sc);
        a.pos.x -= (dx / d) * push * 2 * wa; a.pos.z -= (dz / d) * push * 2 * wa;
        c.pos.x += (dx / d) * push * 2 * wc; c.pos.z += (dz / d) * push * 2 * wc;
      }
    }
  }

  // ------------------------------------------------------------------ rules
  private checkBallState() {
    const b = this.ball;
    if (b.owner && !b.held) {
      // carrier ran the ball out
      const o = b.owner;
      if (Math.abs(b.pos.z) > PITCH.HW + BALL_R || Math.abs(b.pos.x) > PITCH.HL + BALL_R) b.owner = null;
      else return;
      b.lastTouch = o;
    }
    if (b.held) return;
    const p = b.pos;
    if (Math.abs(p.x) > PITCH.HL + BALL_R) {
      const sign = Math.sign(p.x);
      const scoringTeam: TeamSide = this.attackDir(0) === sign ? 0 : 1;
      if (Math.abs(p.z) < PITCH.GOAL_HW && p.y < PITCH.GOAL_H) { this.scoreGoal(scoringTeam); return; }
      const defTeam = other(scoringTeam);
      const last = b.lastTouch;
      if (this.lastShot && this.time - this.lastShot.time < 3 && this.lastShot.player.team === scoringTeam) {
        this.bus.emit('miss', this.lastShot.player);
        this.bus.emit('commentary', { key: 'miss', vars: { player: this.lastShot.player.name } });
        this.lastShot = null;
      }
      if (last && last.team === defTeam) {
        this.stopPlay('out', { type: 'corner', team: scoringTeam, x: sign * PITCH.HL, z: Math.sign(p.z || 1) * PITCH.HW }, {});
        this.bus.emit('commentary', { key: 'corner', vars: { team: this.teams[scoringTeam].name } });
      } else {
        this.stopPlay('out', { type: 'goalKick', team: defTeam, x: sign * PITCH.HL, z: p.z }, {});
      }
      return;
    }
    if (Math.abs(p.z) > PITCH.HW + BALL_R) {
      const last = b.lastTouch;
      const team: TeamSide = last ? other(last.team) : 0;
      this.stopPlay('out', { type: 'throwIn', team, x: clamp(p.x, -PITCH.HL + 1, PITCH.HL - 1), z: Math.sign(p.z) * PITCH.HW }, {});
    }
  }

  stopPlay(reason: 'out' | 'foul' | 'offside' | 'injury', restart: Restart, opts: { cards?: { player: MatchPlayer; card: 'yellow' | 'red' }[]; foul?: any }) {
    if (this.phase !== 'play') return;
    this.phase = 'stopped';
    this.phaseTime = 0;
    this.stoppages++;
    this.pendingRestart = restart;
    const deferred = this.referee.flushPendingCards();
    const cards = [...(opts.cards ?? [])];
    for (const c of deferred) if (!cards.some((x) => x.player === c.player)) cards.push(c);
    this.pendingCards = cards;
    this.stopTimer = reason === 'out' ? 1.1 : reason === 'offside' ? 1.6 : 2.0;
    if (this.ball.owner && !this.ball.held) this.ball.owner = null;
    if (this.ball.held && this.ball.owner) { this.ball.owner.setState('normal'); this.ball.held = false; this.ball.owner = null; }
    this.pendingPass = null;
    if (reason !== 'out') this.bus.emit('whistle', { kind: 'short' });
    this.bus.emit('stoppage', { reason, restart, foul: opts.foul });
    if (reason === 'foul' && opts.foul) this.cutscene = null;
    for (const p of this.players) p.queuedAction = null;
  }

  private proceedAfterStop() {
    // injured players: make a substitution if possible
    for (const t of [0, 1] as TeamSide[]) {
      for (const p of this.teams[t].players) {
        if (p.onPitch && p.injured && !this.pendingSubs.some((s) => s.off === p) && this.teams[t].subsUsed < this.maxSubs) {
          if (t !== this.humanTeam) {
            const repl = this.teams[t].bench.find((b) => (p.isGK ? b.position === 'GK' : b.position !== 'GK'));
            if (repl) this.requestSub(t, p, repl);
          } else this.bus.emit('injuryPrompt', p);
        }
      }
    }
    if (this.pendingCards.length) {
      const c = this.pendingCards.shift()!;
      this.startCardCutscene(c.player, c.card);
      return;
    }
    if (this.pendingRestart) this.setupRestart(this.pendingRestart);
  }

  private startCardCutscene(p: MatchPlayer, card: 'yellow' | 'red') {
    let shown = card;
    let second = false;
    if (card === 'yellow') {
      p.yellow++;
      if (p.yellow >= 2) { second = true; }
    }
    const final: 'yellow' | 'red' = second ? 'red' : shown;
    this.stats.teams[p.team][final === 'red' ? 'red' : 'yellow']++;
    this.stats.cards.push({ team: p.team, player: p.name, card: final, minute: this.minute });
    if (final === 'yellow') p.stats.rating -= 0.3; else p.stats.rating -= 1.2;
    this.phase = 'cutscene';
    this.phaseTime = 0;
    // the cutscene cuts to a close shot, so bring the referee into frame if he is far away
    const ra = this.referee.actor;
    if (Math.hypot(ra.pos.x - p.pos.x, ra.pos.z - p.pos.z) > 5) { ra.pos.set(p.pos.x + 4.2, 0, p.pos.z + 1.2); ra.vel.set(0, 0, 0); }
    this.cutscene = {
      type: 'card', t: 0, dur: 3.2, data: { player: p, card: final, second, shown: false },
      onDone: () => {
        if (final === 'red') this.sendOff(p);
        this.phase = 'stopped';
        this.stopTimer = 0.2;
      },
    };
    this.bus.emit('commentary', { key: second ? 'secondYellow' : final, vars: { player: p.name }, priority: 2 });
    this.bus.emit('card', { player: p, card: final, second });
  }

  sendOff(p: MatchPlayer) {
    p.sentOff = true;
    p.state = 'offPitch';
    if (this.ball.owner === p) { this.ball.owner = null; this.ball.held = false; }
    p.pos.set(0, 0, -PITCH.HW - 6);
    p.vel.set(0, 0, 0);
    if (this.humanCtl?.controlled === p) this.humanCtl.setControlled(null);
    const team = this.teams[p.team];
    if (p.isGK) {
      // an outfield player goes in goal (or the AI subs a keeper on)
      const gkBench = team.bench.find((b) => b.position === 'GK');
      const outfield = team.players.filter((q) => q.onPitch && !q.isGK);
      if (gkBench && team.subsUsed < this.maxSubs && p.team !== this.humanTeam && outfield.length) {
        const victim = outfield.sort((a, b) => (b.line === 'ATT' ? 1 : 0) - (a.line === 'ATT' ? 1 : 0))[0];
        this.executeSub(p.team, victim, gkBench, true);
      } else if (outfield.length) {
        const ng = outfield.sort((a, b) => (b.data.attrs.gkDiving + b.data.attrs.gkHandling) - (a.data.attrs.gkDiving + a.data.attrs.gkHandling))[0];
        ng.setRole('GK'); ng.slot = 0;
      }
    }
    this.rebuildRosters();
    this.bus.emit('sentOff', p);
  }

  requestSub(team: TeamSide, off: MatchPlayer, on: PlayerData) {
    if (this.teams[team].subsUsed >= this.maxSubs) return false;
    if (!off.onPitch) return false;
    this.pendingSubs = this.pendingSubs.filter((s) => s.off !== off);
    this.pendingSubs.push({ team, off, on });
    this.bus.emit('subPending', { team, off, on });
    // immediate when the ball is dead
    if (this.phase !== 'play') this.executePendingSubs();
    return true;
  }

  executePendingSubs() {
    const subs = this.pendingSubs;
    this.pendingSubs = [];
    for (const s of subs) this.executeSub(s.team, s.off, s.on, false);
  }

  private executeSub(team: TeamSide, off: MatchPlayer, on: PlayerData, gkSwap: boolean) {
    const tr = this.teams[team];
    if (tr.subsUsed >= this.maxSubs || !off.onPitch) return;
    const role = gkSwap ? 'GK' : off.role;
    const np = new MatchPlayer(on, team, gkSwap ? 0 : off.slot, role);
    np.idx = off.idx;
    np.pos.copy(off.pos);
    if (gkSwap) { const gx = -this.attackDir(team) * PITCH.HL; np.pos.set(gx + Math.sign(-gx) * 1, 0, 0); }
    np.heading = off.heading;
    off.active = false; off.state = 'offPitch';
    this.players[np.idx] = np;
    tr.players[tr.players.indexOf(off)] = np;
    tr.bench = tr.bench.filter((b) => b !== on);
    tr.subsUsed++;
    if (this.humanCtl?.controlled === off) this.humanCtl.setControlled(np);
    if (this.ball.owner === off) { this.ball.owner = null; this.ball.held = false; }
    this.rebuildRosters();
    this.stats.subs.push({ team, off: off.name, on: on.lastName, minute: this.minute });
    (off as any).subbedOff = true;
    this.bus.emit('substitution', { team, off, on: np });
    this.bus.emit('commentary', { key: 'sub', vars: { team: tr.name, player: on.lastName } });
  }

  setupRestart(r: Restart) {
    this.executePendingSubs();
    this.cutscene = null;
    for (const t of [0, 1] as TeamSide[]) {
      const gk = this.goalkeeperOf(t);
      if (gk) { (gk as any).penaltyMode = false; (gk as any).penaltyLateDive = false; gk.human = this.humanCtl?.controlled === gk; }
    }
    const phaseFor: Record<string, MatchPhase> = {
      kickoff: 'kickoff', throwIn: 'throwIn', corner: 'corner', goalKick: 'goalKick', freeKick: 'freeKick', indirectFreeKick: 'freeKick', penalty: 'penalty', dropBall: 'kickoff',
    };
    this.phase = phaseFor[r.type] ?? 'kickoff';
    this.phaseTime = 0;
    this.setPieces.setup(r);
    for (const p of this.setPieces.wall) (p as any).inWall = true;
    const hc = this.humanCtl;
    if (hc) {
      if (this.setPieces.taker && this.setPieces.taker.team === hc.team) hc.setControlled(this.setPieces.taker);
      else {
        // control the defender nearest the ball (never the keeper)
        let best: MatchPlayer | null = null, bd = 1e9;
        for (const p of this.teams[hc.team].players) {
          if (!p.onPitch || p.isGK) continue;
          const d = Math.hypot(p.pos.x - r.x, p.pos.z - r.z);
          if (d < bd) { bd = d; best = p; }
        }
        hc.setControlled(best);
        if (r.type === 'penalty') { const gk = this.goalkeeperOf(hc.team); if (gk) gk.human = true; }
      }
      this.input.consumeAll();
    }
    if (r.type === 'freeKick' && this.setPieces.direct) this.bus.emit('commentary', { key: 'freeKick', vars: { team: this.teams[r.team].name } });
    this.bus.emit('restart', r);
  }

  restartNow(r: Restart) {
    this.ball.reset(r.x, r.z);
    this.setupRestart(r);
  }

  // ------------------------------------------------------------------ goals & breaks
  private scoreGoal(team: TeamSide) {
    if (this.phase !== 'play') return;
    const b = this.ball;
    this.score[team]++;
    const last = b.lastTouch;
    let ownGoal = !!last && last.team !== team;
    let scorer: MatchPlayer | null = last;
    // a shot deflected in by a defender or spilled by the keeper is credited to the shooter
    const ls = this.lastShot;
    if (ownGoal && ls && ls.player.team === team && this.time - ls.time < 2.5) { ownGoal = false; scorer = ls.player; }
    if (scorer && !ownGoal) { scorer.stats.goals++; scorer.stats.rating += 1.1; }
    let assist: MatchPlayer | null = null;
    if (!ownGoal && this.assistCand && this.assistCand.player !== scorer && this.time - this.assistCand.time < 12 && this.assistCand.player.team === team) {
      assist = this.assistCand.player; assist.stats.assists++; assist.stats.rating += 0.7;
    }
    const pen = this.lastKickKind === 'penalty';
    this.stats.goals.push({ team, scorer: scorer ? scorer.data.lastName : 'Unknown', assist: assist?.data.lastName, minute: Math.min(this.minute + 1, this.half === 1 ? 45 + 5 : 90 + 8), ownGoal, penalty: pen });
    for (const p of this.teams[other(team)].players) if (p.onPitch && (p.isGK || p.line === 'DEF')) p.stats.rating -= 0.25;
    this.phase = 'goal';
    this.phaseTime = 0;
    this.goalInfo = { team, scorer, ownGoal, replayStarted: false };
    this.referee.advantage = null;
    this.pendingRestart = null;
    this.offside.clear();
    this.bus.emit('goal', { team, scorer, assist, ownGoal, score: [...this.score] });
    this.bus.emit('whistle', { kind: 'goal' });
    this.bus.emit('commentary', { key: ownGoal ? 'ownGoal' : 'goal', vars: { player: scorer?.name ?? '', team: this.teams[team].name }, priority: 3 });
    this.setupCelebration(team, scorer, ownGoal);
  }

  private setupCelebration(team: TeamSide, scorer: MatchPlayer | null, ownGoal: boolean) {
    const ad = this.attackDir(team);
    const celebrant = ownGoal ? this.teams[team].players.filter((p) => p.onPitch && !p.isGK).sort((a, b) => Math.hypot(a.pos.x - this.ball.pos.x, a.pos.z - this.ball.pos.z) - Math.hypot(b.pos.x - this.ball.pos.x, b.pos.z - this.ball.pos.z))[0] : scorer;
    (this as any).celebrant = celebrant;
    if (!celebrant) return;
    const cel = celebrant.data.celebration;
    const corner = cel === 'cornerRun' || cel === 'kneeSlide' || cel === 'airplane';
    const side = Math.sign(celebrant.pos.z || 1);
    const target = corner
      ? new THREE.Vector3(ad * (PITCH.HL - 3), 0, side * (PITCH.HW - 3))
      : new THREE.Vector3(clamp(celebrant.pos.x + ad * 4, -PITCH.HL + 4, PITCH.HL - 4), 0, side * (PITCH.HW - 4));
    (this as any).celebTarget = target;
    celebrant.setState('celebrate');
    for (const p of this.players) {
      if (!p.onPitch) continue;
      p.queuedAction = null;
      if (p.team !== team) { p.play('dejected', 6, '', 1); p.setState('celebrate'); }
      else if (p !== celebrant) p.setState('celebrate');
    }
    if (this.humanCtl) this.humanCtl.charge = 0;
  }

  private stepGoal(dt: number) {
    const team = this.goalInfo!.team;
    const t = this.phaseTime;
    const celebrant: MatchPlayer | null = (this as any).celebrant;
    const target: THREE.Vector3 = (this as any).celebTarget;
    if (!this.replay.playing) {
      // celebration choreography
      if (celebrant && target) {
        const dx = target.x - celebrant.pos.x, dz = target.z - celebrant.pos.z;
        const d = Math.hypot(dx, dz);
        const cel = celebrant.data.celebration;
        if (d > 1.2 && t < 3.5) {
          celebrant.sprinting = true;
          const s = celebrant.sprintMax() * 0.85;
          celebrant.desiredVel.set((dx / d) * s, 0, (dz / d) * s);
          if (cel === 'kneeSlide' && d < 5 && celebrant.anim.variant !== 'kneeSlide') celebrant.play('celebrate', 3.5, 'kneeSlide');
          else if (cel === 'airplane' && celebrant.anim.variant !== 'airplane') celebrant.play('celebrate', 4, 'airplane');
          else if (celebrant.anim.action === 'none') celebrant.play('celebrate', 0.6, 'run');
        } else {
          celebrant.desiredVel.set(0, 0, 0);
          if (celebrant.anim.action === 'none' || celebrant.anim.variant === 'run') celebrant.play('celebrate', 3, cel);
          celebrant.faceTarget = new THREE.Vector3(celebrant.pos.x, 0, celebrant.pos.z * 3);
        }
        for (const p of this.teams[team].players) {
          if (p === celebrant || !p.onPitch || p.isGK) continue;
          const ex = celebrant.pos.x - p.pos.x, ez = celebrant.pos.z - p.pos.z;
          const e = Math.hypot(ex, ez);
          if (e > 2.2 && t > 0.6) {
            p.sprinting = e > 10;
            const s = e > 10 ? p.sprintMax() * 0.9 : p.jogMax();
            p.desiredVel.set((ex / e) * s, 0, (ez / e) * s);
          } else if (t > 0.6) { p.desiredVel.set(0, 0, 0); p.faceTarget = celebrant.pos; if (p.anim.action === 'none') p.play('celebrate', 2.5, Math.random() < 0.5 ? 'team' : 'jumpFist'); }
        }
        for (const p of this.teams[other(team)].players) {
          if (!p.onPitch) continue;
          p.desiredVel.multiplyScalar(0.92);
          if (p.anim.action === 'none') p.play('dejected', 4);
        }
      }
      this.moveAll(dt);
      this.ball.update(dt);
      this.referee.actor.target.set(0, 0, -10);
      this.referee.update(dt);
      if (t > 5.0 && !this.goalInfo!.replayStarted) {
        this.goalInfo!.replayStarted = true;
        if (this.replaysEnabled && this.replay.start(6)) { this.bus.emit('replayStart', {}); return; }
        this.afterGoal();
      }
    } else {
      this.replay.update(dt);
      if (!this.replay.playing) { this.bus.emit('replayEnd', {}); this.afterGoal(); }
    }
  }

  private afterGoal() {
    const team = this.goalInfo!.team;
    this.goalInfo = null;
    this.replay.stop();
    for (const p of this.players) if (p.onPitch) { p.setState('normal'); p.anim.action = 'none'; }
    // check half end after a goal
    const end = (this.half === 1 ? 2700 : 5400) + this.addedTime[this.half - 1];
    if (this.mode === 'match' && this.clock >= end) { if (this.half === 1) this.startHalftime(); else this.endMatch(); return; }
    this.setupRestart({ type: 'kickoff', team: other(team), x: 0, z: 0 });
  }

  /** Skip the current cutscene / celebration / replay (tap to skip). */
  skip() {
    if (this.phase === 'intro') { this.finishIntro(); return; }
    if (this.phase === 'goal') {
      if (this.replay.playing) { this.replay.stop(); this.bus.emit('replayEnd', {}); this.afterGoal(); }
      else { this.phaseTime = Math.max(this.phaseTime, 5.0); }
      return;
    }
    if (this.phase === 'cutscene' && this.cutscene) { this.cutscene.t = Math.max(this.cutscene.t, this.cutscene.dur - 0.3); if (!this.cutscene.data?.shown && this.cutscene.type === 'card') { this.cutscene.t = 0.95; } }
    if ((this.phase === 'halftime' || this.phase === 'fulltime') && this.cutscene) this.cutscene.t = this.cutscene.dur;
  }

  private layoutLineup() {
    // teams lined up on the halfway line facing the main stand (intro / shootout)
    for (const t of [0, 1] as TeamSide[]) {
      const ps = this.teams[t].players.filter((p) => p.onPitch);
      ps.forEach((p, i) => { p.pos.set((t === 0 ? -1 : 1) * (1.5 + i * 1.05), 0, 2); p.heading = Math.PI / 2; p.vel.set(0, 0, 0); p.resetMatchState(); });
    }
    this.referee.actor.pos.set(0, 0, 2.5);
    this.referee.actor.heading = Math.PI / 2;
    this.referee.actor.target.set(0, 0, 2.5);
    this.ball.reset(0, 0);
  }

  private startIntro() {
    this.phase = 'intro';
    this.phaseTime = 0;
    this.layoutLineup();
    this.cutscene = { type: 'intro', t: 0, dur: 7.5 };
    this.bus.emit('intro', {});
  }
  private updateIntro(dt: number) {
    if (this.cutscene) this.cutscene.t += dt;
    for (const p of this.players) { p.faceTarget = this.tmp.set(p.pos.x, 0, 30).clone(); p.desiredVel.set(0, 0, 0); }
    this.moveAll(dt);
    this.referee.actor.update(dt);
    if (!this.cutscene || this.cutscene.t >= this.cutscene.dur) this.finishIntro();
  }
  private finishIntro() {
    this.cutscene = null;
    for (const p of this.players) p.faceTarget = null;
    this.bus.emit('whistle', { kind: 'long' });
    this.kickoffTeam = this.rng.next() < 0.5 ? 0 : 1;
    this.setupRestart({ type: 'kickoff', team: this.kickoffTeam, x: 0, z: 0 });
    this.bus.emit('commentary', { key: 'kickoff', vars: { team: this.teams[this.kickoffTeam].name }, priority: 2 });
  }

  private startHalftime() {
    this.phase = 'halftime';
    this.phaseTime = 0;
    this.ball.owner = null; this.ball.held = false;
    this.bus.emit('whistle', { kind: 'half' });
    this.bus.emit('commentary', { key: 'halftime', vars: { score: `${this.score[0]}-${this.score[1]}` }, priority: 3 });
    // players walk toward the tunnel
    for (const p of this.players) if (p.onPitch) { p.setState('normal'); p.anim.action = 'none'; }
    this.cutscene = { type: 'halftime', t: 0, dur: 3.5, onDone: () => this.bus.emit('halftime', {}) };
    for (const p of this.players) if (p.onPitch) {
      const dx = 0 - p.pos.x, dz = -PITCH.HW - 4 - p.pos.z; const d = Math.hypot(dx, dz) || 1;
      p.desiredVel.set((dx / d) * 2.2, 0, (dz / d) * 2.2);
    }
  }

  /** Called by the UI from the half-time screen. */
  startSecondHalf() {
    if (this.phase !== 'halftime') return;
    this.half = 2;
    this.clock = 2700;
    this.addedAnnounced = false;
    for (const p of this.players) if (p.onPitch) p.stamina = Math.min(100, p.stamina + 12);
    this.bus.emit('secondHalf', {});
    this.bus.emit('whistle', { kind: 'long' });
    this.bus.emit('commentary', { key: 'secondHalf', priority: 2 });
    this.setupRestart({ type: 'kickoff', team: other(this.kickoffTeam), x: 0, z: 0 });
  }

  endMatch() {
    if (this.ended) return;
    this.ended = true;
    this.phase = 'fulltime';
    this.phaseTime = 0;
    this.ball.owner = null; this.ball.held = false;
    this.bus.emit('whistle', { kind: 'full' });
    this.computeRatings();
    const [a, b] = this.score;
    for (const p of this.players) {
      if (!p.onPitch) continue;
      p.setState('normal');
      p.desiredVel.set(0, 0, 0);
      const won = (p.team === 0 && a > b) || (p.team === 1 && b > a);
      const lost = (p.team === 0 && a < b) || (p.team === 1 && b < a);
      if (this.mode === 'shootout') {
        const w = this.shootout.winner;
        p.play(w === p.team ? 'celebrate' : 'dejected', 6, w === p.team ? 'jumpFist' : '');
      } else p.play(won ? 'celebrate' : lost ? 'dejected' : 'clap', 6, won ? (Math.random() < 0.5 ? 'jumpFist' : 'armsRaised') : '');
    }
    this.bus.emit('commentary', { key: 'fulltime', vars: { score: `${a}-${b}` }, priority: 3 });
    this.cutscene = { type: 'fulltime', t: 0, dur: 4.0, onDone: () => this.bus.emit('fulltime', {}) };
  }

  computeRatings() {
    const [a, b] = this.score;
    for (const p of this.players) {
      const s = p.stats;
      if (s.minutes < 1 && !p.onPitch) continue;
      let r = s.rating;
      r += s.shotsOnTarget * 0.15 + s.passesCompleted * 0.03 - (s.passes - s.passesCompleted) * 0.05;
      r += s.tacklesWon * 0.15 + s.interceptions * 0.12 + s.saves * 0.35;
      const conceded = p.team === 0 ? b : a;
      const won = (p.team === 0 && a > b) || (p.team === 1 && b > a);
      if (won) r += 0.3;
      if (conceded === 0 && (p.isGK || p.line === 'DEF')) r += 0.5;
      s.rating = clamp(Math.round(r * 10) / 10, 3, 10);
    }
  }

  /** Player of the match. */
  motm(): MatchPlayer | null {
    let best: MatchPlayer | null = null;
    for (const p of this.players) if (p.stats.minutes > 5 && (!best || p.stats.rating > best.stats.rating)) best = p;
    return best;
  }

  setPaused(v: boolean) { this.paused = v; if (v) this.input.releaseAllTouch(); }
}
