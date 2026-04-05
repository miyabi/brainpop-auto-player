// All CSS selectors in one place — update here when BrainPOP changes their DOM.
// Each key maps to an ordered array of fallback selectors tried left-to-right.
// Prefer: data-testid > aria-label > text content > class fragment > tag name

const SELECTORS = {
  // Topic links on the top page (inside the grade collection sections)
  // These are links matching the 3-segment topic URL pattern /subject/unit/topic/
  TOPIC_LINKS: [
    'a[href*="/"][data-testid*="topic"]',
    'a[href*="/"][data-testid*="movie"]',
    'a[href*="/"][class*="topic"]',
    'a[href*="/"][class*="Topic"]',
    'a[href*="/"][class*="MovieCard"]',
    'a[href*="/"][class*="card"]',
    'a[href*="/"][class*="Card"]',
    // Broad fallback: any <a> with a 3-segment BrainPOP path
    // (filtered further in JS using the TOPIC_URL_PATTERN regex)
    'a[href^="/"]',
  ],

  // "Watch Movie" button / link on a topic page
  // Actual selector: <a class="link_button" href="/topic/[name]/movie/">Watch Movie</a>
  WATCH_MOVIE_BUTTON: [
    'a.link_button[href$="/movie/"]',
    'a[href$="/movie/"].link_button',
    'a[href$="/movie/"]',
    '[data-testid*="watch-movie"]',
    'a[aria-label*="Watch Movie"]',
    'button[aria-label*="Watch Movie"]',
    '[class*="WatchMovie"]',
    'a[class*="button"]',
  ],

  // Play button inside the video player page
  // Actual: <button aria-label="Play" class="button-wrapper medium control_item">
  PLAY_BUTTON: [
    'button[aria-label="Play"]',
    '.main_player button[aria-label="Play"]',
    '.main_player_container button[aria-label="Play"]',
    'button[aria-label*="play" i]',
    '.vjs-play-control',
    'video',
  ],

  // The <video> element for attaching the ended event
  // Video is directly on the player page (no iframe on BrainPOP)
  VIDEO_ELEMENT: [
    '.main_player video',
    '.main_player_container video',
    '.movie_resource_player video',
    'video',
  ],

  // Section containers on the top page — each wraps one collection (H2 title + topic links).
  // Confirmed via DOM diagnostic: div.collection_info_container contains an H2 and a
  // div.content_container with the topic links.
  // NOTE: do NOT use data-v-* Vue scoped attributes — they change between deployments.
  SECTION_CONTAINERS: [
    'div.collection_info_container',
  ],

  // Iframe that might wrap the player (not used on BrainPOP currently, kept as fallback)
  PLAYER_IFRAME: [
    'iframe[src*="player"]',
    'iframe[src*="wistia"]',
    'iframe[src*="brightcove"]',
    'iframe[src*="kaltura"]',
  ],
};

// Regex to identify a valid BrainPOP topic URL path.
// Actual pattern: /topic/[topic-name]  (2 segments, first must be "topic")
const TOPIC_URL_PATTERN = /^\/topic\/[a-z0-9-]+\/?$/i;

// Regex to identify the player page URL: /topic/[topic-name]/movie/
const PLAYER_URL_PATTERN = /^\/topic\/[a-z0-9-]+\/movie\/?$/i;

// Domains where the player page will live (for page type detection)
const BRAINPOP_HOST = 'www.brainpop.com';
