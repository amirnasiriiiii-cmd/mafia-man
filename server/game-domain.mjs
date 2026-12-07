'use strict';

export const MAFIA_ROLES = Object.freeze([
  'godfather', 'mafia', 'negotiator', 'nato', 'hostage_taker', 'recruited_mafia'
]);
export const INDEPENDENT_ROLES = Object.freeze(['independent', 'jack']);
export const KNOWN_ROLES = new Set([
  ...MAFIA_ROLES, ...INDEPENDENT_ROLES, 'citizen', 'doctor', 'detective',
  'sniper', 'journalist', 'armored', 'commando', 'guard', 'gunner',
  'nostradamus'
]);
export const SCENARIOS = Object.freeze([
  'classic', 'commando', 'negotiation', 'shadow_family', 'blood_contract',
  'blackout', 'double_agent', 'jack', 'nostradamus'
]);
export const PHASES = Object.freeze([
  'night', 'discussion', 'voting', 'defense', 'finalVoting', 'finished'
]);

const SPECIAL_ROLES = Object.freeze({
  negotiation: ['godfather', 'mafia', 'negotiator', 'doctor', 'detective', 'sniper', 'journalist', 'armored', 'citizen'],
  commando: ['godfather', 'nato', 'hostage_taker', 'commando', 'detective', 'doctor', 'guard', 'gunner', 'citizen'],
  shadow_family: ['godfather', 'mafia', 'negotiator', 'hostage_taker', 'doctor', 'detective', 'journalist', 'guard', 'armored'],
  blood_contract: ['godfather', 'mafia', 'hostage_taker', 'sniper', 'doctor', 'guard', 'detective', 'gunner', 'armored'],
  blackout: ['godfather', 'mafia', 'nato', 'commando', 'gunner', 'doctor', 'detective', 'journalist', 'guard'],
  double_agent: ['godfather', 'mafia', 'negotiator', 'nato', 'journalist', 'detective', 'sniper', 'armored', 'guard'],
  jack: ['godfather', 'mafia', 'jack', 'doctor', 'detective', 'guard', 'sniper', 'journalist', 'citizen'],
  nostradamus: ['godfather', 'mafia', 'nostradamus', 'doctor', 'detective', 'journalist', 'armored', 'guard', 'citizen']
});
const REMOVABLE = Object.freeze({
  commando: ['citizen', 'gunner', 'guard'],
  negotiation: ['citizen', 'armored', 'journalist'],
  shadow_family: ['citizen', 'armored', 'journalist'],
  blood_contract: ['armored', 'citizen', 'gunner'],
  blackout: ['journalist', 'citizen', 'gunner'],
  double_agent: ['armored', 'citizen', 'guard'],
  jack: ['citizen', 'journalist', 'sniper'],
  nostradamus: ['citizen', 'armored', 'journalist']
});

