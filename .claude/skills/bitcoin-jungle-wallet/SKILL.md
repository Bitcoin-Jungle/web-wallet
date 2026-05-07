---
name: bitcoin-jungle-wallet
description: Interact with a user's Bitcoin Jungle wallet programmatically over GraphQL. Use when the user asks to authenticate against bitcoinjungle.app, check balance, generate a Lightning invoice or on-chain address to receive bitcoin, send a Lightning or on-chain payment, send to another Bitcoin Jungle user (intraledger), or confirm a payment was received/sent. Covers both ad-hoc curl usage and integration code an agent can drop into a script.
---

# Bitcoin Jungle Wallet (Galoy API)

Bitcoin Jungle's wallet runs on the Galoy stack. Everything goes through one GraphQL endpoint, authenticated with a Bearer token. There is no REST API — every interaction is a `POST /graphql` with `query` + `variables`.

```
Endpoint:           https://api.mainnet.bitcoinjungle.app/graphql
Subscriptions (WS): wss://api.mainnet.bitcoinjungle.app/graphql
Auth header:        Authorization: Bearer <authToken>
Content-Type:       application/json
```

Amounts are in **satoshis** (`SatAmount`, integer). The wallet only exposes `BTC` wallets in this deployment (no USD wallet).

## When to use this skill

- The user mentions a Bitcoin Jungle wallet, `pay.bitcoinjungle.app`, or `api.mainnet.bitcoinjungle.app`.
- The user wants to script payments, build an integration, or run an ad-hoc curl against the wallet API.
- The user wants to confirm a Lightning invoice was paid, an on-chain tx settled, or a send completed.

## Workflow at a glance

1. **Authenticate** → get an `authToken` (JWT). Either reuse a token captured from the web app, or run the phone OTP flow once. For long-lived automation, mint an `accountApiKey` from a logged-in session.
2. **Discover the wallet** → `me { defaultAccount { defaultWalletId, wallets { id, balance } } }`. You need the `walletId` for every send/receive call.
3. **Receive** → `lnInvoiceCreate` (LN with amount), `lnNoAmountInvoiceCreate` (LN any amount), or `onChainAddressCurrent` (on-chain).
4. **Send** → `lnInvoicePaymentSend` / `lnNoAmountInvoicePaymentSend` (LN), `onChainPaymentSend` / `onChainPaymentSendAll` (on-chain), or `intraLedgerPaymentSend` (Bitcoin Jungle → Bitcoin Jungle).
5. **Confirm** → for receives, subscribe to `lnInvoicePaymentStatus` or poll `me.defaultAccount.wallets[].transactions`. For sends, the mutation's `status` field (`SUCCESS` / `PENDING` / `FAILURE` / `ALREADY_PAID`) is the immediate answer; for `PENDING` on-chain, poll transactions until `status: SUCCESS`.

## Conventions used in the examples

The examples use shell variables so they can be run as-is:

```bash
export BJ_API="https://api.mainnet.bitcoinjungle.app/graphql"
export BJ_TOKEN="<paste authToken here>"
export BJ_WALLET_ID="<from the 'me' query below>"
```

Every request uses the same shape:

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"...","variables":{...}}'
```

Pipe to `jq` to extract fields. All mutations return `errors: [{message}]` — always check it before assuming success.

---

## 1. Authentication

### Option A — Phone + OTP (one-time, interactive)

This mirrors what the web wallet does. Bitcoin Jungle gates the OTP request behind a Geetest captcha, so it's not fully scriptable end-to-end without a browser. The shape:

```graphql
mutation captchaCreateChallenge { captchaCreateChallenge {
  errors { message }
  result { id challengeCode newCaptcha failbackMode }
} }

mutation captchaRequestAuthCode($input: CaptchaRequestAuthCodeInput!) {
  captchaRequestAuthCode(input: $input) { errors { message } success }
}
# input: { phone, whatsapp, challengeCode, validationCode, secCode }

mutation userLogin($input: UserLoginInput!) {
  userLogin(input: $input) { errors { message } authToken }
}
# input: { phone: "+506xxxxxxxx", code: "123456" }
```

For an agent: get the user to log in once via the web wallet at `https://wallet.bitcoinjungle.app`, then have them copy the JWT from the browser (DevTools → Application → Local Storage → `galoy-session`, the `identity.token` field). That JWT is the `authToken` and goes straight into the `Authorization: Bearer …` header.

### Option B — Long-lived API key (recommended for automation)

Once you have *any* valid `authToken`, mint an API key. The key + secret pair is what production integrations should use.

