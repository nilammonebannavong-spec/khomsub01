// Bundled starter content — the game's original 10 Vientiane landmarks and
// their questions, kept here so the live game always has *something* to
// serve even before the admin ever opens the admin page. Two things read
// this file:
//   1. startQuizAttempt/getPublicPlaces fall back to this when Firestore's
//      `places`/`questions` collections don't have an entry yet — editing
//      a place in the admin page overrides its Firestore doc, but never
//      breaks the ones nobody has touched.
//   2. adminSeedDefaults copies this into Firestore on demand, so the admin
//      page has something to edit instead of a blank slate.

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

const DEFAULT_QUESTIONS = {
  patuxai: {
    easy:   { q: 'What does Patuxai commemorate?', options: ['The founding of Buddhism in Laos', 'The end of the Vietnam War', "Laos's independence from France", 'The founding of Vientiane'], correct: 2 },
    medium: { q: "Patuxai is often nicknamed the 'vertical runway.' Why?", options: ['It was built directly on top of an old runway', 'It was partly built with cement donated by the US for an airport runway', 'Pilots use it to navigate', 'It is shaped like an airplane'], correct: 1 },
    hard:   { q: 'In what decade was Patuxai built?', options: ['1980s', '1960s', '2000s', '1930s'], correct: 1 },
  },
  thatluang: {
    easy:   { q: 'Pha That Luang appears on which important Lao national symbol?', options: ['The license plate', 'The national emblem', "The passport's photo page", "The national flag's stripes"], correct: 1 },
    medium: { q: 'Who is credited with rebuilding Pha That Luang into its current form in 1566?', options: ['King Fa Ngum', 'King Anouvong', 'King Setthathirath', 'King Sisavang Vong'], correct: 2 },
    hard:   { q: 'Legend says Pha That Luang was originally built in the 3rd century BC to enshrine a relic of whom?', options: ['Emperor Ashoka', 'The Buddha', 'A Khmer god-king', 'King Setthathirath'], correct: 1 },
  },
  wat_sisaket: {
    easy:   { q: 'Wat Sisaket is famous for containing thousands of small what?', options: ['Musical instruments', 'Buddha images', 'Gold coins', 'Elephant carvings'], correct: 1 },
    medium: { q: 'Why is Wat Sisaket believed to have survived the 1828 Siamese sacking of Vientiane, unlike most other temples?', options: ['It stood outside the city walls', 'Its Siamese-influenced architectural style spared it', 'The Siamese king was born there', 'It was buried underground'], correct: 1 },
    hard:   { q: 'In what year was Wat Sisaket built?', options: ['1893', '1818', '1560', '1975'], correct: 1 },
  },
  ho_phra_keo: {
    easy:   { q: 'What famous statue did Wat Ho Phra Keo originally house?', options: ['The Golden Buddha of Wat Traimit', 'The Emerald Buddha', 'The Buddha of Luang Prabang', 'The Reclining Buddha'], correct: 1 },
    medium: { q: 'Today, Wat Ho Phra Keo mainly functions as what?', options: ['A public market', 'A royal palace', 'A museum of religious art', 'A working monastery'], correct: 2 },
    hard:   { q: 'In what year did Siam seize the Emerald Buddha from Vientiane, taking it to what is now Bangkok?', options: ['1975', '1779', '1893', '1566'], correct: 1 },
  },
  talat_sao: {
    easy:   { q: 'What can you typically shop for at Talat Sao?', options: ['Only rice', 'Gold, textiles, clothes & electronics', 'Only antiques', 'Only fresh seafood'], correct: 1 },
    medium: { q: 'What modern shopping building was constructed right next to the original Talat Sao market?', options: ['COPE Centre', 'Talat Sao Mall', 'Lao National Museum', 'Patuxai'], correct: 1 },
    hard:   { q: "What does 'Talat Sao' translate to in English?", options: ['River Market', 'Night Market', 'Morning Market', 'Gold Market'], correct: 2 },
  },
  chao_anouvong: {
    easy:   { q: 'Chao Anouvong Park sits along the banks of which river?', options: ['The Nam Ou', 'The Mekong', 'The Chao Phraya', 'The Nam Ngum'], correct: 1 },
    medium: { q: 'The statue in Chao Anouvong Park honors a king remembered mainly for what?', options: ['Founding Vientiane', 'Building Pha That Luang', 'Leading a rebellion against Siamese rule', 'Signing independence from France'], correct: 2 },
    hard:   { q: "Chao Anouvong's rebellion against Siam took place in which years?", options: ['1953-1954', '1826-1828', '1975-1976', '1893-1895'], correct: 1 },
  },
  cope: {
    easy:   { q: 'What does the COPE Visitor Centre mainly focus on?', options: ['Textile weaving', 'UXO survivors & prosthetics', 'Wildlife conservation', 'Cooking classes'], correct: 1 },
    medium: { q: 'COPE primarily helps people affected by what?', options: ['Workplace injuries only', 'Unexploded ordnance (UXO)', 'Traffic accidents only', 'Natural disasters only'], correct: 1 },
    hard:   { q: 'Laos holds a grim record connected to bombing during the Vietnam War era. What is it?', options: ['Most UN peacekeeping missions hosted', 'Most heavily bombed country per capita in history', 'First country bombed with nuclear weapons', 'Longest ceasefire in history'], correct: 1 },
  },
  buddha_park: {
    easy:   { q: 'Buddha Park features a giant statue of the Buddha in what pose?', options: ['Sitting on a throne', 'Reclining', 'Dancing', 'Standing on one leg'], correct: 1 },
    medium: { q: 'Buddha Park blends Buddhist imagery with which other religious tradition?', options: ['Shinto', 'Hindu', 'Taoist', 'Confucian'], correct: 1 },
    hard:   { q: 'The pumpkin-shaped dome in Buddha Park, which visitors can climb through, is said to represent which three realms?', options: ['Water, Fire, and Air', 'Past, Present, and Future', 'Hell, Earth, and Heaven', 'Youth, Adulthood, and Old age'], correct: 2 },
  },
  vientiane_center: {
    easy:   { q: 'Vientiane Center is best described as what kind of place?', options: ['A UXO museum', 'A modern shopping mall', 'An ancient temple', 'A royal palace'], correct: 1 },
    medium: { q: 'Around what decade did Vientiane Center, a major modern mall, open to the public?', options: ['1930s', '2010s', '1980s', '1960s'], correct: 1 },
    hard:   { q: 'Vientiane Center sits close to which landmark feature of the city?', options: ['Buddha Park', 'The old airport runway', 'The Mekong River', 'Pha That Luang'], correct: 2 },
  },
  national_museum: {
    easy:   { q: "The Lao National Museum's building was originally constructed during which era?", options: ['The Lan Xang Kingdom era', 'The French colonial era', 'The post-1975 modern era', 'The Khmer Empire era'], correct: 1 },
    medium: { q: 'Alongside prehistory, what major historical period do exhibits at the Lao National Museum especially cover?', options: ['Only royal weddings', 'French colonial rule and the revolutionary struggle', 'Only dinosaurs', 'Only Buddhist art'], correct: 1 },
    hard:   { q: "What major political event, covered in the museum's exhibits, took place in Laos in 1975?", options: ['First general election', 'Founding of the Lao PDR', 'Signing of the Mekong treaty', 'Independence from France'], correct: 1 },
  },
};

module.exports = { DEFAULT_PLACES, DEFAULT_QUESTIONS };
