# MAFIA MAN — PostgreSQL Game API Contract

> Status: design contract for the next implementation stage. This document does not claim that these routes are already implemented. The production-facing Appwrite path remains intact until each migration gate is passed.

## 1. Non-negotiable architecture

- PostgreSQL is the future source of truth for player identity, rooms, membership, roles, votes, phases, messages, wallets and social data.
- The PostgreSQL API must authenticate every request from the Bearer session token. The server derives the PostgreSQL `user_id`; it must never trust a client-supplied `userId`, `hostId`, `isModerator`, role, wallet balance or permission flag.
- Appwrite IDs and PostgreSQL IDs are different identity domains. Never pass a PostgreSQL user ID to Appwrite as though it were an Appwrite account ID.
- Do not remove or disable Appwrite until the relevant PostgreSQL feature has passed its migration gate and rollback window.
- The browser must not connect directly to PostgreSQL and must never receive database credentials, Appwrite API keys or privileged server secrets.

## 2. Existing PostgreSQL foundation

The current VPS has separate authentication and game services. The game service is on loopback port 3102 and is exposed through the Nginx `/api/game/` proxy. Its existing authenticated foundation includes health, current-player and permissions checks, plus official-moderator management. Room gameplay routes are a separate implementation task.

The migrated schema currently includes:

| Table | Responsibility |
|---|---|
| `users`, `auth_sessions` | identity and bearer sessions |
| `profiles` | public player profile and progression |
| `rooms`, `room_settings` | room lifecycle and configuration |
| `room_players` | room membership and per-player state |
| `player_roles` | private role assignment |
| `votes`, `legacy_votes` | current votes and imported legacy votes |
| `messages` | room chat and narration records |
| `game_state` | current round and defense target |
| `ability_history` | role ability usage and audit trail |
| `wallets` | player currency |
| `official_moderators` | official moderation authority |

The API implementation must use the actual table definitions and SECURITY DEFINER functions on the VPS; this contract is not permission to broaden the application database role.

## 3. Database schema verification prerequisite

Before implementing room mutations, run the read-only audit script against the actual VPS database:

```bash
sudo -u postgres psql -X -d mafiaman_v2 -v ON_ERROR_STOP=1 -f scripts/audit-game-schema.sql
```

The script reports exact column types/defaults, constraints, indexes, application-role table privileges, row-level security policies and approved SECURITY DEFINER helper signatures. It runs in a read-only transaction and rolls back at the end. Review its output before writing SQL for room creation, membership or host transfer. Never resolve a missing privilege by granting broad table access; use narrowly scoped grants or reviewed SECURITY DEFINER functions.

The API source currently deployed on the VPS is not mirrored in this repository. Do not overwrite or deploy a replacement based only on this contract. First reconcile the deployed file and audited schema into a reviewed source-controlled implementation, then test it on staging.

## 4. HTTP conventions

- Base path from the browser: `/api/game`.
- Authentication: `Authorization: Bearer <session-token>`.
- JSON request and response bodies; UTF-8.
- Room code is an external lookup key, not an authorization credential.
- Return consistent errors: `{ "success": false, "code": "FORBIDDEN", "message": "..." }`.
- Use 401 for missing/invalid session, 403 for authenticated but unauthorized, 404 for absent/inaccessible resources where disclosure is unsafe, 409 for conflicting state/version, 422 for invalid game action and 429 for rate limits.
- Mutations should accept an idempotency key where a retry could otherwise duplicate an action.
- Never return raw database errors, SQL, token hashes or private role rows.

## 4. Proposed room and gameplay routes

These are the target API contracts, not a claim that they are live today.

