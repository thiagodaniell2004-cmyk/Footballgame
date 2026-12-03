import type { Match } from '../match/Match';
import { PITCH } from '../match/constants';
import { FOUL_NAMES } from '../match/FoulSystem';
import { settings } from '../save/Settings';
import { h } from './dom';
import { t } from './i18n';

/**
 * In-match HUD: scoreboard + clock (+ added time), cards, notifications (goal/foul/card/offside/
 * advantage/subs), commentary ticker, controlled-player tag with stamina, shot/pass power bar,
 * radar minimap, set-piece help, mode scoreboards (shootout / free kick challenge), skip button.
 */
export class HUD {
  el: HTMLElement;
  private home: HTMLElement; private away: HTMLElement; private score: HTMLElement; private clock: HTMLElement; private added: HTMLElement;
  private notice: HTMLElement; private noticeTimer = 0;
  private comm: HTMLElement; private commTimer = 0;
  private tag: HTMLElement; private tagName: HTMLElement; private stam: HTMLElement;
  private power: HTMLElement; private powerFill: HTMLElement;
  private radar: HTMLCanvasElement; private rctx: CanvasRenderingContext2D;
  private fps: HTMLElement;
  private help: HTMLElement;
  private mini: HTMLElement;
  skipBtn: HTMLElement;
  pauseBtn: HTMLElement;
  private scorebug: HTMLElement;
  private unsub: (() => void)[] = [];
  private radarAcc = 0;
  private lastScore = '';
  private lastClock = '';

  constructor(private m: Match, onPause: () => void, onSkip: () => void) {
    const k0 = m.teams[0].kit, k1 = m.teams[1].kit;
    this.scorebug = h('div.scorebug', null,
      h('div.t', null, h('span.kc', { style: { background: k0.shirt } }), this.home = h('span', null, m.teams[0].data.short)),
      this.score = h('div.s', null, '0 - 0'),
      h('div.t', null, this.away = h('span', null, m.teams[1].data.short), h('span.kc', { style: { background: k1.shirt } })),
      this.clock = h('div.clock', null, '00:00'),
      this.added = h('div.added', { style: { display: 'none' } }, '+0'));
    this.notice = h('div.notice');
    this.comm = h('div.commentary');
    this.tag = h('div.player-tag', null, this.tagName = h('span'), h('div.stam', null, this.stam = h('i')));
    this.power = h('div.powerbar', null, this.powerFill = h('i'));
    this.radar = h('canvas', { width: 150, height: 96 }) as HTMLCanvasElement;
    this.rctx = this.radar.getContext('2d')!;
    this.fps = h('div.fps');
    this.help = h('div.setpiece-help', { style: { display: 'none' } });
    this.mini = h('div.mini-score', { style: { display: 'none' } });
    this.pauseBtn = h('button.pausebtn', { onclick: onPause, 'aria-label': 'Pause' }, '❚❚');
    this.skipBtn = h('button.skipbtn', { onclick: onSkip, style: { display: 'none' } }, t('Skip') + ' ▸▸');
    this.el = h('div.hud', null, this.scorebug, this.tag, this.notice, this.comm, this.power, h('div.radar', null, this.radar), this.fps, this.help, this.mini, this.pauseBtn, this.skipBtn);
    if (m.mode !== 'match') { this.scorebug.style.display = 'none'; this.radar.parentElement!.style.display = 'none'; }

    const bus = m.bus;
    const on = (e: string, f: (x: any) => void) => this.unsub.push(bus.on(e, f));
    on('goal', (e) => this.show(e.ownGoal ? 'OWN GOAL!' : 'GOAL!', `${e.scorer ? e.scorer.name : ''} ${m.minute}'`, 'goal', 3.5));
    on('card', (e) => this.show(e.card === 'red' ? (e.second ? 'Second Yellow — Red Card' : 'Red Card') : 'Yellow Card', e.player.name, e.card, 2.8));
    on('foul', (f) => { if (!m.referee.advantage) this.show('Foul', `${f.offender?.name ?? ''} · ${FOUL_NAMES[f.type as keyof typeof FOUL_NAMES] ?? ''}`, '', 1.8); });
    on('advantage', () => this.show('Advantage', 'Play on', '', 1.6));
    on('offside', (p) => this.show('Offside', p?.name ?? '', '', 1.8));
    on('stoppage', (e) => {
      const r = e.restart?.type;
      if (e.reason === 'out' && r) {
        const lbl: Record<string, string> = { corner: 'Corner Kick', goalKick: 'Goal Kick', throwIn: 'Throw-In' };
        if (lbl[r]) this.show(lbl[r], m.teams[e.restart.team].name, '', 1.4);
      }
      if (r === 'penalty') this.show('Penalty!', m.teams[e.restart.team].name, 'yellow', 2.4);
    });
    on('substitution', (e) => this.show('Substitution', `▲ ${e.on.name}   ▼ ${e.off.name}`, '', 2.6));
    on('addedTime', (mins) => { this.added.textContent = '+' + mins; this.added.style.display = 'flex'; this.show(`+${mins} min`, 'Added time', '', 2); });
    on('secondHalf', () => { this.added.style.display = 'none'; this.show(t('Second Half'), '', '', 1.6); });
    on('injury', (p) => this.show('Injury', p?.name ?? '', '', 2));
    on('fkResult', (r) => this.show(r === 'goal' ? 'GOAL!' : r === 'saved' ? 'Saved' : r === 'post' ? 'Off the woodwork' : 'Missed', `${m.fkChallenge.points} pts`, r === 'goal' ? 'goal' : '', 1.8));
    on('shootoutNext', (e) => this.show(m.teams[e.team].data.short, e.taker?.name ?? '', '', 1.4));
    on('controlChanged', () => this.updateTag());
    m.commentary.addSink((text) => { this.comm.textContent = text; this.comm.classList.add('show'); this.commTimer = 4; });
  }

