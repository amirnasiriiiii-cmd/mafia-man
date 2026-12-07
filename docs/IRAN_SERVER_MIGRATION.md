# MAFIA MAN — Iran VPS Migration

Status: migration workstream opened; production cutover is NOT approved.

## Verified baseline

- GitHub `main` is the selected baseline for this migration branch.
- The web client in `index.html` still initializes Appwrite (project `6b07ab18000a7a4b0bcc`) and calls Appwrite Account, TablesDB, Storage and Functions APIs.
- The web client still creates anonymous Appwrite sessions, uses Appwrite email/password sessions, reads/writes profile preferences, loads avatar files and invokes server Functions.
- `functions/mafia-role-manager/index.js` authenticates using Appwrite's trusted `x-appwrite-user-id` execution header and reads/writes Appwrite TablesDB.
- `functions/mafia-social-manager/index.js` also uses Appwrite TablesDB and Appwrite identity headers. It includes chat, speech requests, votes, challenges, rooms, profiles, family, progression, tournaments and store actions. It also uses LiveKit.
- The existing Flutter foundation is an early prototype. Its current authentication workflow is Appwrite-based and its lobby is not the complete game.
- The Iran VPS has isolated test services for auth (3101) and game API (3102), while the existing production API (3000) remains live. The 3102 API is only a partial API, not a port of the full game engine.
- PostgreSQL migration schema currently covers core identity/game entities but does not yet cover all social/store/family/tournament features.
- Appwrite user inventory must be freshly exported from the live project; an older archive is not a complete current snapshot.

## Non-negotiable safety rules

1. Keep the existing production website, API, Appwrite project and Appwrite data intact until migration acceptance.
2. Never trust a client-supplied user ID. All API requests must authenticate a bearer session token against the Iran PostgreSQL `auth_sessions` table.
3. Preserve existing user IDs wherever possible so foreign keys and historical ownership remain stable.
4. New guest and email accounts receive exactly 1000 initial coins; existing wallet balances must never be reset or duplicated.
5. Do not copy passwords or create fake Appwrite JWTs. Accounts without transferable password hashes must use a secure reset/verification flow.
6. Use transactions, unique constraints, idempotency keys and row/phase locks for concurrent game and wallet operations.
7. Do not disable or delete Appwrite until web, Android, gameplay, data reconciliation and rollback tests all pass.

## Required migration work

### A. Shared API and authentication
- Finalize a single versioned Iran API contract for web and Android.
- Validate bearer tokens by hashing them and checking active, unexpired, unrevoked sessions in PostgreSQL.
- Implement account, guest, email verification, password reset, logout, current-user, profile, avatar and permissions endpoints.
- Rate-limit authentication, verification and sensitive actions.
- Remove Appwrite identity headers and never accept identity from JSON request bodies.

### B. Game engine
- Port the complete role manager and social manager to Node.js services backed by PostgreSQL.
- Preserve all current role/scenario rules, phase transitions, voting thresholds, role abilities, spectators, moderators and room lifecycle.
- Make start/advance/night actions/votes atomic and concurrency-safe.
- Keep the latest role logic and tests; do not replace it with an older backup or merge an obsolete branch wholesale.

### C. Social, economy and supporting systems
- Add and migrate schemas and APIs for chat, speech requests/reactions, challenges, families/alliances, missions, activity, tournaments/matches, store items, inventory, transactions, wallet audit and official moderators.
- Port LiveKit token issuance using server-side secrets only.
- Store and serve avatars/assets from the Iran VPS or a compatible object store under the user's control.

### D. Clients
- Replace the Appwrite SDK in the web client with the Iran API while preserving RTL UI and existing game UX.
- Connect the Flutter Android app to the same API and implement real lobby/game screens, not a placeholder.
- Configure a single public HTTPS API base URL and compatible CORS/security headers.

### E. Migration and acceptance
- Export all live Appwrite users, tables, rows, buckets and files with pagination and checksums.
- Import idempotently; reconcile counts, IDs, foreign keys, balances, profiles and file hashes.
- Test guest/email auth, multi-user rooms, every scenario/role, phases, reconnects, simultaneous votes/actions, wallet/store, social features, audio and Android.
- Prepare rollback and only then switch production traffic and retire Appwrite.

## Current blockers before deployment

- The VPS must be re-audited to confirm the exact checked-out source, uncommitted changes, current service state, Nginx routing and health responses.
- The live Appwrite export must be complete and reconciled with the database snapshot.
- The game API on port 3102 must be expanded to the full feature set; it is currently only a partial isolated API.
- No production DNS/proxy/client cutover is included in this branch's initial setup.
