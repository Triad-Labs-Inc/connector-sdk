# HubSpot live check

Read-only run of `@triadlabs/connectors-hubspot` against a real HubSpot
account. Each step prints a `PASS`/`FAIL` line plus the HTTP calls it made
(method, path, status), so the run also answers the questions HubSpot's docs
leave open:

- Can a Service Key read `GET /account-info/2026-09/details`? (documented with
  the `oauth` scope; step 1 prints whether a hub ID was learned)
- What does HubSpot return for an invalid key? (step 2 sends a well-formed
  placeholder key and prints the status, the body's field names, and its
  `category`)
- Does free-text search match name prefixes as a user types? (`--query`)
- Can a key with only the deals scope read deal pipelines? (run with a
  deals-only key; step 1b answers it, then the run stops)

It prints counts and record IDs by default; record names only with
`--show-names`. It never prints the key.

## Create a Service Key

You need Super Admin or the *Developer tools access* permission.

1. In HubSpot, open **Development** in the main navigation.
2. In the left sidebar, open **Keys** → **Service keys**.
3. Click **Create service key** (top right) and enter a name.
4. Click **Add new scope**, tick `crm.objects.deals.read`,
   `crm.objects.companies.read`, and `crm.objects.contacts.read`, then click
   **Update**.
5. Click **Create** (top right) and confirm.
6. Open the key, click **Show**, then **Copy**.

Put it in `examples/hubspot-live-check/.env.local` (gitignored):

```bash
HUBSPOT_SERVICE_KEY=<paste>
```

or export `HUBSPOT_SERVICE_KEY` in your shell. Without it the script prints
these steps and exits 1.

## Run

```bash
cd examples/hubspot-live-check
pnpm install
pnpm check
pnpm check --query "acme"          # free-text run, closed-won only
pnpm check --deal 1234567890       # read a specific deal
pnpm check --show-names            # include record names in the output
```

The run reads at most a handful of records: `verify`, a closed-won search
with companies (`limit: 5`), an optional free-text search, `getDeal` on the
first hit (or `--deal`), and `checkDeal` on that deal and on an ID that should
not exist. It exits 1 if any check fails. Delete the key in HubSpot when you no
longer need it.