  show(title: string, sub: string, cls: string, dur: number) {
    this.notice.className = 'notice ' + cls;
    this.notice.innerHTML = '';
    this.notice.append(title);
    if (sub) this.notice.appendChild(h('small', null, sub));
    requestAnimationFrame(() => this.notice.classList.add('show'));
    this.noticeTimer = dur;
  }

  private updateTag() {
    const c = this.m.humanCtl?.controlled;
    this.tag.style.display = c ? 'flex' : 'none';
    if (c) this.tagName.textContent = `${c.data.number} ${c.name}`;
  }

  update(dt: number, fps: number) {
    const m = this.m;
    const sc = `${m.score[0]} - ${m.score[1]}`;
    if (sc !== this.lastScore) { this.score.textContent = sc; this.lastScore = sc; }
    const ct = m.clockText;
    if (ct !== this.lastClock) { this.clock.textContent = ct; this.lastClock = ct; }
    if (this.noticeTimer > 0) { this.noticeTimer -= dt; if (this.noticeTimer <= 0) this.notice.classList.remove('show'); }
    if (this.commTimer > 0) { this.commTimer -= dt; if (this.commTimer <= 0) this.comm.classList.remove('show'); }
    const hc = m.humanCtl;
    const cine = !!m.cutscene || m.replay.playing || m.phase === 'intro' || m.phase === 'goal';
    this.skipBtn.style.display = cine ? 'block' : 'none';
    this.el.classList.toggle('cine', cine);
    this.tag.style.display = hc?.controlled && !cine ? 'flex' : 'none';
    if (hc?.controlled) {
      this.stam.style.width = Math.round(hc.controlled.stamina) + '%';
      if (this.tagName.textContent === '') this.updateTag();
    }
    const charge = hc?.charge ?? 0;
    const sp = m.setPieces;
    const spPower = sp.isHumanTaker && (m.phase === 'freeKick' || m.phase === 'corner' || m.phase === 'goalKick' || m.phase === 'penalty') ? (m.phase === 'penalty' ? sp.pen.power : sp.power) : 0;
    const pw = Math.max(charge, spPower);
    this.power.classList.toggle('show', pw > 0.01 && !cine);
    this.powerFill.style.width = Math.round(pw * 100) + '%';
    this.fps.style.display = settings.data.showFps ? 'block' : 'none';
    if (settings.data.showFps) this.fps.textContent = `${Math.round(fps)} fps`;

    // set-piece help
    let help = '';
    if (!cine && sp.isHumanTaker) {
      if (m.phase === 'freeKick' && sp.direct) help = 'Stick: aim · Hold SHOOT for power · CURVE: change bend · LOB: dipping shot · PASS: short';
      else if (m.phase === 'freeKick') help = 'Stick: aim · PASS / LOB to deliver · SHOOT if in range';
      else if (m.phase === 'corner') help = 'Stick: aim at the box · Hold CROSS for power · LOW toggles driven cross · SHORT plays it short';
      else if (m.phase === 'penalty' && sp.pen.stage === 'aim') help = 'Stick: aim (reticle) · Hold & release SHOOT for power · CHIP toggles a chipped penalty';
      else if (m.phase === 'goalKick') help = 'Stick: choose target · SHORT or LONG';
      else if (m.phase === 'throwIn') help = 'Stick: direction · SHORT or LONG throw';
    } else if (!cine && m.phase === 'penalty' && hc && sp.taker && sp.taker.team !== m.humanTeam) help = 'You are in goal: hold the stick left/right (up for high) and press DIVE as the taker strikes';
    this.help.style.display = help ? 'block' : 'none';
    if (help && this.help.textContent !== help) this.help.textContent = help;

    // mode scoreboards
    if (m.mode === 'shootout') {
      this.mini.style.display = 'flex';
      const so = m.shootout;
      const dots = (team: 0 | 1) => {
        const ks = so.kicks.filter((k) => k.team === team);
        const arr: string[] = ks.map((k) => (k.scored ? 'g' : 'm'));
        while (arr.length < 5) arr.push('');
        return arr.map((c) => `<span class="pk-dot ${c}"></span>`).join('');
      };
      this.mini.innerHTML = `${m.teams[0].data.short} ${dots(0)} <b>${so.score[0]} - ${so.score[1]}</b> ${dots(1)} ${m.teams[1].data.short}`;
    } else if (m.mode === 'freeKickChallenge') {
      this.mini.style.display = 'flex';
      const fk = m.fkChallenge;
      this.mini.textContent = `Free Kick ${Math.min(fk.attempt, fk.total)}/${fk.total} · Goals ${fk.goals} · ${fk.points} pts`;
    }

    // radar @ 10 Hz
    this.radarAcc += dt;
    if (this.radarAcc > 0.1 && m.mode === 'match') { this.radarAcc = 0; this.drawRadar(); }
  }

