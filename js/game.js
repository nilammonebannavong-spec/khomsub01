// KhoumSub — game logic & rendering (real map + GPS)
//
// Hearts, quiz questions/answers, and payout claims are all decided by
// Cloud Functions now (see functions/index.js), not by this file. What
// stays client-side is purely cosmetic: where KhoumSub/energy icons
// appear on the map, GPS position, and which places you've visited —
// none of that is trusted for anything that affects hearts or money.

const STORAGE_KEY = 'khoumsub_save_v3';
const MAX_SCORE = 10;               // must match functions/index.js MAX_SCORE
const REGEN_MS = 60 * 60 * 1000;    // must match functions/index.js REGEN_MS — display/countdown only
const KHOUMSUB_TARGET_COUNT = 3;
const TICK_MS = 5000;
const PROXIMITY_RADIUS_M = 120; // how close you must be to interact with a spot — generous enough to trigger from the nearest road, since landmarks often sit back from the street
const MAX_ACCURACY_ALLOWANCE_M = 100; // extra slack added when GPS reports poor accuracy

let state = null;

function defaultState() {
  return {
    score: MAX_SCORE,       // placeholder until the real value syncs from Firestore
    lastRegenTs: Date.now(),// placeholder until the real value syncs from Firestore
    visited: {},
    khoumsubs: [],   // { placeId } — cosmetic only; the level is rolled server-side per attempt
    energy: null,    // { placeId } | null — cosmetic only; collectEnergy is rate-limited server-side
    consumedManual: {}, // { placeId: updatedAt } — admin-forced KhoumSubs (place.manualKhoumsub) this player has already answered, see manualKhoumsubActive()
    playerPos: null, // { lat, lng }
    gpsAccuracy: null, // meters, from the device's geolocation reading
    usingSimulate: false,
    gpsBlocked: false, // true when real GPS failed/denied and the admin has disabled the simulator fallback
    allVisitedCelebrated: false,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    state = raw ? Object.assign(defaultState(), JSON.parse(raw)) : defaultState();
  } catch (e) {
    state = defaultState();
  }
  // Hearts are never trusted from localStorage — always start from a
  // placeholder and let the Firestore sync (see initPlayerSync) replace
  // it with the real value within about a second.
  state.score = MAX_SCORE;
  state.lastRegenTs = Date.now();
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

// ---------- geo helpers ----------

function toRad(deg) { return (deg * Math.PI) / 180; }

function distanceMeters(a, b) {
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function distanceToPlace(place) {
  if (!state.playerPos) return Infinity;
  return distanceMeters(state.playerPos, { lat: place.lat, lng: place.lng });
}

// Real phone GPS commonly drifts 20-50m+ in a city, especially near tall
// buildings. Add slack based on the device's own reported accuracy so a
// player standing at the real spot isn't rejected for GPS noise.
function effectiveRadius() {
  const accuracy = state.usingSimulate ? 0 : (state.gpsAccuracy || 0);
  return PROXIMITY_RADIUS_M + Math.min(accuracy, MAX_ACCURACY_ALLOWANCE_M);
}

// ---------- spawn helpers (cosmetic — see file header) ----------

// Admin-forced KhoumSubs (js/admin.js's "💎 Show" toggle) are server data
// (place.manualKhoumsub, set via adminSetManualKhoumsub), unlike the random
// spawns below — every player sees the same forced places. `updatedAt` is
// an activation-cycle id: once this player answers it, consumedManual
// records that exact updatedAt, so it stays hidden for them specifically
// until the admin toggles it off and on again (a new updatedAt).
function manualKhoumsubActive(place) {
  const m = place.manualKhoumsub;
  if (!m || !m.on) return false;
  return state.consumedManual[place.id] !== m.updatedAt;
}

function consumeManualKhoumsub(place) {
  if (place.manualKhoumsub && place.manualKhoumsub.on) {
    state.consumedManual[place.id] = place.manualKhoumsub.updatedAt;
  }
}

function occupiedPlaceIds() {
  const ids = new Set(state.khoumsubs.map(k => k.placeId));
  if (state.energy) ids.add(state.energy.placeId);
  PLACES.forEach(p => { if (manualKhoumsubActive(p)) ids.add(p.id); });
  return ids;
}

function freePlaces() {
  const occupied = occupiedPlaceIds();
  return PLACES.filter(p => !occupied.has(p.id));
}

function spawnKhoumSub() {
  const options = freePlaces();
  if (options.length === 0) return;
  const place = options[Math.floor(Math.random() * options.length)];
  state.khoumsubs.push({ placeId: place.id });
}

function spawnEnergy() {
  const options = freePlaces();
  if (options.length === 0) return;
  const place = options[Math.floor(Math.random() * options.length)];
  state.energy = { placeId: place.id };
}

function removeKhoumSub(placeId) {
  state.khoumsubs = state.khoumsubs.filter(k => k.placeId !== placeId);
}

function formatKip(n) {
  return n.toLocaleString('en-US') + ' Kip';
}

function formatCountdown(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60).toString().padStart(2, '0');
  const s = (total % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function formatDistance(m) {
  if (m === Infinity) return '?';
  return m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`;
}

// Projects hearts/countdown for display between Firestore syncs, using
// the same regen math the server uses. Purely cosmetic — the server
// re-derives the real value fresh from Date.now() on every function
// call, so an inflated local projection can't actually get you more
// attempts than you really have.
function projectedPlayerState() {
  if (state.score >= MAX_SCORE) return { hearts: state.score, msLeft: 0 };
  const elapsed = Date.now() - state.lastRegenTs;
  const gained = Math.floor(elapsed / REGEN_MS);
  const hearts = Math.min(MAX_SCORE, state.score + gained);
  const msLeft = hearts >= MAX_SCORE ? 0 : REGEN_MS - (elapsed % REGEN_MS);
  return { hearts, msLeft };
}

// ---------- cosmetic spawn tick ----------

function gameTick() {
  if (state.khoumsubs.length < KHOUMSUB_TARGET_COUNT && Math.random() < 0.4) spawnKhoumSub();
  if (!state.energy && Math.random() < 0.25) spawnEnergy();
  save();
  render();
}

// ---------- DOM refs ----------

const scoreBarEl = document.getElementById('score-bar');
const scoreTextEl = document.getElementById('score-text');
const regenTextEl = document.getElementById('regen-text');
const progressTextEl = document.getElementById('progress-text');
const toastEl = document.getElementById('toast');
const quizModal = document.getElementById('quiz-modal');
const winModal = document.getElementById('win-modal');
const registerModal = document.getElementById('register-modal');
const gpsBannerText = document.getElementById('gps-banner-text');
const gpsSimToggle = document.getElementById('gps-sim-toggle');
const accountBtn = document.getElementById('account-btn');

// ---------- Cloud Function references ----------

const getPlayerState = functions.httpsCallable('getPlayerState');
const startQuizAttempt = functions.httpsCallable('startQuizAttempt');
const submitQuizAnswer = functions.httpsCallable('submitQuizAnswer');
const collectEnergy = functions.httpsCallable('collectEnergy');
const claimPayoutCode = functions.httpsCallable('claimPayoutCode');

load();

// Syncs real hearts from Firestore once signed in. Firestore rules only
// let a player read their own players/{uid} doc, and only these Cloud
// Functions can ever write it — see firestore.rules.
//
// Listens on auth state (not just once via authReady) because a returning
// member who logs in on a fresh session can land on a *different* uid than
// the anonymous one they started with (see loginAccount in
// firebase-init.js) — the hearts subscription has to follow that uid
// switch, not stay pinned to whichever uid was current on page load.
let unsubscribePlayerDoc = null;
auth.onAuthStateChanged(user => {
  if (unsubscribePlayerDoc) {
    unsubscribePlayerDoc();
    unsubscribePlayerDoc = null;
  }
  if (!user) return; // firebase-init.js's authReady handles re-signing-in anonymously
  unsubscribePlayerDoc = db.collection('players').doc(user.uid).onSnapshot(snap => {
    if (snap.exists) {
      const data = snap.data();
      state.score = data.hearts;
      state.lastRegenTs = data.lastRegenTs;
      renderHud();
    }
  });
  getPlayerState().catch(() => {}); // ensures the doc exists and regen is applied immediately
  renderAccountUI(user);
});

authReady.catch(() => {
  toast('😕 Could not connect to the server — check your connection and reload.', 5000);
});

// ---------- account button (login/registration) ----------

function renderAccountUI(user) {
  if (user.isAnonymous) {
    accountBtn.textContent = '🔑 Login';
  } else {
    const name = user.displayName || user.email || 'Member';
    accountBtn.textContent = `✅ ${name}`;
  }
  accountBtn.disabled = false;
}

accountBtn.addEventListener('click', () => {
  if (auth.currentUser && !auth.currentUser.isAnonymous) {
    openLogoutModal();
  } else {
    openRegisterModal('login');
  }
});

// Signing out drops back to a fresh anonymous session — firebase-init.js's
// authReady listener re-signs-in anonymously automatically on the next
// auth state change, and the players/{uid} subscription above follows it.
function openLogoutModal() {
  registerModal.innerHTML = `
    <div class="modal-card">
      <div class="win-emoji">👋</div>
      <div class="win-text">Log out?</div>
      <div class="claim-code-hint">You'll keep playing anonymously until you log back in.</div>
      <button id="logout-confirm-btn" class="option-btn win-ok-btn">Log out</button>
      <button id="logout-cancel-btn" class="option-btn win-ok-btn">Cancel</button>
    </div>
  `;
  registerModal.classList.remove('hidden');
  document.getElementById('logout-confirm-btn').addEventListener('click', async () => {
    closeRegisterModal();
    await auth.signOut();
    toast('👋 Logged out.');
  });
  document.getElementById('logout-cancel-btn').addEventListener('click', closeRegisterModal);
}

// ---------- Leaflet map setup ----------

const map = L.map('map').setView(MAP_CENTER, MAP_DEFAULT_ZOOM);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map);

const placeMarkers = {};
let playerMarker = null;

function placeDivIcon(place) {
  const hasKhoumsub = state.khoumsubs.some(k => k.placeId === place.id) || manualKhoumsubActive(place);
  const hasEnergy = state.energy && state.energy.placeId === place.id;
  const inRange = distanceToPlace(place) <= effectiveRadius();
  const html = `
    <div class="place-marker ${state.visited[place.id] ? 'visited' : ''} ${inRange ? 'in-range' : ''}">
      <div class="place-icon-badge"><span class="place-icon">${place.icon}</span></div>
      <div class="place-label">${place.name}</div>
      ${hasKhoumsub ? `<div class="badge khoumsub-badge">💎</div>` : ''}
      ${hasEnergy ? `<div class="badge energy-badge">⚡</div>` : ''}
    </div>`;
  return L.divIcon({ html, className: 'place-divicon', iconSize: [42, 60], iconAnchor: [21, 60] });
}

// A modern "you are here" glow dot (like Google Maps/Pokémon GO) instead
// of a standing-figure emoji — center-anchored, unlike place markers
// which anchor near the bottom of a pin.
function playerDivIcon() {
  const html = `
    <div class="player-marker-wrap">
      <div class="player-marker-pulse"></div>
      <div class="player-marker-ring"></div>
      <div class="player-marker-dot"></div>
    </div>`;
  return L.divIcon({ html, className: 'player-divicon', iconSize: [34, 34], iconAnchor: [17, 17] });
}

// Called once PLACES is populated (see loadPlaces() in data.js and the
// "init" section at the bottom of this file) — building markers any
// earlier would draw nothing, since PLACES starts out empty.
function renderInitialMarkers() {
  PLACES.forEach(place => {
    const marker = L.marker([place.lat, place.lng], { icon: placeDivIcon(place) }).addTo(map);
    marker.on('click', () => onPlaceClick(place.id));
    placeMarkers[place.id] = marker;
  });
}

// ---------- rendering ----------

function renderPlaces() {
  PLACES.forEach(place => {
    placeMarkers[place.id].setIcon(placeDivIcon(place));
  });
}

function renderHud() {
  const { hearts, msLeft } = projectedPlayerState();

  scoreBarEl.innerHTML = '';
  for (let i = 0; i < MAX_SCORE; i++) {
    const pip = document.createElement('span');
    pip.className = 'pip' + (i < hearts ? ' filled' : '');
    // U+FE0E forces text presentation instead of a full-color emoji glyph —
    // iOS Safari otherwise renders ❤ as Apple's red emoji regardless of the
    // `filled` class, so "empty" pips looked red too.
    pip.textContent = '❤︎';
    scoreBarEl.appendChild(pip);
  }
  scoreTextEl.textContent = `${hearts}/${MAX_SCORE}`;

  const visitedCount = Object.keys(state.visited).length;
  progressTextEl.textContent = `${visitedCount}/${PLACES.length} places visited`;

  if (hearts < MAX_SCORE) {
    regenTextEl.textContent = `Next ❤ in ${formatCountdown(msLeft)}`;
    regenTextEl.style.visibility = 'visible';
  } else {
    regenTextEl.style.visibility = 'hidden';
  }

  if (visitedCount === PLACES.length && !state.allVisitedCelebrated) {
    state.allVisitedCelebrated = true;
    save();
    toast('🏆 You have explored every place in Vientiane! Keep hunting for KhoumSub 💎');
  }
}

function renderGpsBanner() {
  // The manual toggle is only ever relevant when the simulator is allowed,
  // or when blocked and offering a way to retry real GPS.
  gpsSimToggle.style.display = (SETTINGS.simulatorEnabled || state.gpsBlocked) ? '' : 'none';

  if (state.gpsBlocked) {
    gpsBannerText.textContent = state.gpsMessage || '📍 Real GPS is required to play.';
    gpsSimToggle.textContent = '🔄 Retry GPS';
  } else if (state.usingSimulate) {
    gpsBannerText.textContent = state.gpsMessage || '🧭 Simulate mode — click anywhere on the map to move your position.';
    gpsSimToggle.textContent = '🛰️ Try real GPS';
  } else {
    const acc = state.gpsAccuracy ? ` (accuracy ±${Math.round(state.gpsAccuracy)}m)` : '';
    gpsBannerText.textContent = `🛰️ Using your real GPS${acc} — walk to a place to explore it.`;
    gpsSimToggle.textContent = '🧭 Simulate location';
  }
}

function render() {
  renderPlaces();
  renderHud();
  renderGpsBanner();
}

// ---------- interaction ----------

function toast(msg, ms = 3200) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), ms);
}

function onPlaceClick(placeId) {
  const place = PLACES.find(p => p.id === placeId);
  const dist = distanceToPlace(place);

  if (dist > effectiveRadius()) {
    toast(`🚶 Get closer to ${place.name}! You're ${formatDistance(dist)} away (need within ${PROXIMITY_RADIUS_M}m).`);
    return;
  }

  const hasKhoumsub = state.khoumsubs.some(k => k.placeId === placeId) || manualKhoumsubActive(place);
  const hasEnergy = state.energy && state.energy.placeId === placeId;
  if (hasKhoumsub) handleKhoumSubArrival(place);
  else if (hasEnergy) handleEnergyArrival(place);
  else toast(`📍 Nothing here right now at ${place.name}. Look for a 💎 or ⚡ icon on a place before heading there.`);
}

async function handleKhoumSubArrival(place) {
  if (projectedPlayerState().hearts <= 0) {
    toast('⚡ Out of hearts! Wait for it to regenerate, or find an ⚡ energy pickup on the map.');
    return;
  }
  openQuizLoadingModal();
  try {
    await authReady;
    const result = await startQuizAttempt({ placeId: place.id });
    openQuizModal(place, result.data);
  } catch (err) {
    closeQuizModal();
    if (err && err.details && err.details.reason === 'registration-required') {
      openRegisterModal();
    } else if (err && err.code === 'functions/failed-precondition') {
      toast('⚡ Out of hearts! Wait for it to regenerate, or find an ⚡ energy pickup on the map.');
    } else {
      toast('😕 Could not load that question — please try again.');
    }
  }
}

// ---------- registration (username + password) ----------

function closeRegisterModal() {
  registerModal.classList.add('hidden');
  registerModal.innerHTML = '';
}

function openRegisterModal(mode = 'register') {
  const isRegister = mode === 'register';
  registerModal.innerHTML = `
    <div class="modal-card">
      <div class="win-emoji">🔒</div>
      <div class="win-text">${isRegister ? "You've used your free play" : 'Welcome back'}</div>
      <div class="claim-code-hint">${isRegister
        ? 'Create an account to keep playing KhoumSub with the full 10 hearts.'
        : 'Log in to continue with your existing hearts.'}</div>
      <form id="auth-form">
        <div class="auth-field">
          <label for="auth-username">Username</label>
          <input id="auth-username" type="text" autocomplete="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+">
        </div>
        ${isRegister ? `
        <div class="auth-field">
          <label for="auth-email">Email</label>
          <input id="auth-email" type="email" autocomplete="email" required>
        </div>` : ''}
        <div class="auth-field">
          <label for="auth-password">Password</label>
          <input id="auth-password" type="password" autocomplete="${isRegister ? 'new-password' : 'current-password'}" required minlength="6">
        </div>
        <div id="auth-error" class="claim-code-hint" style="color:#ff8080;"></div>
        <button type="submit" class="option-btn win-link-btn">${isRegister ? '📝 Create account' : '🔑 Log in'}</button>
      </form>
      <button id="auth-switch-btn" class="option-btn win-ok-btn">${isRegister ? 'Already have an account? Log in' : "Don't have an account? Register"}</button>
      <button id="register-cancel-btn" class="option-btn win-ok-btn">Not now</button>
    </div>
  `;
  registerModal.classList.remove('hidden');
  document.getElementById('auth-form').addEventListener('submit', (e) => handleAuthSubmit(e, mode));
  document.getElementById('auth-switch-btn').addEventListener('click', () => openRegisterModal(isRegister ? 'login' : 'register'));
  document.getElementById('register-cancel-btn').addEventListener('click', closeRegisterModal);
}

function authErrorMessage(err) {
  const reason = err && err.details && err.details.reason;
  if (reason === 'account-locked') return '🔒 Account locked after too many failed attempts — ask an admin to unlock it.';
  if (reason === 'wrong-password') {
    const n = err.details.remainingAttempts;
    return `Wrong password (${n} attempt${n === 1 ? '' : 's'} left).`;
  }
  const code = err && err.code;
  if (code === 'auth/email-already-in-use') return 'That email is already registered — try logging in instead.';
  if (code === 'auth/weak-password') return 'Password must be at least 6 characters.';
  if (code === 'auth/invalid-email') return 'That email address looks invalid.';
  if (code === 'functions/not-found') return 'No account with that username.';
  if (code === 'functions/already-exists') return 'That username is taken.';
  return 'Something went wrong — please try again.';
}

async function handleAuthSubmit(e, mode) {
  e.preventDefault();
  const username = document.getElementById('auth-username').value;
  const password = document.getElementById('auth-password').value;
  const errorEl = document.getElementById('auth-error');
  errorEl.textContent = '';
  try {
    if (mode === 'register') {
      const email = document.getElementById('auth-email').value;
      await registerAccount(username, email, password);
    } else {
      await loginAccount(username, password);
    }
    closeRegisterModal();
    renderAccountUI(auth.currentUser);
    toast('✅ Signed in! If you were mid-question, tap the KhoumSub again to continue.', 5000);
  } catch (err) {
    errorEl.textContent = authErrorMessage(err);
  }
}

async function handleEnergyArrival(place) {
  try {
    await authReady;
    const result = await collectEnergy({});
    state.energy = null;
    state.score = result.data.hearts;
    save();
    render();
    toast('⚡ +1 heart!');
  } catch (err) {
    if (err && err.code === 'functions/resource-exhausted') {
      toast('⚡ You can only collect energy occasionally — try again later.');
    } else {
      toast('😕 Something went wrong — please try again.');
    }
  }
}

// ---------- proximity / visited tracking ----------

function checkProximity() {
  let changed = false;
  PLACES.forEach(place => {
    if (distanceToPlace(place) <= effectiveRadius() && !state.visited[place.id]) {
      state.visited[place.id] = true;
      changed = true;
    }
  });
  if (changed) save();
  render();
}

// ---------- quiz modal ----------

function openQuizLoadingModal() {
  quizModal.innerHTML = `
    <div class="modal-card">
      <div class="win-emoji">⏳</div>
      <div class="win-text">Loading question…</div>
    </div>
  `;
  quizModal.classList.remove('hidden');
}

function openQuizModal(place, data) {
  const level = LEVELS[data.level];

  quizModal.innerHTML = `
    <div class="modal-card">
      <div class="modal-header" style="--lvl-color:${level.color}">
        <span class="level-badge">${level.label}</span>
        <span class="prize">💰 ${formatKip(data.amount)}</span>
      </div>
      <div class="modal-place">💎 KhoumSub found at ${place.name}!</div>
      <div class="modal-question">${data.question}</div>
      <div class="modal-options">
        ${data.options.map((opt, i) => `<button class="option-btn" data-i="${i}">${opt}</button>`).join('')}
      </div>
    </div>
  `;
  quizModal.classList.remove('hidden');

  quizModal.querySelectorAll('.option-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.i);
      submitAnswer(place, data.attemptId, i);
    }, { once: true });
  });
}

