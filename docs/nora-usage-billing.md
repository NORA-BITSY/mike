# NORA usage-based subscription billing (design only)

Status: design. Nothing here creates Stripe products, prices, meters or
customers, and nothing charges anyone. Decisions for Pat are at the end.

Builds on [nora-managed-models.md](nora-managed-models.md): every model call
now runs on NORA's own provider keys, so NORA pays the providers and needs to
recover that cost per person.

## Shape

1. **Meter inside NORA first.** Every managed-model call writes one usage
   row: who, which NORA model, which member actually answered, input,
   output and cached tokens, and its cost in NORA credits. This is the
   source of truth for caps and for the person's usage page, whether or not
   Stripe is connected.
2. **One unit: NORA credits.** Members differ in price (Sonnet versus
   Haiku versus Nova), so NORA converts each call to credits with a
   server-side rate table (credits per million input / output / cached
   tokens per member). People see credits, never vendor prices. 1 credit =
   US$0.01 of list cost is a simple starting rate; the markup goes in the
   plan price, not in the conversion.
3. **Report to Stripe in batches.** A job sums each customer's new credits
   every 15 minutes and sends one Stripe Billing meter event per customer
   (`event_name: nora_credits`, `payload: { stripe_customer_id, value }`,
   with an idempotency `identifier` per batch). The Stripe meter aggregates
   with `sum`. Stripe invoices the metered price at period end.
4. **Enforce caps in NORA, not Stripe.** Stripe bills usage after the fact
   and does not stop calls. Before each call NORA checks the person's
   remaining allowance and spend cap from its own ledger and refuses with a
   clear message ("You've reached this month's limit") when exceeded.

## Data (new migration, later slice)

- `nora_usage_events`: `id`, `user_id`, `org_id` (nullable), `model_id`
  (`nora-drafting`), `member` (concrete id), `input_tokens`,
  `output_tokens`, `cached_tokens`, `credits` (numeric), `source` (chat,
  tabular, docket split, title), `created_at`, `reported_batch_id`.
  Owner-only RLS for reads; writes by the service role only.
- `nora_billing_accounts`: `user_id` (or `org_id`), `stripe_customer_id`,
  `plan` (`alpha_free`, `standard`, ...), `monthly_allowance_credits`,
  `spend_cap_credits` (nullable = plan default), `period_start`.
- `nora_credit_rates`: member id → credits per million tokens by type,
  versioned by `effective_from`, so past usage keeps its rate.

Hook: `onUsage` in `backend/src/lib/llm/aiSdk.ts` already reports token
usage per call; `runManagedChain` knows which member answered. Writing the
row there covers chat, tabular review, titles and the docket splitter.

## Plans (proposal)

| Plan | Price | Included | Over the allowance | Default cap |
| --- | --- | --- | --- | --- |
| Alpha (invite-only) | Free | 2,000 credits / month (~US$20 list) | Blocked | = allowance |
| Standard | US$X / month flat | Y credits | Metered at Z per credit | 2× allowance, person can lower |
| Organization (advocates, clinics) | Per seat + pooled credits | Pooled | Metered | Set by org admin |

In Stripe this is a subscription with a flat price plus a metered price
attached to the `nora_credits` meter. The included allowance can be done
either with a tiered metered price (first Y units at 0) or with Stripe
billing credits granted each period; tiered pricing is simpler to start.

## Stripe objects to create later (not now)

- Meter `nora_credits` (aggregation `sum`, customer mapping by
  `stripe_customer_id`).
- Product "NORA One"; prices: flat monthly, metered tiered on the meter.
- Customer per billing account, created at first upgrade (alpha users need
  none).
- Webhooks: `customer.subscription.*` and `invoice.paid` /
  `invoice.payment_failed` to update `nora_billing_accounts.plan` and pause
  usage on non-payment.
- Stripe Checkout for upgrade, Customer Portal for card and cancellation.

Stripe also offers LLM token billing through Metronome (provider price
sync, credit packs). It suits reselling tokens at scale; for NORA's size,
plain Billing Meters plus NORA's own credit table is less to run. Worth
revisiting if pricing gets complex.

## Fee waivers and fairness

Many NORA users are parents in CHIPS cases with fee waivers. A plan flag
(`waived`) keeps the meter running for cost tracking but never sends
events to Stripe, with an allowance set by NORA. This mirrors court fee
waivers and keeps reporting honest.

## Decisions for Pat

1. **Unit.** Bill in NORA credits (recommended) or raw tokens per model.
2. **Alpha allowance.** 2,000 credits/month free, blocked above it
   (recommended), or unlimited during the alpha with metering only.
3. **Who pays.** Individuals only at first (recommended), or organizations
   (clinics, advocates) from the start.
4. **Waived plan** for parents with fee waivers: yes (recommended) or not
   yet.
5. **Prices** X, Y, Z for Standard: yours to set once a month of alpha
   usage is metered.