```bash
# expireAt is a Unix timestamp (seconds). Example: 1 year from now.
EXPIRE_AT=$(( $(date +%s) + 365*24*3600 ))

curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" \
  -H "Content-Type: application/json" \
  -d "$(jq -nc --argjson exp "$EXPIRE_AT" '{
    query: "mutation Create($input: AccountApiKeyCreateInput!) { accountApiKeyCreate(input: $input) { errors { message } accountApiKey { key secret label expireAt } } }",
    variables: { input: { expireAt: $exp, label: "agent-integration" } }
  }')"
```

The returned `key` is shown **once** — store it. List existing keys with `query { accountApiKeys { label expireAt } }`, revoke with `mutation { accountApiKeyDisable(input: { label: "agent-integration" }) { success errors { message } } }`.

> **Note on usage**: depending on the deployment the API key is either used as the bearer token directly, or via Basic auth (`key:secret`). If `Bearer <key>` returns "Invalid auth token", retry with `-u "<key>:<secret>"` (Basic auth).

### Sanity check

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"query { me { id username phone defaultAccount { defaultWalletId wallets { id walletCurrency balance } } } }"}' \
  | jq
```

Capture the wallet id:

```bash
export BJ_WALLET_ID=$(curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d '{"query":"query { me { defaultAccount { defaultWalletId } } }"}' \
  | jq -r '.data.me.defaultAccount.defaultWalletId')
```

---

## 2. Receive — Lightning invoice

### Fixed-amount invoice

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" '{
    query: "mutation Inv($input: LnInvoiceCreateInput!) { lnInvoiceCreate(input: $input) { errors { message } invoice { paymentRequest paymentHash paymentSecret satoshis } } }",
    variables: { input: { walletId: $w, amount: 1000, memo: "coffee" } }
  }')" | jq '.data.lnInvoiceCreate'
```

`paymentRequest` is the BOLT11 string (`lnbc…`) to display/share. `paymentHash` is what you'll use to confirm payment. Invoices expire after 1 hour by default.

### No-amount (any-amount) invoice

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" '{
    query: "mutation Inv($input: LnNoAmountInvoiceCreateInput!) { lnNoAmountInvoiceCreate(input: $input) { errors { message } invoice { paymentRequest paymentHash } } }",
    variables: { input: { walletId: $w, memo: "tips" } }
  }')" | jq
```

---

## 3. Receive — On-chain address

`onChainAddressCurrent` returns the wallet's existing receive address (reusable). `onChainAddressCreate` forces a fresh one. Both take the same input.

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" '{
    query: "mutation Addr($input: OnChainAddressCurrentInput!) { onChainAddressCurrent(input: $input) { errors { message } address } }",
    variables: { input: { walletId: $w } }
  }')" | jq -r '.data.onChainAddressCurrent.address'
```

---

## 4. Send — Lightning

### Pay a BOLT11 invoice (amount encoded in invoice)

Optionally probe the routing fee first (returns the maximum fee in sats, no payment is made):

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg pr "$INVOICE" '{
    query: "mutation Probe($input: LnInvoiceFeeProbeInput!) { lnInvoiceFeeProbe(input: $input) { errors { message } amount } }",
    variables: { input: { walletId: $w, paymentRequest: $pr } }
  }')"
```

Then pay:

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg pr "$INVOICE" '{
    query: "mutation Pay($input: LnInvoicePaymentInput!) { lnInvoicePaymentSend(input: $input) { errors { message } status } }",
    variables: { input: { walletId: $w, paymentRequest: $pr, memo: "" } }
  }')" | jq '.data.lnInvoicePaymentSend'
```

`status` is one of `SUCCESS`, `PENDING`, `FAILURE`, `ALREADY_PAID`. `PENDING` means in-flight — poll the transaction list (see §6) until it resolves.

### Pay a no-amount invoice (you specify the amount)

Same shape but use `lnNoAmountInvoicePaymentSend` with an extra `amount` (sats):

```bash
-d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg pr "$INVOICE" '{
    query: "mutation Pay($input: LnNoAmountInvoicePaymentInput!) { lnNoAmountInvoicePaymentSend(input: $input) { errors { message } status } }",
    variables: { input: { walletId: $w, paymentRequest: $pr, amount: 5000, memo: "" } }
  }')"
```

---

## 5. Send — On-chain

Get the fee quote first (`onChainTxFee` is a `Query`, not a mutation):

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg a "$ADDR" '{
    query: "query Fee($walletId: WalletId!, $address: OnChainAddress!, $amount: SatAmount!, $tc: TargetConfirmations) { onChainTxFee(walletId: $walletId, address: $address, amount: $amount, targetConfirmations: $tc) { amount targetConfirmations } }",
    variables: { walletId: $w, address: $a, amount: 50000, tc: 1 }
  }')"
