# SplitPro MCP server

A small [Model Context Protocol](https://modelcontextprotocol.io) server that lets Claude (or any
other MCP client) read your SplitPro groups, balances and expenses, and add new expenses for you.
It wraps SplitPro's public REST API (`/api/v1`, see [docs/API.md](../docs/API.md)) and runs on
your own computer over stdio, or as a [remote connector](#claude-on-the-web-and-mobile) served by
your SplitPro deployment. It talks to your SplitPro deployment like any other API client, with
your personal API key, so it can only see and do what your account can.

The local server lives in its own package and has no runtime dependency on the Next.js app. The
app's `/api/mcp` route (`src/pages/api/mcp.ts`) imports the same tools from `src/`, so a change
here changes both. Keep the versions of `@modelcontextprotocol/sdk` and `zod` in both
`package.json` files in step.

## Tools

| Tool                       | Kind      | What it does                                                               |
| -------------------------- | --------- | -------------------------------------------------------------------------- |
| `splitpro_get_me`          | read      | Your profile, including your user id                                       |
| `splitpro_list_groups`     | read      | Groups you belong to                                                       |
| `splitpro_get_group`       | read      | One group with members (user ids) and balances                             |
| `splitpro_list_friends`    | read      | Friends with their user ids and balances                                   |
| `splitpro_get_balances`    | read      | Balance with each friend, or per group with one friend (`friendId`)        |
| `splitpro_list_expenses`   | read      | Expenses, paginated; filter by `groupId`, `friendId`, `search`, `paidByMe` |
| `splitpro_get_expense`     | read      | One expense in full                                                        |
| `splitpro_preview_expense` | read      | Works out a new expense's split and shows the exact request, saves nothing |
| `splitpro_add_expense`     | **write** | Creates a new expense                                                      |

Read tools are annotated `readOnlyHint: true`. `splitpro_add_expense` is the only tool that
changes data. Its title says it writes, its description starts with `WRITE:`, and it is
annotated as not read-only and not idempotent. Those annotations are hints: the server saves
the expense as soon as the client calls the tool, and whether you are asked first depends on
your client's permission settings. Set your client to ask before it allows
`splitpro_add_expense` (in Claude Code, don't add it to the allowed tools). The tool only
creates expenses: it never sends an `expenseId`, so it cannot edit or overwrite an existing
expense, and there is no delete tool.

If the add fails without a clear answer from SplitPro (a timeout, a dropped connection, a server
error, or a reply without the created expense), the tool says the outcome is unknown, because
the expense may have been saved anyway. Check `splitpro_list_expenses` with the group (or friend)
it was added to before trying again: the default list only shows expenses you take part in, and
not finding it there doesn't prove it failed.

### Adding an expense

`splitpro_preview_expense` and `splitpro_add_expense` take the same input:

```json
{
  "name": "Mercado",
  "amount": "87.30",
  "currency": "BRL",
  "paidBy": 1,
  "groupId": 7,
  "category": "groceries",
  "split": { "type": "equal", "userIds": [1, 2] },
  "expenseDate": "2026-12-30",
  "note": "Pão de Açúcar"
}
```

- `amount` is a decimal string in normal units (`"87.30"`), not cents and not a JSON number,
  which would already be rounded. The server converts it with the currency's decimal digits from
  `src/lib/currency.ts` and rejects amounts with too many decimals instead of rounding them.
- `split` is either `equal` between `userIds` (leftover cents go to the first people listed, and
  such a split is saved as exact amounts so editing it in SplitPro keeps them), or
  `exact` with each person's `shares`, which must add up to `amount`. The payer is added
  automatically when they paid for someone else.
- At least one person other than the payer needs a share above zero. SplitPro drops people
  with a zero balance, so an expense without one would not show up anywhere.
- `expenseDate` is `YYYY-MM-DD` (saved at noon in your computer's time zone, so it shows as that
  day) or an ISO 8601 timestamp with an offset (`2026-12-30T18:00:00-03:00`). Impossible dates
  such as `2026-02-30` are rejected.
- `groupId` is `null` for an expense outside any group. `splitpro_add_expense` only adds such an
  expense when you are on it, as the payer or with a share. `category` defaults to `general`.

Amounts that the read tools return are in the currency's smallest unit (e.g. `4250` BRL = 42.50),
as the API returns them.

## Setup

1. In SplitPro, open **Account → API keys** and create a key for the MCP server. An expiry date
   is a good idea; you can revoke the key there at any time. The key (`spro_…`) is shown once.
2. Build the server (Node.js 22.18 or newer):

   ```bash
   cd mcp
   npm ci
   npm run build
   ```

3. Connect it to Claude with two environment variables:
   - `SPLITPRO_URL`: your SplitPro address, e.g. `https://splitpro.example.com` (`https://` is
     required; plain `http://` only works for `localhost`). Use the final address: the server
     doesn't follow redirects, so it never sends your data to another host.
   - `SPLITPRO_API_KEY`: the key from step 1.

The key is only read from the environment. Keep it in your client's local config as shown below
and never commit it.

### Claude Code

Read the key without echoing it, so it doesn't end up in your shell history, then remove it from
the shell once the server is added:

```bash
printf 'SplitPro API key: '; read -rs SPLITPRO_API_KEY; echo
claude mcp add splitpro --scope user \
  -e SPLITPRO_URL=https://splitpro.example.com \
  -e SPLITPRO_API_KEY="$SPLITPRO_API_KEY" \
  -- node /absolute/path/to/split-pro/mcp/dist/index.js
unset SPLITPRO_API_KEY
```

Claude Code stores the key in its own user config (`~/.claude.json`), like the desktop config
below.

Then run `/mcp` in Claude Code to check that `splitpro` is connected.

### Claude Desktop

Open **Settings → Developer → Edit Config** and add the server to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "splitpro": {
      "command": "node",
      "args": ["/absolute/path/to/split-pro/mcp/dist/index.js"],
      "env": {
        "SPLITPRO_URL": "https://splitpro.example.com",
        "SPLITPRO_API_KEY": "spro_…"
      }
    }
  }
}
```

Restart Claude Desktop. The SplitPro tools show up in the tools menu of a new chat.

### Claude on the web and mobile

Those can't start a program on your computer, so SplitPro also serves the same tools itself at
`https://<your-host>/api/mcp` (stateless Streamable HTTP). There is nothing to build or install;
your deployment only has to be reachable from the internet on the standard HTTPS port.

1. In SplitPro, open **Account → API keys** and create a key for the connector, ideally with an
   expiry date.
2. In Claude, open **Customize → Connectors → + Add → Add custom connector**.
3. Enter `https://<your-host>/api/mcp`, choose **API key** as the sign-in method, paste the key
   and send it as a bearer token (`Authorization: Bearer spro_…`).
4. Turn the connector on in a chat and ask Claude to list your SplitPro groups.

On Team and Enterprise plans only an owner can add a connector, for the whole organization. Don't
share your personal key that way: everyone using it would act as you.

Keep Claude asking before it uses `splitpro_add_expense`. Revoking the key in SplitPro cuts the
connector off immediately.

A plain `YYYY-MM-DD` expense date is saved at noon in the server's time zone here, usually UTC,
rather than your computer's.

## Development

```bash
npm test             # unit tests and an end-to-end test against a fake SplitPro API
npm run typecheck
npm run dev          # run from source (needs the two environment variables)
npm run gen:currencies   # refresh src/currencies.generated.ts after currency changes in the app
```

`test/sync.test.ts` imports the app's `src/lib/currency.ts` and `src/lib/category.ts` and fails
when the server's copies of the currency digits or categories drift from the app.