function closeQuizModal() {
  quizModal.classList.add('hidden');
  quizModal.innerHTML = '';
}

async function submitAnswer(place, attemptId, selectedIndex) {
  closeQuizModal();
  removeKhoumSub(place.id);
  consumeManualKhoumsub(place);
  save();
  render();

  try {
    const result = await submitQuizAnswer({ attemptId, selectedIndex });
    if (result.data.correct) {
      showWinAlert(result.data.amount);
    } else {
      state.score = result.data.hearts;
      render();
      if (result.data.hearts === 0) {
        toast('💀 Wrong answer! Out of hearts — wait 1 hour or find an ⚡ energy pickup to keep playing.', 5000);
      } else {
        toast('❌ Wrong answer! -1 heart.');
      }
    }
  } catch (err) {
    toast('😕 Something went wrong submitting your answer — please try again.');
  }
}

function closeWinModal() {
  winModal.classList.add('hidden');
  winModal.innerHTML = '';
}

function showWinAlert(amount) {
  winModal.innerHTML = `
    <div class="modal-card win-card">
      <div class="win-emoji">🎉</div>
      <div class="win-text">Congratulations! You won ${formatKip(amount)}</div>
      <button id="get-money-btn" class="option-btn win-link-btn">🏦 Get your money</button>
      <button id="win-ok-btn" class="option-btn win-ok-btn">Nice!</button>
    </div>
  `;
  winModal.classList.remove('hidden');
  document.getElementById('get-money-btn').addEventListener('click', () => showBankList(amount), { once: true });
  document.getElementById('win-ok-btn').addEventListener('click', closeWinModal, { once: true });
}

