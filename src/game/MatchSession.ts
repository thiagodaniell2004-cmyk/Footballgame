import * as THREE from 'three';
import { audio } from '../audio/AudioSystem';
import { appBus } from '../core/EventBus';
import { input } from '../core/Input';
import { playerOvr } from '../data/Database';
import { FORMATIONS, FORMATION_IDS } from '../data/formations';
import { overallFor } from '../data/positions';
import type { PlayerData } from '../data/types';
import { Match, type MatchConfig } from '../match/Match';
import type { MatchPlayer } from '../match/MatchPlayer';
import { CameraSystem } from '../render/CameraSystem';
import { MatchView } from '../render/MatchView';
import type { Renderer } from '../render/Renderer';
import { Stadium } from '../render/Stadium';
import { settings } from '../save/Settings';
import { clear, confirmDialog, h, toast } from '../ui/dom';
import { HUD } from '../ui/HUD';
import { t } from '../ui/i18n';
import { settingsPanel } from '../ui/SettingsPanel';
import { posTag, subsPanel, tacticsPanel } from '../ui/TeamPanels';
import { isTouchDevice, TouchControls } from '../ui/TouchControls';

export interface PlayerMatchLine { id: string; team: 0 | 1; name: string; goals: number; assists: number; rating: number; minutes: number; yellow: number; red: boolean; injured: boolean; }
export interface MatchResult {
  homeId: string; awayId: string; score: [number, number]; mode: string; abandoned: boolean;
  shootoutWinner: 0 | 1 | -1; shootoutScore: [number, number] | null;
  fk: { points: number; goals: number } | null;
  players: PlayerMatchLine[];
  goals: { team: 0 | 1; scorer: string; minute: number }[];
  motm: string | null;
}

/**
 * A playable match: owns the Match simulation and all presentation for it (stadium, actors,
 * camera, HUD, touch controls, audio wiring) plus the pause / half-time / full-time menus.
 */
export class MatchSession {
  m: Match;
  stadium: Stadium;
  view: MatchView;
  cam: CameraSystem;
  hud: HUD;
  touch: TouchControls | null = null;
  private root: HTMLElement;
  private overlay: HTMLElement | null = null;
  private unsubs: (() => void)[] = [];
  private right = new THREE.Vector3(); private fwd = new THREE.Vector3();
  private allPlayers = new Set<MatchPlayer>();
  private finished = false;
  private drag: { id: number; x: number; y: number } | null = null;
  private onVis = () => { if (document.hidden && !this.m.ended && !this.overlay) this.openMenu('pause'); };
  private onPtrDown = (e: PointerEvent) => { if (this.cam.mode === 'free' && (e.target as HTMLElement).id === 'game-canvas') this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; };
  private onPtrMove = (e: PointerEvent) => { if (this.drag && e.pointerId === this.drag.id) { this.cam.orbit(e.clientX - this.drag.x, e.clientY - this.drag.y); this.drag.x = e.clientX; this.drag.y = e.clientY; } };
  private onPtrUp = () => { this.drag = null; };
  private onWheel = (e: WheelEvent) => { if (this.cam.mode === 'free') this.cam.orbit(0, 0, e.deltaY * 0.02); };

