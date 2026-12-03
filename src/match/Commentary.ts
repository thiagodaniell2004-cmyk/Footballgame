import type { EventBus } from '../core/EventBus';

/**
 * Commentary system architecture: gameplay events → line selection with cooldowns/priority →
 * output sinks (on-screen ticker always; optional speech-synthesis voice). Audio commentary packs can
 * be plugged in later by registering a sink that maps line keys to recorded clips.
 */
export type CommentarySink = (text: string, priority: number, key: string) => void;

const LINES: Record<string, string[]> = {
  kickoff: ['And we are under way here at {stadium}!', 'The referee blows and {team} get us started.', 'Kick-off! Big game this one.'],
  secondHalf: ['The second half is under way.', 'Back out for the second period.'],
  goal: ['GOAL! {player} finds the back of the net!', 'What a finish from {player}!', '{player} scores! The crowd erupts!', 'It\'s in! {player} with the goal for {team}!'],
  ownGoal: ['Oh no, it\'s an own goal by {player}!'],
  save: ['Great save by {player}!', '{player} gets down well to keep that out.', 'Denied! Superb from {player}.'],
  miss: ['Just wide from {player}!', '{player} will be disappointed with that.', 'Over the bar from {player}.'],
  post: ['Off the woodwork!', 'It cannons back off the frame of the goal!'],
  foul: ['The referee blows for a foul by {player}.', 'That\'s a foul. {player} was too late.'],
  yellow: ['{player} goes into the book.', 'Yellow card for {player}.'],
  red: ['Red card! {player} is off!', 'He\'s been sent off! {player} has to go.'],
  secondYellow: ['Second yellow — {player} is off!'],
  penalty: ['PENALTY! The referee points to the spot!', 'It\'s a penalty for {team}!'],
  offside: ['The flag is up, {player} was offside.', 'Offside against {player}.'],
  corner: ['Corner to {team}.', '{team} win a corner.'],
  freeKick: ['Free kick to {team} in a dangerous area.', 'Free kick. {team} can make something of this.'],
  halftime: ['That\'s half-time. {score}.', 'The referee blows for the break.'],
  fulltime: ['Full-time! It ends {score}.', 'And that\'s the final whistle!'],
  advantage: ['Advantage played, good refereeing.', 'The referee waves play on.'],
  tackle: ['Strong tackle from {player}.', 'Great challenge by {player}!'],
  sub: ['Substitution for {team}: {player} comes on.'],
  injury: ['{player} is down and looks hurt.'],
  chance: ['Big chance here!', 'This could be dangerous...'],
};

export class Commentary {
  private sinks: CommentarySink[] = [];
  private lastByKey = new Map<string, number>();
  private lastAny = -10;
  ctx: Record<string, string> = {};
  voice = false;
  enabled = true;
  private clock = 0;

  constructor(bus: EventBus) {
    bus.on('commentary', (e: { key: string; vars?: Record<string, string>; priority?: number }) => this.say(e.key, e.vars, e.priority ?? 1));
  }
  addSink(s: CommentarySink) { this.sinks.push(s); }
  tick(dt: number) { this.clock += dt; }

  say(key: string, vars: Record<string, string> = {}, priority = 1) {
    if (!this.enabled) return;
    const pool = LINES[key];
    if (!pool) return;
    const last = this.lastByKey.get(key) ?? -99;
    if (priority < 2 && (this.clock - last < 8 || this.clock - this.lastAny < 2.5)) return;
    this.lastByKey.set(key, this.clock); this.lastAny = this.clock;
    let line = pool[Math.floor(Math.random() * pool.length)];
    const all = { ...this.ctx, ...vars };
    line = line.replace(/\{(\w+)\}/g, (_, k) => all[k] ?? '');
    for (const s of this.sinks) s(line, priority, key);
    if (this.voice && 'speechSynthesis' in window) {
      try {
        if (priority >= 2) speechSynthesis.cancel();
        if (!speechSynthesis.speaking) {
          const u = new SpeechSynthesisUtterance(line);
          u.rate = 1.08; u.pitch = 0.95; u.volume = 0.9;
          speechSynthesis.speak(u);
        }
      } catch { /* speech unavailable */ }
    }
  }
}