function showBankList(amount) {
  winModal.innerHTML = `
    <div class="modal-card win-card">
      <div class="win-text">Choose your bank to receive ${formatKip(amount)}</div>
      <div class="modal-options">
        ${BANKS.map(b => `<button class="option-btn bank-btn" data-id="${b.id}">${b.icon} ${b.name}</button>`).join('')}
      </div>
      <button id="win-back-btn" class="option-btn win-ok-btn">← Back</button>
    </div>
  `;
  winModal.querySelectorAll('.bank-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const bank = BANKS.find(b => b.id === btn.dataset.id);
      claimCodeForBank(bank, amount);
    }, { once: true });
  });
  document.getElementById('win-back-btn').addEventListener('click', () => showWinAlert(amount), { once: true });
}

function showClaimingSpinner(bank) {
  winModal.innerHTML = `
    <div class="modal-card win-card">
      <div class="win-emoji">⏳</div>
      <div class="win-text">Getting your ${bank.name} code…</div>
    </div>
  `;
}

async function claimCodeForBank(bank, amount) {
  showClaimingSpinner(bank);
  try {
    await authReady;
    const result = await claimPayoutCode({ bankId: bank.id, amount });
    showBankLink(bank, amount, result.data.link, result.data.code);
  } catch (err) {
    showClaimError(bank, amount, err);
  }
}