  constructor(private renderer: Renderer, uiRoot: HTMLElement, cfg: MatchConfig, private onExit: (r: MatchResult) => void, private opts: { canQuit?: boolean; label?: string } = {}) {
    const s = settings.data;
    cfg.halfLength ??= s.halfLength;
    cfg.replays ??= s.replays;
    cfg.autoSwitch ??= s.autoSwitch;
    cfg.offside ??= s.offside;
    cfg.strictness ??= s.strictness;
    cfg.previewLength ??= s.aimAssist ? 0.75 : 0.35;
    input.releaseAllTouch();
    input.consumeAll();
    this.m = new Match(cfg, input);
    const m = this.m;
    m.players.forEach((p) => this.allPlayers.add(p));
    this.applyControlSettings();

    const q = renderer.quality;
    this.stadium = new Stadium(q, [m.teams[0].kit.shirt, m.teams[0].kit.trim], [m.teams[1].kit.shirt, m.teams[1].kit.trim]);
    renderer.scene.add(this.stadium.group);
    this.cam = new CameraSystem(renderer.aspect);
    this.cam.mode = s.camera; this.cam.zoom = s.cameraZoom;
    this.view = new MatchView(m, q, this.cam.camera);
    renderer.scene.add(this.view.group);
    this.stadium.setScreen(`${m.teams[0].data.short}  0 - 0  ${m.teams[1].data.short}`, m.cfg.home.stadium.toUpperCase());

    this.root = h('div.match-root', { style: { position: 'absolute', inset: '0' } });
    uiRoot.appendChild(this.root);
    this.hud = new HUD(m, () => this.openMenu('pause'), () => m.skip());
    this.root.appendChild(this.hud.el);
    if (m.humanTeam !== -1 && isTouchDevice()) {
      this.touch = new TouchControls();
      this.root.insertBefore(this.touch.el, this.hud.el);
    }

    // presentation wiring
    audio.unlock();
    audio.attach(m.bus, m.humanTeam);
    audio.startCrowd();
    const on = (e: string, f: (x: any) => void) => this.unsubs.push(m.bus.on(e, f));
    on('net', (sp) => this.stadium.netHit(m.ball.pos.x, m.ball.pos.y, m.ball.pos.z, Math.min(1, (sp ?? 10) / 20)));
    on('goal', () => { this.stadium.excite = 1; this.cam.addShake(0.6); this.updateScreen(); if (settings.data.haptics && navigator.vibrate) try { navigator.vibrate([40, 40, 80]); } catch { /* */ } });
    on('post', () => this.cam.addShake(0.2));
    on('substitution', (e) => { this.allPlayers.add(e.on); });
    on('halftime', () => this.openMenu('halftime'));
    on('fulltime', () => this.showFullTime());
    on('injuryPrompt', (p: MatchPlayer) => { toast(`${p.name} is injured — make a substitution`, 'bad'); this.openMenu('pause', 'Squad'); });
    on('shootoutNext', () => this.updateScreen());
    this.unsubs.push(appBus.on('controlsChanged', () => { this.applyControlSettings(); this.touch?.applySettings(); }));
    this.unsubs.push(appBus.on('cameraChanged', () => { this.cam.mode = settings.data.camera; this.cam.zoom = settings.data.cameraZoom; }));
    m.commentary.enabled = s.commentary;
    m.commentary.voice = s.commentaryVoice;
    document.addEventListener('visibilitychange', this.onVis);
    const cv = renderer.canvas;
    cv.addEventListener('pointerdown', this.onPtrDown);
    window.addEventListener('pointermove', this.onPtrMove);
    window.addEventListener('pointerup', this.onPtrUp);
    cv.addEventListener('wheel', this.onWheel, { passive: true });
    this.cam.snap();
  }

  private applyControlSettings() {
    const s = settings.data;
    input.sensitivity = s.sensitivity;
    input.deadzone = s.deadzone;
    if (this.m.humanCtl) { this.m.humanCtl.autoSwitch = s.autoSwitch; this.m.humanCtl.assisted = s.aimAssist; }
    if (this.m) { this.m.commentary.enabled = s.commentary; this.m.commentary.voice = s.commentaryVoice; }
  }

  private updateScreen() {
    const m = this.m;
    if (m.mode === 'shootout') this.stadium.setScreen(`PENALTIES  ${m.shootout.score[0]} - ${m.shootout.score[1]}`, `${m.teams[0].data.short} v ${m.teams[1].data.short}`);
    else this.stadium.setScreen(`${m.teams[0].data.short}  ${m.score[0]} - ${m.score[1]}  ${m.teams[1].data.short}`, m.cfg.home.stadium.toUpperCase());
  }

