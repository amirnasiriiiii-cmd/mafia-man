import fs from 'node:fs';

const html = fs.readFileSync('index.html', 'utf8');
const role = fs.readFileSync('functions/mafia-role-manager/index.js', 'utf8');
const social = fs.readFileSync('functions/mafia-social-manager/index.js', 'utf8');
const errors = [];

const requiredIds = [
  'welcome', 'app', 'mainMenu', 'entry', 'game',
  'roomCreationSettings', 'publicRooms', 'players',
  'actionArea', 'chatBox', 'voicePanel', 'adminPanel'
];
for (const id of requiredIds) {
  if (!html.includes('id="' + id + '"') && !html.includes("id='" + id + "'")) {
    errors.push('Missing required UI anchor #' + id);
  }
}

// Runtime-created IDs inside JavaScript are intentionally excluded.
const markupOnly = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
const ids = [...markupOnly.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
const seen = new Set();
const duplicates = new Set();
for (const id of ids) {
  if (seen.has(id)) duplicates.add(id);
  seen.add(id);
}
for (const id of duplicates) errors.push('Duplicate static HTML id: ' + id);

for (const [token, label] of [
  ['mafiaCount', 'automatic mafia role count'],
  ['independentCount', 'automatic independent role count'],
  ['checkWinner', 'winner calculation'],
  ['finalVoting', 'final exit voting phase'],
  ['defense', 'defense phase']
]) {
  if (!role.includes(token)) errors.push('Missing game-engine feature: ' + label);
}

for (const [token, label] of [
  ['createFriendlyRoom', 'friendly room creation'],
  ['createProfessionalRoom', 'professional room creation'],
  ['discardUnjoinedRoom', 'safe cleanup for unjoined rooms'],
  ['getPublicRooms', 'public room discovery']
]) {
  if (!social.includes(token)) errors.push('Missing social backend feature: ' + label);
}

if (errors.length) {
  console.error('MAFIA MAN validation failed:');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('MAFIA MAN structural checks passed.');
console.log('Checked ' + requiredIds.length + ' UI anchors and ' + ids.length + ' static IDs.');
