// v2 onCall functions must allow unauthenticated invocation at the Cloud
// Run/IAM layer (the callable protocol itself still checks Firebase Auth
// per-request) — otherwise preflight OPTIONS requests get a 403 from
// Google's frontend before user code runs, which browsers report as a CORS
// error. `firebase deploy` normally sets this automatically, but it's only
// re-applied on functions it actually redeploys, not ones it skips as
// unchanged.
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const { LEVELS, LEVEL_MONEY } = require('./questions');
const { DEFAULT_PLACES, DEFAULT_QUESTIONS } = require('./seedContent');

// This same codebase deploys to two projects — UAT (khoumsub-game) and
// production (khoumsub-game-prod), see js/firebase-init.js — so anything
// project-specific is keyed off the runtime's own project ID rather than
// hardcoded. GOOGLE_CLOUD_PROJECT is the Cloud Functions v2 (Cloud Run-based)
// env var; GCLOUD_PROJECT is kept as a fallback for older runtimes.
const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT;

// Both projects' Firestore lives in asia-southeast1 (closer to players in
// Vientiane) — functions match that region to avoid a cross-region hop on
// every Firestore read/write.
setGlobalOptions({ region: 'asia-southeast1' });

admin.initializeApp();
const db = admin.firestore();

const MAX_SCORE = 10;
const REGEN_MS = 60 * 60 * 1000;        // 1 hour per heart, matches the old client-side pacing
const ATTEMPT_TTL_MS = 5 * 60 * 1000;   // must answer a started quiz within 5 minutes
const RECEIPT_TTL_MS = 15 * 60 * 1000;  // must pick a bank and claim within 15 minutes of winning
const ENERGY_COOLDOWN_MS = 3 * 60 * 1000;
const FREE_ANONYMOUS_ATTEMPTS = 1;      // quiz attempts allowed before registration is required
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const MAX_LOGIN_ATTEMPTS = 5;
// Same public client keys already embedded in js/firebase-init.js — Firebase's
// client config is meant to be public (access control lives server-side),
// reused here to verify passwords via the Identity Toolkit REST API so a
// wrong-attempt lockout can actually be enforced (see loginWithPassword).
const WEB_API_KEYS = {
  'khoumsub-game': 'AIzaSyDDJYNvw3hqiTLlngiyJDYChLDAfQjQfR0',
  'khoumsub-game-prod': 'AIzaSyDL9otRzF7_5j2V7TA9uGdMhFlum29RU1g',
};
const WEB_API_KEY = WEB_API_KEYS[PROJECT_ID];

// Only these accounts can call the admin* functions below. Checked against
// request.auth.token.email (set by Firebase Auth from the account's real,
// server-verified email — not something a client can forge), not anything
// the client sends in request.data. Also exempted from the login-attempt
// lockout below — an admin locking out the only account that can unlock
// anyone else would have no recovery path.
const ADMIN_EMAILS = ['andythehunt2020@gmail.com'];

function isAnonymous(request) {
  return !!(request.auth.token.firebase && request.auth.token.firebase.sign_in_provider === 'anonymous');
}

function requireAuth(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign-in required.');
  }
}

function requireAdmin(request) {
  requireAuth(request);
  const email = request.auth.token.email;
  if (!email || !ADMIN_EMAILS.includes(email)) {
    throw new HttpsError('permission-denied', 'Admin access required.');
  }
}

function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

// Verifies a username+password login and hands back a custom token to sign
// in with client-side. Password verification happens here (via the Identity
// Toolkit REST API), not via auth.signInWithEmailAndPassword directly from
// the browser, specifically so the failed-attempt lockout below can't be
// bypassed just by not reporting a failure back to the server.
exports.loginWithPassword = onCall(async (request) => {
  requireAuth(request);
  const username = normalizeUsername((request.data || {}).username);
  const password = (request.data || {}).password;
  const usernameRef = db.collection('usernames').doc(username);
  const snap = await usernameRef.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'No account with that username.');
  }
  const { uid, email, locked } = snap.data();
  if (locked) {
    throw new HttpsError('permission-denied', 'Account locked — ask an admin to unlock it.', {
      reason: 'account-locked',
    });
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${WEB_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );

  if (!res.ok) {
    const isAdminAccount = ADMIN_EMAILS.includes(email);
    const { attempts, justLocked } = await db.runTransaction(async (tx) => {
      const s = await tx.get(usernameRef);
      const nextAttempts = (s.data().failedAttempts || 0) + 1;
      const shouldLock = !isAdminAccount && nextAttempts >= MAX_LOGIN_ATTEMPTS;
      tx.set(usernameRef, { failedAttempts: nextAttempts, locked: shouldLock }, { merge: true });
      return { attempts: nextAttempts, justLocked: shouldLock };
    });
    if (justLocked) {
      throw new HttpsError('permission-denied', 'Account locked — ask an admin to unlock it.', {
        reason: 'account-locked',
      });
    }
    throw new HttpsError('permission-denied', 'Wrong password.', {
      reason: 'wrong-password',
      remainingAttempts: Math.max(0, MAX_LOGIN_ATTEMPTS - attempts),
    });
  }

  await usernameRef.set({ failedAttempts: 0 }, { merge: true });
  const token = await admin.auth().createCustomToken(uid);
  return { token };
});