  frame(dt: number) {
    const m = this.m;
    input.update(dt);
    if (input.buttons.pause.pressed && !this.overlay && !m.ended) this.openMenu('pause');
    if (!this.overlay) {
      this.cam.basis(this.right, this.fwd);
      m.humanCtl?.setCameraBasis(this.right, this.fwd);
      m.update(dt);
    }
    const hc = m.humanCtl;
    if (this.touch && hc) this.touch.setContext(m.cutscene || m.replay.playing ? 'none' : hc.computeContext());
    if (m.replay.playing) m.replay.update(dt);
    this.view.update(dt);
    const ctrl = hc?.controlled?.pos ?? null;
    let rb: THREE.Vector3 | null = null;
    if (m.replay.playing) rb = this.view.ball.position;
    this.cam.update(m, dt, ctrl, rb);
    // crowd excitement follows danger near goals
    const bx = Math.abs(m.ball.pos.x) / 52.5;
    const base = 0.2 + Math.max(0, bx - 0.6) * 1.2 + (m.phase === 'penalty' ? 0.4 : 0);
    this.stadium.excite += (Math.min(1, base) - this.stadium.excite) * Math.min(1, dt * (this.stadium.excite > base ? 0.35 : 1.5));
    this.stadium.update(dt, performance.now() / 1000);
    audio.update(dt, Math.min(1, base));
    this.hud.update(dt, this.renderer.fps);
  }

  get camera() { return this.cam.camera; }
  resize() { this.cam.resize(this.renderer.aspect); this.touch?.applySettings(); }

  // ------------------------------------------------------------------ menus
  private closeOverlay() {
    this.overlay?.remove();
    this.overlay = null;
    this.m.setPaused(false);
    this.touch?.reset();
    input.consumeAll();
  }

  openMenu(kind: 'pause' | 'halftime', tab = kind === 'halftime' ? 'Stats' : 'Continue') {
    const m = this.m;
    if (this.overlay) this.overlay.remove();
    m.setPaused(kind === 'pause');
    this.touch?.reset();
    const humanSide = m.humanTeam === -1 ? 0 : m.humanTeam;
    const main = h('div.main');
    const items: string[] = kind === 'halftime' ? ['Stats', 'Formation', 'Tactics', 'Squad', 'Settings'] : ['Continue', 'Stats', 'Formation', 'Tactics', 'Squad', 'Settings'];
    const side = h('div.side');
    const renderSide = (cur: string) => {
      clear(side);
      side.appendChild(h('div', { style: { fontWeight: '800', fontSize: '18px', marginBottom: '6px' } }, kind === 'halftime' ? t('Half Time') : 'Paused'));
      side.appendChild(h('div.dim', { style: { fontSize: '13px', marginBottom: '6px' } }, `${m.teams[0].data.short} ${m.score[0]} - ${m.score[1]} ${m.teams[1].data.short} · ${m.clockText}`));
      if (kind === 'halftime') side.appendChild(h('button.btn.primary', { onclick: () => { this.closeOverlay(); m.startSecondHalf(); } }, t('Second Half') + ' ▸'));
      for (const it of items) {
        if (it === 'Continue') { side.appendChild(h('button.btn.primary', { onclick: () => this.closeOverlay() }, t('Continue'))); continue; }
        if ((it === 'Formation' || it === 'Tactics' || it === 'Squad') && (m.humanTeam === -1 || m.mode !== 'match')) continue;
        side.appendChild(h('button.btn' + (it === cur ? '.on' : ''), { style: it === cur ? { borderColor: 'var(--acc)' } : {}, onclick: () => { renderSide(it); renderMain(it); } }, t(it)));
      }
      if (this.opts.canQuit !== false && kind === 'pause') side.appendChild(h('button.btn.warn', { style: { marginTop: 'auto' }, onclick: () => confirmDialog(t('Quit Match'), m.mode === 'match' && this.opts.label === 'career' ? 'Quitting forfeits the match (recorded as a 3-0 defeat). Quit?' : 'Leave this match? Progress will be lost.', () => this.quit()) }, t('Quit Match')));
    };
    const renderMain = (cur: string) => {
      clear(main);
      if (cur === 'Continue' || cur === 'Stats') main.appendChild(this.statsView());
      else if (cur === 'Formation') main.appendChild(this.formationView(humanSide));
      else if (cur === 'Tactics') {
        const tr = m.teams[humanSide];
        main.append(h('h3', null, t('Tactics')), h('div.content', null, tacticsPanel(tr.tactics, () => { tr.baseMentality = tr.tactics.mentality; m.ai.forceShape(); })));
      } else if (cur === 'Squad') main.appendChild(this.squadView(humanSide, () => renderMain('Squad')));
      else if (cur === 'Settings') main.appendChild(settingsPanel({ inMatch: true, onEditLayout: this.touch ? () => this.editLayout() : undefined }));
    };
    renderSide(tab);
    renderMain(tab);
    this.overlay = h('div.overlay', null, h('div.pause-menu', null, side, main));
    this.root.appendChild(this.overlay);
  }

