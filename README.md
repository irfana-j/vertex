# Vertex Regression Studio

Tracks Symphony4Cloud regression templates: which nodes/scenarios in a template are enabled, who owns them, run history, and
tickets raised against failures. React/Vite client + Express/Postgres server.

## Run (dev)
    npm install
    npm run dev          # client, http://localhost:5173

    cd server
    npm install
    npm run dev           # server, tsx watch

Needs a Postgres `DATABASE_URL` (see below) and `server/.env` filled in from `server/.env.example`.

## Docker
    cp server/.env.example server/.env   # fill in real values first
    docker compose up -d --build

Brings up `postgres` (data in the `vertex-postgres` volume) and `vertex` (client + server, built from the repo `Dockerfile`,
served on `localhost:8080`). `docker-compose.yml` passes `server/.env` straight into both containers.

## Env vars (`server/.env`, see `server/.env.example` for full comments)
- **Login**: `ADMIN_USERNAME`/`ADMIN_PASSWORD`, `USER_USERNAME`/`USER_PASSWORD` — base64-encoded passwords, seeded as the first
  `app_users` rows on first boot (`admin`/`reader` roles respectively).
- **Postgres**: `POSTGRES_USER`/`POSTGRES_PASSWORD`/`POSTGRES_DB` + `DATABASE_URL` — must agree with each other, compose doesn't
  cross-reference them.
- **SSO (optional)**: `AZURE_AD_TENANT_ID`, `AZURE_AD_CLIENT_ID`, `AZURE_AD_CLIENT_SECRET`, `AZURE_AD_REDIRECT_URI` — leave all
  blank to keep the login page to username/password only.
- **Symphony V1 / V2**: two independent connections (`SYMPHONY_*` / `SYMPHONY_V2_*`), selected by the app's environment toggle.
  Either `SYMPHONY_USERNAME`/`SYMPHONY_PASSWORD` (exchanged for a token server-side) or a long-lived `SYMPHONY_BEARER_TOKEN`
  (used as-is, no exchange). The bearer token can instead be resolved from AWS Secrets Manager at startup: leave
  `SYMPHONY_BEARER_TOKEN` blank and set `SYMPHONY_BEARER_TOKEN_SECRET_ID` (secret name or ARN) + `AWS_REGION` — the secret's
  stored value must be the plain token string, not a key/value JSON blob. Same pattern for V2 with the `SYMPHONY_V2_` prefix.
  Credentials come from the host's own IAM role, never AWS access keys in this file.

## Roles
Two global roles (`admin`, `reader` — see/act on everything) and three team-scoped ones (`team_admin`, `team_editor`,
`team_reader` — restricted to whichever team(s) the account is assigned). What each can actually do is in
`src/lib/permissions.ts`. Admins manage accounts under **Settings > Users**.

## Tickets: Equora
Raising a ticket against a failing node sends it to **Equora Work-Bot**'s machine-intake API (signed HMAC requests, no login
cookie) rather than Azure DevOps or Jira directly. Configure the integration once under **Settings > Equora** (base URL,
integration name, secret — issued by a Equora department admin under Equora's own Department settings > System
integrations). Status sync and follow-up comments poll/post through the same API afterwards (`server/src/equora.ts`,
`src/lib/equoraConnector.ts`).

Note: Equora itself may additionally forward intake tickets on to a downstream system of record (Azure DevOps or Jira),
controlled by a *separate* per-department "Ticketing integration" setting inside Equora — if a ticket's link in this app
points at Azure DevOps instead of Equora, that's this Equora-side setting (Equora > Department settings > Ticketing
integration > kind), not this app's integration.

Jira tickets are unaffected — synced read-only via a separate, pre-existing path.

## Audit log
Every settings/ticket/user-management change is recorded with before/after diffs (`server/src/auditDiff.ts`), visible under
**Settings > Audit log**.

## Tests
    npm run test -- --run       # client (vitest)

No server-side test suite exists yet.
