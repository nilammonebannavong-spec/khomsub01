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

// Registration = signing the current anonymous player into a real Google
// account. Uses a full-page redirect, not a popup — popups depend on the
// popup window being able to message its result back to this tab, and
// mobile browsers, in-app browsers (Messenger/Line, common for shared
// game links), and Chrome's third-party-storage restrictions can all
// silently break that channel, leaving signInWithPopup's promise hanging
// forever with no visible error (exactly the "stuck on sign-in" symptom
// this replaced). Redirect has no such dependency: the whole page
// navigates to Google and back, and the result is read from Firebase's
// own session afterwards — see googleRedirectResult below.
//
// linkWithRedirect (not signInWithRedirect) is used for an anonymous
// user so they keep the same uid — and therefore the same hearts/
// progress already stored under players/{uid} — instead of starting
// over as a new account.
function signInWithGoogle() {
  const provider = new firebase.auth.GoogleAuthProvider();
  const user = auth.currentUser;
  if (user && user.isAnonymous) {
    // If this Google account turns out to already be registered under a
    // different uid, linkWithRedirect fails with
    // auth/credential-already-in-use only *after* the round trip — this
    // flag tells googleRedirectResult (below) to immediately redirect
    // again as a plain sign-in instead of just giving up.
    sessionStorage.setItem('khoumsub_google_link_pending', '1');
    return user.linkWithRedirect(provider);
  }
  return auth.signInWithRedirect(provider);
}

// Resolves once per page load: the signed-in user if a Google redirect
// just completed, or null if this load has no pending redirect to
// resolve (the normal case). game.js/admin.js use this — instead of a
// return value from signInWithGoogle() itself, since that call
// immediately navigates the page away — to react once the player is
// back from Google.
const googleRedirectResult = (async () => {
  try {
    const result = await auth.getRedirectResult();
    sessionStorage.removeItem('khoumsub_google_link_pending');
    return result ? result.user : null;
  } catch (err) {
    if (err.code === 'auth/credential-already-in-use' && sessionStorage.getItem('khoumsub_google_link_pending')) {
      sessionStorage.removeItem('khoumsub_google_link_pending');
      await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider());
      return null; // page is navigating away again; this value is never used
    }
    throw err;
  }
})();
