# MAFIA MAN — Appwrite removal migration audit

Date: 2026-12-28
Working branch: `migration/remove-appwrite-vps`
Base branch: `main`

## Safety boundary

This branch is isolated from `main`. No production endpoint, Appwrite resource, database row, user, avatar, or credential has been deleted or changed. The repository snapshot is not sufficient to safely replace the complete runtime: the checked-in frontend and function code still use Appwrite directly, while the currently deployed VPS implementation is maintained outside this repository.

## Verified repository findings

### Frontend (`index.html`)

- Loads `appwrite@29.0.0` from jsDelivr.
- Initializes `Appwrite.Client`, `Account`, `TablesDB`, `Functions`, and `Storage`.
- Uses Appwrite account/session operations: `account.get`, `createAnonymousSession`, `createEmailPasswordSession`, `deleteSession`, `getPrefs`, and `updatePrefs`.
- Uses Appwrite Storage: `storage.createFile` and `storage.getFileView`.
- Invokes Appwrite Functions through `functions.createExecution`.
- Function wrappers route role actions to `mafia-role-manager` and social actions to `mafia-social-manager`.
- Uses Appwrite IDs for project/database/table/function/storage bucket configuration.
- The frontend currently has no `/api/auth`, `/api/game`, or `/api/profile` routes in this checked-in snapshot.

### Backend function: `functions/mafia-role-manager/index.js`

- Uses Appwrite TablesDB REST endpoints and Appwrite project/database/table identifiers.
- The function package depends on `node-appwrite`.
- This function owns critical game-state and role operations. It must be ported with transaction and concurrency semantics intact; a superficial HTTP proxy is not an acceptable replacement.

### Backend function: `functions/mafia-social-manager/index.js`

- Calls Appwrite TablesDB REST endpoints using the Appwrite project and API-key headers.
- Handles LiveKit token generation and many social/game/store/profile/family operations.
- Its package includes `livekit-server-sdk`; Appwrite access is implemented directly with `fetch`, not through a Node Appwrite SDK dependency.

### Social action surface discovered

`sendChat`, `listChat`, `requestSpeak`, `respondSpeak`, `listSpeakRequests`, `skipSpeakRequests`, `setSpeaker`, `reactToSpeech`, `listSpeechReactions`, `submitVote`, `submitFinalVote`, `listVotes`, `createChallenge`, `listChallenges`, `respondChallenge`, `setReady`, `setAssistantModerator`, `updatePlayerDetails`, `closeExpiredWaitingRoom`, `publishNarration`, `listNarration`, `ensureRoomPlayer`, `getPublicRooms`, `getRoomSnapshot`, `leaveRoom`, `getVoiceToken`, `listForumPosts`, `createForumPost`, `adminDashboard`, `checkOfficialModerator`, `verifyRoomAccess`, `createProfessionalRoom`, `createFriendlyRoom`, `discardUnjoinedRoom`, `adminGrantModerator`, `adminRevokeModerator`, `getMyProfile`, `saveMyProfile`, `listFamilies`, `createFamily`, `joinFamily`, `getFamilyDetails`, `requestFamilyAlliance`, `respondFamilyAlliance`, `listLiveGames`, `getSpectatorSnapshot`, `getProgressHub`, `claimHubMission`, `recordHubEvent`, `createHubTournament`, `joinHubTournament`, `listHubTournamentMembers`, `startHubTournament`, `reportHubTournamentMatch`, `getStoreData`, `getStoreTransactions`, `buyStoreItem`, `equipStoreItem`, `giftStoreItem`.

## Replacement architecture

Target: browser -> same-origin Nginx routes -> VPS Node.js services -> PostgreSQL.

- Authentication/session: existing VPS auth service on port 3101, using Bearer session tokens.
- Game/room/social/store/family/profile actions: existing VPS game service on port 3102 and PostgreSQL secure functions.
- Avatar upload/view: existing VPS avatar API and `/var/lib/mafiaman/avatars`; do not use a public bucket or expose filesystem paths.
- Voice: keep LiveKit as a separate media service; only token issuance and authorization move to the VPS API.
- Keep server-side authorization authoritative. Never trust a client-supplied user ID, moderator flag, room membership, or role.

## Required mapping before frontend cutover

| Legacy capability | Target |
|---|---|
| Appwrite email/guest sessions | `/api/auth/*` |
| Account identity and profile preferences | `/api/auth/me`, `/api/profile` |
| Role manager execution | authenticated `/api/game/*` action routes |
| Social manager execution | authenticated `/api/game/*` routes or dedicated VPS routes |
| Avatar Storage | VPS avatar upload/read endpoints |
| LiveKit token | authenticated `/api/game/voice/token` |
| Appwrite tables and transactions | PostgreSQL tables + `mafiaman_secure` functions |

The exact route/action contract must be verified against the deployed VPS source before replacing frontend call sites.

## Known deployment context to reconcile

The operator has previously reported a separate VPS implementation with:
- auth service on port 3101;
- game service on port 3102;
- support service on port 3103;
- PostgreSQL database `mafiaman_v2`, schemas `mafiaman` and `mafiaman_secure`;
- existing routes including `/api/me`, `/api/permissions`, `/api/votes/*`, `/api/rooms/public`, `/api/official-moderators`, and `/api/mission-progress`.

These facts are not a substitute for inspecting the currently deployed source and route handlers. The checked-in `main` frontend is an Appwrite-era snapshot and must not be blindly deployed over the VPS version.

## Next safe implementation steps

1. Obtain/read the current deployed `index.html`, `api-auth-v2.mjs`, and `api-v2-game.mjs` (or their current GitHub equivalents).
2. Build an explicit old-action -> new-route contract matrix for every call site.
3. Port remaining role/social actions to PostgreSQL-backed VPS endpoints, preserving transaction boundaries, permissions, idempotency, and game rules.
4. Add integration tests for auth, guest sessions, room lifecycle, roles, votes, phases, chat, voice authorization, store, families, profile, avatars, and admin actions.
5. Switch frontend transport behind compatibility wrappers and verify all flows.
6. Remove Appwrite SDK, IDs, direct account/storage calls, function packaging workflow, and obsolete function source only after tests pass.
7. Deploy behind a reversible release/backup plan. Decommission Appwrite only after production verification and backup validation.

## Current measured status

- Isolated migration branch created: yes.
- Frontend Appwrite runtime references found: yes.
- Legacy social actions enumerated: 58.
- Complete route/action parity verified: no.
- Frontend Appwrite removal: not started.
- Appwrite decommission: not started (intentionally).
