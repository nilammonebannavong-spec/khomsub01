// KhoumSub — admin page (add/edit/delete landmarks, questions & answers,
// and payout link/codes). Everything here talks to the same Firebase
// project as the game (js/firebase-init.js), but every write goes through
// an admin* Cloud Function that checks the signed-in account's email against
// an allowlist server-side (functions/index.js's requireAdmin) — the
// ADMIN_EMAILS check below is only a UI convenience so a non-admin sees a
// clear "access denied" instead of a working-looking page that then fails
// on every save; it is not what actually protects the data.

const ADMIN_EMAILS = ['andythehunt2020@gmail.com'];

// ---------- Cloud Function references ----------

const adminUpsertPlace = functions.httpsCallable('adminUpsertPlace');
const adminDeletePlace = functions.httpsCallable('adminDeletePlace');
const adminSetManualKhoumsub = functions.httpsCallable('adminSetManualKhoumsub');
const adminListQuestions = functions.httpsCallable('adminListQuestions');
const adminUpsertQuestion = functions.httpsCallable('adminUpsertQuestion');
const adminDeleteQuestion = functions.httpsCallable('adminDeleteQuestion');
const adminListPayoutCodes = functions.httpsCallable('adminListPayoutCodes');
const adminAddPayoutCode = functions.httpsCallable('adminAddPayoutCode');
const adminUpdatePayoutCode = functions.httpsCallable('adminUpdatePayoutCode');
const adminDeletePayoutCode = functions.httpsCallable('adminDeletePayoutCode');
const adminSeedDefaults = functions.httpsCallable('adminSeedDefaults');
const adminListLockedAccounts = functions.httpsCallable('adminListLockedAccounts');
const adminUnlockAccount = functions.httpsCallable('adminUnlockAccount');
const adminUpdateSettings = functions.httpsCallable('adminUpdateSettings');

// ---------- small helpers ----------

function escapeHtml(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

const adminToastEl = document.getElementById('admin-toast');
function adminToast(msg, ms = 3500) {
  adminToastEl.textContent = msg;
  adminToastEl.classList.add('show');
  clearTimeout(adminToast._t);
  adminToast._t = setTimeout(() => adminToastEl.classList.remove('show'), ms);
}

function errMsg(err, fallback) {
  return (err && err.message) ? err.message : fallback;
}

// ---------- auth gate ----------

const adminGate = document.getElementById('admin-gate');
const adminMain = document.getElementById('admin-main');
const adminAccountArea = document.getElementById('admin-account-area');
const gateTitle = document.getElementById('admin-gate-title');
const gateMsg = document.getElementById('admin-gate-msg');
const adminLoginForm = document.getElementById('admin-login-form');
const adminLoginError = document.getElementById('admin-login-error');

let tabsBooted = false;

auth.onAuthStateChanged(user => {
  if (!user) return; // firebase-init.js's authReady handles anonymous re-sign-in
  const isAdmin = !user.isAnonymous && ADMIN_EMAILS.includes(user.email);
  if (isAdmin) {
    adminGate.classList.add('hidden');
    adminMain.classList.remove('hidden');
    adminAccountArea.innerHTML = `✅ ${escapeHtml(user.email)} <button id="admin-logout-btn" class="logout-btn">Log out</button>`;
    document.getElementById('admin-logout-btn').addEventListener('click', () => auth.signOut());
    if (!tabsBooted) {
      tabsBooted = true;
      bootTabs();
    }
  } else {
    adminGate.classList.remove('hidden');
    adminMain.classList.add('hidden');
    adminAccountArea.textContent = '';
    if (user.isAnonymous) {
      gateTitle.textContent = 'Admin sign-in required';
      gateMsg.textContent = 'Log in with the account that manages this game.';
    } else {
      gateTitle.textContent = 'Access denied';
      gateMsg.textContent = `${user.email} is not an admin account for this game.`;
    }
  }
});

adminLoginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  adminLoginError.textContent = '';
  const username = document.getElementById('admin-username').value;
  const password = document.getElementById('admin-password').value;
  try {
    await loginAccount(username, password);
    // onAuthStateChanged above picks up the new user and unlocks the gate.
  } catch (err) {
    const reason = err && err.details && err.details.reason;
    const code = err && err.code;
    if (reason === 'account-locked') {
      adminLoginError.textContent = '🔒 Account locked after too many failed attempts — ask an admin to unlock it.';
    } else if (reason === 'wrong-password') {
      const n = err.details.remainingAttempts;
      adminLoginError.textContent = `Wrong password (${n} attempt${n === 1 ? '' : 's'} left).`;
    } else if (code === 'functions/not-found') {
      adminLoginError.textContent = 'No account with that username.';
    } else {
      adminLoginError.textContent = 'Could not sign in — please try again.';
    }
  }
});