| Method and route | Purpose | Required server checks |
|---|---|---|
| `GET /rooms?mode=friendly` | list eligible public rooms | visibility, status, level and capacity |
| `POST /rooms` | create a room | authenticated host, mode, scenario, capacity and settings validation |
| `GET /rooms/:code` | room snapshot | membership or spectator permission; redact secrets |
| `POST /rooms/:code/join` | join room | room open, capacity, level, privacy/password and no conflicting membership |
| `POST /rooms/:code/ready` | set ready state | current member, lobby phase only |
| `POST /rooms/:code/leave` | leave room | membership; atomic host transfer or room cleanup |
| `POST /rooms/:code/start` | start game | host/authorized moderator, minimum players, all ready, valid role plan |
| `POST /rooms/:code/phase/advance` | advance phase | active room, timer expired, atomic phase lock and state version |
| `POST /rooms/:code/votes` | cast/update nomination vote | alive voter, canVote, valid living target, self-vote forbidden |
| `POST /rooms/:code/final-vote` | final elimination vote | final-voting phase and valid defense candidate |
| `POST /rooms/:code/actions` | role ability action | role-specific authorization, phase, target and usage limits |
| `GET /rooms/:code/state` | refresh game state | member/spectator access and private-field redaction |
| `GET/POST /rooms/:code/messages` | room chat | membership, rate limits and phase chat policy |
| `GET/POST /rooms/:code/narration` | narrator events | moderator/system authority for publishing |
| `POST /rooms/:code/voice-token` | LiveKit token | room membership and publish/subscribe permissions |

Room creation accepts only validated user-facing settings, for example:

```json
{
  "mode": "friendly",
  "scenario": "classic",
  "privacy": "public",
  "maxPlayers": 12,
  "allowSpectators": true,
  "language": "fa",
  "timings": { "night": 60, "day": 60, "vote": 60, "defense": 60 }
}
```

The server generates the room code and room ID. It derives the host from the session, not from request JSON.

## 5. Existing frontend action inventory to migrate

The current browser still routes gameplay through Appwrite Functions. The adapter must preserve the existing UI behavior while replacing one feature group at a time.

### Core room lifecycle
- `createFriendlyRoom`, `createProfessionalRoom`, `getPublicRooms`
- `getRoomSnapshot`, `ensureRoomPlayer`, `setReady`, `leaveRoom`
- `discardUnjoinedRoom`, `closeExpiredWaitingRoom`, `setAssistantModerator`
- `updatePlayerDetails`, `verifyRoomAccess`

### Game engine
- `startGame`, `getState`, `myRole`, `moderatorRoles`
- `advancePhase`, `pauseGame`, `nightAction`
- `submitVote`, `submitFinalVote`, `listVotes`

### Communication and narrator
- `sendChat`, `listChat`, `publishNarration`, `listNarration`
- `requestSpeak`, `respondSpeak`, `listSpeakRequests`, `skipSpeakRequests`
- `setSpeaker`, `reactToSpeech`, `listSpeechReactions`, `getVoiceToken`

### Profile and community
- `getMyProfile`, `saveMyProfile`, `getProgressHub`
- `listFamilies`, `createFamily`, `joinFamily`, `getFamilyDetails`
- `requestFamilyAlliance`, `respondFamilyAlliance`
- `listForumPosts`, `createForumPost`, `listLiveGames`, `getSpectatorSnapshot`

### Wallet and administration
- `getStoreData`, `buyStoreItem`, `equipStoreItem`, `giftStoreItem`, `getStoreTransactions`
- `checkOfficialModerator`, `adminDashboard`, `adminGrantModerator`, `adminRevokeModerator`

The browser adapter should keep stable UI-facing method names during migration. A method may route to PostgreSQL only after its server route and tests are ready; do not silently fall back to Appwrite after a PostgreSQL authorization or validation error.

## 6. Game rules that must remain server-authoritative

