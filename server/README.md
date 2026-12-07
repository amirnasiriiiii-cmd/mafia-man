# MAFIA MAN — Iran VPS backend (staging)

This directory contains the PostgreSQL-native game and social backend being developed for the Iran VPS. It is isolated from production: no Appwrite function, live website, Android build, or production route is switched by these files.

## Components

- `game-domain.mjs`: role quotas, the nine scenarios, phase transitions, voting, win conditions, and night-resolution rules.
- `game-service.mjs`: transactional room/lobby/game operations. State-changing room operations use PostgreSQL transactions and row locks.
- `social-service.mjs`: profile, social, family/alliance, challenge, forum/chat, tournament, store/wallet, missions, and LiveKit operations.
- `iran-api-http.mjs`: authenticated `POST /api/game` and `POST /api/social` handler. Legacy room/game actions sent to the social route are bridged to the same game service.
- `iran-api-server.mjs`: standalone Node 22 HTTP entry point. It validates SHA-256 bearer-token hashes against active, unexpired, unrevoked `mafiaman.auth_sessions` rows and binds to `127.0.0.1:3103` by default.
- `web/iran-api-client.mjs`: browser transport for the Iran bearer token. It strips client-supplied `userId` values. It is not yet wired to the production `index.html` auth/session flow.
- `migrations/`: additive SQL schema migrations.
- `run-migrations.mjs`: checksum-tracked SQL migration runner; dry-run is the default.
- `migrate-legacy-game-data.mjs`: additive, deterministic legacy game-data importer; dry-run is the default.
- `export-appwrite.mjs`: read-only Appwrite export for users, table definitions/columns/indexes/rows, buckets, file metadata and file bytes.

The HTTP handler accepts identity only from the verified authentication callback. It never trusts a `userId` in the request body. Admin dashboard and grant/revoke actions deliberately remain disabled while the admin panel is closed.

## Local checks

Use Node.js 22 or newer:

```bash
npm install
npm run check
npm test
```

The PostgreSQL integration test runs only when `MAFIA_TEST_DATABASE=1` and `DATABASE_URL` points to a database whose name ends in `_test`. It drops and recreates the `mafiaman` schema, so never point it at a real or staging database.

## Isolated staging API

Configure a protected environment file with `DATABASE_URL`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Then, from this directory:

```bash
npm install --omit=dev
npm start
```

The server listens on loopback port 3103 by default. Keep it behind nginx; do not expose port 3103 publicly or bind it to `0.0.0.0`. Do not start it on a port already used by the current V2 test services. Authentication sessions must be issued by the trusted Iran auth service and stored as token hashes in PostgreSQL.

## Read-only Appwrite export

Create a read-only Appwrite API key with access to Users, Databases/Tables, Columns, Indexes, Rows, Storage Buckets, and Files. Configure it only on the Iran VPS in `/etc/mafiaman/appwrite-export.env`:

```bash
install -d -m 700 /etc/mafiaman
install -m 600 /dev/null /etc/mafiaman/appwrite-export.env
nano /etc/mafiaman/appwrite-export.env
```

Set these values in that file; never paste the key into chat or commit it:

```ini
APPWRITE_ENDPOINT=https://fra.cloud.appwrite.io/v1
APPWRITE_PROJECT_ID=6b07ab18000a7a4b0bcc
APPWRITE_DATABASE_ID=6b07af6f000798319ab0
APPWRITE_API_KEY=PUT_READ_ONLY_KEY_HERE
```

Run the exporter from the checked-out repository's `server` directory without printing the environment or enabling shell tracing:

```bash
set -a
. /etc/mafiaman/appwrite-export.env
set +a
npm run export:appwrite
```

It writes a private timestamped directory under `/var/backups` by default; JSON and downloaded files are mode 0600. It only reads Appwrite and never updates or deletes source data. Appwrite's Users API does not expose account passwords, so accounts without portable password hashes must use a secure password-reset flow after migration. Keep the export private and create a separate encrypted off-server backup.

## Safe schema and data migration

Load the protected PostgreSQL environment without printing it:

```bash
set -a
. /etc/mafiaman/database.env
set +a
npm run migrate                  # dry-run: prints migration checksums
npm run migrate -- --apply       # applies tracked SQL migrations
npm run migrate:legacy           # dry-run: reports legacy row counts
npm run migrate:legacy -- --apply # additive import; never deletes source rows
```

Run these commands first against a restored staging backup. The SQL runner checks migration checksums. After a fresh export, ingest it into the immutable staging tables with dry-run first:

\`\`\`bash
npm run ingest:appwrite -- /var/backups/mafiaman-appwrite-EXPORT_TIMESTAMP
npm run ingest:appwrite -- /var/backups/mafiaman-appwrite-EXPORT_TIMESTAMP --apply
\`\`\`

The ingestion command verifies every JSON count and every file's byte size/SHA-256 before inserting anything. It is idempotent and stores users, table definitions, columns, indexes, rows, buckets, and file metadata/path references in `appwrite_export_*` staging tables; it does not overwrite canonical rows or delete Appwrite data. The separate legacy game importer uses deterministic IDs and `ON CONFLICT DO NOTHING` to migrate game records from legacy tables already present in PostgreSQL (rooms, room players, roles, votes, and messages). Mapping staged live Appwrite users/profiles/wallets and moving avatar/file bytes into canonical Iran storage are still release blockers. Compare row counts, IDs, wallets, roles, room memberships, messages, votes, and file manifests before any cutover.

## Release boundary

This branch is not a release build. Before production cutover, the remaining work includes:

- Fresh read-only Appwrite export and reconciliation against the live project
- Avatar/file bytes moved to Iran storage and all references verified
- Web `index.html` auth/session flow switched to the Iran auth API and browser client
- Complete native Flutter gameplay and connection to the same Iran API
- End-to-end tests for every role/scenario, concurrent room/game/economy operations, auth, wallets, chat, voice, store, tournaments, and account recovery
- VPS audit, full PostgreSQL backup, staging restore, acceptance, and a staged traffic cutover

Do not merge this draft into `main`, do not run migrations against production, do not switch nginx to port 3103, and do not disable Appwrite until every acceptance test passes.