// ---------- tabs ----------

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('hidden', p.id !== `tab-${tab}`));
}

function bootTabs() {
  loadPlacesTab();
  loadQuestionsTab();
  loadCodesTab();
  loadLockedAccountsTab();
  loadSettingsTab();
}

// ==================== Landmarks ====================

let placesCache = [];

async function loadPlacesTab() {
  const panel = document.getElementById('tab-places');
  panel.innerHTML = `
    <div class="admin-section-header">
      <h2>📍 Landmarks</h2>
      <div>
        <button id="seed-btn" class="admin-btn secondary">🌱 Load starter content</button>
        <button id="add-place-btn" class="admin-btn">+ Add landmark</button>
      </div>
    </div>
    <p class="claim-code-hint" style="text-align:left;">
      "💎 Show" forces a KhoumSub to appear at that landmark for every player, on top of the
      normal random spawns. It disappears again for a player once they answer it — click
      "💎 Showing" to turn it off, then back on, to make it reappear.
    </p>
    <div id="places-form-slot"></div>
    <div id="places-table-slot"></div>
  `;
  document.getElementById('seed-btn').addEventListener('click', handleSeed);
  document.getElementById('add-place-btn').addEventListener('click', () => showPlaceForm(null));
  await refreshPlaces();
}

async function refreshPlaces() {
  const snap = await db.collection('places').get();
  placesCache = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
  renderPlacesTable();
}

function renderPlacesTable() {
  const slot = document.getElementById('places-table-slot');
  if (!slot) return;
  if (placesCache.length === 0) {
    slot.innerHTML = `<div class="admin-empty">No landmarks in the database yet. Click "🌱 Load starter content" to copy in the original 10, or "+ Add landmark" to start fresh.</div>`;
    return;
  }
  slot.innerHTML = `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th></th><th>Name</th><th>id</th><th>lat, lng</th><th class="wrap">Description</th><th></th></tr></thead>
        <tbody>
          ${placesCache.map(p => { const on = !!(p.manualKhoumsub && p.manualKhoumsub.on); return `
            <tr data-id="${escapeHtml(p.id)}">
              <td>${escapeHtml(p.icon || '')}</td>
              <td>${escapeHtml(p.name)}</td>
              <td>${escapeHtml(p.id)}</td>
              <td>${p.lat}, ${p.lng}</td>
              <td class="wrap">${escapeHtml(p.desc || '')}</td>
              <td><div class="admin-row-actions">
                <button class="toggle-khoumsub-btn${on ? ' active' : ''}" data-on="${on}">${on ? '💎 Showing' : '💎 Show'}</button>
                <button class="edit-place-btn">Edit</button><button class="delete-place-btn">Delete</button>
              </div></td>
            </tr>`; }).join('')}
        </tbody>
      </table>
    </div>`;
  slot.querySelectorAll('.toggle-khoumsub-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('tr').dataset.id;
      const nextOn = btn.dataset.on !== 'true';
      btn.disabled = true;
      try {
        await adminSetManualKhoumsub({ id, on: nextOn });
        adminToast(nextOn ? `💎 Forced on at "${id}".` : `Turned off for "${id}".`);
        await refreshPlaces();
      } catch (err) {
        adminToast(`😕 ${errMsg(err, 'Could not update.')}`);
        btn.disabled = false;
      }
    });
  });
  slot.querySelectorAll('.edit-place-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.closest('tr').dataset.id;
      showPlaceForm(placesCache.find(p => p.id === id));
    });
  });
  slot.querySelectorAll('.delete-place-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('tr').dataset.id;
      if (!confirm(`Delete landmark "${id}"? This also deletes its questions on the Questions tab — this cannot be undone.`)) return;
      try {
        await adminDeletePlace({ id });
        adminToast('🗑️ Landmark and its questions deleted.');
        await refreshPlaces();
        await refreshQuestionsData();
      } catch (err) {
        adminToast(`😕 ${errMsg(err, 'Could not delete.')}`);
      }
    });
  });
}

