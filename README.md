# KhoumSub

A location-based quiz game set on a real map of Vientiane, Laos. Players
travel to real landmarks, find hidden "KhoumSub" (💎), and answer a
question about that exact place to win Kip. The frontend is a browser
prototype — no build step. Players get one free quiz attempt with no
login screen at all; after that, Google sign-in is required to keep
playing. Hearts, quiz questions (and their answers), and payout codes
are all decided by a real Firebase backend (Firestore + Cloud
Functions) — the browser is never trusted for anything that affects
them. See "Server-authoritative game state" below for exactly how and
why.

## How to run it

The game is a static site (HTML/CSS/JS) — any local web server works.
It cannot be opened directly as a `file://` path because GPS
(`navigator.geolocation`) requires a proper HTTP(S) origin.

```bash
cd KhoumSub
1. run with file index.html
2. npx serve .
# then open the printed http://localhost:.... URL in a browser
```

Any other static server works too (`python -m http.server`, VS Code's
"Live Server" extension, etc.) — just serve the `KhoumSub/` folder.

**To actually go live for real players:** this needs to be hosted over
**HTTPS**. Browsers refuse to grant GPS location access to a page served
over plain HTTP (localhost is a special-cased exception, which is why it
works fine for local testing).

## How the game plays

1. The map shows 10 real Vientiane landmarks. Your position (🧍) tracks
   your device's real GPS.
2. Some landmarks currently have a 💎 KhoumSub or a ⚡ energy pickup —
   both are always visible on the map, wherever they currently are.
3. Get within **120 meters** (adjusted for how accurate your GPS reading
   currently is) and tap the icon. This is deliberately generous so that
   walking along the nearest road is usually enough, even when a
   landmark itself sits back from the street.
4. **💎 KhoumSub** asks a multiple-choice question about *that specific
   landmark* — never generic trivia from somewhere else on the map. Each
   KhoumSub has a difficulty level (Easy/Medium/Hard) with an increasing
   Kip reward.
   - Correct → money is added to your balance, and you can walk through
     a "choose your bank" flow that hands you a real, one-time-use
     claim link + code from the payout backend (see "Payout backend"
     below).
   - Wrong → you lose 1 heart.
5. **⚡ Energy pickup** — walking up to it gives +1 heart, no question
   asked.
6. You start with **10 hearts**. At 0 hearts you can no longer answer
   KhoumSub questions. Hearts regenerate 1 per real hour, or you can
   find an energy pickup to recover faster.
7. A progress counter tracks how many of the 10 landmarks you've
   physically visited.

Hearts live in Firestore, tied to a silent, automatic anonymous sign-in
(no login screen — invisible to the player), so they survive a reload
and can't be edited via `localStorage`. Everything else (visited places,
where 💎/⚡ currently appear on the map, GPS state) is cosmetic and does
live in `localStorage`, per-browser — clearing site data resets that
part, but not your hearts.

You get **one KhoumSub attempt for free** while anonymous. Trying to
open a second one prompts a "Sign in with Google" modal — linking your
anonymous account to a real Google account (same uid, so your hearts
carry over) is what "registering" means here. See "Registration
(Google sign-in)" below.

### No GPS? No problem

If location access is denied, unavailable, or you just want to test
without walking around Vientiane, the banner at the top lets you switch
to **Simulate mode** — click anywhere on the map to set your position
manually. This is also what makes the game testable/demoable from
anywhere in the world.

## Project structure

```
KhoumSub/
├── index.html         Page shell: HUD, GPS banner, map container, modals
├── admin.html          Admin page shell: Google-gated CRUD for landmarks/questions/codes
├── style.css           Visual styling shared by index.html and admin.html
├── admin.css            Extra styling only admin.html needs (tables, forms, tabs)
├── js/
│   ├── firebase-init.js  Connects the page to Firebase, signs in anonymously, Google sign-in
│   ├── data.js            Client-safe content: places (loaded from Firestore), level colors, banks
│   ├── game.js            Game logic: GPS, spawning, rendering, calls to Cloud Functions
│   └── admin.js           Admin page logic: auth gate + CRUD forms/tables, calls the admin* functions
├── functions/
│   ├── index.js       All Cloud Functions incl. admin* ones (server-side only, never shipped to the browser)
│   ├── questions.js   Game-balance config only now (LEVELS, LEVEL_MONEY) — see seedContent.js for content
│   ├── seedContent.js Bundled starter places/questions — fallback + what "Load starter content" copies in
│   └── package.json
├── firestore.rules       Locks players/quizAttempts/winReceipts/payoutCodes/questions to server-only access
├── firebase.json         Firebase CLI project config
├── .firebaserc           Which Firebase project this deploys to
└── README.md          This file
```

- **`data.js`** holds client-safe content — it deliberately does NOT hold questions/answers; see
  `functions/seedContent.js`/the `questions` Firestore collection.