  private drawRadar() {
    const m = this.m, g = this.rctx;
    const W = 150, H = 96;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,0.45)'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke();
    g.beginPath(); g.arc(W / 2, H / 2, 9, 0, Math.PI * 2); g.stroke();
    const bw = (16.5 / PITCH.L) * W, bh = (40.3 / PITCH.W) * H;
    g.strokeRect(0, (H - bh) / 2, bw, bh); g.strokeRect(W - bw, (H - bh) / 2, bw, bh);
    const px = (x: number) => ((x + PITCH.HL) / PITCH.L) * W, pz = (z: number) => ((z + PITCH.HW) / PITCH.W) * H;
    const c0 = m.teams[0].kit.shirt, c1 = m.teams[1].kit.shirt;
    const ctl = m.humanCtl?.controlled;
    for (const p of m.players) {
      if (!p.onPitch) continue;
      g.fillStyle = p.team === 0 ? c0 : c1;
      g.beginPath(); g.arc(px(p.pos.x), pz(p.pos.z), p === ctl ? 4 : 3, 0, Math.PI * 2); g.fill();
      g.strokeStyle = p === ctl ? '#ffe14d' : 'rgba(0,0,0,0.7)'; g.lineWidth = p === ctl ? 2 : 1; g.stroke();
    }
    g.fillStyle = '#fff';
    g.beginPath(); g.arc(px(m.ball.pos.x), pz(m.ball.pos.z), 2.2, 0, Math.PI * 2); g.fill();
  }

  dispose() { for (const u of this.unsub) u(); this.el.remove(); }
}