function showClaimError(bank, amount, err) {
  const code = err && err.code;
  let title = 'Something went wrong getting your code';
  let hint = 'Please try again in a moment.';
  if (code === 'functions/resource-exhausted') {
    title = `No ${bank.name} codes are ready right now`;
    hint = 'Please try again, or check back soon — more codes may be added.';
  } else if (code === 'functions/deadline-exceeded') {
    title = 'Your win expired';
    hint = 'Please answer a new KhoumSub and claim it sooner next time.';
  } else if (code === 'functions/permission-denied') {
    title = 'No win found to claim';
    hint = 'Please answer a KhoumSub correctly first.';
  }
  winModal.innerHTML = `
    <div class="modal-card win-card">
      <div class="win-emoji">😕</div>
      <div class="win-text">${title}</div>
      <div class="claim-code-hint">${hint}</div>
      <button id="win-back-btn" class="option-btn win-link-btn">← Try again</button>
      <button id="win-ok-btn" class="option-btn win-ok-btn">Close</button>
    </div>
  `;
  document.getElementById('win-back-btn').addEventListener('click', () => showBankList(amount), { once: true });
  document.getElementById('win-ok-btn').addEventListener('click', closeWinModal, { once: true });
}

function showBankLink(bank, amount, link, claimCode) {
  winModal.innerHTML = `
    <div class="modal-card win-card">
      <div class="win-emoji">${bank.icon}</div>
      <div class="win-text">Get ${formatKip(amount)} via ${bank.name}</div>
      <div class="bank-notice">⚠️ ທ່ານສາມາດຮັບເງິນໄດ້ກໍລະນີທີ່ທ່ານມີແອັບ LDB TRUST ຢູ່ໃນໂທລະສັບຂອງທ່ານເທົ່ານັ້ນ</div>
      <a href="${link}" class="win-link" target="_blank" rel="noopener">📲 Open ${bank.name}</a>
      <div class="claim-code-box">
        <div class="claim-code-label">Your claim code</div>
        <div id="claim-code" class="claim-code">${claimCode}</div>
        <button id="copy-code-btn" class="option-btn copy-code-btn">📋 Copy code</button>
      </div>
      <div class="claim-code-hint">Open the app, enter this code, then tap submit in the app to receive your money.</div>
      <button id="win-ok-btn" class="option-btn win-ok-btn">Done</button>
    </div>
  `;
  document.getElementById('copy-code-btn').addEventListener('click', () => {
    navigator.clipboard.writeText(claimCode)
      .then(() => toast('📋 Code copied!'))
      .catch(() => toast('Could not copy — please type the code manually.'));
  });
  document.getElementById('win-ok-btn').addEventListener('click', closeWinModal, { once: true });
}

