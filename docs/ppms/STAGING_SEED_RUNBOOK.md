# Hosted-staging synthetic account seed (operator runbook)

Run only after the Neon staging database exists and `npm run db:migrate` has produced `SCHEMA PASS`. Terminal only; the seed is
not a route, action or API. It creates (if missing) `psychologist001@example.invalid`, `patient001@example.invalid` and
`patient002@example.invalid`. Existing accounts are never touched, so a re-run cannot reset a password.

Refuses unless ALL hold: `APP_ENVIRONMENT=staging`, `CLINICAL_ACCESS_ENABLED=false` (set explicitly),
`PATIENT_REGISTRATION_ENABLED` not `true`, `STAGING_SEED_ENABLED=true`, **three independent credentials** set
(`STAGING_SEED_PSYCHOLOGIST_PASSWORD`, `STAGING_SEED_PATIENT001_PASSWORD`, `STAGING_SEED_PATIENT002_PASSWORD`; each 12+ characters and all
different from each other), and
`DATABASE_URL` is the Neon Singapore **direct** endpoint with database `ppms_staging` (same guard as the migration).
It never prints the URL, password, tokens or codes, and sends no real email.

1. Choose three different strong passwords (a password manager is ideal) and set the variables in your own terminal session only
   (never in the repo, a file in the repo, or chat), with the DIRECT Neon URL. Note them in your password manager: they are shown nowhere else.
2. Dry run (no connection): `npm run db:seed:staging -- --dry-run`
3. Seed: `npm run db:seed:staging`; expect `created` or `exists` for each account.
4. Close the terminal / unset the variables. Recovery tests need a deliverable mailbox: `.invalid` addresses cannot receive mail,
   so use an owner-controlled mailbox for that test (a separate decision; this script does not create one).