export function mafiaCount(n) {
  if (!Number.isInteger(n) || n < 4 || n > 12) throw new RangeError('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
  if (n <= 5) return 1;
  if (n <= 8) return 2;
  if (n <= 10) return 3;
  return 4;
}
export function independentCount(n) {
  if (!Number.isInteger(n) || n < 4 || n > 12) throw new RangeError('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
  if (n <= 6) return 0;
  if (n <= 10) return 1;
  return 2;
}
export function shuffle(input, random = Math.random) {
  const out = [...input];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
export function buildRoleSet(playerCount, scenario = 'classic') {
  mafiaCount(playerCount);
  scenario = String(scenario || 'classic').toLowerCase();
  if (!SCENARIOS.includes(scenario)) throw new Error('سناریوی انتخاب‌شده معتبر نیست.');
  if (scenario !== 'classic' && playerCount !== 10) {
    throw new Error('سناریوهای ویژه دقیقاً به ۱۰ بازیکن نیاز دارند.');
  }
  let roles = SPECIAL_ROLES[scenario] ? [...SPECIAL_ROLES[scenario]] : ['godfather'];
  if (scenario === 'classic') {
    for (let i = 1; i < mafiaCount(playerCount); i++) roles.push('mafia');
    for (let i = 0; i < independentCount(playerCount); i++) roles.push('independent');
    if (playerCount >= 6) roles.push('doctor');
    if (playerCount >= 7) roles.push('detective');
  }
  const mafiaTarget = mafiaCount(playerCount);
  let mafiaAssigned = roles.filter(role => MAFIA_ROLES.includes(role)).length;
  for (let i = roles.length - 1; i >= 0 && mafiaAssigned > mafiaTarget; i--) {
    if (roles[i] === 'mafia') { roles.splice(i, 1); mafiaAssigned--; }
  }
  if (mafiaAssigned > mafiaTarget) throw new Error('ترکیب نقش‌ها از سقف مافیا بیشتر است.');
  while (mafiaAssigned < mafiaTarget) { roles.push('mafia'); mafiaAssigned++; }

  const independentTarget = independentCount(playerCount);
  let independentAssigned = roles.filter(role => INDEPENDENT_ROLES.includes(role)).length;
  let overflow = roles.length + Math.max(0, independentTarget - independentAssigned) - playerCount;
  for (const role of (REMOVABLE[scenario] || ['citizen', 'armored', 'gunner', 'journalist', 'guard', 'sniper'])) {
    while (overflow > 0) {
      const index = roles.lastIndexOf(role);
      if (index < 0) break;
      roles.splice(index, 1);
      overflow--;
    }
    if (overflow <= 0) break;
  }
  if (overflow > 0) throw new Error('ظرفیت نقش‌های سناریو برای این اتاق کافی نیست.');
  while (independentAssigned < independentTarget) { roles.push('independent'); independentAssigned++; }
  while (roles.length < playerCount) roles.push('citizen');

  const finalMafia = roles.filter(role => MAFIA_ROLES.includes(role)).length;
  const finalIndependent = roles.filter(role => INDEPENDENT_ROLES.includes(role)).length;
  if (roles.length !== playerCount || finalMafia !== mafiaTarget ||
      finalIndependent !== independentTarget || roles.filter(r => r === 'godfather').length !== 1 ||
      roles.some(role => !KNOWN_ROLES.has(role))) {
    throw new Error('کنترل نهایی ترکیب نقش‌ها ناموفق بود؛ بازی شروع نشد.');
  }
  return roles;
}
export function assignRoles(players, scenario = 'classic', random = Math.random) {
  if (!Array.isArray(players) || players.length < 4 || players.length > 12) {
    throw new RangeError('تعداد بازیکنان باید بین ۴ تا ۱۲ نفر باشد.');
  }
  const ids = players.map(p => String(p.userId ?? p.UserId ?? '').trim());
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) {
    throw new Error('شناسه بازیکنان نامعتبر یا تکراری است.');
  }
  const roles = shuffle(buildRoleSet(players.length, scenario), random);
  const shuffledPlayers = shuffle(players, random);
  return shuffledPlayers.map((player, i) => ({
    userId: String(player.userId ?? player.UserId),
    role: roles[i],
    isRevealed: false
  }));
}
export function countVotes(votes, { allowedVoters, allowedTargets, requireCanVote = false } = {}) {
  const seen = new Set();
  const counts = new Map();
  for (const vote of votes || []) {
    const voter = String(vote.voterId || '').trim();
    const target = String(vote.targetId || '').trim();
    if (!voter || !target || seen.has(voter) || voter === target) continue;
    if (allowedVoters && !allowedVoters.has(voter)) continue;
    if (allowedTargets && !allowedTargets.has(target)) continue;
    if (requireCanVote && vote.canVote === false) continue;
    seen.add(voter);
    counts.set(target, (counts.get(target) || 0) + 1);
  }
  let max = 0, winner = null, tie = false;
  for (const [target, count] of counts) {
    if (count > max) { max = count; winner = target; tie = false; }
    else if (count === max) tie = true;
  }
  return { winner: tie ? null : winner, counts: Object.fromEntries(counts), total: seen.size };
}
export function determineWinner({ players, roles, history = [] }) {
  const alive = players.filter(p => p.isAlive !== false);
  if (!alive.length) return 'draw';
  const roleById = new Map(roles.map(r => [r.userId, r.role]));
  const nostradamus = roles.find(r => r.role === 'nostradamus');
  const alignment = nostradamus
    ? history.find(r => r.voterId === nostradamus.userId && r.voteType === 'nostradamus_alignment')?.targetId
    : null;
  const mafia = new Set(roles.filter(r => MAFIA_ROLES.includes(r.role)).map(r => r.userId));
  const independent = new Set(roles.filter(r => r.role === 'independent').map(r => r.userId));
  if (nostradamus && alignment === 'mafia') mafia.add(nostradamus.userId);
  const mafiaAlive = alive.filter(p => mafia.has(p.UserId ?? p.userId)).length;
  const independentAlive = alive.filter(p => independent.has(p.UserId ?? p.userId)).length;
  const otherAlive = alive.length - mafiaAlive;
  const jack = roles.find(r => r.role === 'jack');
  if (jack && alive.some(p => (p.UserId ?? p.userId) === jack.userId)) {
    const livingIds = new Set(alive.map(p => p.UserId ?? p.userId));
    const cursed = new Set(history.filter(r => r.voterId === jack.userId &&
      String(r.voteType || '').startsWith('jack_curse:') && livingIds.has(r.targetId))
      .map(r => r.targetId));
    if (cursed.size >= 3) return 'jack';
  }
  if (mafiaAlive === 0) return independentAlive > 0 ? 'independent' : 'citizens';
  if (mafiaAlive >= otherAlive) return 'mafia';
  return null;
}
export function resolveNatoGuesses({ players, roles, guesses = [] }) {
  const alive = new Set(players.filter(p => p.isAlive !== false).map(p => p.UserId ?? p.userId));
  const roleById = new Map(roles.map(r => [r.userId, r.role]));
  const eliminated = new Set();
  const events = [];
  for (const guess of guesses) {
    const targetId = String(guess.targetId || '');
    const guessedRole = String(guess.guessRole || guess.payload?.guess || '');
    if (!targetId || !KNOWN_ROLES.has(guessedRole)) continue;
    const correct = roleById.get(targetId) === guessedRole;
    events.push({ type: correct ? 'nato_guess_correct' : 'nato_guess_wrong', actorId: guess.voterId, targetId, guessedRole, correct });
    if (correct && alive.has(targetId)) eliminated.add(targetId);
  }
  return { eliminated: [...eliminated], events };
}

export function resolveNatoGuess({players,roles,action,blocked=[]}){
  if(!action||blocked.includes(action.voterId)){
    return {processed:false,correct:null,targetId:action?.targetId||null,eliminated:[]};
  }
  const roleById=new Map(roles.map(row=>[row.userId,row.role]));
  const targetId=action.targetId;
  const targetAlive=players.some(player=>(player.UserId??player.userId)===targetId&&player.isAlive!==false);
  const correct=!!targetId&&KNOWN_ROLES.has(action.payload?.guess)&&roleById.get(targetId)===action.payload.guess;
  return {processed:true,correct,targetId,eliminated:correct&&targetAlive?[targetId]:[]};
}

export function transitionPhase(current) {
  const map = { night: 'discussion', discussion: 'voting', voting: 'defense', defense: 'finalVoting', finalVoting: 'night' };
  if (!map[current]) throw new Error('مرحله فعلی قابل انتقال نیست.');
  return map[current];
}
export function finalVoteThreshold(livingCount) {
  if (!Number.isInteger(livingCount) || livingCount < 1) throw new RangeError('تعداد بازیکنان زنده نامعتبر است.');
  return Math.ceil(livingCount / 2);
}
export function resolveNight({ players, roles, actions, history = [] }) {
  const roleById = new Map(roles.map(r => [r.userId, r.role]));
  const aliveIds = new Set(players.filter(p => p.isAlive !== false).map(p => p.UserId ?? p.userId));
  const submittedBlocks = actions.filter(a => a.voteType === 'hostage_taker_block' && aliveIds.has(a.voterId));
  let blocks = [...submittedBlocks];
  let guardProtected = new Set();
  for (let pass = 0; pass <= submittedBlocks.length; pass++) {
    const targeted = new Set(blocks.map(a => a.targetId));
    guardProtected = new Set(actions.filter(a => a.voteType === 'guard_save' &&
      aliveIds.has(a.voterId) && !targeted.has(a.voterId)).map(a => a.targetId));
    const next = blocks.filter(a => !targeted.has(a.voterId));
    if (next.length === blocks.length) break;
    blocks = next;
  }
  const blocked = new Set(blocks.map(a => a.targetId));
  const valid = a => aliveIds.has(a.voterId) && !blocked.has(a.voterId);
  guardProtected = new Set(actions.filter(a => a.voteType === 'guard_save' &&
    valid(a)).map(a => a.targetId));
  const protectedIds = new Set(actions.filter(a =>
    ['doctor_save', 'guard_save'].includes(a.voteType) && valid(a)).map(a => a.targetId));
  const attacks = [];
  const mafiaVotes = actions.filter(a => a.voteType === 'night_kill' && valid(a));
  const mafiaTarget = countVotes(mafiaVotes).winner;
  if (mafiaTarget) attacks.push({ targetId: mafiaTarget, attackerIds: mafiaVotes.filter(a => a.targetId === mafiaTarget).map(a => a.voterId), type: 'mafia' });
  for (const a of actions.filter(a => a.voteType === 'sniper_shot' && valid(a))) attacks.push({ targetId: a.targetId, attackerIds: [a.voterId], type: 'sniper' });
  const gunRecipients = new Set(actions.filter(a => a.voteType === 'gunner_give' && valid(a)).map(a => a.targetId));
  for (const a of actions.filter(a => a.voteType === 'gunner_shot' && valid(a) && gunRecipients.has(a.voterId))) attacks.push({ targetId: a.targetId, attackerIds: [a.voterId], type: 'gunner' });
  const eliminated = new Set();
  const armorBroken = new Set();
  const events = [];
  for (const attack of attacks) {
    const target = attack.targetId;
    if (!aliveIds.has(target) || protectedIds.has(target) || eliminated.has(target)) continue;
    const victimRole = roleById.get(target);
    if (victimRole === 'armored' && !armorBroken.has(target) && !history.some(h => h.voterId === target && h.voteType === 'armor_broken')) {
      armorBroken.add(target);
      events.push({ type: 'armor_broken', targetId: target });
      continue;
    }
    if (victimRole === 'commando' && attack.type === 'mafia') {
      const attackers = attack.attackerIds.filter(id => aliveIds.has(id));
      if (attackers.some(id => roleById.get(id) === 'godfather')) {
        events.push({ type: 'commando_survived_godfather_attack', targetId: target });
        continue;
      }
      eliminated.add(target);
      for (const id of attackers) if (MAFIA_ROLES.includes(roleById.get(id))) eliminated.add(id);
      events.push({ type: 'commando_retaliation', targetId: target, attackerIds: attackers });
      continue;
    }
    eliminated.add(target);
    events.push({ type: 'eliminated', targetId: target, attackType: attack.type });
  }
  // جک در برابر طلسمِ همان شب مصون از مسدودسازی نیست؛ اگر گروگان گرفته شود طلسم او بی‌اثر است.
  const jack = roles.find(r => r.role === 'jack');
  if (jack && blocked.has(jack.userId)) {
    for (const a of actions.filter(a => a.voterId === jack.userId && String(a.voteType || '').startsWith('jack_curse:'))) {
      events.push({ type: 'jack_curse_cancelled', targetId: a.targetId });
    }
  }
  const effectiveBlockVoters = new Set(blocks.map(a => a.voterId));
  const blockedActors = submittedBlocks.filter(a => !effectiveBlockVoters.has(a.voterId)).map(a => a.voterId);
  return { eliminated: [...eliminated], armorBroken: [...armorBroken], blocked: [...blocked], blockedActors, protected: [...protectedIds], events };
}
