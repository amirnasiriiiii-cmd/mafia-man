# MAFIA MAN — Royal Complete Game Experience

## Product direction

- Product: MAFIA MAN
- Visual system: Royal Noir — black velvet, antique gold, warm ivory, restrained crimson.
- Language: Persian, RTL by default; room codes and technical identifiers remain LTR.
- Primary device: iPhone Safari / installed PWA. Desktop is responsive, not a separate product.
- Design principle: cinematic and luxurious, but readable during fast gameplay. Gold is for hierarchy and action, not every line of text.

## Screen map

1. Account entrance: registration, sign-in, guest entry, profile and avatar selection.
2. Main royal hall: player identity, online state, primary Enter Game action and secondary destinations.
3. Lobby gateway: Academy, Friendly Club and Elite Arena.
4. Academy: short lessons for rules, roles, speech, defense and voting.
5. Room builder: scenario, privacy, capacity, language, spectators and phase timing. Advanced options stay collapsed until requested.
6. Public/private room list: room code, scenario, seats, host, readiness and entry eligibility.
7. Waiting room: host throne, assistant moderator, player seats, ready states, room code and start gate.
8. Live game: secret role card, narrator, phase timer, player actions, chat and push-to-talk.
9. Night / day / nomination / defense / final vote: same room shell, clear phase identity and role-specific actions.
10. Results: winning faction, complete role reveal, alive/eliminated roster and earned progress.
11. Player profile and settings.
12. Social destinations: families, forum, missions, store, tournaments, leaderboard, archive and watch.
13. Official moderation: owner-controlled moderator management and audit-friendly actions.

## Visual rules

- Background: near-black charcoal with subtle radial lighting; avoid flat pure black everywhere.
- Surfaces: layered charcoal/espresso panels with thin antique-gold borders and restrained glass highlights.
- Primary action: warm gold gradient with dark text; secondary action: dark panel with gold outline.
- Danger/destructive action: muted crimson; success/ready: subdued green; disabled controls must be visibly disabled.
- Avatars: consistent portrait size, gold frame, clear host/moderator/assistant indicators.
- Seats: fixed three-column arrangement on phones; names and states wrap without horizontal overflow.
- Private role: high-contrast card, never expose role information in public roster before reveal.
- Timers: tabular, high contrast, phase label adjacent to the remaining time.
- Chat and voice: separate but visually related; push-to-talk remains large enough for touch.
- Motion: subtle only; all nonessential animation stops under prefers-reduced-motion.
- Safe areas: account for iPhone top/bottom insets; no fixed control may cover gameplay.

## Game flow and invariant rules

- Entry flow: account -> main hall -> Academy/Friendly/Professional -> room list or room builder -> waiting room -> game -> results.
- Start only when every player is ready and minimum player count is met.
- Classic capacity is 12; non-classic scenarios use their agreed scenario capacity.
- Friendly and professional eligibility is enforced by the server, not by CSS or client-only checks.
- Night/day/voting/defense are explicit room states. Defense lasts exactly 60 seconds.
- Final elimination requires ceil(living players / 2) valid votes.
- A player cannot vote for themselves.
- Moderator authority, role abilities, phase transitions, room membership and rewards must be validated server-side.
- Private role information and role actions must never be trusted from client-submitted facts.
- Existing agreed role distributions and scenario rules remain authoritative; visual work must not redefine them.

## Data and backend boundary

The current GitHub default branch still contains the Appwrite-based client and Appwrite function integrations. The separate PostgreSQL V2 work on the VPS is not yet represented as a complete, deployable game backend in this repository. This design layer intentionally does not replace authentication, room APIs, phase locks, role assignment, voting or social data access. The Iranian PostgreSQL/API migration must be delivered in separately reviewed, testable stages; Appwrite remains a fallback until the full flow passes.

## Delivery stages

- Stage A — Royal design system and responsive screen polish (this branch).
- Stage B — Screen-by-screen interaction audit and accessible loading/empty/error states.
- Stage C — PostgreSQL room lifecycle: create/list/join/leave/ready/start, with concurrency and authorization tests.
- Stage D — gameplay: role assignment, private abilities, phase locks, timers, voting, defense and result calculation.
- Stage E — chat, narrator, voice and reconnection behavior.
- Stage F — profiles, wallet, missions, families, store, tournaments and moderation.
- Stage G — iPhone/Android/Desktop QA, load tests, security review, migration reconciliation and release checklist.

## Acceptance checklist

- [ ] No duplicate static HTML IDs or JavaScript syntax errors.
- [ ] Existing auth and room actions continue to call their current handlers.
- [ ] Every visible button has a real action; no decorative dead controls.
- [ ] RTL text and LTR room codes render correctly.
- [ ] 320px, 375px, 390px, 430px, tablet and desktop layouts have no horizontal overflow.
- [ ] Keyboard focus, touch targets, disabled states and reduced motion are verified.
- [ ] Role secrecy, server authorization, phase locks and voting invariants pass automated tests.
- [ ] PWA shell and service-worker cache are versioned together.
- [ ] PostgreSQL migration is complete and verified before Appwrite is retired.