- **`game.js`** is the file you'd edit to change client behavior/UI — it has no
  authority over hearts, quiz answers, or payouts; it just calls the Cloud Functions that do.
- **`admin.js`** never talks to `payoutCodes`/`questions` directly (Firestore rules block that from
  any client) — it goes through the `admin*` Cloud Functions the same as `game.js` goes through
  `startQuizAttempt`/etc.
- **`functions/index.js`**, **`functions/questions.js`**, and **`functions/seedContent.js`** run on
  Firebase's servers, never in the browser — see "Server-authoritative game state" below.

## Admin page

`admin.html` is where you add/edit/delete **landmarks**, **questions &
answers**, and **payout link/codes** without touching code or
redeploying. It's a second static page next to `index.html`, gated to
your Gmail:

1. Open `admin.html` (same server as the game, e.g.
   `http://localhost:PORT/admin.html`).
2. Click **"🔵 Sign in with Google"** and sign in as an account listed
   in `ADMIN_EMAILS` in `functions/index.js` (currently
   `andythehunt2020@gmail.com`) — any other account, or staying
   anonymous, sees "Access denied" instead of the admin tools.
   `js/admin.js` has its own copy of that same list, but that copy is
   only a UI convenience (so a non-admin sees a clear message instead of
   a page that looks like it works and then fails on every save) — the
   real check is server-side in `requireAdmin()`
   (`functions/index.js`), which every `admin*` Cloud Function calls
   first.
3. Three tabs:
   - **📍 Landmarks** — add/edit/delete map pins (`places` collection).
     The database starts empty; click **"🌱 Load starter content"** once
     to copy in the original 10 Vientiane landmarks (and their
     questions) so you have something to edit instead of a blank slate.
     Safe to click more than once — it skips anything that already has a
     Firestore doc, so it never overwrites edits you've already made.
   - **❓ Questions & Answers** — pick a landmark + difficulty, edit the
     question text, the 4 options, and which one is correct (radio
     button). A badge shows whether you're looking at your own edit, the
     bundled default, or nothing at all for that place/level.
     **"↩️ Revert to default"** removes your edit and falls back to the
     bundled default for that exact place/level (or to nothing, if you
     created a brand-new landmark that has no bundled default).
   - **🏦 Link & Code** — add/edit/delete `payoutCodes` documents (bank,
     amount, claim link, claim code, status) — this replaces doing it by
     hand in the Firebase console.
4. New landmarks/questions take effect for players on their next page
   load (the game doesn't live-sync the map while someone's mid-session).

