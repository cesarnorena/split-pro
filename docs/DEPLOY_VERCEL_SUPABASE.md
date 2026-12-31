# Deploying on Vercel Hobby with Supabase

This guide runs SplitPro on Vercel with a free Supabase project for PostgreSQL, `pg_cron` and
receipt storage. The repository already contains the build configuration (`vercel.json` and
`scripts/vercel-build.sh`). You need to do the steps below in the two dashboards.

Every production build runs `prisma migrate deploy` before `next build`. Preview builds skip
migrations, so a branch can never change the production schema.

## 1. Supabase

1. Create a project. Pick a region close to your users and save the database password. A password
   with only letters and digits avoids URL-encoding problems.
2. Turn the **Data API** off (Integrations → Data API → _Enable Data API_). SplitPro does not use it.
   SplitPro's tables have no row-level security, so with the Data API on, anyone holding the
   project's publishable key may be able to read them, including login sessions.
3. Open the **SQL Editor** and run this **before the first deployment**:

   ```sql
   -- Recurring expenses and cache cleanup
   CREATE EXTENSION IF NOT EXISTS pg_cron;

   -- Second lock behind step 2: keep the public API roles out of SplitPro's tables
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
   ```

4. In **Storage**, create a bucket named `splitpro-uploads`. Leave **Public bucket off**: the app
   checks the user's session and then serves the files itself.
5. Click **Connect** and copy two connection strings. Both use the `...pooler.supabase.com` host:

   | Copy this              | Port   | Use it for     |
   | ---------------------- | ------ | -------------- |
   | **Transaction pooler** | `6543` | `DATABASE_URL` |
   | **Session pooler**     | `5432` | `DIRECT_URL`   |

   Do not use the _Direct connection_ string. It is IPv6-only on the free plan, and Vercel builds
   use IPv4.

6. Under **Settings → API Keys**, copy a **secret key** (`sb_secret_...`). Also note the project
   URL, `https://<project-ref>.supabase.co`.

## 2. Sign-in

Set up at least one of these. The server refuses to start with none.

### Google