// Reserves a username for the caller's already-authenticated account. Called
// right after the client links/creates an email+password credential, so
// request.auth.token.email is expected to already be set.
exports.registerUsername = onCall(async (request) => {
  requireAuth(request);
  const email = request.auth.token.email;
  if (!email) {
    throw new HttpsError('failed-precondition', 'Sign-up must complete before choosing a username.');
  }
  const username = normalizeUsername((request.data || {}).username);
  if (!USERNAME_RE.test(username)) {
    throw new HttpsError('invalid-argument', 'Username must be 3-20 letters, numbers, or underscores.');
  }
  const usernameRef = db.collection('usernames').doc(username);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(usernameRef);
    if (snap.exists) {
      throw new HttpsError('already-exists', 'That username is taken.');
    }
    tx.set(usernameRef, { uid: request.auth.uid, email });
  });
  return { ok: true };
});

// Applies any hourly heart regen owed since lastRegenTs, preserving any
// other fields already on the player doc (e.g. lastEnergyCollectedAt).
function computeRegen(data) {
  const { hearts, lastRegenTs } = data;
  if (hearts >= MAX_SCORE) {
    return { ...data, hearts, lastRegenTs: Date.now() };
  }
  const elapsed = Date.now() - lastRegenTs;
  if (elapsed >= REGEN_MS) {
    const gained = Math.floor(elapsed / REGEN_MS);
    return {
      ...data,
      hearts: Math.min(MAX_SCORE, hearts + gained),
      lastRegenTs: lastRegenTs + gained * REGEN_MS,
    };
  }
  return data;
}

// Read-only: must be called before any tx.set/tx.update in the same
// transaction (Firestore requires all reads before all writes).
async function readPlayer(tx, playerRef) {
  const snap = await tx.get(playerRef);
  if (!snap.exists) {
    return { hearts: MAX_SCORE, lastRegenTs: Date.now(), lastEnergyCollectedAt: 0, freeAttemptsUsed: 0 };
  }
  return computeRegen(snap.data());
}

function writePlayer(tx, playerRef, playerState) {
  tx.set(playerRef, playerState, { merge: true });
}

// Hearts live here, not in the browser. The client can read its own
// player doc in real time (see firestore.rules) but can never write it —
// only these functions can, which is what makes editing localStorage
// pointless as a way to get more hearts.
exports.getPlayerState = onCall(async (request) => {
  requireAuth(request);
  const playerRef = db.collection('players').doc(request.auth.uid);
  return db.runTransaction(async (tx) => {
    const playerState = await readPlayer(tx, playerRef);
    writePlayer(tx, playerRef, playerState);
    return { hearts: playerState.hearts, lastRegenTs: playerState.lastRegenTs };
  });
});