function showPlaceForm(place) {
  const editing = !!place;
  const slot = document.getElementById('places-form-slot');
  slot.innerHTML = `
    <form class="admin-form" id="place-form">
      <h3>${editing ? `Edit ${escapeHtml(place.name)}` : 'Add landmark'}</h3>
      <div class="admin-field">
        <label>id (slug: lowercase letters/digits/underscores — links questions to this place, can't be changed later)</label>
        <input type="text" name="id" value="${editing ? escapeHtml(place.id) : ''}" ${editing ? 'disabled' : ''} required pattern="[a-z0-9_]+">
      </div>
      <div class="admin-field"><label>Name</label><input type="text" name="name" value="${editing ? escapeHtml(place.name) : ''}" required></div>
      <div class="admin-field-row">
        <div class="admin-field"><label>Icon (emoji)</label><input type="text" name="icon" value="${editing ? escapeHtml(place.icon || '') : ''}" required></div>
        <div class="admin-field"><label>Latitude</label><input type="number" step="any" name="lat" value="${editing ? place.lat : ''}" required></div>
        <div class="admin-field"><label>Longitude</label><input type="number" step="any" name="lng" value="${editing ? place.lng : ''}" required></div>
      </div>
      <div class="admin-field"><label>Description</label><textarea name="desc">${editing ? escapeHtml(place.desc || '') : ''}</textarea></div>
      <div class="admin-form-actions">
        <button type="submit" class="admin-btn">💾 Save</button>
        <button type="button" class="admin-btn secondary" id="place-form-cancel">Cancel</button>
      </div>
    </form>`;
  document.getElementById('place-form-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
  document.getElementById('place-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      id: (editing ? place.id : fd.get('id')).trim(),
      name: fd.get('name').trim(),
      icon: fd.get('icon').trim(),
      lat: Number(fd.get('lat')),
      lng: Number(fd.get('lng')),
      desc: fd.get('desc').trim(),
    };
    try {
      await adminUpsertPlace(payload);
      adminToast('✅ Landmark saved.');
      slot.innerHTML = '';
      await refreshPlaces();
      await refreshQuestionsPlaceOptions();
    } catch (err) {
      adminToast(`😕 ${errMsg(err, 'Could not save.')}`);
    }
  });
}

async function handleSeed() {
  try {
    const result = await adminSeedDefaults();
    adminToast(`🌱 Seeded ${result.data.seeded} landmark(s) (already-existing ones were left untouched).`);
    await refreshPlaces();
    await refreshQuestionsData();
  } catch (err) {
    adminToast(`😕 ${errMsg(err, 'Could not seed.')}`);
  }
}

// ==================== Questions & Answers ====================

let questionsCache = { questions: {}, defaults: {} };

async function loadQuestionsTab() {
  const panel = document.getElementById('tab-questions');
  panel.innerHTML = `
    <div class="admin-section-header"><h2>❓ Questions &amp; Answers</h2></div>
    <div class="questions-picker">
      <select id="q-place-select"></select>
      <select id="q-level-select">
        <option value="easy">Easy</option>
        <option value="medium">Medium</option>
        <option value="hard">Hard</option>
      </select>
    </div>
    <div id="q-form-slot"></div>
    <div id="q-overview-slot"></div>
  `;
  document.getElementById('q-place-select').addEventListener('change', renderQuestionForm);
  document.getElementById('q-level-select').addEventListener('change', renderQuestionForm);
  await refreshQuestionsData();
}

