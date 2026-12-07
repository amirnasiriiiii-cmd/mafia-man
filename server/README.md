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
- `iran-api-server.mjs` is the standalone Node HTTP entry point. It validates SHA-256 bearer-token hashes against active, unexpired PostgreSQL sessions and binds to `127.0.0.1:3103` by default for isolated staging. It never trusts a client-supplied user ID.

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

Game actions are POST requests to `/api/game`; social/economy actions are POST requests to `/api/social`. Both require an `action` field and optional `roomcode`. The HTTP adapter also routes legacy room/game actions sent to `/api/social` into the same PostgreSQL game service, so the existing web call names can be migrated without duplicating game logic.

Game/room actions include `createRoom`, `createFriendlyRoom`, `createProfessionalRoom`, `listRooms`, `getPublicRooms`, `listLiveGames`, `getSpectatorSnapshot`, `verifyRoomAccess`, `joinRoom`, `leaveRoom`, `setReady`, `updatePlayerDetails`, `closeExpiredWaitingRoom`, `discardUnjoinedRoom`, `ensureRoomPlayer`, `setAssistantModerator`, `sendMessage`, `publishNarration`, `listNarration`, `getRoomSnapshot`, `spectate`, `getState`, `startGame`, `nightAction`, `submitVote`, `submitFinalVote`, `listVotes`, `myRole`, `moderatorRoles`, `advancePhase`, and `pauseGame`.

Social/economy actions include profile read/write and official-moderator checks; store reads, purchases, equipment, gifts and transaction history; challenges; speech requests and reactions; family/alliances; progress and mission rewards; tournament registration/brackets/results; forum posts; room chat; and LiveKit token issuance. Admin dashboard and grant/revoke actions deliberately remain disabled while the admin panel is closed.

The browser transport is in `web/iran-api-client.mjs`. It sends the Iran-auth bearer token, strips any client-supplied `userId`, and has separate game/social methods. It is not yet wired into the production `index.html` login/session flow.

The handler accepts identity only from the verified authentication callback. It never trusts a `userId` in the request body.

For an isolated staging run, configure `DATABASE_URL` (or the standard `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` variables), install dependencies, and run `npm start` from this directory. The process binds only to loopback; do not expose port 3103 publicly. Do not start it on a port already used by the current V2 test service.

Install runtime dependencies from the `server` directory with `npm install --omit=dev`. Configure `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` only in the server's protected environment file.

## Read-only Appwrite export

Create a read-only Appwrite API key with access to users, database tables/rows, buckets and files. Configure it only on the Iran VPS in a root-readable environment file; never paste the key into chat or commit it:

```bash
install -d -m 700 /etc/mafiaman
install -m 600 /dev/null /etc/mafiaman/appwrite-export.env
nano /etc/mafiaman/appwrite-export.env
```

Set these values in that file:

```ini
APPWRITE_ENDPOINT=https://fra.cloud.appwrite.io/v1
APPWRITE_PROJECT_ID=6b07ab18000a7a4b0bcc
APPWRITE_DATABASE_ID=6b07af6f000798319ab0
APPWRITE_API_KEY=PUT_READ_ONLY_KEY_HERE
```

Then run the export without printing the environment or enabling shell tracing:

```bash
set -a
. /etc/mafiaman/appwrite-export.env
set +a
cd /path/to/mafia-man/server
npm run export:appwrite
```

The exporter only reads Appwrite and writes a timestamped, mode-0700 directory under `/var/backups`; JSON and downloaded files are mode 0600. It exports every user, table/row, bucket and file page. It does not change or delete Appwrite data. Appwrite's Users API does not expose account passwords, so accounts without portable password hashes must use a secure password-reset flow after migration.

## Read-only Appwrite export

Create a read-only Appwrite API key with access to Users, Databases/Tables, Columns, Indexes, Rows, Storage Buckets and Files. Configure it only on the Iran VPS in `/etc/mafiaman/appwrite-export.env` with `APPWRITE_ENDPOINT`, `APPWRITE_PROJECT_ID`, `APPWRITE_DATABASE_ID`, and `APPWRITE_API_KEY`. Never paste the key into chat or commit it.

Run the exporter as root (it writes a private timestamped backup directory under `/var/backups` by default):

```bash
set -a
. /etc/mafiaman/appwrite-export.env
set +a
node /var/www/mafiaman-migration/server/export-appwrite.mjs
```

The exporter reads users, table definitions, columns, indexes, rows, bucket manifests and file bytes. It does not update or delete Appwrite data. Keep the export directory private and make a separate encrypted off-server backup before migration.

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

The PostgreSQL domain, transactional game/lobby service, social/economy service, migration runner, legacy data importer, authenticated HTTP adapter, and browser transport are implemented on this branch and covered by syntax/regression CI. This is still not a complete release. Remaining acceptance work includes end-to-end SQL tests against a restored staging database, complete parity checks for every role/scenario and legacy action, Appwrite avatar/file export and import, wiring the browser transport to the Iran auth session, completing native Flutter gameplay and connecting it to the same API, and full web/iPhone/Android game-session tests. The production web client and Appwrite functions have not been switched.
