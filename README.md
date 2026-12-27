# Friends Chess Championship

The app uses a single Node service for the API and built React client. Supabase
is accessed only by the server. It includes player registration and sign-in,
admin approval, Swiss rounds and standings, scheduling, and server-authoritative
chess games. One admin account can manage multiple tournaments; player accounts
are shared across events while approvals and withdrawals belong to one event.

## Run locally

1. Create a Supabase project and apply these migrations, in order, in its SQL
   editor:
   `0001_registration_and_admin.sql`,
   `0002_start_with_up_to_15_players.sql`, and
   `0003_games_rounds_and_scheduling.sql`, then
   `0004_ready_starts_without_schedule.sql` and
   `0005_reversible_game_ready.sql`, `0006_require_15_approved_to_start.sql`,
   `0007_multiple_tournaments_and_admin_controls.sql`, and
   `0008_fix_registration_rpc_status_ambiguity.sql`.
   If your database already has `0001`–`0007`, apply only `0008`.
2. Copy `.env.example` to `.env` and set `SUPABASE_URL` and the server-only
   `SUPABASE_SECRET_KEY` from Supabase's **Connect** panel.
3. Choose a shared player password and a separate admin password. Generate a
   bcrypt hash for each:

   ```powershell
   node -e "require('bcryptjs').hash('choose-a-long-admin-password', 12).then(console.log)"
   node -e "require('bcryptjs').hash('choose-a-long-player-password', 12).then(console.log)"
   ```

   Put the hashes in `ADMIN_PASSWORD_HASH` and `PLAYER_PASSWORD_HASH`,
   respectively. Set `JWT_SECRET` to at least 32 random bytes. Players use the
   same shared password to register and sign in; their player name identifies
   the account, and the admin must approve each registration.
   A match starts as soon as both players press Ready; agreeing a time is
   optional for starting, but remains useful for coordination and no-show
   forfeits. Either player can withdraw Ready while waiting; once both are
   Ready and the game starts, readiness cannot be withdrawn.
4. Install and run:

   ```powershell
   npm install
   npm run dev
   ```

   Open `http://localhost:5173`. Players can register from this default URL
   using their name and the shared player password. The admin signs in from the
   Admin tab using the separate admin password. Admins can create tournaments,
   approve and withdraw event members, re-enroll withdrawn players for future
   rounds, and end tournaments after all published games have results. Deleting
   a player disables that account globally but preserves its tournament history.
5. Run the current phase's tests and production build:

   ```powershell
   npm test
   npm run build
   ```

In development, Vite proxies `/api` to `http://localhost:3000`. Production runs
the built client and API on the same `PORT`.

When it is your turn in an active match, click one of your pieces and then a
highlighted legal destination square, or drag a piece to move. Pawn promotions
show a piece selection prompt.

## Deploy to Render

This Blueprint uses Render's Free web-service plan for hobby and test use.
On Render, the server pings its own health endpoint every two minutes to avoid
the 15-minute idle spin-down. This uses about 720-744 Free instance hours per
month, nearly the workspace's 750-hour monthly allowance; other Free services
can exhaust the shared allowance and be suspended. Free instances are for hobby
and test use, not production. Use a paid always-on service for a tournament that
requires reliable availability. See [Render's free-instance limits](https://render.com/docs/free).

1. Push this project to a GitHub repository. `.env` is ignored; do not commit it.
2. In Render, choose **New + → Blueprint**, connect that repository, and apply
   its `render.yaml`.
3. When prompted, provide `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `JWT_SECRET`,
   `ADMIN_PASSWORD_HASH`, and `PLAYER_PASSWORD_HASH` from your local `.env`
   using Render's environment-variable form. Do not put secret values in
   `render.yaml`.
4. Wait for the deploy, then check `https://<your-service>.onrender.com/api/health`
   returns `{"status":"ok"}`. The app is served at the service root.

The deployment serves the full app from one web service. Apply all database
migrations before starting the service. Active games persist moves and clocks
in Supabase for recovery after a restart. Supabase Free can pause a project
after a week of inactivity, so check its current limits before using it for a
live tournament.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (defaults to 3000) |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SECRET_KEY` | Server-only Supabase secret key (legacy `SUPABASE_SERVICE_ROLE_KEY` is also accepted) |
| `JWT_SECRET` | Secret used to sign 12-hour session tokens |
| `ADMIN_PASSWORD_HASH` | bcrypt hash for the admin sign-in password |
| `PLAYER_PASSWORD_HASH` | bcrypt hash for the shared player registration and sign-in password |

Players share one password, so anyone who knows it can sign in as any approved
player by entering that player's name. Share it only with trusted participants.
Never put the Supabase secret key, player password, or JWT secret in client code
or commit a populated `.env` file.