async function refreshQuestionsData() {
  const result = await adminListQuestions();
  questionsCache = result.data;
  if (placesCache.length === 0) await refreshPlaces();
  populateQuestionsPlaceSelect();
  renderQuestionForm();
  renderQuestionsOverview();
}

async function refreshQuestionsPlaceOptions() {
  populateQuestionsPlaceSelect();
  renderQuestionsOverview();
}

// Only current landmarks (real places/{id} docs) — a bundled default or a
// leftover questions/{id} override for a landmark that's been deleted
// shouldn't keep showing up here as a ghost entry.
function allPlaceIds() {
  return placesCache.map(p => p.id).sort();
}

function placeLabel(id) {
  const p = placesCache.find(p => p.id === id);
  return p ? `${p.icon || ''} ${p.name}`.trim() : `${id} (no landmark doc yet)`;
}

function populateQuestionsPlaceSelect() {
  const select = document.getElementById('q-place-select');
  if (!select) return;
  const ids = allPlaceIds();
  const prev = select.value;
  select.innerHTML = ids.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(placeLabel(id))}</option>`).join('');
  if (ids.includes(prev)) select.value = prev;
}

// Firestore override wins; falls back to the bundled default for that
// exact place+level — mirrors the merge functions/index.js's
// startQuizAttempt does, so what the admin sees here is what players get.
function effectiveQuestion(placeId, level) {
  const override = questionsCache.questions[placeId] && questionsCache.questions[placeId][level];
  const fallback = questionsCache.defaults[placeId] && questionsCache.defaults[placeId][level];
  return { value: override || fallback || null, isOverridden: !!override };
}

function renderQuestionForm() {
  const slot = document.getElementById('q-form-slot');
  const placeSelect = document.getElementById('q-place-select');
  const levelSelect = document.getElementById('q-level-select');
  if (!slot) return;
  if (!placeSelect || !placeSelect.value) { slot.innerHTML = ''; return; }
  const placeId = placeSelect.value;
  const level = levelSelect.value;
  const { value, isOverridden } = effectiveQuestion(placeId, level);
  const hasDefault = !!(questionsCache.defaults[placeId] && questionsCache.defaults[placeId][level]);
  const statusBadge = !value
    ? '<span class="badge-pill badge-missing">missing</span>'
    : (isOverridden ? '<span class="badge-pill badge-filled">edited</span>' : '<span class="badge-pill badge-claimed">using default</span>');
  const deleteLabel = hasDefault ? '↩️ Delete (revert to default)' : '🗑️ Delete question';

  slot.innerHTML = `
    <form class="admin-form" id="question-form">
      <h3>${escapeHtml(placeLabel(placeId))} — ${escapeHtml(level)} ${statusBadge}</h3>
      <div class="admin-field">
        <label>Question</label>
        <textarea name="q" required>${value ? escapeHtml(value.q) : ''}</textarea>
      </div>
      ${[0, 1, 2, 3].map(i => `
        <div class="admin-option-row">
          <input type="radio" name="correct" value="${i}" ${value && value.correct === i ? 'checked' : ''} required>
          <input type="text" name="option${i}" placeholder="Option ${i + 1}" value="${value ? escapeHtml(value.options[i] || '') : ''}" required>
        </div>`).join('')}
      <div class="claim-code-hint" style="text-align:left;margin:0 0 10px;">Pick the radio button next to the correct answer.</div>
      <div class="admin-form-actions">
        <button type="submit" class="admin-btn">💾 Save</button>
        ${isOverridden ? `<button type="button" class="admin-btn danger" id="question-delete-btn">${deleteLabel}</button>` : ''}
      </div>
    </form>`;

  document.getElementById('question-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      placeId,
      level,
      q: fd.get('q').trim(),
      options: [0, 1, 2, 3].map(i => fd.get(`option${i}`).trim()),
      correct: Number(fd.get('correct')),
    };
    try {
      await adminUpsertQuestion(payload);
      adminToast('✅ Question saved.');
      await refreshQuestionsData();
    } catch (err) {
      adminToast(`😕 ${errMsg(err, 'Could not save.')}`);
    }
  });

  const deleteBtn = document.getElementById('question-delete-btn');
  if (deleteBtn) {
    deleteBtn.addEventListener('click', async () => {
      const confirmMsg = hasDefault
        ? 'Delete your edited question? This reverts it back to the bundled default question.'
        : 'Delete this question? Players will no longer be asked anything at this place/level until you add a new one.';
      if (!confirm(confirmMsg)) return;
      try {
        await adminDeleteQuestion({ placeId, level });
        adminToast(hasDefault ? '↩️ Reverted to default.' : '🗑️ Question deleted.');
        await refreshQuestionsData();
      } catch (err) {
        adminToast(`😕 ${errMsg(err, 'Could not delete.')}`);
      }
    });
  }
}

function renderQuestionsOverview() {
  const slot = document.getElementById('q-overview-slot');
  if (!slot) return;
  const ids = allPlaceIds();
  if (ids.length === 0) {
    slot.innerHTML = `<div class="admin-empty">No landmarks yet — add one (or load starter content) on the Landmarks tab first.</div>`;
    return;
  }
  slot.innerHTML = `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Landmark</th><th>Easy</th><th>Medium</th><th>Hard</th></tr></thead>
        <tbody>
          ${ids.map(id => `
            <tr>
              <td>${escapeHtml(placeLabel(id))}</td>
              ${['easy', 'medium', 'hard'].map(level => {
                const { value, isOverridden } = effectiveQuestion(id, level);
                const label = !value ? '❌ missing' : (isOverridden ? '✏️ edited' : '· default');
                return `<td>${label}</td>`;
              }).join('')}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

// ==================== Link & Code (payout codes) ====================

let codesCache = [];

async function loadCodesTab() {
  const panel = document.getElementById('tab-codes');
  panel.innerHTML = `
    <div class="admin-section-header"><h2>🏦 Link &amp; Code</h2><button id="add-code-btn" class="admin-btn">+ Add code</button></div>
    <div id="codes-form-slot"></div>
    <div id="codes-table-slot"></div>
  `;
  document.getElementById('add-code-btn').addEventListener('click', () => showCodeForm(null));
  await refreshCodes();
}

async function refreshCodes() {
  const result = await adminListPayoutCodes();
  codesCache = result.data.codes;
  renderCodesTable();
}

function renderCodesTable() {
  const slot = document.getElementById('codes-table-slot');
  if (!slot) return;
  if (codesCache.length === 0) {
    slot.innerHTML = `<div class="admin-empty">No payout codes yet. Click "+ Add code" to prepare one.</div>`;
    return;
  }
  slot.innerHTML = `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Bank</th><th>Amount</th><th>Code</th><th class="wrap">Link</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${codesCache.map(c => `
            <tr data-id="${escapeHtml(c.id)}">
              <td>${escapeHtml(c.bankId)}</td>
              <td>${Number(c.amount).toLocaleString('en-US')} Kip</td>
              <td>${escapeHtml(c.code)}</td>
              <td class="wrap">${escapeHtml(c.link)}</td>
              <td><span class="badge-pill badge-${c.status === 'available' ? 'available' : 'claimed'}">${escapeHtml(c.status)}</span></td>
              <td><div class="admin-row-actions"><button class="edit-code-btn">Edit</button><button class="delete-code-btn">Delete</button></div></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  slot.querySelectorAll('.edit-code-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.closest('tr').dataset.id;
      showCodeForm(codesCache.find(c => c.id === id));
    });
  });
  slot.querySelectorAll('.delete-code-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.closest('tr').dataset.id;
      if (!confirm('Delete this payout code? This cannot be undone.')) return;
      try {
        await adminDeletePayoutCode({ id });
        adminToast('🗑️ Code deleted.');
        await refreshCodes();
      } catch (err) {
        adminToast(`😕 ${errMsg(err, 'Could not delete.')}`);
      }
    });
  });
}

function bankOptionsHtml(selectedId) {
  const known = (typeof BANKS !== 'undefined' ? BANKS : []);
  let html = known.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === selectedId ? 'selected' : ''}>${escapeHtml(b.icon || '')} ${escapeHtml(b.name)} (${escapeHtml(b.id)})</option>`).join('');
  if (selectedId && !known.some(b => b.id === selectedId)) {
    html += `<option value="${escapeHtml(selectedId)}" selected>${escapeHtml(selectedId)} (not in js/data.js's BANKS list)</option>`;
  }
  return html;
}

function showCodeForm(codeDoc) {
  const editing = !!codeDoc;
  const slot = document.getElementById('codes-form-slot');
  slot.innerHTML = `
    <form class="admin-form" id="code-form">
      <h3>${editing ? 'Edit payout code' : 'Add payout code'}</h3>
      <div class="admin-field-row">
        <div class="admin-field"><label>Bank</label><select name="bankId">${bankOptionsHtml(editing ? codeDoc.bankId : null)}</select></div>
        <div class="admin-field"><label>Amount (Kip)</label><input type="number" name="amount" value="${editing ? codeDoc.amount : ''}" required min="1"></div>
      </div>
      <div class="admin-field"><label>Claim link</label><input type="url" name="link" value="${editing ? escapeHtml(codeDoc.link) : ''}" required></div>
      <div class="admin-field"><label>Claim code</label><input type="text" name="code" value="${editing ? escapeHtml(codeDoc.code) : ''}" required></div>
      ${editing ? `
      <div class="admin-field"><label>Status</label>
        <select name="status">
          <option value="available" ${codeDoc.status === 'available' ? 'selected' : ''}>available</option>
          <option value="claimed" ${codeDoc.status === 'claimed' ? 'selected' : ''}>claimed</option>
        </select>
      </div>` : ''}
      <div class="admin-form-actions">
        <button type="submit" class="admin-btn">💾 Save</button>
        <button type="button" class="admin-btn secondary" id="code-form-cancel">Cancel</button>
      </div>
    </form>`;
  document.getElementById('code-form-cancel').addEventListener('click', () => { slot.innerHTML = ''; });
  document.getElementById('code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      bankId: fd.get('bankId').trim(),
      amount: Number(fd.get('amount')),
      link: fd.get('link').trim(),
      code: fd.get('code').trim(),
    };
    try {
      if (editing) {
        await adminUpdatePayoutCode({ id: codeDoc.id, ...payload, status: fd.get('status') });
      } else {
        await adminAddPayoutCode(payload);
      }
      adminToast('✅ Code saved.');
      slot.innerHTML = '';
      await refreshCodes();
    } catch (err) {
      adminToast(`😕 ${errMsg(err, 'Could not save.')}`);
    }
  });
}