```

Send a specific amount:

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg a "$ADDR" '{
    query: "mutation Send($input: OnChainPaymentSendInput!) { onChainPaymentSend(input: $input) { errors { message } status } }",
    variables: { input: { walletId: $w, address: $a, amount: 50000, memo: "rent", targetConfirmations: 1 } }
  }')"
```

Sweep the entire wallet to one address: use `onChainPaymentSendAll` with the same input minus `amount`.

### Send to another Bitcoin Jungle user (intraledger, free, instant)

If both sides are on Bitcoin Jungle / Galoy, prefer this — zero fees, no Lightning routing. You need the recipient's `walletId`, which you can resolve from a username:

```graphql
query { userDefaultWalletId(username: "alice") }
```

Then:

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d "$(jq -nc --arg w "$BJ_WALLET_ID" --arg r "$RECIPIENT_WALLET_ID" '{
    query: "mutation Send($input: IntraLedgerPaymentSendInput!) { intraLedgerPaymentSend(input: $input) { errors { message } status } }",
    variables: { input: { walletId: $w, recipientWalletId: $r, amount: 1000, memo: "thanks" } }
  }')"
```

---

## 6. Confirming payments

### Did the invoice I created get paid? (receive)

**Best:** GraphQL subscription over WebSocket (instant push):

```graphql
subscription Status($input: LnInvoicePaymentStatusInput!) {
  lnInvoicePaymentStatus(input: $input) {
    errors { message }
    status   # PENDING | PAID
  }
}
# input: { paymentRequest: "lnbc..." }
```

**Simpler / curl-friendly:** poll the wallet's transactions and look for one matching the `paymentHash`:

```bash
curl -sS "$BJ_API" \
  -H "Authorization: Bearer $BJ_TOKEN" -H "Content-Type: application/json" \
  -d '{"query":"query { me { defaultAccount { wallets { id transactions(first: 20) { edges { node { id status direction settlementAmount createdAt initiationVia { __typename ... on InitiationViaLn { paymentHash } ... on InitiationViaOnChain { address } } } } } } } } }"}' \
  | jq '.data.me.defaultAccount.wallets[].transactions.edges[].node
        | select(.direction=="RECEIVE" and .initiationVia.paymentHash=="'"$PAYMENT_HASH"'")'
```

A transaction with `status: "SUCCESS"` and `direction: "RECEIVE"` confirms the receipt.

### Did the on-chain payment confirm? (receive or send)

On-chain receives appear as transactions immediately with `status: "PENDING"` and flip to `"SUCCESS"` after the configured confirmations. Same query as above, but match on `initiationVia.address` (receive) or `settlementVia.transactionHash` (send) — request `settlementVia { ... on SettlementViaOnChain { transactionHash } }` in the selection set.

### Did my send go through?

The send mutation's `status` field is the immediate answer:

| status        | meaning                                              |
| ------------- | ---------------------------------------------------- |
| `SUCCESS`     | Settled. Done.                                       |
| `PENDING`     | In-flight (LN routing or on-chain unconfirmed). Poll the transaction list until `status: SUCCESS`. |
| `FAILURE`     | Did not send. Funds untouched. Inspect `errors[].message`. |
| `ALREADY_PAID`| LN invoice was already paid (from this or another wallet). |

Common `errors[].message` causes: `INSUFFICENT_BALANCE`, `LIMIT_EXCEEDED`, `NO_ROUTE`, `NO_LIQUIDITY`, `INVOICE_PAID`, `ACCOUNT_LOCKED`.

---

## 7. Drop-in helper script

Save as `bj.sh`, then `source ./bj.sh` and call e.g. `bj_invoice 1000 "coffee"`.

```bash
: "${BJ_API:=https://api.mainnet.bitcoinjungle.app/graphql}"
: "${BJ_TOKEN:?set BJ_TOKEN}"
: "${BJ_WALLET_ID:?set BJ_WALLET_ID}"

bj_gql() {  # bj_gql '<query>' '<variables-json>'
  curl -sS "$BJ_API" \
    -H "Authorization: Bearer $BJ_TOKEN" \
    -H "Content-Type: application/json" \
    --data "$(jq -nc --arg q "$1" --argjson v "${2:-{\}}" '{query:$q,variables:$v}')"
}

bj_balance() {
  bj_gql 'query { me { defaultAccount { wallets { id walletCurrency balance } } } }' \
    | jq '.data.me.defaultAccount.wallets'
}

