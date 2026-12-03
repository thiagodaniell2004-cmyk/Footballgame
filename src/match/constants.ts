/** Pitch geometry in metres. x = length (goal to goal), z = width, y = up. */
export const PITCH = {
  L: 105, W: 68, HL: 52.5, HW: 34,
  GOAL_W: 7.32, GOAL_HW: 3.66, GOAL_H: 2.44, GOAL_DEPTH: 2.0,
  BOX_D: 16.5, BOX_HW: 20.16, SIX_D: 5.5, SIX_HW: 9.16,
  PEN_SPOT: 11, CIRCLE_R: 9.15, POST_R: 0.06,
};
export const BALL_R = 0.11;
export const GRAVITY = 9.81;

export type TeamSide = 0 | 1;
export const other = (t: TeamSide): TeamSide => (t === 0 ? 1 : 0);

export type MatchPhase =
  | 'intro' | 'kickoff' | 'play' | 'stopped' | 'throwIn' | 'corner' | 'goalKick' | 'freeKick' | 'penalty'
  | 'goal' | 'halftime' | 'fulltime' | 'shootout' | 'cutscene';

export type RestartType = 'kickoff' | 'throwIn' | 'corner' | 'goalKick' | 'freeKick' | 'indirectFreeKick' | 'penalty' | 'dropBall';

export interface Restart {
  type: RestartType;
  team: TeamSide;
  x: number; z: number;
  reason?: string;
}

export type Difficulty = 'Beginner' | 'Amateur' | 'Semi-Pro' | 'Professional' | 'World Class' | 'Legendary';
export const DIFFICULTIES: Difficulty[] = ['Beginner', 'Amateur', 'Semi-Pro', 'Professional', 'World Class', 'Legendary'];

/**
 * Difficulty changes DECISION QUALITY, not speed:
 * - reaction: seconds between AI ball-carrier decisions
 * - noise: random error added to option evaluation (worse choices)
 * - pressers: how many players press the ball together
 * - press: pressing intensity / tightness
 * - shape: defensive line coordination & positional discipline (0..1)
 * - lane: awareness of passing lanes when choosing passes / intercepting
 * - exec: execution error multiplier on passes/shots (1 = player attributes only)
 * - gkReact: goalkeeper extra reaction delay (s)
 * - shotSelect: minimum chance quality the AI requires before shooting
 */
export interface DiffParams { reaction: number; noise: number; pressers: number; press: number; shape: number; lane: number; exec: number; gkReact: number; shotSelect: number; runs: number; }
export const DIFF_PARAMS: Record<Difficulty, DiffParams> = {
  'Beginner':     { reaction: 1.0, noise: 0.55, pressers: 1, press: 0.35, shape: 0.35, lane: 0.2, exec: 1.7, gkReact: 0.2, shotSelect: 0.03, runs: 0.25 },
  'Amateur':      { reaction: 0.7, noise: 0.38, pressers: 1, press: 0.5, shape: 0.5, lane: 0.4, exec: 1.4, gkReact: 0.14, shotSelect: 0.05, runs: 0.4 },
  'Semi-Pro':     { reaction: 0.5, noise: 0.24, pressers: 2, press: 0.62, shape: 0.65, lane: 0.6, exec: 1.2, gkReact: 0.09, shotSelect: 0.07, runs: 0.55 },
  'Professional': { reaction: 0.35, noise: 0.14, pressers: 2, press: 0.75, shape: 0.8, lane: 0.75, exec: 1.0, gkReact: 0.06, shotSelect: 0.09, runs: 0.7 },
  'World Class':  { reaction: 0.25, noise: 0.07, pressers: 2, press: 0.88, shape: 0.92, lane: 0.9, exec: 0.88, gkReact: 0.03, shotSelect: 0.11, runs: 0.85 },
  'Legendary':    { reaction: 0.16, noise: 0.03, pressers: 3, press: 1.0, shape: 1.0, lane: 1.0, exec: 0.78, gkReact: 0.0, shotSelect: 0.13, runs: 1.0 },
};
/** AI teammates of the human always play at a solid, fixed level so the user isn't punished by easy settings. */
export const TEAMMATE_PARAMS: DiffParams = DIFF_PARAMS['Professional'];