// ==================== Locked Accounts ====================

let lockedAccountsCache = [];

async function loadLockedAccountsTab() {
  const panel = document.getElementById('tab-locked');
  panel.innerHTML = `
    <div class="admin-section-header"><h2>🔒 Locked Accounts</h2></div>
    <div id="locked-accounts-table-slot"></div>
  `;
  await refreshLockedAccounts();
}

async function refreshLockedAccounts() {
  const result = await adminListLockedAccounts();
  lockedAccountsCache = result.data.accounts;
  renderLockedAccountsTable();
}

function renderLockedAccountsTable() {
  const slot = document.getElementById('locked-accounts-table-slot');
  if (!slot) return;
  if (lockedAccountsCache.length === 0) {
    slot.innerHTML = `<div class="admin-empty">No locked accounts.</div>`;
    return;
  }
  slot.innerHTML = `
    <div class="admin-table-wrap">
      <table class="admin-table">
        <thead><tr><th>Username</th><th>Email</th><th>Failed attempts</th><th></th></tr></thead>
        <tbody>
          ${lockedAccountsCache.map(a => `
            <tr data-username="${escapeHtml(a.username)}">
              <td>${escapeHtml(a.username)}</td>
              <td>${escapeHtml(a.email)}</td>
              <td>${escapeHtml(a.failedAttempts)}</td>
              <td><div class="admin-row-actions"><button class="unlock-account-btn">Unlock</button></div></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  slot.querySelectorAll('.unlock-account-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const username = btn.closest('tr').dataset.username;
      try {
        await adminUnlockAccount({ username });
        adminToast('✅ Account unlocked.');
        await refreshLockedAccounts();
      } catch (err) {
        adminToast(`😕 ${errMsg(err, 'Could not unlock.')}`);
      }
    });
  });
}

