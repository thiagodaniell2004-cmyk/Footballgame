/** Core data model shared by match engine, career mode, UI and save system. */

export type Position = 'GK' | 'CB' | 'LB' | 'RB' | 'CDM' | 'CM' | 'CAM' | 'LM' | 'RM' | 'LW' | 'RW' | 'ST' | 'CF';
export const POSITIONS: Position[] = ['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST', 'CF'];

export interface Attributes {
  acceleration: number; sprintSpeed: number;
  finishing: number; shotPower: number; longShots: number; positioning: number;
  shortPassing: number; longPassing: number; crossing: number; vision: number;
  dribbling: number; ballControl: number; agility: number; balance: number; reactions: number;
  strength: number; stamina: number; jumping: number; heading: number;
  defAwareness: number; tackling: number; interceptions: number;
  // Goalkeeping
  gkDiving: number; gkHandling: number; gkKicking: number; gkReflexes: number; gkPositioning: number;
}
export type AttrKey = keyof Attributes;

export const ATTR_GROUPS: Record<string, AttrKey[]> = {
  Pace: ['acceleration', 'sprintSpeed'],
  Shooting: ['finishing', 'shotPower', 'longShots', 'positioning'],
  Passing: ['shortPassing', 'longPassing', 'crossing', 'vision'],
  Dribbling: ['dribbling', 'ballControl', 'agility', 'balance', 'reactions'],
  Defending: ['defAwareness', 'tackling', 'interceptions', 'heading'],
  Physical: ['strength', 'stamina', 'jumping'],
  Goalkeeping: ['gkDiving', 'gkHandling', 'gkKicking', 'gkReflexes', 'gkPositioning'],
};

export const ATTR_LABELS: Record<AttrKey, string> = {
  acceleration: 'Acceleration', sprintSpeed: 'Sprint Speed', finishing: 'Finishing', shotPower: 'Shot Power',
  longShots: 'Long Shots', positioning: 'Positioning', shortPassing: 'Short Passing', longPassing: 'Long Passing',
  crossing: 'Crossing', vision: 'Vision', dribbling: 'Dribbling', ballControl: 'Ball Control', agility: 'Agility',
  balance: 'Balance', reactions: 'Reactions', strength: 'Strength', stamina: 'Stamina', jumping: 'Jumping',
  heading: 'Heading', defAwareness: 'Def. Awareness', tackling: 'Tackling', interceptions: 'Interceptions',
  gkDiving: 'GK Diving', gkHandling: 'GK Handling', gkKicking: 'GK Kicking', gkReflexes: 'GK Reflexes',
  gkPositioning: 'GK Positioning',
};

export type HairStyle = 'buzz' | 'short' | 'quiff' | 'afro' | 'long' | 'bald' | 'mohawk' | 'bun';
export const HAIR_STYLES: HairStyle[] = ['buzz', 'short', 'quiff', 'afro', 'long', 'bald', 'mohawk', 'bun'];
export type FacialHair = 'none' | 'stubble' | 'beard' | 'moustache' | 'goatee';
export const FACIAL_HAIR: FacialHair[] = ['none', 'stubble', 'beard', 'moustache', 'goatee'];
export type BodyType = 'lean' | 'average' | 'stocky' | 'muscular';
export const BODY_TYPES: BodyType[] = ['lean', 'average', 'stocky', 'muscular'];

export interface Appearance {
  skin: string;            // hex
  hair: HairStyle;
  hairColor: string;
  facialHair: FacialHair;
  height: number;          // cm
  build: BodyType;
  boots: string;           // hex
  gloves: boolean;         // outfield gloves (GKs always wear them)
  gloveColor: string;
  headband: boolean;
  sleeves: boolean;        // long sleeves
  wristband: boolean;
}

export const CELEBRATIONS = [
  'kneeSlide', 'armsRaised', 'cornerRun', 'pointCrowd', 'jumpFist', 'airplane', 'backflip', 'shush', 'heartHands', 'dance',
] as const;
export type Celebration = (typeof CELEBRATIONS)[number];
export const CELEBRATION_LABELS: Record<Celebration, string> = {
  kneeSlide: 'Knee Slide', armsRaised: 'Arms Raised', cornerRun: 'Corner Flag Run', pointCrowd: 'Point to Crowd',
  jumpFist: 'Jump & Fist Pump', airplane: 'Airplane', backflip: 'Backflip', shush: 'Shush the Crowd',
  heartHands: 'Heart Hands', dance: 'Victory Dance',
};

export interface SeasonStats {
  apps: number; goals: number; assists: number; yellow: number; red: number;
  ratingSum: number; cleanSheets: number; minutes: number;
}
export const emptyStats = (): SeasonStats => ({ apps: 0, goals: 0, assists: 0, yellow: 0, red: 0, ratingSum: 0, cleanSheets: 0, minutes: 0 });

export type SquadRole = 'Star' | 'Important' | 'Rotation' | 'Sporadic' | 'Prospect';

export interface PlayerData {
  id: string;
  firstName: string;
  lastName: string;
  age: number;
  nation: string;
  position: Position;
  altPositions: Position[];
  number: number;
  foot: 'R' | 'L';
  attrs: Attributes;
  potential: number;
  appearance: Appearance;
  celebration: Celebration;
  // Career / contract
  teamId: string | null;
  wage: number;           // per week
  contractYears: number;
  form: number;           // 0..100 (50 neutral)
  morale: number;         // 0..100
  fitness: number;        // 0..100
  injuryWeeks: number;
  suspension: number;     // matches
  stats: SeasonStats;
  role: SquadRole;
  trainingFocus?: string; // ATTR_GROUPS key
  isCustom?: boolean;
  scouted?: boolean;
  history?: { season: number; ovr: number }[];
}

export interface Kit { shirt: string; shorts: string; socks: string; trim: string; pattern: 'plain' | 'stripes' | 'hoops' | 'sash' | 'halves'; }

export type BadgeShape = 'shield' | 'circle' | 'hex' | 'diamond' | 'crest';
export type BadgeSymbol = 'star' | 'crown' | 'bolt' | 'ball' | 'wave' | 'tower' | 'wing' | 'flame' | 'anchor' | 'tree';
export interface Badge { shape: BadgeShape; symbol: BadgeSymbol; primary: string; secondary: string; }

export interface Tactics {
  mentality: number;   // -2 ultra defensive .. +2 ultra attacking
  pressing: number;    // 0..100
  width: number;       // 0..100
  tempo: number;       // 0..100
  defLine: number;     // 0..100 (depth)
}

export interface TeamData {
  id: string;
  name: string;
  short: string;
  city: string;
  home: Kit;
  away: Kit;
  gkKit: Kit;
  badge: Badge;
  formation: string;
  tactics: Tactics;
  manager: string;
  stadium: string;
  capacity: number;
  playerIds: string[];
  lineup: string[];     // 11 player ids ordered by formation slot
  bench: string[];      // up to 7
  reputation: number;   // 1..100
  budget: number;       // transfer budget
  wageBudget: number;   // weekly
  isCustomized?: boolean;
}