// ---------- GPS / simulate-location ----------

let watchId = null;

function setPlayerPosition(pos) {
  state.playerPos = pos;
  save();
  if (!playerMarker) {
    playerMarker = L.marker([pos.lat, pos.lng], { icon: playerDivIcon(), zIndexOffset: 1000, interactive: false, keyboard: false }).addTo(map);
  } else {
    playerMarker.setLatLng([pos.lat, pos.lng]);
  }
  checkProximity();
}

function gpsErrorMessage(err) {
  if (err.code === err.PERMISSION_DENIED) return '📍 Location permission denied.';
  if (err.code === err.POSITION_UNAVAILABLE) return '📍 Location unavailable.';
  if (err.code === err.TIMEOUT) return '📍 Location request timed out.';
  return '📍 Could not get your location.';
}

function enableSimulateMode(reason) {
  state.usingSimulate = true;
  state.gpsBlocked = false;
  state.gpsMessage = reason ? `${reason} Click the map to move.` : null;
  if (!state.playerPos) setPlayerPosition({ lat: MAP_CENTER[0], lng: MAP_CENTER[1] });
  save();
  render();
}

// Used instead of enableSimulateMode() when the admin has disabled the
// simulator — the player gets no fake position and no map interaction
// (checkProximity/spawns all no-op on a null state.playerPos) until real
// GPS actually succeeds.
function blockGpsAccess(reason) {
  state.gpsBlocked = true;
  state.gpsMessage = reason ? `${reason} Real GPS is required to play.` : 'Real GPS is required to play.';
  save();
  render();
}