bj_invoice() {  # bj_invoice <sats> [memo]
  bj_gql 'mutation Inv($input: LnInvoiceCreateInput!){lnInvoiceCreate(input:$input){errors{message} invoice{paymentRequest paymentHash}}}' \
    "$(jq -nc --arg w "$BJ_WALLET_ID" --argjson a "$1" --arg m "${2:-}" '{input:{walletId:$w,amount:$a,memo:$m}}')" \
    | jq '.data.lnInvoiceCreate'
}

bj_address() {
  bj_gql 'mutation Addr($input: OnChainAddressCurrentInput!){onChainAddressCurrent(input:$input){errors{message} address}}' \
    "$(jq -nc --arg w "$BJ_WALLET_ID" '{input:{walletId:$w}}')" \
    | jq -r '.data.onChainAddressCurrent.address'
}

bj_pay_ln() {  # bj_pay_ln <bolt11>
  bj_gql 'mutation Pay($input: LnInvoicePaymentInput!){lnInvoicePaymentSend(input:$input){errors{message} status}}' \
    "$(jq -nc --arg w "$BJ_WALLET_ID" --arg p "$1" '{input:{walletId:$w,paymentRequest:$p}}')" \
    | jq '.data.lnInvoicePaymentSend'
}

bj_pay_onchain() {  # bj_pay_onchain <address> <sats> [memo]
  bj_gql 'mutation Send($input: OnChainPaymentSendInput!){onChainPaymentSend(input:$input){errors{message} status}}' \
    "$(jq -nc --arg w "$BJ_WALLET_ID" --arg a "$1" --argjson s "$2" --arg m "${3:-}" \
        '{input:{walletId:$w,address:$a,amount:$s,memo:$m,targetConfirmations:1}}')" \
    | jq '.data.onChainPaymentSend'
}

bj_wait_paid() {  # bj_wait_paid <paymentHash> [timeout_sec]
  local hash=$1 deadline=$(( $(date +%s) + ${2:-300} ))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    local hit
    hit=$(bj_gql 'query{me{defaultAccount{wallets{transactions(first:20){edges{node{status direction initiationVia{__typename ...on InitiationViaLn{paymentHash}}}}}}}}}' \
      | jq --arg h "$hash" '[.data.me.defaultAccount.wallets[].transactions.edges[].node
          | select(.direction=="RECEIVE" and .initiationVia.paymentHash==$h and .status=="SUCCESS")] | length')
    [ "$hit" -gt 0 ] && { echo paid; return 0; }
    sleep 3
  done
  echo timeout; return 1
}
```

---

## 8. Equivalent Node.js / TypeScript snippet

For an agent building a real integration, the `@galoymoney/client` package (already a dependency of this repo) wraps Apollo with all the typed hooks. For a plain script, just hit the GraphQL endpoint with `fetch`:

```ts
const API = "https://api.mainnet.bitcoinjungle.app/graphql"
const TOKEN = process.env.BJ_TOKEN!

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const r = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ query, variables }),
  })
  const { data, errors } = await r.json()
  if (errors) throw new Error(JSON.stringify(errors))
  return data as T
}

const me = await gql<{ me: { defaultAccount: { defaultWalletId: string } } }>(
  `query { me { defaultAccount { defaultWalletId } } }`,
)
const walletId = me.me.defaultAccount.defaultWalletId

const inv = await gql<{ lnInvoiceCreate: { invoice: { paymentRequest: string; paymentHash: string }; errors: { message: string }[] } }>(
  `mutation($input: LnInvoiceCreateInput!) {
     lnInvoiceCreate(input: $input) {
       errors { message }
       invoice { paymentRequest paymentHash }
     }
   }`,
  { input: { walletId, amount: 1000, memo: "demo" } },
)
console.log(inv.lnInvoiceCreate.invoice.paymentRequest)
```

---

## Reference: full operation list

Mutations: `userLogin`, `captchaCreateChallenge`, `captchaRequestAuthCode`, `userRequestAuthCode`, `accountApiKeyCreate`, `accountApiKeyDisable`, `lnInvoiceCreate`, `lnNoAmountInvoiceCreate`, `lnInvoiceFeeProbe`, `lnNoAmountInvoiceFeeProbe`, `lnInvoicePaymentSend`, `lnNoAmountInvoicePaymentSend`, `onChainAddressCurrent`, `onChainAddressCreate`, `onChainPaymentSend`, `onChainPaymentSendAll`, `intraLedgerPaymentSend`, `userUpdateUsername`, `userUpdateLanguage`, `userContactUpdateAlias`.

Queries: `me`, `globals`, `accountApiKeys`, `onChainTxFee`, `userDefaultWalletId`, `usernameAvailable`, `btcPriceList`, `businessMapMarkers`.

Subscriptions: `lnInvoicePaymentStatus`, `myUpdates`, `price`.

Schema source of truth in this repo: `src/graphql/generated.ts`.
