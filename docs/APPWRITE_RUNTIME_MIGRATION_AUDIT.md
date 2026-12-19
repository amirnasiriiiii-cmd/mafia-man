# MAFIA MAN — Appwrite runtime migration audit

Status: **audit baseline; migration not yet complete**  
Target branch: `codex/appwrite-runtime-migration`  
Production status: unchanged. This document describes repository code only; the live VPS has a separately diverged frontend and separate V2 services.

## Executive finding

The repository already contains a PostgreSQL-native game/social backend and a bearer-token HTTP transport, but the browser does not use them yet. The current `index.html` still initializes the Appwrite SDK and uses Appwrite Account, TablesDB, Storage, and Functions. Therefore removing the SDK tag alone would break authentication, profiles, avatars, room/game actions, and community features.

The staging API is not yet a production-ready drop-in:
- `server/iran-api-http.mjs` exposes authenticated `POST /api/game` and `POST /api/social`.
- `server/iran-api-server.mjs` defaults to loopback port 3103, which is already used by the currently deployed support service on the live VPS. **Do not deploy this default or change Nginx to it.**
- `web/iran-api-client.mjs` sends bearer-authenticated requests and strips a caller-supplied `userId`, but `index.html` does not import or initialize it.
- `server/social-service.mjs` explicitly disables the admin dashboard and moderator grant/revoke actions.
- The auth V2 service and the new game/social HTTP service are separate processes; the integration and routing contract must be designed and tested before any production switch.

## Runtime dependency inventory

| Area | Current repository dependency | Required Iran API replacement |
|---|---|---|
| SDK/bootstrap | Appwrite CDN script and `new Appwrite.Client/Account/TablesDB/Functions/Storage` in `index.html` | Remove SDK initialization only after every consumer has a tested replacement |
| Registration/login | Direct Appwrite account creation and Appwrite email/password sessions | Native Iran auth register/login/verify/resend/reset endpoints and bearer session persistence |
| Session restore/logout | `account.get()`, `account.deleteSession()` and Appwrite session assumptions | Iran `/api/auth/me` and logout; handle expiry and refresh/re-login UX |
| Preferences/profile | `account.getPrefs/updatePrefs` plus Appwrite profile/table calls | Canonical PostgreSQL profile API; define explicit preference columns/JSON schema and preserve existing profile data |
| Avatars | Appwrite Storage `createFile/getFileView` and Appwrite file IDs | Authenticated upload endpoint, ownership validation, public/authorized image retrieval, reference migration |
| Game/roles | `functions.createExecution` through `callRole` | Authenticated Iran game actions; preserve all role/scenario mechanics and response shapes |
| Social | `functions.createExecution` through `callSocial`; family helper directly invokes Functions | Authenticated Iran social actions; no body-supplied identity |
| Admin | `admin-panel.js` calls Appwrite social Function directly | Owner-only VPS endpoints for dashboard, moderator list, grant/revoke and real statistics |
| Progress hub | Social Function actions including progress/mission claims and event recording | VPS endpoints; keep only the two approved rankings and no generic tournament creation |
| Legacy functions | `functions/mafia-role-manager` and `functions/mafia-social-manager` | Keep as migration/reference material until the cutover is accepted; remove runtime use first, retire later |

## Existing staging components

- `server/game-service.mjs`: PostgreSQL game/room engine and role/game dispatch.
- `server/social-service.mjs`: PostgreSQL social/economy/family/forum/voice/progression actions.
- `server/iran-api-http.mjs`: bearer-authenticated dispatcher. Identity comes from the injected `authenticate` callback, not request JSON.
- `server/iran-api-server.mjs`: standalone staging HTTP server. Its default port must be changed or integrated into an existing service before deployment; current live port 3103 is occupied by support.
- `web/iran-api-client.mjs`: small browser transport; it needs integration with the real Iran auth token lifecycle.
- `server/export-appwrite.mjs` and `server/ingest-appwrite-export.mjs`: migration/export tooling, not runtime dependencies. Retain until data reconciliation and cutover are accepted.

## Confirmed functional gaps to close

1. **Authentication integration:** the current browser still creates Appwrite users and Appwrite sessions. It must use the existing Iran email registration/login/verification/password-reset/session endpoints. Guest and legacy compatibility routes must not be used for new accounts; do not delete existing guest/legacy data in this work.
2. **Profile/preferences:** replace all Appwrite account preferences and table reads/writes. Decide and test a canonical preferences representation so player name, demographics, avatar reference and UI settings do not disappear.
3. **Avatar storage:** implement browser multipart upload to the Iran auth service, map the returned VPS asset ID to the profile, and replace Appwrite file-view URLs. Verify MIME, size, ownership and cache headers.
4. **Action coverage:** enumerate every `callRole`, `callSocial`, `familyRequest`, direct Appwrite TablesDB operation and admin call. Every active UI action needs a matching authenticated API action and contract test before its old path is removed.
5. **Admin authorization:** the current staging social service returns a disabled response for `adminDashboard`, `adminGrantModerator` and `adminRevokeModerator`. Implement owner checks on the server using trusted configuration/DB state; never accept an owner flag or identity from the browser.
6. **Endpoint integration:** choose a non-conflicting route/process arrangement. Do not bind the staging service to the live support port 3103, and do not route production traffic to it during this PR.
7. **Frontend startup:** remove Appwrite error messaging only after native auth and all API modules are ready. Keep Persian RTL and iPhone behavior unchanged.
8. **Mobile client:** inventory Flutter's current auth/game calls and migrate them in a separate tested phase if not covered by this web cutover.

## Ranking and result rules (must remain true)

- Official moderators: rank by completed games they hosted or assistant-hosted. Count each room once per moderator even if a moderator appears in both roles.
- Players: rank by player score/XP.
- A draw awards neither side player XP, win/loss points, nor family points.
- Do not add generic user-created tournaments or any tournament type beyond these two official rankings.

## Safe implementation sequence

1. Finish the callsite/action inventory and create contract tests for current frontend payloads.
2. Integrate the browser transport with the Iran auth token lifecycle and prove register/login/verify/session restore/logout on a disposable test database.
3. Port profile/preferences and avatar storage with compatibility tests.
4. Port game/role and social/family/forum/progression actions; verify every action used by the UI.
5. Implement owner-only admin APIs and statistics.
6. Add full end-to-end browser tests and mobile parity tests.
7. Run migrations only on a restored staging backup; reconcile user IDs, email accounts, profiles, wallets, rooms, memberships, roles, votes, messages, family state, and avatar manifests.
8. Prepare a rollback plan and a separate cutover review. Production Nginx/systemd/database/Appwrite remain untouched until explicit approval.

## Verification status

- Existing repository unit tests must be run on this branch and CI evidence attached to the PR.
- PostgreSQL integration tests are conditional on `MAFIA_TEST_DATABASE=1` and a database name ending in `_test`; never point them at production or the live VPS database.
- No production deploy, data mutation, account deletion, Appwrite shutdown, or migration apply is authorized by this audit.