// Starts a quiz attempt for a KhoumSub at `placeId`. The difficulty level
// is rolled here, server-side — never trust a level the client asks for,
// or a player could always request "hard" for the biggest payout. Only
// { question, options } go back to the client; the correct index never
// leaves the server.
exports.startQuizAttempt = onCall(async (request) => {
  requireAuth(request);
  const uid = request.auth.uid;
  const { placeId } = request.data || {};
  if (!placeId) {
    throw new HttpsError('invalid-argument', 'placeId is required.');
  }

  const playerRef = db.collection('players').doc(uid);
  const questionsRef = db.collection('questions').doc(placeId);
  const configRef = db.collection('config').doc('settings');
  const attemptRef = db.collection('quizAttempts').doc();

  return db.runTransaction(async (tx) => {
    const [playerState, questionsSnap, configSnap] = await Promise.all([
      readPlayer(tx, playerRef),
      tx.get(questionsRef),
      tx.get(configRef),
    ]);

    // Merged per level, not all-or-nothing per place: if the admin has
    // only ever edited "easy" for this place, "medium"/"hard" must still
    // fall back to the bundled starter content (seedContent.js) instead
    // of silently disappearing just because *a* Firestore doc now exists.
    const questionsByLevel = {
      ...(DEFAULT_QUESTIONS[placeId] || {}),
      ...(questionsSnap.exists ? questionsSnap.data() : {}),
    };
    const availableLevels = LEVELS.filter(l => questionsByLevel[l]);
    if (availableLevels.length === 0) {
      throw new HttpsError('invalid-argument', 'Unknown placeId, or it has no questions configured.');
    }

    if (playerState.hearts <= 0) {
      throw new HttpsError('failed-precondition', 'Out of hearts.');
    }
    const anonymous = isAnonymous(request);
    if (anonymous && (playerState.freeAttemptsUsed || 0) >= FREE_ANONYMOUS_ATTEMPTS) {
      throw new HttpsError('permission-denied', 'Registration required to keep playing.', {
        reason: 'registration-required',
      });
    }

    const level = availableLevels[Math.floor(Math.random() * availableLevels.length)];
    const q = questionsByLevel[level];
    // Admin-configured payouts (config/settings.levelMoney) win over the
    // bundled defaults, same override pattern as questions/places.
    const configLevelMoney = (configSnap.exists && configSnap.data().levelMoney) || {};
    const amount = configLevelMoney[level] || LEVEL_MONEY[level];

    writePlayer(tx, playerRef, anonymous
      ? { ...playerState, freeAttemptsUsed: (playerState.freeAttemptsUsed || 0) + 1 }
      : playerState);
    tx.set(attemptRef, {
      uid,
      placeId,
      level,
      correct: q.correct,
      amount,
      used: false,
      createdAt: Date.now(),
      expiresAt: Date.now() + ATTEMPT_TTL_MS,
    });
    return {
      attemptId: attemptRef.id,
      question: q.q,
      options: q.options,
      level,
      amount,
    };
  });
});

// Checks an answer against the real (server-held) correct index. Wrong
// answers cost a heart here, server-side. Correct answers mint a
// short-lived win receipt — the only thing claimPayoutCode will accept
// as proof a code should be handed out.
exports.submitQuizAnswer = onCall(async (request) => {
  requireAuth(request);
  const uid = request.auth.uid;
  const { attemptId, selectedIndex } = request.data || {};
  if (!attemptId || typeof selectedIndex !== 'number') {
    throw new HttpsError('invalid-argument', 'attemptId and selectedIndex are required.');
  }

  const attemptRef = db.collection('quizAttempts').doc(attemptId);
  const playerRef = db.collection('players').doc(uid);

  return db.runTransaction(async (tx) => {
    // ---- reads ----
    const attemptSnap = await tx.get(attemptRef);
    if (!attemptSnap.exists) {
      throw new HttpsError('not-found', 'Attempt not found.');
    }
    const attempt = attemptSnap.data();
    if (attempt.uid !== uid) {
      throw new HttpsError('permission-denied', 'This attempt belongs to someone else.');
    }
    if (attempt.used) {
      throw new HttpsError('failed-precondition', 'This attempt was already answered.');
    }
    if (Date.now() > attempt.expiresAt) {
      throw new HttpsError('deadline-exceeded', 'This attempt expired.');
    }
    const playerState = await readPlayer(tx, playerRef);

    // ---- writes ----
    tx.update(attemptRef, { used: true, answeredAt: Date.now() });

    const isCorrect = selectedIndex === attempt.correct;

    if (isCorrect) {
      writePlayer(tx, playerRef, playerState);
      const receiptRef = db.collection('winReceipts').doc();
      tx.set(receiptRef, {
        uid,
        amount: attempt.amount,
        used: false,
        createdAt: Date.now(),
        expiresAt: Date.now() + RECEIPT_TTL_MS,
      });
      return { correct: true, amount: attempt.amount };
    }

    const newHearts = Math.max(0, playerState.hearts - 1);
    writePlayer(tx, playerRef, { ...playerState, hearts: newHearts });
    return { correct: false, hearts: newHearts };
  });
});