  private editLayout() {
    if (!this.touch) return;
    const touch = this.touch;
    this.overlay?.remove(); this.overlay = h('div', { style: { position: 'absolute', inset: '0', pointerEvents: 'none' } });
    touch.setEditing(true);
    const bar = h('div.layout-bar', null, h('span', { style: { background: 'rgba(0,0,0,0.7)', padding: '8px 12px', borderRadius: '8px' } }, 'Drag buttons to move them · tap the left area to place a fixed joystick'),
      h('button.btn.primary', { onclick: () => { touch.setEditing(false); bar.remove(); this.overlay?.remove(); this.overlay = null; this.openMenu('pause', 'Settings'); } }, 'Done'));
    this.root.appendChild(bar);
    this.root.appendChild(this.overlay);
  }

  statsView(): HTMLElement {
    const m = this.m, st = m.stats;
    const row = (name: string, a: number, b: number, fmt = (v: number) => String(v)) => {
      const tot = a + b || 1;
      return h('div.stat-row', null, h('div.l', null, fmt(a)), h('div.stat-bar.l2', null, h('i', { style: { width: (a / tot) * 100 + '%' } })), h('div.name', null, name), h('div.stat-bar', null, h('i', { style: { width: (b / tot) * 100 + '%' } })), h('div.r', null, fmt(b)));
    };
    const T0 = st.teams[0], T1 = st.teams[1];
    const goals = (team: 0 | 1) => st.goals.filter((g) => g.team === team).map((g) => `${g.scorer} ${g.minute}'${g.ownGoal ? ' (OG)' : ''}`).join(', ');
    return h('div.content', null,
      h('div.result-head', null, h('span', null, m.teams[0].name), h('span.sc', null, `${m.score[0]} - ${m.score[1]}`), h('span', null, m.teams[1].name)),
      h('div.cols', { style: { fontSize: '12px', marginBottom: '6px' } }, h('div.dim', { style: { textAlign: 'right' } }, goals(0)), h('div.dim', null, goals(1))),
      row(t('Possession'), st.possessionPct(0), st.possessionPct(1), (v) => v + '%'),
      row(t('Shots'), T0.shots, T1.shots), row(t('On Target'), T0.shotsOnTarget, T1.shotsOnTarget),
      row('xG', Math.round(T0.xg * 10) / 10, Math.round(T1.xg * 10) / 10, (v) => v.toFixed(1)),
      row(t('Passes'), T0.passes, T1.passes), row(t('Pass Accuracy'), st.passAcc(0), st.passAcc(1), (v) => v + '%'),
      row('Tackles', T0.tackles, T1.tackles), row(t('Fouls'), T0.fouls, T1.fouls),
      row('Yellow cards', T0.yellow, T1.yellow), row('Red cards', T0.red, T1.red),
      row(t('Corners'), T0.corners, T1.corners), row(t('Offsides'), T0.offsides, T1.offsides), row(t('Saves'), T0.saves, T1.saves));
  }