**Nothing here can break the live game.** `startQuizAttempt` merges
Firestore per difficulty level with the bundled `seedContent.js`
defaults (Firestore wins where you've edited, the default fills in
anything you haven't touched yet), and the game client does the same for
landmarks — so a typo, a half-finished edit, or never touching the admin
page at all still leaves the game fully playable. See
"Server-authoritative game state" below for exactly how that merge
works.

## Extending the content

The admin page above is the normal way to add/edit/delete landmarks,
questions, and payout codes — most people won't need anything below
this point. These are the two remaining code-level knobs:

### Change difficulty payouts

Edit `LEVEL_MONEY` in **`functions/questions.js`** (the Kip reward per
level) — redeploy functions after changing it. `LEVELS` in `js/data.js`
is separate and purely cosmetic now (just the label/badge color shown
once a question loads); it doesn't control any amount.

### Add a payout bank

Add an entry to `BANKS` in `data.js`:

```js
{ id: 'bcel', name: 'BCEL One', icon: '🏦' }
```

`id` must match the `bankId` you pick when adding codes for that bank on
the admin page's "Link & Code" tab — that's how a player's bank choice
gets matched to the right pool of codes. `BANKS` also feeds the bank
dropdown on that tab (via `js/data.js`, which `admin.html` loads too).

### Tune the game feel

Most of these live at the top of `js/game.js`:

| Constant | Meaning |
|---|---|
| `MAX_SCORE` | Max hearts (also the starting amount) — cosmetic copy, must match `functions/index.js`'s `MAX_SCORE` |
| `REGEN_MS` | Time to regenerate 1 heart — cosmetic copy, must match `functions/index.js`'s `REGEN_MS` |
| `KHOUMSUB_TARGET_COUNT` | How many KhoumSub are active on the map at once |
| `PROXIMITY_RADIUS_M` | Base distance (meters) needed to interact with a spot |
| `MAX_ACCURACY_ALLOWANCE_M` | Extra slack added on top of the radius when your device's GPS accuracy is poor |

`MAX_SCORE` and `REGEN_MS` are **deliberately duplicated** in
`functions/index.js` — the copy in `game.js` is only used to draw the
hearts bar and countdown between server syncs; the one in
`functions/index.js` is what's actually enforced. If you change the
real (server) values, update `game.js`'s copies to match or the display
will drift out of sync with reality. `ATTEMPT_TTL_MS`, `RECEIPT_TTL_MS`,
`ENERGY_COOLDOWN_MS` (how long you have to answer a started quiz,
claim a win, and how often energy pickups can be collected), and
`FREE_ANONYMOUS_ATTEMPTS` (quiz attempts allowed before Google sign-in
is required — see "Registration (Google sign-in)" below) live only in
`functions/index.js`.

## Server-authoritative game state

Early versions of this project kept hearts and the quiz answer key in
the browser — which meant editing `localStorage` could give infinite
hearts, and anyone could read the answer key straight out of the page's
JS source. Both are now impossible, along with a third issue (calling
the payout function directly with no real win). Here's how:

**Anonymous identity.** On load, the browser silently signs in via
Firebase Anonymous Auth (`js/firebase-init.js`) — no login screen, no
password, invisible to the player. This gives every Cloud Function call
a real `request.auth.uid` that the client cannot forge, which is what
the rest of this relies on.

**Registration (Google sign-in).** `startQuizAttempt` (in
`functions/index.js`) checks `request.auth.token.firebase.sign_in_provider`
and counts attempts in `freeAttemptsUsed` on the player doc. An
anonymous player gets `FREE_ANONYMOUS_ATTEMPTS` (currently 1) quiz
attempts; the next one is rejected with a `permission-denied` error
carrying `{ reason: 'registration-required' }`, which `game.js` catches
to show the "Sign in with Google" modal instead of a generic error
toast. `signInWithGoogle()` (`js/firebase-init.js`) calls
`linkWithPopup`, not `signInWithPopup` — this upgrades the *same*
anonymous account to a real Google-backed one (same `uid`), so hearts
and progress already earned carry over instead of resetting. If that
Google account is already linked to a different (older) uid elsewhere,
linking fails with `auth/credential-already-in-use` and the client
falls back to `signInWithPopup`, signing into that existing account
instead — in that one case, this session's anonymous progress is left
behind on the orphaned uid. This check only gates `startQuizAttempt`
(answering questions for money); energy pickups and map browsing stay
free indefinitely.

**One-time setup required:** Google must be enabled as a sign-in
provider for this project in the Firebase console (**Build →
Authentication → Sign-in method → Google**) before `signInWithGoogle()`
will work — it is not something `firebase deploy` turns on for you.

**Returning members.** A "🔵 Login with Google" button lives in the HUD
at all times (`#account-btn` in `index.html`), not just when the free
attempt runs out — a registered player on a new device/browser (where
they're currently anonymous again) can tap it to sign straight into
their existing account instead of burning a free attempt first. It
calls the same `signInWithGoogle()`, so the outcome depends on whether
this browser's anonymous account has ever been linked to that Google
account before:
- **Never linked anywhere** → `linkWithPopup` succeeds, turning this
  session's anonymous progress into their permanent account.
- **Already linked on another device** → `linkWithPopup` fails with
  `auth/credential-already-in-use`, and the fallback `signInWithPopup`
  signs them into that existing account/uid instead — this device's
  local anonymous progress (if any) is abandoned in favor of their real
  one. `game.js` re-subscribes the hearts listener to the new uid when
  this happens (see the `auth.onAuthStateChanged` block), since it can
  land on a different uid than the page started with.

Once signed in, the button shows their name/email and is disabled —
there's no sign-out affordance yet (not asked for).

**Hearts** live in a `players/{uid}` Firestore document. `firestore.rules`
lets a player *read* their own doc (so the HUD can show it live) but
never *write* it — only `getPlayerState`/`startQuizAttempt`/
`submitQuizAnswer`/`collectEnergy` (all in `functions/index.js`, running
with Admin SDK privileges) can change it. Regeneration is computed lazily
whenever one of those functions touches the doc, comparing against the
stored `lastRegenTs` — there's no cron job.

**Quiz questions and answers** never reach the browser together, and
never lived in `js/data.js`. `startQuizAttempt({ placeId })` reads the
`questions/{placeId}` Firestore doc (admin-edited, if it exists — see
"Admin page" above) merged per difficulty level with the bundled
`seedContent.js` default, **picks a level randomly, server-side** from
whichever levels actually have a question (never trust a level the
client asks for, or a player could always request "hard" for the
biggest payout), and sends the client only `{ question, options }` —
never the correct index. It also writes a `quizAttempts/{attemptId}` doc
(no client access at all) recording the real answer. `submitQuizAnswer({
attemptId, selectedIndex })` compares against that stored answer,
deducts a heart on a miss, and — on a hit — writes a `winReceipts/{id}`
doc instead of anything the client controls.

**Claiming a payout** requires that receipt. See below — `claimPayoutCode`
now checks for a valid, unused, unexpired receipt for the exact player +
amount before it'll even look at the code pool, so calling it cold (e.g.
from the browser console) with no real win fails immediately.

**What's still client-side, and why that's fine:** which map tiles show
a 💎/⚡ icon, and GPS proximity, both stay in `game.js`/`localStorage`.
Neither is trusted for anything — spawn location is purely cosmetic (the
real difficulty is rolled independently when you actually open one), and
proximity just gates *when the client bothers to ask* the server for a
question; the server would refuse anyway if you had 0 hearts, regardless
of what the map shows. The landmark list itself (`places` collection —
names/coordinates/icons, not questions) *is* a public Firestore read
(see `firestore.rules`), unlike everything else in this section — there's
nothing secret about where a pin sits on the map.

## Payout backend (Firebase)

Winning a KhoumSub doesn't generate a link/code out of thin air —
it's fetched from a real, pre-prepared pool in Firestore, and only
released against a valid win receipt (see above).

**Data model** — a `payoutCodes` collection, one document per prepared
code:

| field | meaning |
|---|---|
| `bankId` | which bank this code is for, e.g. `"ldb"` — must match an `id` in `BANKS` |
| `amount` | Kip amount this code is valid for — must exactly match a value in `LEVELS` (1000 / 2000 / 5000) |
| `link` | the app deep link you prepared |
| `code` | the claim code you prepared |
| `status` | `"available"` or `"claimed"` |
| `claimedBy` | set automatically when claimed |
| `claimedAt` | set automatically when claimed |

**Adding codes as the admin:** use the "🏦 Link & Code" tab on
`admin.html` (see "Admin page" above) — fill in the bank, amount, claim
link, and claim code; it's created with `status: 'available'`. Repeat to
build up a stockpile — each one can only ever be handed to one player.
The Firebase console's **Build → Firestore Database → Data** tab still
works too if you ever need it (it uses your project owner permissions,
bypassing `firestore.rules` the same way the Admin SDK does) — the admin
page is just the normal way now.

**How a claim works:** when a player picks a bank to cash out to, the
game calls the `claimPayoutCode` Cloud Function
(`functions/index.js`) with the bank and amount. That function first
requires a matching, unused `winReceipts` doc for that exact player and
amount (minted only by a real correct answer — see "Server-authoritative
game state" above); without one it fails immediately. If a valid receipt
exists, it atomically finds one `available` document matching that
bank/amount inside a Firestore transaction, consumes the receipt, flips
the code to `claimed`, and returns its `link`/`code` to the player. If
two players win at the same instant, the transaction guarantees only one
of them gets any given code.

**Why the browser can never touch this collection directly:**
`firestore.rules` blocks all client reads/writes to `payoutCodes`. If a
player's browser could read the collection itself, it could see every
prepared code (including other players' unclaimed ones) or mark one
"claimed" without a Cloud Function ever verifying anything. The Firebase
console bypasses these rules (it uses your project owner permissions
instead), so admin edits through the console still work fine.

**Redeploying after changes:**

```bash
firebase deploy --only functions,firestore:rules
```

## Known limitations / what's still a placeholder

As of the server-authoritative rework above, hearts can no longer be
edited via `localStorage`, quiz answers never reach the browser, and
`claimPayoutCode` can no longer be called cold without a real win. What's
still open:

- **The bank app side isn't real.** The game hands out a genuine,
  one-time-use link + code from Firestore, but nothing on the LDB TRUST
  app actually recognizes that code yet — that integration is with the
  bank, outside this project's control.
- **Landmark coordinates are approximate**, from general map knowledge,
  not verified on the ground. Double-check them against the real
  locations before relying on proximity detection being accurate — a pin
  off by 100m will make KhoumSub feel like it's in the wrong spot.
- **No anti-spam/anti-bot protection.** Anonymous auth stops answer
  cheating and heart tampering, but nothing stops a script from calling
  `startQuizAttempt` / `submitQuizAnswer` in a fast loop with random
  guesses to farm win receipts (still bounded by the 10-heart budget and
  1-hour regen, so it's slow, but it's not zero). [Firebase App
  Check](https://firebase.google.com/docs/app-check) is the standard
  tool for this — worth adding before real money is at stake at any
  meaningful scale.
- **`collectEnergy` isn't tied to a specific pickup.** It's a simple
  per-player cooldown (see `ENERGY_COOLDOWN_MS` in `functions/index.js`),
  not a check against a real "is there actually an energy pickup at this
  spot" spawn record server-side — spawn location for both 💎 and ⚡ is
  cosmetic/client-side. This is a much smaller gap than the original
  three (low stakes: at most it lets someone collect a heart slightly
  off from where the map visually showed one), but worth knowing about.

## Dev/testing helpers

- **Simulate mode** (see above) lets you test the whole GPS-proximity
  flow without leaving your desk.