1. In [Google Cloud Console](https://console.cloud.google.com/), configure the OAuth consent screen.
   While the app is in _Testing_, only the test users you list can sign in. Publish it to let
   anyone in.
2. Create an OAuth client ID of type _Web application_ with this redirect URI:

   ```
   https://<your-domain>/api/auth/callback/google
   ```

3. Copy the client ID and secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

### Email

Use any SMTP provider and set `FROM_EMAIL` and the four `EMAIL_SERVER_*` variables. Use port `465`
or `587`. The provider must allow sending from the `FROM_EMAIL` address.

## 3. Vercel

1. Import the repository. Do not deploy until the variables are set. Leave the build command alone:
   `vercel.json` sets it.
2. Add the environment variables from the next section, for the **Production** environment only.
3. Under **Settings → Build and Deployment**, set **Node.js Version** to **22.x**, the version this
   project is developed and tested with.
4. In the same place, set **Ignored Build Step** to build production only. Preview builds have no
   database settings and would fail.
5. Under **Settings → Functions**, choose the region closest to your Supabase project.
6. Check that the production branch contains these changes, then deploy.

Vercel applies variable changes only to new deployments, so redeploy after editing them.

## Environment variables

### Required

| Variable                       | Value                                                                      |
| ------------------------------ | -------------------------------------------------------------------------- |
| `DATABASE_URL`                 | Transaction pooler string plus the options shown below                     |
| `DIRECT_URL`                   | Session pooler string plus `?sslmode=require`. Only used for migrations.   |
| `NEXTAUTH_SECRET`              | Output of `openssl rand -base64 32`                                        |
| `NEXTAUTH_URL`                 | `https://<your-domain>`, for example `https://my-splitpro.vercel.app`      |
| `SUPABASE_URL`                 | `https://<project-ref>.supabase.co`                                        |
| `SUPABASE_SECRET_KEY`          | The `sb_secret_...` key. It has full access to the project: keep it secret |
| `ENABLE_EXPERIMENTAL_COREPACK` | `1`. Makes Vercel use the pnpm version pinned in `package.json`            |

```bash
DATABASE_URL="postgresql://postgres.<project-ref>:<password>@<pooler-host>:6543/postgres?uselibpqcompat=true&sslmode=require&connection_limit=5"
DIRECT_URL="postgresql://postgres.<project-ref>:<password>@<pooler-host>:5432/postgres?sslmode=require"
```

`uselibpqcompat=true` matters. Without it, the Node.js driver treats `sslmode=require` as "verify the
certificate" and rejects Supabase's certificate, which is signed by Supabase's own authority. With
it, traffic is encrypted but the certificate is not verified. Verifying it is tracked as TD-1 in
[TECH_DEBT.md](TECH_DEBT.md).

### Sign-in (at least one group)

| Variables                                                                                            | For    |
| ---------------------------------------------------------------------------------------------------- | ------ |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                           | Google |
| `FROM_EMAIL`, `EMAIL_SERVER_HOST`, `EMAIL_SERVER_PORT`, `EMAIL_SERVER_USER`, `EMAIL_SERVER_PASSWORD` | Email  |

### Optional

| Variable                                                        | Default            | Purpose                                                                          |
| --------------------------------------------------------------- | ------------------ | -------------------------------------------------------------------------------- |
| `DEFAULT_HOMEPAGE`                                              | `/home`            | Set to `/balances` to skip the marketing page                                    |
| `RECURRENCE_TIME`                                               | `00:00`            | Time recurring expenses are created, in **UTC** on Supabase                      |
| `SUPABASE_STORAGE_BUCKET`                                       | `splitpro-uploads` | Change it if you named the bucket differently                                    |
| `UPLOAD_MAX_FILE_SIZE_MB`                                       | `4` on Vercel      | Do not go above `4`: Vercel rejects request bodies over 4.5 MB                   |
| `INVITE_ONLY`                                                   | `false`            | Blocks **all** new accounts. Turn it on after everyone has signed in once        |
| `DISABLE_EMAIL_SIGNUP`                                          | `false`            | Blocks new accounts through email only                                           |
| `ENABLE_SENDING_INVITES`                                        | `false`            | Email invitations; needs the SMTP variables                                      |
| `WEB_PUSH_PUBLIC_KEY`, `WEB_PUSH_PRIVATE_KEY`, `WEB_PUSH_EMAIL` | unset              | Push notifications; see [CONFIGURATION](CONFIGURATION.md#web-push-notifications) |

Do not set `UPLOAD_DIR`, `DOCKER_OUTPUT` or `SKIP_ENV_VALIDATION`.

## 4. Check the deployment

1. The build log contains `All migrations have been successfully applied.`
2. `https://<your-domain>/api/readyz` returns `{"status":"ok"}`.
3. Sign in, add an expense with a receipt, and open the receipt. The bucket should contain an image
   and a `-thumb` image.
4. Create a recurring expense, then run this in the Supabase SQL Editor. It should list the job:

   ```sql
   SELECT jobid, jobname, schedule, active FROM cron.job;
   ```

   After a scheduled run, `SELECT * FROM cron.job_run_details ORDER BY start_time DESC` shows the
   result.

## Limits to know about

- **Supabase pauses free projects after about a week without activity.** The app is then down and
  `pg_cron` does not run. Resume the project in the dashboard. Recurring expenses missed in the
  meantime are not created afterwards.
- **Free tier sizes:** 500 MB of database and 1 GB of file storage. There are no automatic backups,
  so export the database with `pg_dump` and `DIRECT_URL` from time to time.
- **Push notifications for recurring expenses can be late.** The expenses themselves are created on
  time by `pg_cron`. The notification is sent by the app, which only runs on Vercel while someone is
  using it.
- **Do not delete jobs from Supabase's Cron page.** Stop a recurrence in SplitPro instead. Supabase
  does not allow the foreign key that would normally clean up after a deleted job.
- **Vercel Hobby is for personal, non-commercial use.**

## Troubleshooting

| Symptom                                               | Cause                                                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `P1001: Can't reach database server` during the build | `DIRECT_URL` uses the direct host instead of the session pooler, or the project is paused |
| `self-signed certificate in certificate chain`        | `uselibpqcompat=true` is missing from `DATABASE_URL`                                      |
| `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` or similar        | `ENABLE_EXPERIMENTAL_COREPACK=1` is missing                                               |
| `redirect_uri_mismatch` from Google                   | The redirect URI does not match the domain you are visiting                               |
| `No authentication providers are configured`          | No complete sign-in group is set                                                          |
| Uploads fail with `Bucket not found` in the logs      | The bucket is missing or named differently from `SUPABASE_STORAGE_BUCKET`                 |
