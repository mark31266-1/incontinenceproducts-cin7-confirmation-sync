# Shopify confirmation code → Cin7 sale attribute

Shopify's thank-you page shows a "Confirmation #" code (9 letters and digits) instead of the order number.
A GitHub Action checks every minute and copies each recent order's code into the Cin7 Core sale attribute
**Shopify Confirmation** (Sales Attributes, slot 5), so staff can type the code into the Cin7 Sales search box.

1. Reads orders created in the last 6 hours from Shopify (`name`, `confirmationNumber`).
2. Finds the Cin7 sale whose Reference is the order name (IP…). Not imported yet → skipped, a later run gets it.
3. Writes the code into the attribute and adds "Shopify confirmation: CODE" to the sale Comments (once). Nothing else on the sale changes. It never overwrites a different attribute value.

Each run checks every minute for about 6 hours; an hourly schedule queues the next one. Logs show counts only (the repo is public). A run that ends with failures is marked failed, and GitHub emails the repo owner.

## Secrets (Settings > Secrets and variables > Actions)

| Secret | Where it comes from |
| --- | --- |
| `CIN7_ACCOUNT_ID` / `CIN7_API_KEY` | Cin7 Core > Integrations > API |
| `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET` | Dev Dashboard app with `read_orders` scope, installed on the store |

## Run it now

Actions > "Copy Shopify confirmation codes to Cin7" > Run workflow. Dry run (default) lists what
would change; untick it to write. "How many hours of orders to check" lets you catch up after an outage.
