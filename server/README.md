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
- `game-http.mjs` is an HTTP adapter. Mount it in the authenticated Iran API before the 404 fallback.

Example integration (adapt the existing auth function to return the verified database ID):

```js
import { createGameHttpHandler } from './server/game-http.mjs';

const handleGame = createGameHttpHandler({
  pool,
  authenticate: async req => {
    const session = await authenticate(req); // verifies hashed bearer token in auth_sessions
    return { userId: session.user.id };
  }
});

// In the existing HTTP server request callback:
if (await handleGame(req, res)) return;
```

All game actions are POST requests to `/api/game` with an `action` field and optional `roomcode`. Supported actions currently include:

- `createRoom`, `listRooms`, `joinRoom`, `leaveRoom`, `setReady`
- `setAssistantModerator`, `sendMessage`, `spectate`, `getState`
- `startGame`, `nightAction`, `submitVote`, `advancePhase`, `pauseGame`

The handler accepts identity only from the verified authentication callback. It never trusts a `userId` in the request body.

## Migration and deployment safety

Do not run the SQL migration on production until the VPS audit, exact target schema, PostgreSQL backup, and a staging restore have been checked. Do not mount this handler on the live API until the migration is applied and endpoint-level integration tests pass. Appwrite remains active until web, Android, auth, game, social, wallet, and file migration acceptance tests pass.

## Current implementation boundary

The domain rules and transactional game/lobby adapter are a development foundation, not a complete release. The remaining work includes full role/scenario parity tests, private/invite authorization refinements, LiveKit token/voice integration, social features, store and wallet ledger, file/avatar migration, web client adapter, native Android integration, migration tooling, and end-to-end testing against a restored PostgreSQL staging database.