  private formationView(side: 0 | 1): HTMLElement {
    const m = this.m, tr = m.teams[side];
    const root = h('div.content');
    let sel: MatchPlayer | null = null;
    const render = () => {
      clear(root);
      root.appendChild(h('div.seg', { style: { marginBottom: '8px' } }, FORMATION_IDS.map((id) => h('button.seg-btn' + (tr.formation.id === id ? '.on' : ''), { onclick: () => {
        tr.formation = FORMATIONS[id];
        for (const p of tr.players) if (p.onPitch && !p.isGK) p.setRole(tr.formation.slots[p.slot]?.pos ?? p.role);
        m.ai.forceShape(); render();
      } }, id))));
      const board = h('div.pitch-board');
      for (const p of tr.players) {
        if (!p.onPitch) continue;
        const s = tr.formation.slots[p.slot]; if (!s) continue;
        board.appendChild(h('div.dot' + (sel === p ? '.sel' : ''), { style: { left: `${4 + s.x * 1.25 * 88}%`, top: `${50 + s.z * 42}%` }, onclick: () => {
          if (!sel) { sel = p; render(); return; }
          if (sel !== p && !sel.isGK && !p.isGK) {
            const a = sel.slot; sel.slot = p.slot; p.slot = a;
            sel.setRole(tr.formation.slots[sel.slot].pos); p.setRole(tr.formation.slots[p.slot].pos);
            m.ai.forceShape();
          }
          sel = null; render();
        } }, h('i', null, String(p.data.number)), h('span', null, `${s.pos} ${p.data.lastName}`)));
      }
      root.appendChild(board);
      root.appendChild(h('p.dim', { style: { fontSize: '12px' } }, 'Choose a shape, tap two outfield players to swap their roles.'));
    };
    render();
    return root;
  }

  private squadView(side: 0 | 1, rerender: () => void): HTMLElement {
    const m = this.m, tr = m.teams[side];
    const pend = new Set<any>(m.pendingSubs.filter((s) => s.team === side).map((s) => s.off));
    const panel = subsPanel({
      onPitch: tr.players.filter((p) => p.onPitch).map((p) => ({ id: p.data.id, name: p.name, pos: p.role, stamina: p.stamina / 100, ovr: overallFor(p.data.attrs, p.role), yellow: p.yellow > 0, injured: p.injured, obj: p })),
      bench: tr.bench, used: tr.subsUsed + pend.size, max: m.maxSubs, pending: pend,
      onSub: (off: MatchPlayer, on: PlayerData) => {
        if (off.isGK && on.position !== 'GK') toast('Warning: replacing your goalkeeper with an outfield player', 'bad');
        if (m.requestSub(side, off, on)) toast(m.phase === 'play' ? 'Substitution at next stoppage' : `${on.lastName} comes on`, 'good');
        rerender();
      },
    });
    return h('div.content', null, panel);
  }

  // ------------------------------------------------------------------ end of match
  private buildResult(abandoned: boolean): MatchResult {
    const m = this.m;
    const goals = m.stats.goals.map((g) => ({ team: g.team, scorer: g.scorer, minute: g.minute }));
    const players: PlayerMatchLine[] = [];
    for (const p of this.allPlayers) {
      const s = p.stats;
      players.push({ id: p.data.id, team: p.team, name: p.name, goals: s.goals, assists: s.assists, rating: s.rating, minutes: Math.round(s.minutes), yellow: p.yellow, red: p.sentOff, injured: p.injured });
    }
    const motm = m.motm();
    return {
      homeId: m.cfg.home.id, awayId: m.cfg.away.id, score: [...m.score] as [number, number], mode: m.mode, abandoned,
      shootoutWinner: m.mode === 'shootout' ? m.shootout.winner : -1, shootoutScore: m.mode === 'shootout' ? [...m.shootout.score] as [number, number] : null,
      fk: m.mode === 'freeKickChallenge' ? { points: m.fkChallenge.points, goals: m.fkChallenge.goals } : null,
      players, goals, motm: motm ? motm.data.id : null,
    };
  }

