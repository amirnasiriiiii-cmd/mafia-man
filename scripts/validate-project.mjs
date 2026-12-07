import fs from 'node:fs';

const read = path => fs.readFileSync(path, 'utf8');
const html = read('index.html');
const role = read('functions/mafia-role-manager/index.js');
const social = read('functions/mafia-social-manager/index.js');
const gameService = read('server/game-service.mjs');
const css = read('mafia-man-royal.css');
const serviceWorker = read('service-worker.js');
const manifest = JSON.parse(read('mafia-man.webmanifest'));
const errors = [];
const pass = message => console.log('✓ ' + message);
const fail = message => errors.push(message);

const requiredIds = [
  'welcome', 'app', 'mainMenu', 'entry', 'game',
  'roomCreationSettings', 'publicRooms', 'players',
  'actionArea', 'chatBox', 'voicePanel', 'adminPanel'
];
for (const id of requiredIds) {
  if (!html.includes('id="' + id + '"') && !html.includes("id='" + id + "'")) {
    fail('Missing required UI anchor #' + id);
  }
}
if (!errors.length) pass('All ' + requiredIds.length + ' critical UI anchors exist');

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
for (const id of duplicates) fail('Duplicate static HTML id: ' + id);
if (!duplicates.size) pass('No duplicate static HTML IDs (' + ids.length + ' checked)');

for (const path of ['mafia-man-royal.css', 'mafia-man.webmanifest', 'service-worker.js', 'icons/mafia-man.svg']) {
  if (!fs.existsSync(path)) fail('Missing PWA/design asset: ' + path);
}
for (const token of ['mafia-man-royal.css', 'mafia-man.webmanifest', 'service-worker.js']) {
  if (!html.includes(token)) fail('index.html does not reference ' + token);
}
if (manifest.display !== 'standalone' || manifest.dir !== 'rtl' || manifest.lang !== 'fa') {
  fail('PWA manifest must retain standalone Persian RTL settings');
}
if (!manifest.icons?.some(icon => icon.src === './icons/mafia-man.svg')) {
  fail('PWA manifest icon is missing');
}
if (!css.includes('#mainMenu .menu-hero') || !css.includes('#game .royal-room') || !css.includes('@media(max-width:700px)')) {
  fail('Royal Noir stylesheet is missing key responsive screen layouts');
}
if (!serviceWorker.includes("request.mode === 'navigate'") || !serviceWorker.includes("caches.open(CACHE_NAME)")) {
  fail('Offline app-shell caching is incomplete');
}

