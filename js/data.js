// KhoumSub — content data: real Vientiane map places and quiz question bank

// NOTE: lat/lng are approximate (from general map knowledge). Double-check
// and adjust these against the real locations before relying on them —
// pins that are off by 50-100m will make KhoumSub feel like it's in the
// wrong spot once GPS proximity is in play.
const MAP_CENTER = [17.9660, 102.6320];
const MAP_DEFAULT_ZOOM = 14;

// Banks a player can pick to receive their payout. Only LDB is offered
// for now — add more entries here as they're supported. The actual link
// + claim code per win comes from a real payoutCodes document in
// Firestore (see the claimPayoutCode Cloud Function), not from anything
// here — this list is just which bank buttons to show.
const BANKS = [
  { id: 'ldb', name: 'LDB (Lao Development Bank)', icon: '🏦' },
];

// Bundled fallback — used until (and unless) the admin page has ever
// written to the `places` collection in Firestore. See loadPlaces() below.
const DEFAULT_PLACES = [
  { id: 'patuxai',        name: 'Patuxai (Victory Gate)',   lat: 17.9757, lng: 102.6331, icon: '🗿', desc: "Vientiane's Arc-de-Triomphe-style war monument." },
  { id: 'thatluang',      name: 'Pha That Luang',           lat: 17.9758, lng: 102.6382, icon: '🛕', desc: 'The great golden stupa, national symbol of Laos.' },
  { id: 'wat_sisaket',    name: 'Wat Sisaket',              lat: 17.9666, lng: 102.6317, icon: '⛩️', desc: 'Oldest surviving temple in Vientiane.' },
  { id: 'ho_phra_keo',    name: 'Wat Ho Phra Keo',          lat: 17.9656, lng: 102.6321, icon: '🏯', desc: 'Former home of the Emerald Buddha, now a museum.' },
  { id: 'talat_sao',      name: 'Talat Sao (Morning Market)', lat: 17.9647, lng: 102.6347, icon: '🛍️', desc: "Vientiane's biggest traditional market." },
  { id: 'chao_anouvong',  name: 'Chao Anouvong Park',       lat: 17.9576, lng: 102.6284, icon: '🌳', desc: 'Riverside park along the Mekong.' },
  { id: 'cope',           name: 'COPE Visitor Centre',      lat: 17.9556, lng: 102.6120, icon: '🏥', desc: 'Museum on UXO survivors and rehabilitation.' },
  { id: 'buddha_park',    name: 'Buddha Park (Xieng Khuan)', lat: 17.8586, lng: 102.7014, icon: '🗽', desc: 'Sculpture park of giant Buddhist & Hindu statues.' },
  { id: 'vientiane_center', name: 'Vientiane Center',       lat: 17.9631, lng: 102.6291, icon: '🏬', desc: 'Modern shopping mall in the city center.' },
  { id: 'national_museum', name: 'Lao National Museum',     lat: 17.9639, lng: 102.6349, icon: '🏛️', desc: 'Museum of Lao history and culture.' },
];

// Live working copy — game.js waits on loadPlaces() before it starts
// spawning/rendering, so by the time anything reads PLACES it already
// holds either the admin's Firestore content or DEFAULT_PLACES.
let PLACES = [];

// Landmarks now live in the `places` Firestore collection (public read —
// see firestore.rules) so the admin page can add/edit/delete them without
// a redeploy. Falls back to the bundled DEFAULT_PLACES if that collection
// is empty (nobody has used the admin page yet) or unreachable, so the
// map is never blank.
async function loadPlaces() {
  try {
    const snap = await db.collection('places').get();
    if (!snap.empty) {
      PLACES = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      return PLACES;
    }
  } catch (e) {
    // fall through to the bundled default below
  }
  PLACES = DEFAULT_PLACES.slice();
  return PLACES;
}

// Admin-controlled feature flags — currently just whether players may use
// the manual "Simulate location" button (see js/game.js). Public read from
// the `config` collection (see firestore.rules), same reasoning as
// loadPlaces(); the admin page writes it via the adminUpdateSettings Cloud
// Function. Defaults to enabled so a project with no config/settings doc
// yet (or an unreachable Firestore) behaves like before this flag existed.
let SETTINGS = { simulatorEnabled: true };

async function loadSettings() {
  try {
    const doc = await db.collection('config').doc('settings').get();
    if (doc.exists && typeof doc.data().simulatorEnabled === 'boolean') {
      SETTINGS.simulatorEnabled = doc.data().simulatorEnabled;
    }
  } catch (e) {
    // fall through to the default above
  }
  return SETTINGS;
}

// Question levels: how hard, and how much money a correct answer pays out.
// Cosmetic metadata only (label/color) — the client never sees which
// level a KhoumSub actually is, or its question/answer, until it asks
// the server via startQuizAttempt. See functions/questions.js for the
// real (server-only) question bank and money amounts.
const LEVELS = {
  easy:   { label: 'Easy',   color: '#4caf7d' },
  medium: { label: 'Medium', color: '#e0a326' },
  hard:   { label: 'Hard',   color: '#d64545' },
};