// ==================== Settings ====================
// This project's own environment (UAT vs production — see
// js/firebase-init.js) determines which Firestore this reads/writes, so
// toggling it here only ever affects whichever domain the admin is on.

// Mirrors functions/questions.js's LEVEL_MONEY — only used here as the
// display fallback before an admin has ever saved a config/settings.levelMoney
// override; the server is the source of truth for what a win actually pays.
const DEFAULT_LEVEL_MONEY = { easy: 1000, medium: 2000, hard: 5000 };

async function loadSettingsTab() {
  const panel = document.getElementById('tab-settings');
  panel.innerHTML = `
    <div class="admin-section-header"><h2>⚙️ Settings</h2></div>
    <div class="admin-form">
      <div class="admin-field-row" style="align-items:center;">
        <label style="display:flex;align-items:center;gap:8px;">
          <input type="checkbox" id="simulator-toggle">
          🧭 Allow players to use the "Simulate location" button
        </label>
      </div>
      <p class="claim-code-hint" style="text-align:left;">
        When off, players without working real GPS can't play at all (no fallback) —
        this stops anyone from faking their position to reach landmarks they haven't
        actually walked to.
      </p>
    </div>
    <div class="admin-form">
      <h3>💰 Prize amounts (KIP)</h3>
      <form id="level-money-form">
        <div class="admin-field-row">
          <div class="admin-field"><label>Easy</label><input type="number" name="easy" min="1" step="1" required></div>
          <div class="admin-field"><label>Medium</label><input type="number" name="medium" min="1" step="1" required></div>
          <div class="admin-field"><label>Hard</label><input type="number" name="hard" min="1" step="1" required></div>
        </div>
        <div class="admin-form-actions">
          <button type="submit" class="admin-btn">💾 Save amounts</button>
        </div>
      </form>
      <p class="claim-code-hint" style="text-align:left;">
        Paid out when a player answers a KhoumSub of that difficulty correctly.
        Changes only apply to new questions asked after saving — quiz attempts
        already in progress keep the amount they started with.
      </p>
    </div>
  `;

  const doc = await db.collection('config').doc('settings').get();
  const settingsData = doc.exists ? doc.data() : {};

  const toggle = document.getElementById('simulator-toggle');
  toggle.checked = settingsData.simulatorEnabled !== false;
  toggle.addEventListener('change', async () => {
    const next = toggle.checked;
    toggle.disabled = true;
    try {
      await adminUpdateSettings({ simulatorEnabled: next });
      adminToast(next ? '✅ Simulator enabled.' : '✅ Simulator disabled.');
    } catch (err) {
      toggle.checked = !next;
      adminToast(`😕 ${errMsg(err, 'Could not save.')}`);
    } finally {
      toggle.disabled = false;
    }
  });

  const levelMoney = { ...DEFAULT_LEVEL_MONEY, ...(settingsData.levelMoney || {}) };
  const moneyForm = document.getElementById('level-money-form');
  moneyForm.easy.value = levelMoney.easy;
  moneyForm.medium.value = levelMoney.medium;
  moneyForm.hard.value = levelMoney.hard;
  moneyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(moneyForm);
    const payload = {
      easy: Number(fd.get('easy')),
      medium: Number(fd.get('medium')),
      hard: Number(fd.get('hard')),
    };
    const submitBtn = moneyForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    try {
      await adminUpdateSettings({ levelMoney: payload });
      adminToast('✅ Prize amounts saved.');
    } catch (err) {
      adminToast(`😕 ${errMsg(err, 'Could not save.')}`);
    } finally {
      submitBtn.disabled = false;
    }
  });
}
