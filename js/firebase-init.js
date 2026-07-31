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
// account. Uses linkWithPopup (not signInWithPopup) so the player keeps
// the same uid — and therefore the same hearts/progress already stored
// under players/{uid} — instead of starting over as a new account.
async function signInWithGoogle() {
  const provider = new firebase.auth.GoogleAuthProvider();
  const user = auth.currentUser;
  if (user && user.isAnonymous) {
    try {
      const result = await user.linkWithPopup(provider);
      return result.user;
    } catch (err) {
      if (err.code === 'auth/credential-already-in-use') {
        // This Google account is already registered under a different
        // uid — sign into that existing account instead. This session's
        // anonymous hearts/progress belong to the old (now orphaned)
        // anonymous uid and won't carry over.
        const result = await auth.signInWithPopup(provider);
        return result.user;
      }
      throw err;
    }
  }
  const result = await auth.signInWithPopup(provider);
  return result.user;
}
