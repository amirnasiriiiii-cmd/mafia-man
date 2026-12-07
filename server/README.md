# Iran-hosted game engine foundation

This folder is the PostgreSQL-native domain layer for the Iran VPS migration.

- `game-domain.mjs` contains deterministic, side-effect-free rules shared by HTTP handlers and tests.
- `game-domain.test.mjs` exercises role quotas, scenario composition, voting ties, win conditions, phase order, and night-resolution protections.

It deliberately does not call Appwrite and does not change production traffic. The HTTP/API adapter must authenticate the bearer token against `mafiaman.auth_sessions`, then use PostgreSQL transactions and row locks around every state-changing action. Never accept a player identity from the request body.

Run checks with:

```bash
node --check server/game-domain.mjs
node --test server/game-domain.test.mjs
```

This is the domain foundation only; it is not yet a production-ready game API or a completed migration.


## PostgreSQL game service

- `migrations/002_game_core.sql` creates additive `game_*` tables. It does not delete or rewrite the imported legacy tables.
- `game-service.mjs` contains transactional room/lobby/game operations. Each state-changing room operation locks the room row with `SELECT ... FOR UPDATE`, serializing concurrent votes and phase transitions.
- `iran-api-http.mjs` mounts both game and social routes in the authenticated Iran API before the 404 fallback.

Example integration (adapt the existing auth function to return the verified database ID):

```js
import { createIranApiHttpHandler } from './server/iran-api-http.mjs';

const handleIranApi = createIranApiHttpHandler({
  pool,
  authenticate: async req => {
    const session = await authenticate(req); // verifies hashed bearer token in auth_sessions
    return { userId: session.user.id };
  }
});

// In the existing HTTP server request callback:
if (await handleIranApi(req, res)) return;
```

Game actions are POST requests to `/api/game`; social/economy actions are POST requests to `/api/social`. Both require an `action` field and optional `roomcode`. Supported game actions currently include:

- `createRoom`, `listRooms`, `joinRoom`, `leaveRoom`, `setReady`, `updatePlayerDetails`, `closeExpiredWaitingRoom`, `discardUnjoinedRoom`
- `setAssistantModerator`, `sendMessage`, `spectate`, `getState`
- `startGame`, `nightAction`, `submitVote`, `submitFinalVote`, `listVotes`, `myRole`, `moderatorRoles`, `advancePhase`, `pauseGame`

The handler accepts identity only from the verified authentication callback. It never trusts a `userId` in the request body.

Social/economy actions currently include `getStoreData`, `buyStoreItem`, `equipStoreItem`, `giftStoreItem`, `getStoreTransactions`, `createChallenge`, `listChallenges`, `respondChallenge`, speech requests/reactions, family/alliances, progress/mission rewards, tournament registration/brackets/results, forum posts, chat, and LiveKit token issuance.

Install runtime dependencies from the `server` directory with `npm install --omit=dev`. Configure `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` only in the server's protected environment file.

## Safe schema and data migration

From the repository root, after loading the protected database environment without printing it:

```bash
set -a
. /etc/mafiaman/database.env
set +a
cd server
npm install --omit=dev
npm run check
npm test
npm run migrate                 # dry-run: prints checksums only
npm run migrate -- --apply     # applies tracked SQL migrations
npm run migrate:legacy         # dry-run: counts legacy rows to import
npm run migrate:legacy -- --apply # additive import; never deletes source rows
```

Run the SQL/data steps first on a restored staging backup. The legacy importer uses deterministic IDs and `ON CONFLICT DO NOTHING`; it does not overwrite existing canonical rows or delete source tables. A fresh backup and a comparison report are required before applying to the production database.

## Migration and deployment safety

Do not run the SQL migration on production until the VPS audit, exact target schema, PostgreSQL backup, and a staging restore have been checked. Do not mount this handler on the live API until the migration is applied and endpoint-level integration tests pass. Appwrite remains active until web, Android, auth, game, social, wallet, and file migration acceptance tests pass.

## Current implementation boundary

The domain rules and transactional game/lobby adapter are a development foundation, not a complete release. The remaining work includes full role/scenario parity tests, private/invite authorization refinements, LiveKit token/voice integration, social features, store and wallet ledger, file/avatar migration, web client adapter, native Android integration, migration tooling, and end-to-end testing against a restored PostgreSQL staging database.
