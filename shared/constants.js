// Message types for chrome.runtime.sendMessage / chrome.tabs.sendMessage
const MSG = {
  // Content → Background
  PAGE_READY: 'PAGE_READY',
  LINKS_COLLECTED: 'LINKS_COLLECTED',
  WATCH_MOVIE_CLICKED: 'WATCH_MOVIE_CLICKED',
  PLAY_CLICKED: 'PLAY_CLICKED',
  VIDEO_ENDED: 'VIDEO_ENDED',
  ACTION_FAILED: 'ACTION_FAILED',
  HEARTBEAT: 'HEARTBEAT',

  // Background → Content
  COLLECT_LINKS: 'COLLECT_LINKS',
  CLICK_WATCH_MOVIE: 'CLICK_WATCH_MOVIE',
  CLICK_PLAY: 'CLICK_PLAY',
  OBSERVE_VIDEO_END: 'OBSERVE_VIDEO_END',
  PAUSE_VIDEO: 'PAUSE_VIDEO',
  RESUME_VIDEO: 'RESUME_VIDEO',
  CANCEL: 'CANCEL',

  // Popup ↔ Background
  SCAN: 'SCAN',
  SET_SECTION_FILTER: 'SET_SECTION_FILTER',
  GET_STATE: 'GET_STATE',
  START: 'START',
  STOP: 'STOP',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  SET_SETTINGS: 'SET_SETTINGS',
  STATE_UPDATE: 'STATE_UPDATE',
};

// State machine states
const STATES = {
  IDLE: 'IDLE',
  COLLECTING: 'COLLECTING',
  NAVIGATING_TO_TOPIC: 'NAVIGATING_TO_TOPIC',
  CLICKING_WATCH_MOVIE: 'CLICKING_WATCH_MOVIE',
  WAITING_FOR_PLAYER: 'WAITING_FOR_PLAYER',
  CLICKING_PLAY: 'CLICKING_PLAY',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  DONE: 'DONE',
  ERROR: 'ERROR',
};

// Page types (detected from URL + DOM)
const PAGE_TYPES = {
  TOP: 'top',       // brainpop.com or brainpop.com/
  TOPIC: 'topic',   // /subject/unit/topic/
  PLAYER: 'player', // player page (has <video>)
  LOGIN: 'login',
  UNKNOWN: 'unknown',
};

// Storage keys
const STORAGE_KEYS = {
  SESSION: 'brainpop_session',
  PLAYLIST: 'brainpop_playlist_cache',
  SETTINGS: 'brainpop_settings',
};

// Default settings
const DEFAULT_SETTINGS = {
  playMode: 'sequential', // 'sequential' | 'random'
  autoAdvanceDelay: 1500,
  watchMovieTimeoutMs: 10000,
  playButtonTimeoutMs: 8000,
  retryLimit: 3,
  debugLogging: false,
  disabledSections: [], // opt-out: section names the user has turned OFF (empty = all enabled)
};