- Classic room capacity is 12; the defined non-classic scenarios use their configured 10-player capacity.
- Minimum 4 players to start; every seated player must be ready.
- Professional rooms require an official moderator and the required player level; friendly rooms enforce their own minimum level.
- Role distribution must be calculated server-side and validated against living player count and scenario.
- The role owner sees their own role; other players and spectators must never receive it before the end-game reveal.
- Godfather must remain excluded from detective identification where the scenario rules require it.
- A player cannot vote for themselves; eliminated or vote-disabled players cannot vote.
- Final elimination threshold is `ceil(livingPlayers / 2)`; the defense candidate and vote phase must be validated server-side.
- Jack, Nostradamus, hostage blocking, armor, sniper and other special abilities must have explicit phase, target, once-per-round/once-per-game and history checks.
- Phase advancement must be atomic. Use a database transaction/row lock or the existing secure phase-lock mechanism; never rely on a browser timer as authority.
- Every mutation must be checked against the current room state again inside the transaction to prevent stale concurrent requests.

## 7. Privacy and transaction requirements

1. Resolve the caller from the bearer session on every request.
2. Check membership and role permissions on the server.
3. Lock the room/game-state row for start, phase advance, final vote and elimination resolution.
4. Write the state change, vote/ability history and resulting messages in one transaction where they form one logical action.
5. Increment `game_state.state_version` on every authoritative state transition.
6. Return only the caller's permitted view. Build a separate moderator view and spectator view; do not serialize raw rows.
7. Keep role assignment, private actions and hidden targets out of public snapshots and chat payloads.
8. Record privileged moderation and wallet changes in auditable server-side operations.

## 8. Migration sequence and release gates

### Gate A — identity bridge
- Frontend session restoration uses the PostgreSQL bearer token.
- Every game API request sends the bearer token.
- Server derives the PostgreSQL user ID and profile.
- No client-supplied identity is trusted.
- Guest, email and legacy accounts are tested independently.

### Gate B — room lifecycle
- Create friendly/professional/private rooms.
- Public room list, join, ready, leave, host transfer and expiry.
- Test duplicate taps, retries, simultaneous joins, full rooms and reconnects.
- Existing Appwrite room functions remain available for rollback during this gate.

### Gate C — game engine
- Start and role distribution, private role reads, night actions, day discussion, nomination, defense, final vote, elimination and win checks.
- Test all scenarios and special roles, including concurrent phase advance and duplicate action requests.

### Gate D — communication
- Chat, narrator events, speech queue/reactions, LiveKit token issuance and spectator snapshots.
- Enforce no-chat-after-start or other scenario-specific policy in the API, not CSS.

### Gate E — social/economy
- Profile, families, hub, store, wallet, gifts, missions, tournaments and administration.
- Wallet mutations must be transactional and idempotent.

### Gate F — cutover
- Compare source and PostgreSQL records, verify backups and restore procedure.
- Run end-to-end tests on a staging environment and a controlled production canary.
- Switch one feature group at a time.
- Remove Appwrite runtime dependencies only after measured stability and an explicit rollback window.

## 9. Required automated tests

- Authentication: absent, expired, revoked and valid tokens.
- Authorization: non-member, spectator, ordinary player, room host, assistant moderator and official moderator.
- Room race tests: simultaneous join at last seat, repeated create/join/leave, host disconnect and room expiry.
- Game race tests: two phase-advance requests, duplicate votes, duplicate abilities and simultaneous final-vote submissions.
- Information leakage: another player's role, unrevealed roles, private room password, hidden targets and moderator-only data.
- Rules: self-vote, dead-player vote, vote-disabled player, invalid phase, wrong scenario role, role usage limit and win-condition boundaries.
- Recovery: process restart during a phase, reconnect after lost response, stale client state and rollback from the Appwrite-backed feature.
- Mobile: iPhone Safari viewport, RTL layout, keyboard overlap, safe-area insets and PWA offline shell.

## 10. Current implementation boundary

The present royal-design pull request changes presentation, PWA asset loading and documentation only. The live VPS game API currently has the authenticated foundation and moderator endpoints; the room/game routes in section 4 still need implementation and integration tests. Do not merge this design contract as evidence that PostgreSQL gameplay is complete.
