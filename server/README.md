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