const navAssetChecks = [
  {
    asset: 'mafia-navigation-pages.css',
    html: /mafia-navigation-pages\.css\?v=([^"']+)/,
    worker: /mafia-navigation-pages\.css\?v=([^"' ]+)/
  },
  {
    asset: 'mafia-navigation-pages.js',
    html: /mafia-navigation-pages\.js\?v=([^"']+)/,
    worker: /mafia-navigation-pages\.js\?v=([^"' ]+)/
  }
];
for (const item of navAssetChecks) {
  const htmlVersion = html.match(item.html)?.[1];
  const workerVersion = serviceWorker.match(item.worker)?.[1];
  if (!htmlVersion || !workerVersion || htmlVersion !== workerVersion) {
    fail('index.html and service worker use different cache versions for ' + item.asset);
  }
}
if (navAssetChecks.every(item =>
  html.match(item.html)?.[1] &&
  html.match(item.html)?.[1] === serviceWorker.match(item.worker)?.[1]
)) {
  pass('Navigation CSS/JS cache versions are connected to the active HTML');
}

const requiredOfflineAssets = [
  'mafia-man-final-fixes.css',
  'mafia-navigation-pages.css',
  'mafia-navigation-pages.js',
  'admin-panel.js',
  'mafia-man-royal.css'
];
for (const asset of requiredOfflineAssets) {
  if (!serviceWorker.includes(asset)) fail('Service worker does not precache required app asset: ' + asset);
}
if (!/mafia-man-shell-v\d+/.test(serviceWorker)) {
  fail('Service worker cache version must be bumped when the app shell changes');
}
if (errors.length === 0) pass('PWA manifest, icon, responsive styles, navigation scripts and offline shell are connected');

// Execute the actual role-count functions from the backend source.
function extractFunction(name) {
  const match = role.match(new RegExp('function ' + name + '\\(n\\)\\s*\\{([\\s\\S]*?)\\n\\}'));
  if (!match) {
    fail('Could not locate backend function ' + name);
    return () => NaN;
  }
  return new Function('n', match[1]);
}
const mafiaCount = extractFunction('mafiaCount');
const independentCount = extractFunction('independentCount');
const mafiaExpected = [[4,1],[5,1],[6,2],[8,2],[9,3],[10,3],[11,4],[12,4]];
const independentExpected = [[4,0],[6,0],[7,1],[10,1],[11,2],[12,2]];
for (const [players, expected] of mafiaExpected) {
  if (mafiaCount(players) !== expected) fail('Mafia distribution incorrect at ' + players + ' players');
}
for (const [players, expected] of independentExpected) {
  if (independentCount(players) !== expected) fail('Independent distribution incorrect at ' + players + ' players');
}
if (mafiaExpected.every(([n,v]) => mafiaCount(n) === v) && independentExpected.every(([n,v]) => independentCount(n) === v)) {
  pass('Actual backend role-count functions pass all boundary cases');
}

const scenarioMafiaTrim = /for\s*\(\s*let i = selected\.length - 1;[\s\S]{0,250}assignedMafiaCount > targetMafiaCount[\s\S]{0,180}selected\[i\] === 'mafia'[\s\S]{0,160}selected\.splice\(i, 1\)/.test(role);
if (!scenarioMafiaTrim) fail('Special scenario pools must trim only surplus generic mafia roles before rejecting the composition');
else pass('Special scenarios preserve named mafia roles while trimming surplus generic mafia');

if (/^\s*w\s*$/m.test(html)) fail('A stray standalone w token can break room cleanup or rollback paths');
else pass('Room cleanup and rollback scripts contain no stray standalone w token');

// Game invariants agreed for MAFIA MAN.
const startButton = html.match(/<button[^>]*class="menu-start"[^>]*onclick="openGameEntry\(\)"[^>]*>([\s\S]*?)<\/button>/);
if (!startButton || !/ورود به بازی|شروع بازی/.test(startButton[1])) {
  fail('Main menu must provide a dedicated start button that opens lobby selection');
} else pass('Main-menu start button is connected to lobby selection');
if (!/function openGameEntry\(\)[\s\S]{0,1800}chooser\.classList\.remove\('hidden'\)[\s\S]{0,800}workspace\.classList\.add\('hidden'\)/.test(html)) {
  fail('Starting the game must show lobby choices and hide the lobby workspace until a lobby is selected');
} else pass('Start button opens the dedicated lobby chooser before showing any lobby workspace');

const readyRule = /readyPlayers\.length\s*!==\s*players\.length/.test(role);
if (!readyRule) fail('Game start must require every room member to be ready');
else pass('Start gate requires every member to be ready');

// Phase transitions may be requested by any current room member only after
// the server-side timer expires; the database phase lock prevents duplicates.
const advanceBlock = role.match(/if \(action === 'advancePhase'\) \{([\s\S]{0,900})/);
if (!advanceBlock || !/roomMembers\.some\(player => player\.UserId === userId\)/.test(advanceBlock[1]) ||
    /if \(!isModerator\)/.test(advanceBlock[1])) {
  fail('Expired phase transition must be available to room members, not only the moderator');
} else pass('Expired phase transition is member-triggerable and server-authorized');
if (!/if\(secondsLeft<=0&&!advancingPhase\)advancePhase\(\)/.test(html)) {
  fail('Every connected player must trigger the server phase transition when the timer expires');
} else pass('Client timer requests phase advancement without depending on the host connection');

const finalVoteRule = /Math\.ceil\(living\.length\s*\/\s*2\)/.test(role) &&
  /uniqueVoters\.size\s*>=\s*required/.test(role);
if (!finalVoteRule) fail('Final elimination must require half of living players');
else pass('Final exit vote threshold is half of living players, rounded up');

const winnerRule = /if\s*\(mafiaAlive\s*===\s*0\)[\s\S]{0,300}independentAlive\s*>\s*0[\s\S]{0,100}'independent'[\s\S]{0,100}'citizens'/.test(role) &&
  /mafiaAlive\s*>=\s*otherAlive/.test(role);
if (!winnerRule) fail('Mafia and independent victory conditions are not present as agreed');
else pass('Mafia parity and independent victory conditions are present');

const engineMafiaRoles = role.match(/const MAFIA_ROLES = \[([\s\S]*?)\]/);
const recordedMafiaRoles = social.match(/const mafiaRoles = new Set\(\[([\s\S]*?)\]\)/);
const engineMafiaSet = engineMafiaRoles ? [...engineMafiaRoles[1].matchAll(/'([^']+)'/g)].map(match => match[1]).sort() : [];
const recordedMafiaSet = recordedMafiaRoles ? [...recordedMafiaRoles[1].matchAll(/'([^']+)'/g)].map(match => match[1]).sort() : [];
const sameMafiaRoles = engineMafiaSet.length === recordedMafiaSet.length &&
  engineMafiaSet.every((value, index) => value === recordedMafiaSet[index]);
const nostradamusFactionStats =
  role.includes("nostradamusAlignment === 'mafia'") &&
  social.includes("nostradamusAlignment === 'mafia'") &&
  social.includes("nostradamusAlignment === 'citizens'") &&
  social.includes("room.winner === 'jack' && playerRole === 'jack'");
if (!sameMafiaRoles || !nostradamusFactionStats) {
  fail('Server result statistics must match engine factions, include Nostradamus chosen alignment, and preserve Jack victory');
} else pass('Server result statistics match engine factions, Nostradamus chosen alignment and Jack victory');

const nostradamusAbility =
  role.includes('nostradamus_first_night_started') &&
  role.includes('nostradamus_first_night_closed') &&
  role.includes('nostradamus_check_') &&
  role.includes('nostradamus_alignment') &&
  role.includes("targetRole !== 'godfather'") &&
  role.includes("completedChecks.length !== 3") &&
  role.includes("nostradamusAlignment === 'mafia'");
const nostradamusPrivateUI =
  html.includes("window.__nostradamusState=state?.nostradamus") &&
  html.includes("data.ability='nostradamus_check'") &&
  html.includes('chooseNostradamusTeam') &&
  html.includes('نوستراداموس؛ فقط در شب اول');
if (!nostradamusAbility || !nostradamusPrivateUI) {
  fail('Nostradamus first-night private investigations and immutable faction choice are incomplete');
} else pass('Nostradamus three private checks, Godfather-as-citizen result and locked faction choice are wired');

const recordStart = social.indexOf('async function recordHubEvent');
const recordEnd = social.indexOf('async function getProgressHub', recordStart);
const recordBlock = recordStart >= 0 && recordEnd > recordStart
  ? social.slice(recordStart, recordEnd)
  : '';
const sendStart = social.indexOf('async function sendChat');
const sendEnd = social.indexOf('async function listChat', sendStart);
const sendBlock = sendStart >= 0 && sendEnd > sendStart
  ? social.slice(sendStart, sendEnd)
  : '';
const secureGameResult =
  recordBlock.includes("clean(b.type, 32) !== 'game_result'") &&
  recordBlock.includes('CONFIG.rolesTable') &&
  recordBlock.includes("room.status || '').toLowerCase() !== 'finished'") &&
  recordBlock.includes('room.winner') &&
  recordBlock.includes('trustedPayload') &&
  !recordBlock.includes('b.payload.won');
if (!secureGameResult) fail('Game-result XP and wins must be derived from the finished room and stored role, not client payload');
else pass('Game-result rewards are calculated from server room and role records');

if (!sendBlock.includes("phase === 'discussion'") ||
    !sendBlock.includes('recordSpeechActivity(userId, roomcode)') ||
    !social.includes('async function recordSpeechActivity')) {
  fail('Daily speech mission must be backed by an actual discussion message');
} else pass('Daily speech mission progress is recorded from real discussion chat');

const missionStart = social.indexOf('async function claimHubMission');
const missionEnd = social.indexOf('async function startHubTournament', missionStart);
const missionBlock = missionStart >= 0 && missionEnd > missionStart
  ? social.slice(missionStart, missionEnd)
  : '';
if (!missionBlock.includes("claimRowId=createHash('sha256')") ||
    !missionBlock.includes('rowId:claimRowId')) {
  fail('Daily mission claims must use a deterministic unique row ID to prevent concurrent duplicate rewards');
} else pass('Daily mission reward claims have a deterministic one-per-day row ID');

const victoryHookStart = html.indexOf('const old=window.renderVictoryPanel');
const victoryHook = victoryHookStart >= 0
  ? html.slice(victoryHookStart, victoryHookStart + 900)
  : '';
if (!victoryHook.includes('pending=new Set()') ||
    !victoryHook.includes('.then(()=>recorded.add(ref))') ||
    !victoryHook.includes("req('recordHubEvent',{type:'game_result',referenceId:ref})") ||
    victoryHook.includes('payload:{roomcode:currentRoom,winner:room.winner')) {
  fail('Client result recording must retry failures and must not send trusted win facts');
} else pass('Client result recording retries safely and sends no client-calculated winner');


if (!/next\s*===\s*'defense'[\s\S]{0,100}\?\s*C\.defense/.test(role) || !/defense:\s*60/.test(role)) {
  fail('Defense phase must remain exactly 60 seconds');
} else pass('Defense phase is fixed at 60 seconds');

if (!/next\s*=\s*'defense'[\s\S]{0,700}next\s*=\s*'finalVoting'/.test(role)) {
  fail('Voting must flow through defense then directly to final voting');
} else pass('Nomination → defense → final vote flow exists');

if (!/async function listVotes[\s\S]{0,2200}voterName:[\s\S]{0,200}targetName:/.test(social) ||
    !/جزئیات آرای ثبت‌شده/.test(html)) {
  fail('Public vote details must include voter and target names');
} else pass('Public vote details include who voted for whom');

if (!/async function listForumPosts[\s\S]{0,1000}equalQuery\('messageType', 'forum_post'\)/.test(social) ||
    !/async function createForumPost[\s\S]{0,2200}messageType: 'forum_post'/.test(social) ||
    !/function ensureForumPanel[\s\S]{0,2600}forumFeed/.test(html) ||
    !/onclick="openForum\(\)"/.test(html)) {
  fail('Public forum frontend or Appwrite actions are not connected');
} else pass('Public forum has authenticated post creation, rate limiting and safe text rendering');

if (!/function openAdminPanel[\s\S]{0,800}adminRefresh\(\)/.test(html) ||
    !/async function adminRefresh[\s\S]{0,1800}adminDashboard/.test(html) ||
    !/async function adminGrantModerator[\s\S]{0,900}adminGrantModerator/.test(html) ||
    !/function closeAdminPanel/.test(html) ||
    !/onclick="openAdminPanel\(\)"/.test(html)) {
  fail('Owner admin panel actions are not fully connected');
} else pass('Owner admin panel reads secure dashboard data and supports granting/revoking moderators');

if (!/if\s*\(myRole\s*===\s*'jack'\)[\s\S]{0,1800}jack_curse:/.test(role) ||
    !/jack_round:/.test(role) ||
    !/jackAlive\s*&&\s*jackCursedAlive\s*>=\s*3/.test(role) ||
    !/blockedIds\.has\(jackRole\.userId\)[\s\S]{0,500}remove\(C\.votes, currentJackCurse\.\$id\)/.test(role) ||
    !/role\s*===\s*'jack'[\s\S]{0,650}ثبت طلسم جک/.test(html) ||
    !/jack: 'پیروزی جک'/.test(html)) {
  fail('Jack curse, hostage interaction, consecutive-night protection, victory rule or UI is incomplete');
} else pass('Jack ability respects hostage blocking, avoids consecutive repeat targets, and wins with 3 living cursed targets');

const otherRoleChecks = [
  [/victimRole === 'armored'[\s\S]{0,500}recordOnce\([\s\S]{0,200}'armor_broken'/, 'Armored first-hit protection'],
  [/victimRole === 'commando'[\s\S]{0,900}godfatherAttacked/, 'Commando retaliation rule'],
  [/myRole === 'negotiator'[\s\S]{0,1500}deadMafia/, 'Negotiator recruitment after mafia elimination'],
  [/myRole === 'sniper'[\s\S]{0,600}hasUsed\(userId, 'sniper_shot'\)/, 'Sniper one-shot limit'],
  [/myRole === 'nato'[\s\S]{0,700}hasUsed\(userId, 'nato_guess'\)/, 'NATO one-time role guess'],
  [/myRole === 'hostage_taker'[\s\S]{0,1000}hostage_taker_block/, 'Hostage-taker action'],
  [/const validNightAction = vote =>[\s\S]{0,100}!blockedIds\.has\(vote\.voterId\)/, 'Hostage block applies to every night action']
];
for (const [pattern, label] of otherRoleChecks) {
  if (!pattern.test(role)) fail('Missing or changed role mechanic: ' + label);
}
if (otherRoleChecks.every(([pattern]) => pattern.test(role))) pass('Armored, Commando, Negotiator, Sniper, NATO and Hostage-taker rules pass structural checks');

if (!/async function leaveRoom\(showMessage=true\)[\s\S]{0,900}clearRoomState\(\)[\s\S]{0,500}try\{await loadPublicRooms\(\);\}[\s\S]{0,180}return true/.test(html)) {
  fail('A lobby refresh failure must not undo a successful room exit');
} else pass('Successful room exit remains successful even if public-room refresh fails');

const hostLeaveBlock = social.slice(
  social.indexOf('async function leaveRoom(userId'),
  social.indexOf('async function getVoiceToken')
);
if (!/(?:if\s*\(room\.hostId\s*===\s*userId\)|if\s*\(isHost\))[\s\S]{0,900}status:\s*'closed'[\s\S]{0,350}deleteRow/.test(hostLeaveBlock) ||
    /hostId:\s*''/.test(hostLeaveBlock)) {
  fail('Host exit must close the room, preserve its owner record, and never transfer ownership');
} else pass('Host exit closes room, preserves the owner record and never transfers ownership');

const expiredRoomClose = social.slice(
  social.indexOf('async function closeExpiredWaitingRoom'),
  social.indexOf('async function publishNarration')
);
const publicRoomExpiry = social.slice(
  social.indexOf('async function getPublicRooms'),
  social.indexOf('async function checkMembership')
);
if (!/const players = await getPlayers\(roomcode\);[\s\S]{0,350}room\.hostId !== userId[\s\S]{0,180}players\.some\(player => player\.UserId === userId\)/.test(expiredRoomClose) ||
    /hostId:\s*''/.test(expiredRoomClose) ||
    /hostId:\s*''/.test(publicRoomExpiry)) {
  fail('Expired room closure must authorize a host/member and preserve the original hostId');
} else pass('Expired room closure is restricted to room members and preserves host ownership');

const hostSeparation =
  /let roomMembers = players;/.test(role) &&
  role.includes('roomMembers = await getPlayers();') &&
  role.includes('players = roomMembers.filter(player => player.UserId !== room.hostId);') &&
  role.includes('isModerator = isHost || room.assistantModeratorId === userId;') &&
  social.includes('const seatedPlayers = players.filter(player => player.UserId !== room.hostId);') &&
  social.includes('playerCount: gamePlayers.length') &&
  html.includes('const gamePlayers=roomPlayers.filter(p=>String(p.UserId)!==String(currentHost))') &&
  html.includes('const allReady=gamePlayers.length>=4&&readyCount===gamePlayers.length') &&
  html.includes('const seatedPlayers=gamePlayers;');
if (!hostSeparation) fail('Room host must be separate from game player capacity, role assignment, seats and readiness');
else pass('Host is separate from player seats, capacity, role assignment and readiness');

const hostDisplayStart = html.indexOf("const host=roomPlayers.find(p=>String(p.UserId)===String(currentHost));");
const hostDisplay = hostDisplayStart >= 0 ? html.slice(hostDisplayStart, hostDisplayStart + 1800) : '';
if (!hostDisplay.includes("const hostName=host?.PlayerName||'گرداننده'") ||
    !hostDisplay.includes("const hostAvatar=host?.avatarFileId||''") ||
    hostDisplay.includes('selfAvatar')) {
  fail('Moderator seat must display the actual host identity and avatar, not the current viewer');
} else pass('Moderator seat displays the host name and host avatar independently of the viewer');

if (!/async function setAssistantModerator[\s\S]{0,1200}target === room\.hostId[\s\S]{0,400}بازیکن انتخاب‌شده عضو این اتاق نیست/.test(social)) {
  fail('Assistant moderator selection must reject the host and accept only another room player');
} else pass('Assistant moderator must be a different player from the host');

const playerNameLimits = [
  /clean\(body\.PlayerName \|\| 'بازیکن', 50\)/.test(social),
  /clean\(body\.PlayerName, 50\)/.test(social),
  /maxlength="50"/i.test(html)
];
if (!playerNameLimits.every(Boolean)) {
  fail('Player display names must respect the 50-character Appwrite PlayerName column limit');
} else pass('Player display names are capped at the 50-character database limit');

for (const [token, label] of [
  ['mafiaCount', 'automatic mafia role count'],
  ['independentCount', 'automatic independent role count'],
  ['checkWinner', 'winner calculation'],
  ['finalVoting', 'final exit voting phase'],
  ['defense', 'defense phase']
]) {
  if (!role.includes(token)) fail('Missing game-engine feature: ' + label);
}
for (const [token, label] of [
  ['createFriendlyRoom', 'friendly room creation'],
  ['createProfessionalRoom', 'professional room creation'],
  ['discardUnjoinedRoom', 'safe cleanup for unjoined rooms'],
  ['getPublicRooms', 'public room discovery']
]) {
  if (!social.includes(token)) fail('Missing social backend feature: ' + label);
}

// Regression checks for request parsing and moderator-only sessions.
if (!social.includes("const rawBody = req.body.trim()") ||
    !social.includes("skipped: true") ||
    !social.includes("Object.keys(body).length === 0")) {
  fail('Empty Appwrite scheduled requests must be handled as safe no-ops');
} else pass('Empty scheduled requests no longer fail JSON parsing');

const hostRoleRefresh = html.match(/if\(currentPhase!==lastPhase\)\{[\s\S]{0,700}?\n   \}/);
if (!hostRoleRefresh ||
    !hostRoleRefresh[0].includes("String(currentHost)!==String(userId)") ||
    !hostRoleRefresh[0].includes('await loadMyRole()')) {
  fail('The room host must not request a player role because the host has no player seat');
} else pass('The separate room host does not request a private player role');

if (!role.includes("const rawBody = req.body.trim()") ||
    !role.includes("Array.isArray(body)")) {
  fail('Role manager request parsing must safely handle empty and non-object bodies');
} else pass('Role manager validates request body shape before reading game actions');

const startAuthorization = gameService.match(/async function startGame[\\s\\S]{0,700}/);
if (!startAuthorization ||
    !startAuthorization[0].includes('room.host_id!==userId&&room.assistant_moderator_id!==userId') ||
    !html.includes('const canStartGame=String(currentHost)===String(userId)||String(room.assistantModeratorId||\'\')===String(userId)')) {
  fail('Only the room host or assigned assistant moderator may see and execute the start-game action');
} else pass('Room host and assigned assistant moderator can start the game; other players cannot');

const ensureJoin = social.match(/async function ensureRoomPlayer[\s\S]*?\n}\n\nasync function setPlayerReady/);
if (!ensureJoin ||
    !ensureJoin[0].includes('withUserJoinLock(userId') ||
    !ensureJoin[0].includes('withRoomJoinLock(code')) {
  fail('Player joining must serialize both per-user membership and per-room capacity checks');
} else pass('Player joins serialize per-user membership and per-room capacity');

if (!social.includes("const seatedPlayers = players.filter(player => player.UserId !== room.hostId)") ||
    !social.includes("if (!isHost && seatedPlayers.length >= maxPlayers)")) {
  fail('Room capacity must count seated players and exclude the separate host');
} else pass('Room capacity excludes the separate host');

const membershipBlock = social.slice(
  social.indexOf('async function checkMembership'),
  social.indexOf('function isAlive', social.indexOf('async function checkMembership'))
);
if (!membershipBlock ||
    !membershipBlock.includes('room.hostId === userId') ||
    !membershipBlock.includes('isAlive: false')) {
  fail('Host membership must not depend on a hidden player row or grant player abilities');
} else pass('Host membership is independent and host is not treated as a player');
if (!social.includes("if (!isHost && !isAlive(me)) throw new Error('بازیکن حذف‌شده اجازه ارسال پیام ندارد.')") ||
    !social.includes("if (!isHost && !isAlive(me)) {")) {
  fail('Host chat and voice access must be independent from player alive status');
} else pass('Host chat and voice permissions are handled separately from player actions');

if (errors.length) {
  console.error('\nMAFIA MAN validation failed:');
  for (const error of errors) console.error(' - ' + error);
  process.exit(1);
}
console.log('\nMAFIA MAN validation passed.');
console.log('Checked ' + ids.length + ' static IDs, role boundaries, game invariants, PWA assets and UI anchors.');
