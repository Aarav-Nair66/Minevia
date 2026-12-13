# Minevia

A full-stack, real-time Minecraft 1.8.9 tier-testing platform. It includes accounts, global cooldowns, game-mode queues, private test rooms, live chat, image uploads, support tickets, profiles, leaderboards, tier decay, tester activity checks, moderation, custom roles, and owner controls.

## Owner account

The initial owner account is bootstrapped on first startup using environment variables:

- **Username:** `mineviaowner`
- **Password:** Set `OWNER_PASSWORD` yourself in Render's Environment settings (or in your local `.env`).

For security, the password is deliberately not hardcoded into the source code or ZIP. Use a unique password of at least 16 characters. The bootstrap account is only created if there is no owner account yet. Changing the environment variable later does not reset an existing password. Use the in-app password change endpoint/UI in a later production iteration or reset it directly through a secure database maintenance process.

Only an existing owner can promote another account to owner. Custom roles cannot grant owner status or owner-only capabilities. Testers cannot promote users or edit roles.

## Local run

1. Install Node.js 20 or newer.
2. Extract this ZIP.
3. Copy `.env.example` to `.env`.
4. Set `SESSION_SECRET` to a long random value and set `OWNER_PASSWORD` to a unique password.
5. Run:

   ```bash
   npm install
   npm start
   ```

6. Open `http://localhost:3000`.

## Deploy to Render

1. Create a GitHub repository and upload the contents of this folder.
2. In Render, create **New + → Blueprint** and select the repository (or create a Web Service with `npm install` / `npm start`).
3. If using `render.yaml`, Render creates a persistent disk and asks for `OWNER_PASSWORD` because it is marked `sync: false`.
4. Set `OWNER_PASSWORD` to a strong unique value in Render's Environment tab, then deploy.
5. Keep the persistent disk attached. SQLite and uploaded images are stored there. Do not remove the disk or its data.

The service uses Socket.IO for live chat and queue refreshes. Render's single-instance SQLite setup is intended for a starter deployment. For multiple web instances or high traffic, migrate SQLite/session storage to PostgreSQL/Redis and use shared object storage for uploads.

## Included game modes

- Fireball Fight
- Bedfight
- Side Rush
- Cross Map
- Block Fight

## Rules implemented

- One shared 20-day cooldown after a completed test, across all modes and queues.
- Players may queue for multiple modes simultaneously before a test is accepted.
- Accepting a test removes that player's other queue entries.
- First-ever test is capped at B+.
- Tier points are fixed: F 1, D- 5, D+ 10, C- 15, C+ 20, B- 25, B+ 30, A- 35, A+ 40, S- 45, S+ 50.
- Inactivity for 20 days degrades a mode's current tier by one step. Leaderboard points use the effective (possibly degraded) tier.
- Testers must complete 10 tests in each completed calendar month or lose tester status at the monthly audit. Owners are exempt.
- Tester permissions are assigned per game mode.
- Owner-only announcements and owner-only owner promotion.
- Staff applications are support tickets and are visible to staff.
- Custom roles cannot grant owner powers.

## Anti-alt limitations

Minevia uses a one-account-per-browser-device cookie, unique IGN checks, IP-based rate limiting, and account/device signals. This is deterrence, not proof of identity. A determined user can clear cookies, change browsers/devices, or use a VPN. Shared devices can also create false positives. For stronger enforcement, add Minecraft account verification or a manual staff review process. Never rely on a browser fingerprint as definitive proof.

## Important production checklist

- Use a unique `OWNER_PASSWORD` and keep it private.
- Keep `.env` out of GitHub.
- Use HTTPS (Render provides it).
- Back up the persistent disk regularly.
- Add a privacy policy and terms before opening registration publicly.
- Review support reports and moderation actions regularly.
- This is a strong functional starter, not a security-audited production service.
