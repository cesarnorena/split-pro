# Keeping a free Supabase project awake

Supabase pauses free projects that show low database activity over 7 days. A paused
project also stops pg_cron, which is what creates SplitPro's recurring expenses. The
workflow `.github/workflows/supabase-keep-awake.yml` runs a small read query against the
database twice a day, so the project counts as active even in a week when nobody opens
the app.

Supabase's docs say a few requests a day is usually enough, but that it isn't a guarantee.
If the project is paused anyway, restoring it from the dashboard keeps the data.

## 1. Create a read-only role for the job (recommended)

Run this in the Supabase SQL editor. Use a long random password.

```sql
CREATE ROLE keepalive WITH LOGIN PASSWORD 'replace-with-a-long-random-password';
GRANT CONNECT ON DATABASE postgres TO keepalive;
GRANT USAGE ON SCHEMA public TO keepalive;
GRANT SELECT ON public."Expense" TO keepalive;
```

The role can only read the `Expense` table, so a leaked secret can't change anything.
Don't grant it access to the `cron` schema: with pg_cron's default privileges, `USAGE`
on `cron` is enough to schedule jobs. If you'd rather skip this, the same pooled
connection string the app uses also works.

## 2. Build the connection string

In the Supabase dashboard, open **Connect** and copy the **Session pooler** string.
GitHub's runners have no IPv6, and the direct connection is IPv6 only, so use the pooler.
For the role above, the user name is `keepalive.<project-ref>`:

```
postgresql://keepalive.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
```

## 3. Add the secret on GitHub

In the fork, open **Settings → Secrets and variables → Actions → New repository secret**:

- Name: `SUPABASE_KEEPALIVE_DB_URL`
- Value: the connection string from step 2

## 4. Turn on Actions in the fork

GitHub keeps workflows off in a new fork. Open the **Actions** tab and press
**I understand my workflows, go ahead and enable them**. Then open
**Supabase keep-awake** and press **Run workflow** once to check that it passes.

## Notes

- GitHub turns off scheduled workflows in public repositories after 60 days without
  repository activity. The workflow's last step calls GitHub's "enable workflow"
  endpoint on each scheduled run to keep itself on. If you ever see it disabled in the
  Actions tab, press **Enable workflow**.
- A scheduled run fails when the password changes, the project is already paused, or the
  workflow could not switch itself back on. GitHub only tells one person about it: the user
  who last changed the `cron` line in the workflow file, or, after the workflow was disabled
  and turned back on, the user who re-enabled it. That person also needs Actions
  notifications turned on in GitHub's **Settings → Notifications → Actions** (email or web,
  failed runs at least).
  The workflow's own enable call doesn't change who is told, because it runs while the
  workflow is already on. If you're not sure the notices reach you, glance at the Actions tab
  now and then.
- The job is skipped when the secret isn't set, so it does nothing in other forks.
