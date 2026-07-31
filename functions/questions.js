// Game-balance config that isn't part of the admin-editable content (see
// seedContent.js for the starter places/questions, and the `questions`/
// `places` Firestore collections for the live, admin-edited versions).

const LEVELS = ['easy', 'medium', 'hard'];

const LEVEL_MONEY = {
  easy: 1000,
  medium: 2000,
  hard: 5000,
};

module.exports = { LEVELS, LEVEL_MONEY };
