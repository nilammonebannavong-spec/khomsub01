// Firebase setup — CDN "compat" build, loaded via <script> tags in
// index.html (see firebase-app-compat.js / firebase-firestore-compat.js).
// This matches the rest of the project: no npm, no bundler, just globals.
//
// The apiKey below is not a secret — Firebase's client config is meant to
// be public. Access control is enforced by Firestore Security Rules
// (configured in the Firebase console), not by hiding this object.
const firebaseConfig = {
  apiKey: "AIzaSyDDJYNvw3hqiTLlngiyJDYChLDAfQjQfR0",
  authDomain: "khoumsub-game.firebaseapp.com",
  projectId: "khoumsub-game",
  storageBucket: "khoumsub-game.firebasestorage.app",
  messagingSenderId: "221710640254",
  appId: "1:221710640254:web:1bd516b6cee619ac0aa42f",
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const functions = firebase.functions();
const auth = firebase.auth();

// Every player gets a real, unspoofable identity (no login screen —
// invisible to them) so Cloud Functions can trust request.auth.uid
// instead of a client-generated device id. game.js awaits this before
// starting anything that touches hearts/quizzes/payouts.
const authReady = new Promise((resolve, reject) => {
  auth.onAuthStateChanged(user => {
    if (user) {
      resolve(user);
    } else {
      auth.signInAnonymously().catch(reject);
    }
  }, reject);
});

// Registration/login use username+password instead of Google — avoids the
// redirect/iframe dance entirely (and the third-party-storage restrictions
// that broke it), since email/password auth never leaves the current origin.
// Firebase Auth has no native "username" field, so usernames are resolved via
// the registerUsername/loginWithPassword Cloud Functions (the usernames
// Firestore collection itself has no direct client access — see
// firestore.rules).
function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

const loginWithPassword = functions.httpsCallable('loginWithPassword');
const registerUsernameCall = functions.httpsCallable('registerUsername');

// linkWithCredential (not createUserWithEmailAndPassword) is used for an
// anonymous user so they keep the same uid — and therefore the same
// hearts/progress already stored under players/{uid} — instead of starting
// over as a new account.
async function registerAccount(username, email, password) {
  const normalized = normalizeUsername(username);
  const credential = firebase.auth.EmailAuthProvider.credential(email, password);
  const user = auth.currentUser;
  if (user && user.isAnonymous) {
    await user.linkWithCredential(credential);
  } else {
    await auth.createUserWithEmailAndPassword(email, password);
  }
  // Lets the existing renderAccountUI fallback (user.displayName ||
  // user.email) show the chosen username without any further plumbing.
  await auth.currentUser.updateProfile({ displayName: normalized });
  await registerUsernameCall({ username: normalized });
}

// Password verification happens server-side (loginWithPassword), not via
// auth.signInWithEmailAndPassword directly — that's what lets the Cloud
// Function enforce a failed-attempt lockout that can't be bypassed by a
// client that just skips reporting failures. On success it hands back a
// custom token for this account's real uid, which intentionally switches
// away from the current session's anonymous uid once signed in with.
async function loginAccount(username, password) {
  const normalized = normalizeUsername(username);
  const { data } = await loginWithPassword({ username: normalized, password });
  await auth.signInWithCustomToken(data.token);
}
