import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mafiaCount, independentCount, buildRoleSet, assignRoles, countVotes,
  determineWinner, transitionPhase, finalVoteThreshold, resolveNight, resolveNatoGuess, resolveNatoGuesses
} from './game-domain.mjs';

test('role quotas stay within the official player-count rules', () => {
  for (let n = 4; n <= 12; n++) {
    const roles = buildRoleSet(n);
    assert.equal(roles.length, n);
    assert.equal(roles.filter(r => ['godfather','mafia','negotiator','nato','hostage_taker','recruited_mafia'].includes(r)).length, mafiaCount(n));
    assert.equal(roles.filter(r => ['independent','jack'].includes(r)).length, independentCount(n));
    assert.equal(roles.filter(r => r === 'godfather').length, 1);
  }
});
test('all special scenarios require ten players and produce complete assignments', () => {
  for (const scenario of ['commando','negotiation','shadow_family','blood_contract','blackout','double_agent','jack','nostradamus']) {
    assert.throws(() => buildRoleSet(9, scenario));
    assert.throws(() => buildRoleSet(11, scenario));
    assert.throws(() => buildRoleSet(12, scenario));
    const roles = buildRoleSet(10, scenario);
    assert.equal(roles.length, 10);
    assert.equal(roles.filter(r => ['godfather','mafia','negotiator','nato','hostage_taker','recruited_mafia'].includes(r)).length, 3);
    assert.equal(roles.filter(r => ['independent','jack'].includes(r)).length, 1);
  }
});
test('assignment preserves unique player identities and starts unrevealed', () => {
  const rows = assignRoles(Array.from({length:10}, (_,i)=>({userId:'u'+i})), 'classic', () => 0.4);
  assert.equal(new Set(rows.map(r=>r.userId)).size, 10);
  assert.ok(rows.every(r=>r.isRevealed === false));
});
test('one voter counts once and a tie has no winner', () => {
  assert.equal(countVotes([{voterId:'a',targetId:'x'},{voterId:'a',targetId:'y'},{voterId:'b',targetId:'x'}]).winner, 'x');
  assert.equal(countVotes([{voterId:'a',targetId:'x'},{voterId:'b',targetId:'y'}]).winner, null);
});
test('final voting requires at least half of living players rounded up', () => {
  assert.equal(finalVoteThreshold(5), 3);
  assert.equal(finalVoteThreshold(6), 3);
  assert.equal(finalVoteThreshold(7), 4);
});
test('phase cycle follows night, discussion, voting, defense, final voting', () => {
  assert.deepEqual(['night','discussion','voting','defense','finalVoting'].map(transitionPhase), ['discussion','voting','defense','finalVoting','night']);
});
test('mafia elimination grants independent victory when an independent survives', () => {
  const result = determineWinner({
    players:[{UserId:'m',isAlive:false},{UserId:'i',isAlive:true},{UserId:'c',isAlive:true}],
    roles:[{userId:'m',role:'godfather'},{userId:'i',role:'independent'},{userId:'c',role:'citizen'}]
  });
  assert.equal(result,'independent');
});
test('jack wins only with three distinct living cursed targets', () => {
  const players=['j','a','b','c'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'j',role:'jack'},{userId:'a',role:'citizen'},{userId:'b',role:'citizen'},{userId:'c',role:'citizen'}];
  const history=['a','b','c'].map(targetId=>({voterId:'j',targetId,voteType:'jack_curse:night'}));
  assert.equal(determineWinner({players,roles,history}),'jack');
});
test('doctor and guard saves prevent valid attacks; hostage blocks the actor', () => {
  const players=['m','h','d','g','v'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'m',role:'godfather'},{userId:'h',role:'hostage_taker'},{userId:'d',role:'doctor'},{userId:'g',role:'guard'},{userId:'v',role:'citizen'}];
  const actions=[
    {voterId:'m',targetId:'v',voteType:'night_kill'},
    {voterId:'h',targetId:'m',voteType:'hostage_taker_block'},
    {voterId:'d',targetId:'v',voteType:'doctor_save'},
    {voterId:'g',targetId:'v',voteType:'guard_save'}
  ];
  const out=resolveNight({players,roles,actions});
  assert.deepEqual(out.eliminated,[]);
  assert.ok(out.blocked.includes('m'));
  assert.ok(out.protected.includes('v'));
});
test('armored blocks first attack and commando retaliates against ordinary mafia', () => {
  const players=['c','m','a'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'c',role:'commando'},{userId:'m',role:'mafia'},{userId:'a',role:'armored'}];
  const first=resolveNight({players,roles,actions:[{voterId:'m',targetId:'a',voteType:'night_kill'}]});
  assert.deepEqual(first.eliminated,[]);
  assert.deepEqual(first.armorBroken,['a']);
  const second=resolveNight({players,roles,actions:[{voterId:'m',targetId:'c',voteType:'night_kill'}]});
  assert.deepEqual(new Set(second.eliminated),new Set(['c','m']));
});