function onGpsSuccess(pos) {
  state.usingSimulate = false;
  state.gpsBlocked = false;
  state.gpsMessage = null;
  state.gpsAccuracy = pos.coords.accuracy;
  setPlayerPosition({ lat: pos.coords.latitude, lng: pos.coords.longitude });
  render();
}

function startRealGPS() {
  const onFail = reason => (SETTINGS.simulatorEnabled ? enableSimulateMode(reason) : blockGpsAccess(reason));
  if (!navigator.geolocation) {
    onFail('📍 GPS not supported by this browser.');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    pos => {
      onGpsSuccess(pos);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      watchId = navigator.geolocation.watchPosition(onGpsSuccess, () => {}, { enableHighAccuracy: true, maximumAge: 5000 });
    },
    err => onFail(gpsErrorMessage(err)),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}

gpsSimToggle.addEventListener('click', () => {
  if (state.gpsBlocked) {
    gpsBannerText.textContent = '🛰️ Requesting your location…';
    startRealGPS();
  } else if (state.usingSimulate) {
    gpsBannerText.textContent = '🛰️ Requesting your location…';
    startRealGPS();
  } else if (SETTINGS.simulatorEnabled) {
    if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
    enableSimulateMode('🧭 Simulate mode on.');
  }
});

map.on('click', e => {
  if (!state.usingSimulate) return;
  setPlayerPosition({ lat: e.latlng.lat, lng: e.latlng.lng });
  render();
});

// ---------- init ----------

// Everything below reads PLACES (markers, spawns, proximity via render())
// and SETTINGS (whether the simulator is allowed), so it all waits on both
// resolving first — see data.js. Both resolve fast (a Firestore read each,
// falling back to defaults on failure/empty), so this isn't a meaningful
// delay in practice.
Promise.all([loadPlaces(), loadSettings()]).then(() => {
  renderInitialMarkers();

  if (state.playerPos) {
    playerMarker = L.marker([state.playerPos.lat, state.playerPos.lng], { icon: playerDivIcon(), zIndexOffset: 1000, interactive: false, keyboard: false }).addTo(map);
  }

  if (state.khoumsubs.length === 0) spawnKhoumSub();
  if (!state.energy) spawnEnergy();
  save();
  render();

  startRealGPS();

  setInterval(gameTick, TICK_MS);
  setInterval(renderHud, 1000); // keep countdown timer smooth
});