  private showFullTime() {
    if (this.finished) return;
    const m = this.m;
    this.overlay?.remove();
    const res = this.buildResult(false);
    const card = h('div.card');
    if (m.mode === 'match') {
      const motm = m.motm();
      const tbl = (side: 0 | 1) => {
        const tb = h('table', null, h('tr', null, h('th', null, m.teams[side].data.short), h('th.num', null, 'G'), h('th.num', null, 'A'), h('th.num', null, 'Rating')));
        [...this.allPlayers].filter((p) => p.team === side && (p.stats.minutes > 0 || p.onPitch)).sort((a, b) => b.stats.rating - a.stats.rating).forEach((p) =>
          tb.appendChild(h('tr', null, h('td', null, posTag(p.role), ' ', p.name, p === motm ? h('span.tag', { style: { background: '#e7c14b', color: '#000' } }, '★ MOTM') : null, p.sentOff ? h('span.tag.bad', null, 'RED') : null),
            h('td.num', null, p.stats.goals || ''), h('td.num', null, p.stats.assists || ''), h('td.num', null, p.stats.rating.toFixed(1)))));
        return tb;
      };
      card.append(h('h2', null, t('Full Time')), this.statsView(), h('div.cols', { style: { marginTop: '8px', maxHeight: '30vh', overflowY: 'auto' } }, tbl(0), tbl(1)));
    } else if (m.mode === 'shootout') {
      const w = m.shootout.winner;
      card.append(h('h2', null, 'Penalty Shootout'), h('div.result-head', null, h('span', null, m.teams[0].name), h('span.sc', null, `${m.shootout.score[0]} - ${m.shootout.score[1]}`), h('span', null, m.teams[1].name)),
        h('p', { style: { textAlign: 'center', fontSize: '18px' } }, w === -1 ? '' : `${m.teams[w as 0 | 1].name} win the shootout!`));
    } else {
      const fk = m.fkChallenge;
      card.append(h('h2', null, 'Free Kick Challenge'), h('div.result-head', null, h('span.sc', null, `${fk.points} pts`)), h('p', { style: { textAlign: 'center' } }, `${fk.goals} goals from ${fk.total} free kicks. Corners of the goal score more; beating the keeper from range adds a bonus.`));
    }
    card.appendChild(h('div.btn-row', null, h('button.btn.primary', { onclick: () => this.finish(res) }, t('Continue') + ' ▸')));
    this.overlay = h('div.overlay', null, card);
    this.root.appendChild(this.overlay);
  }

  private quit() {
    const res = this.buildResult(true);
    this.finish(res);
  }

  private finish(res: MatchResult) {
    if (this.finished) return;
    this.finished = true;
    this.dispose();
    this.onExit(res);
  }

  dispose() {
    for (const u of this.unsubs) u();
    audio.detach();
    audio.stopCrowd();
    document.removeEventListener('visibilitychange', this.onVis);
    const cv = this.renderer.canvas;
    cv.removeEventListener('pointerdown', this.onPtrDown);
    window.removeEventListener('pointermove', this.onPtrMove);
    window.removeEventListener('pointerup', this.onPtrUp);
    cv.removeEventListener('wheel', this.onWheel);
    this.renderer.scene.remove(this.stadium.group, this.view.group);
    this.view.dispose();
    this.stadium.dispose();
    this.hud.dispose();
    this.root.remove();
    input.releaseAllTouch();
    void playerOvr;
  }
}
