# Known technical debt

Problems we know about and chose to fix later. Each entry says where it is, what can go wrong,
how likely that is, and the fix we intend. When one is fixed, delete its entry in the same pull
request.

## TD-1: Database certificate is not verified on Vercel + Supabase

- **Where:** `DATABASE_URL` in [DEPLOY_VERCEL_SUPABASE.md](DEPLOY_VERCEL_SUPABASE.md)
  (`uselibpqcompat=true&sslmode=require`), used by `src/server/databaseAdapter.ts`.
- **What:** The connection to the Supabase pooler is encrypted, but the server certificate is
  not checked, because Supabase signs it with its own certificate authority.
- **Risk:** Someone who can intercept traffic between Vercel and Supabase could pose as the
  database and read the password and data. This needs an attacker on the network path.
- **Intended fix:** Download Supabase's CA certificate (project Database settings, SSL
  Configuration), pass it to `pg` as `ssl: { ca, rejectUnauthorized: true }` from a new env var
  in `createDatabaseAdapter`, drop `uselibpqcompat=true`, and test against the real pooler
  hostname. Do it when the Supabase project is set up.

## TD-2: Startup reconciliation can overwrite a concurrent recurrence edit on Supabase

- **Where:** `reconcileRecurrenceSchedules` in
  `src/server/api/services/recurrenceScheduleService.ts`, and `updateRecurrence` in
  `src/server/api/routers/expense.ts`.
- **What:** On Supabase the app can't lock `cron.job` rows, so reconciliation locks
  `ExpenseRecurrence` rows instead. `updateRecurrence` doesn't take that lock. If a user changes
  a recurrence between reconciliation reading `cron.job` and calling `cron.alter_job`,
  reconciliation writes back the old calendar fields.
- **Risk:** Low. Reconciliation only changes schedules right after `RECURRENCE_TIME` changes,
  at a cold start, and the edit has to land in the same moment. The user can edit again.
- **Intended fix:** Same as TD-3.

## TD-3: Reconciliation and template deletion take locks in opposite order on Supabase

- **Where:** `reconcileRecurrenceSchedules` (locks `ExpenseRecurrence`, then writes `cron.job`
  through `cron.alter_job`), template deletion in `src/server/api/services/splitService.ts`
  (`cron.unschedule`, then deletes the `ExpenseRecurrence` row), and the template edit there that
  removes a recurrence (same order).
- **What:** Two transactions that take the same two row locks in opposite order can deadlock.
- **Risk:** Low, same window as TD-2. Postgres detects the deadlock and aborts one side: a
  template delete fails once and can be retried, or one startup reconciliation is skipped and
  runs again at the next start. No data is lost.
- **Intended fix (TD-2 and TD-3 together):** Every schedule writer locks the
  `ExpenseRecurrence` row first (`SELECT ... FOR UPDATE` inside its transaction) and only then
  touches `cron.job`. Reconciliation takes those locks first and reads `cron.job.schedule` in a
  separate statement afterwards, so it sees the latest value. Run the unit and integration
  tests, including the recurrence integration tests, before merging.
