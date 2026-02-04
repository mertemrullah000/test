export interface Tile {
  id: string;
  color: number | null; // 1=Yellow, 2=Blue, 3=Black, 4=Red, null for fake okey
  number: number | null; // 1-13, null for fake okey
  isFakeOkey: boolean;
  setIndex: number; // 0 or 1 (iki takım var)
}

export interface OkeyInfo {
  color: number;
  number: number;
}

// OpenedGroup - Backend (Rules.ts) ile uyumlu unified interface
export interface OpenedGroup {
  id: string;
  tiles: Tile[];
  type: 'set' | 'series' | 'pairs';
  score: number;
  playerIndex: number;
}

// Geriye uyumluluk için alias
export type OpenedSet = OpenedGroup;

export interface TurnInfo {
  playerIndex: number;
  phase: 'draw' | 'play';
  startTime: number;
  timeRemaining: number;
}

export interface Player {
  id: string;
  username: string;
  seatIndex: number;
  hand: Tile[];
  openedSets: OpenedSet[];
  hasOpened: boolean;
  isBot: boolean;
  isConnected: boolean;
  avatarUrl?: string;
}

export interface SerializedPlayer {
  id: string;
  username: string;
  seatIndex: number;
  handCount: number;
  openedSets: OpenedSet[];
  hasOpened: boolean;
  isBot: boolean;
  isConnected: boolean;
  level?: number;
}

export interface GameState {
  roomId: string;
  status: string;
  players: SerializedPlayer[];
  currentTurn: TurnInfo;
  indicator: Tile | null;
  okeyInfo: OkeyInfo | null;
  deckCount: number;
  discardPile: Tile[];
  openedSets: OpenedSet[];
  myIndex: number;
  hand: Tile[];
  lastDiscards: Record<number, Tile>;
}

export interface RoomMember {
  id: string;
  username: string;
  isOwner: boolean;
  isReady: boolean;
  isBot: boolean;
  seatIndex: number;
}

export interface Room {
  id: string;
  code: string;
  name?: string;
  type: string;
  status: string;
  members: RoomMember[];
  maxPlayers: number;
  minBet: number;
}

export const TILE_COLORS: Record<number, string> = {
  1: 'yellow',
  2: 'blue',
  3: 'black',
  4: 'red',
};

export const TILE_COLOR_HEX: Record<string, string> = {
  yellow: '#F9A825',
  blue: '#1976D2',
  black: '#37474F',
  red: '#D32F2F',
};

export const GAME_CONSTANTS = {
  PLAYER_COUNT: 4,
  TURN_TIMEOUT: 40,
  MIN_OPEN_SCORE: 101,
  PENALTIES: {
    NOT_OPENED: 202,
    OKEY_IN_HAND: 101,
  },
};