// Energy pickups grant +1 heart, rate-limited per player instead of
// trusting the client's idea of "is there really a pickup at this spot"
// (that spawn state is still client-side/cosmetic — see game.js).
exports.collectEnergy = onCall(async (request) => {
  requireAuth(request);
  const uid = request.auth.uid;
  const playerRef = db.collection('players').doc(uid);

  return db.runTransaction(async (tx) => {
    const playerState = await readPlayer(tx, playerRef);
    const now = Date.now();
    const lastCollected = playerState.lastEnergyCollectedAt || 0;
    if (now - lastCollected < ENERGY_COOLDOWN_MS) {
      throw new HttpsError('resource-exhausted', 'No energy pickup ready yet.');
    }
    const newHearts = Math.min(MAX_SCORE, playerState.hearts + 1);
    const updated = { ...playerState, hearts: newHearts, lastEnergyCollectedAt: now };
    writePlayer(tx, playerRef, updated);
    return { hearts: newHearts };
  });
});

// Hands one prepared payout code to a winning player, atomically. Now
// requires a valid, unused win receipt for this exact uid + amount —
// created only by a real correct answer in submitQuizAnswer — so calling
// this cold (e.g. from the browser console) with no receipt fails.
exports.claimPayoutCode = onCall(async (request) => {
  requireAuth(request);
  const uid = request.auth.uid;
  const { bankId, amount } = request.data || {};
  if (!bankId || !amount) {
    throw new HttpsError('invalid-argument', 'bankId and amount are required.');
  }

  const receiptQuery = db.collection('winReceipts')
    .where('uid', '==', uid)
    .where('amount', '==', amount)
    .where('used', '==', false)
    .limit(1);

  const codeQuery = db.collection('payoutCodes')
    .where('bankId', '==', bankId)
    .where('amount', '==', amount)
    .where('status', '==', 'available')
    .limit(1);

  return db.runTransaction(async (tx) => {
    // ---- reads ----
    const receiptSnap = await tx.get(receiptQuery);
    if (receiptSnap.empty) {
      throw new HttpsError('permission-denied', 'No valid win to claim for this amount. Answer a KhoumSub correctly first.');
    }
    const receiptDoc = receiptSnap.docs[0];
    const receipt = receiptDoc.data();
    if (Date.now() > receipt.expiresAt) {
      throw new HttpsError('deadline-exceeded', 'Your win expired — please win again.');
    }

    const codeSnap = await tx.get(codeQuery);
    if (codeSnap.empty) {
      throw new HttpsError('resource-exhausted', 'No available code for this bank/amount right now.');
    }
    const codeDoc = codeSnap.docs[0];

    // ---- writes ----
    tx.update(receiptDoc.ref, { used: true, usedAt: Date.now() });
    tx.update(codeDoc.ref, {
      status: 'claimed',
      claimedBy: uid,
      claimedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const codeData = codeDoc.data();
    return { link: codeData.link, code: codeData.code };
  });
});

// ==================== Admin: landmarks (places) ====================
// Places are public-read directly from Firestore by the game client (see
// firestore.rules) — no admin* read function needed for them, only
// writes, which stay Admin-SDK-only same as everything else here.

function validatePlace(data) {
  const { id, name, lat, lng, icon, desc } = data || {};
  if (!id || typeof id !== 'string' || !/^[a-z0-9_]+$/.test(id)) {
    throw new HttpsError('invalid-argument', 'id must be a non-empty slug (lowercase letters, digits, underscores).');
  }
  if (!name || typeof name !== 'string') {
    throw new HttpsError('invalid-argument', 'name is required.');
  }
  if (typeof lat !== 'number' || typeof lng !== 'number') {
    throw new HttpsError('invalid-argument', 'lat/lng must be numbers.');
  }
  if (!icon || typeof icon !== 'string') {
    throw new HttpsError('invalid-argument', 'icon is required.');
  }
  return { name, lat, lng, icon, desc: typeof desc === 'string' ? desc : '' };
}

exports.adminUpsertPlace = onCall(async (request) => {
  requireAdmin(request);
  const { id } = request.data || {};
  const fields = validatePlace(request.data);
  // merge: true — a plain .set() would wipe out manualKhoumsub (see
  // adminSetManualKhoumsub below) whenever the admin edits a landmark's
  // name/coordinates/etc, since it isn't one of validatePlace's fields.
  await db.collection('places').doc(id).set(fields, { merge: true });
  return { ok: true };
});

// Lets the admin force a KhoumSub (💎) to show at a specific landmark for
// every player, independent of the normal client-side random spawn (see
// js/game.js's gameTick). `updatedAt` doubles as an activation-cycle id: the
// client remembers which updatedAt it already answered for a given place,
// so toggling off then back on makes it show again even for a player who'd
// already claimed the previous activation — see manualKhoumsubActive() in
// js/game.js.
exports.adminSetManualKhoumsub = onCall(async (request) => {
  requireAdmin(request);
  const { id, on } = request.data || {};
  if (!id) throw new HttpsError('invalid-argument', 'id is required.');
  if (typeof on !== 'boolean') throw new HttpsError('invalid-argument', 'on must be a boolean.');
  await db.collection('places').doc(id).set(
    { manualKhoumsub: { on, updatedAt: Date.now() } },
    { merge: true }
  );
  return { ok: true };
});

exports.adminDeletePlace = onCall(async (request) => {
  requireAdmin(request);
  const { id } = request.data || {};
  if (!id) throw new HttpsError('invalid-argument', 'id is required.');
  // Cascade: a landmark's questions are meaningless without it, so delete
  // both together rather than leaving an orphaned questions/{id} doc behind.
  const batch = db.batch();
  batch.delete(db.collection('places').doc(id));
  batch.delete(db.collection('questions').doc(id));
  await batch.commit();
  return { ok: true };
});

// ==================== Admin: questions & answers ====================
// Unlike places, questions are never public-read (firestore.rules blocks
// the `questions` collection entirely, same as before) — the admin page
// has to go through adminListQuestions instead of a direct client read.

exports.adminListQuestions = onCall(async (request) => {
  requireAdmin(request);
  const snap = await db.collection('questions').get();
  const byPlace = {};
  snap.forEach(doc => { byPlace[doc.id] = doc.data(); });
  return { questions: byPlace, defaults: DEFAULT_QUESTIONS };
});

function validateQuestion(data) {
  const { placeId, level, q, options, correct } = data || {};
  if (!placeId || typeof placeId !== 'string') {
    throw new HttpsError('invalid-argument', 'placeId is required.');
  }
  if (!LEVELS.includes(level)) {
    throw new HttpsError('invalid-argument', `level must be one of: ${LEVELS.join(', ')}`);
  }
  if (!q || typeof q !== 'string') {
    throw new HttpsError('invalid-argument', 'q (question text) is required.');
  }
  if (!Array.isArray(options) || options.length !== 4 || options.some(o => typeof o !== 'string' || !o)) {
    throw new HttpsError('invalid-argument', 'options must be exactly 4 non-empty strings.');
  }
  if (!Number.isInteger(correct) || correct < 0 || correct > 3) {
    throw new HttpsError('invalid-argument', 'correct must be an integer 0-3 (index into options).');
  }
  return { placeId, level, question: { q, options, correct } };
}

exports.adminUpsertQuestion = onCall(async (request) => {
  requireAdmin(request);
  const { placeId, level, question } = validateQuestion(request.data);
  await db.collection('questions').doc(placeId).set({ [level]: question }, { merge: true });
  return { ok: true };
});

exports.adminDeleteQuestion = onCall(async (request) => {
  requireAdmin(request);
  const { placeId, level } = request.data || {};
  if (!placeId || !LEVELS.includes(level)) {
    throw new HttpsError('invalid-argument', 'placeId and a valid level are required.');
  }
  await db.collection('questions').doc(placeId).set(
    { [level]: admin.firestore.FieldValue.delete() },
    { merge: true }
  );
  return { ok: true };
});

// ==================== Admin: payout codes (link & code) ====================
// payoutCodes is fully locked in firestore.rules (see there for why), so
// the admin page needs a read function too, not just writes.

exports.adminListPayoutCodes = onCall(async (request) => {
  requireAdmin(request);
  const snap = await db.collection('payoutCodes').get();
  return { codes: snap.docs.map(d => ({ id: d.id, ...d.data() })) };
});

function validatePayoutCode(data) {
  const { bankId, amount, link, code } = data || {};
  if (!bankId || typeof bankId !== 'string') {
    throw new HttpsError('invalid-argument', 'bankId is required.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpsError('invalid-argument', 'amount must be a positive number.');
  }
  if (!link || typeof link !== 'string') {
    throw new HttpsError('invalid-argument', 'link is required.');
  }
  if (!code || typeof code !== 'string') {
    throw new HttpsError('invalid-argument', 'code is required.');
  }
  return { bankId, amount, link, code };
}

exports.adminAddPayoutCode = onCall(async (request) => {
  requireAdmin(request);
  const fields = validatePayoutCode(request.data);
  const ref = await db.collection('payoutCodes').add({ ...fields, status: 'available' });
  return { id: ref.id };
});

exports.adminUpdatePayoutCode = onCall(async (request) => {
  requireAdmin(request);
  const { id, status } = request.data || {};
  if (!id) throw new HttpsError('invalid-argument', 'id is required.');
  if (status && !['available', 'claimed'].includes(status)) {
    throw new HttpsError('invalid-argument', "status must be 'available' or 'claimed'.");
  }
  const fields = validatePayoutCode(request.data);
  await db.collection('payoutCodes').doc(id).update({ ...fields, ...(status ? { status } : {}) });
  return { ok: true };
});

exports.adminDeletePayoutCode = onCall(async (request) => {
  requireAdmin(request);
  const { id } = request.data || {};
  if (!id) throw new HttpsError('invalid-argument', 'id is required.');
  await db.collection('payoutCodes').doc(id).delete();
  return { ok: true };
});

exports.adminListLockedAccounts = onCall(async (request) => {
  requireAdmin(request);
  const snap = await db.collection('usernames').where('locked', '==', true).get();
  return { accounts: snap.docs.map(d => ({ username: d.id, ...d.data() })) };
});

exports.adminUnlockAccount = onCall(async (request) => {
  requireAdmin(request);
  const username = normalizeUsername((request.data || {}).username);
  const ref = db.collection('usernames').doc(username);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new HttpsError('not-found', 'No account with that username.');
  }
  await ref.set({ locked: false, failedAttempts: 0 }, { merge: true });
  return { ok: true };
});

// ==================== Admin: settings ====================
// config/settings is public-read directly from Firestore by the game
// client (see firestore.rules), same pattern as `places` — only this
// write function (Admin SDK) may change it.
exports.adminUpdateSettings = onCall(async (request) => {
  requireAdmin(request);
  const { simulatorEnabled, levelMoney } = request.data || {};
  const update = {};

  if (simulatorEnabled !== undefined) {
    if (typeof simulatorEnabled !== 'boolean') {
      throw new HttpsError('invalid-argument', 'simulatorEnabled must be a boolean.');
    }
    update.simulatorEnabled = simulatorEnabled;
  }

  if (levelMoney !== undefined) {
    if (typeof levelMoney !== 'object' || levelMoney === null) {
      throw new HttpsError('invalid-argument', 'levelMoney must be an object.');
    }
    const cleaned = {};
    for (const level of LEVELS) {
      const v = levelMoney[level];
      if (!Number.isFinite(v) || v <= 0) {
        throw new HttpsError('invalid-argument', `levelMoney.${level} must be a positive number.`);
      }
      cleaned[level] = Math.round(v);
    }
    update.levelMoney = cleaned;
  }

  if (Object.keys(update).length === 0) {
    throw new HttpsError('invalid-argument', 'Nothing to update.');
  }

  await db.collection('config').doc('settings').set(update, { merge: true });
  return { ok: true };
});

// ==================== Admin: one-time content bootstrap ====================
// Copies the bundled starter places/questions (seedContent.js) into
// Firestore so the admin page has something to edit instead of a blank
// slate. Safe to click more than once — skips any place that already has
// a Firestore doc, so it never clobbers edits already made there.
exports.adminSeedDefaults = onCall(async (request) => {
  requireAdmin(request);
  const batch = db.batch();
  let seeded = 0;
  for (const place of DEFAULT_PLACES) {
    const placeRef = db.collection('places').doc(place.id);
    const placeSnap = await placeRef.get();
    if (placeSnap.exists) continue;
    const { id, ...fields } = place;
    batch.set(placeRef, fields);
    const q = DEFAULT_QUESTIONS[place.id];
    if (q) batch.set(db.collection('questions').doc(place.id), q);
    seeded++;
  }
  await batch.commit();
  return { seeded };
});