test('guard save protects a target but cannot cancel a hostage block', () => {
  const players=['h','g','m','v'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'h',role:'hostage_taker'},{userId:'g',role:'guard'},{userId:'m',role:'godfather'},{userId:'v',role:'citizen'}];
  const actions=[
    {voterId:'h',targetId:'v',voteType:'hostage_taker_block'},
    {voterId:'g',targetId:'v',voteType:'guard_save'},
    {voterId:'m',targetId:'v',voteType:'night_kill'}
  ];
  const out=resolveNight({players,roles,actions});
  assert.ok(out.blocked.includes('v'));
  assert.ok(out.protected.includes('v'));
  assert.deepEqual(out.eliminated,[]);
});

test('mutually blocked hostage takers do not consume their actions', () => {
  const players=['a','b'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'a',role:'hostage_taker'},{userId:'b',role:'hostage_taker'}];
  const out=resolveNight({players,roles,actions:[
    {voterId:'a',targetId:'b',voteType:'hostage_taker_block'},
    {voterId:'b',targetId:'a',voteType:'hostage_taker_block'}
  ]});
  assert.deepEqual(new Set(out.blockedActors),new Set(['a','b']));
  assert.deepEqual(out.blocked,[]);
});

test('hostage blocks prevent doctor and guard saves when the saver is the target', () => {
  const players=['h','d','g','m','v'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'h',role:'hostage_taker'},{userId:'d',role:'doctor'},{userId:'g',role:'guard'},{userId:'m',role:'godfather'},{userId:'v',role:'citizen'}];
  const doctorBlocked=resolveNight({players,roles,actions:[
    {voterId:'h',targetId:'d',voteType:'hostage_taker_block'},
    {voterId:'d',targetId:'v',voteType:'doctor_save'},
    {voterId:'m',targetId:'v',voteType:'night_kill'}
  ]});
  assert.ok(doctorBlocked.eliminated.includes('v'));
  const guardBlocked=resolveNight({players,roles,actions:[
    {voterId:'h',targetId:'g',voteType:'hostage_taker_block'},
    {voterId:'g',targetId:'v',voteType:'guard_save'},
    {voterId:'m',targetId:'v',voteType:'night_kill'}
  ]});
  assert.ok(guardBlocked.eliminated.includes('v'));
});

test('jack does not win as a generic independent before completing three living curses', () => {
  const players=[{UserId:'j',isAlive:true},{UserId:'c',isAlive:true}];
  const roles=[{userId:'j',role:'jack'},{userId:'c',role:'citizen'},{userId:'m',role:'godfather'}];
  assert.equal(determineWinner({players,roles,history:[{voterId:'j',targetId:'c',voteType:'jack_curse:night'}]}),'citizens');
});

test('armored absorbs only the first of multiple attacks in the same night',()=>{
  const players=['a','b','v'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'a',role:'godfather'},{userId:'b',role:'sniper'},{userId:'v',role:'armored'}];
  const out=resolveNight({players,roles,actions:[
    {voterId:'a',targetId:'v',voteType:'night_kill'},
    {voterId:'b',targetId:'v',voteType:'sniper_shot'}
  ]});
  assert.deepEqual(out.armorBroken,['v']);
  assert.deepEqual(out.eliminated,['v']);
});

test('NATO guesses are resolved once at end of night and only correct guesses eliminate',()=>{
  const players=['n','a','b'].map(UserId=>({UserId,isAlive:true}));
  const roles=[{userId:'n',role:'nato'},{userId:'a',role:'doctor'},{userId:'b',role:'citizen'}];
  const out=resolveNatoGuesses({players,roles,guesses:[
    {voterId:'n',targetId:'a',guessRole:'doctor'},
    {voterId:'n',targetId:'b',guessRole:'doctor'}
  ]});
  assert.deepEqual(out.eliminated,['a']);
  assert.deepEqual(out.events.map(e=>e.type),['nato_guess_correct','nato_guess_wrong']);
});

test('NATO guesses cannot eliminate targets already removed by night resolution',()=>{
  const out=resolveNatoGuesses({
    players:[{UserId:'n',isAlive:true},{UserId:'a',isAlive:false}],
    roles:[{userId:'n',role:'nato'},{userId:'a',role:'doctor'}],
    guesses:[{voterId:'n',targetId:'a',guessRole:'doctor'}]
  });
  assert.deepEqual(out.eliminated,[]);
  assert.deepEqual(out.events,[]);
});

test('NATO guess is resolved at night end and blocked guesses are not consumed',()=>{
  const players=[{UserId:'n',isAlive:true},{UserId:'t',isAlive:true}];
  const roles=[{userId:'n',role:'nato'},{userId:'t',role:'citizen'}];
  const action={voterId:'n',targetId:'t',payload:{guess:'citizen'}};
  const correct=resolveNatoGuess({players,roles,action});
  assert.equal(correct.processed,true);
  assert.equal(correct.correct,true);
  assert.deepEqual(correct.eliminated,['t']);
  const wrong=resolveNatoGuess({players,roles,action:{...action,payload:{guess:'doctor'}}});
  assert.equal(wrong.correct,false);
  assert.deepEqual(wrong.eliminated,[]);
  const blocked=resolveNatoGuess({players,roles,action,blocked:['n']});
  assert.equal(blocked.processed,false);
  assert.deepEqual(blocked.eliminated,[]);
});
