# NORA managed models

Status: first slice implemented (this PR). Decisions for Pat are at the end.

## Why

The workbench inherited Mike's bring-your-own-key (BYOK) model setup: each
person saves provider keys under Settings → API Keys and picks vendor models
(Claude Opus, GPT, Gemini, Bedrock model ids). NORA One is a hosted service
for parents and advocates, not for people who hold API keys. NORA should
provide the models, name them by what they do, fall back when a provider
fails, and later bill usage through a subscription
([nora-usage-billing.md](nora-usage-billing.md)).

The alpha showed the failure mode: the VM has a Bedrock key in its
environment, so the picker treated Bedrock as a "router" with no saved
models and showed "No models available … add a model under Model
Selections".

## What changes when `NORA_MANAGED_MODELS=on`

| Area | Before | Managed |
| --- | --- | --- |
| Model picker | Vendor models per saved key | Only NORA models (NORA Drafting, NORA Quick, NORA Docket Reader); the first is chosen for someone who has never picked |
| Settings → API Keys | Listed; keys can be saved | Hidden; the page says NORA provides models. Saving a model key returns 400 (removing an old key still works) |
| Keys used for a call | Personal key, else org key, else server env | Server env only. Saved personal and organization model keys are ignored |
| Vendor ids in requests | Allowed if a key exists | Refused (`hasApiKeyForModel` is false for anything not managed) |
| Empty picker | "Add an API key" / "router has no saved models" | "NORA's models are not available right now" with no settings button |
| Titles | Provider's cheapest model | NORA Quick |

CourtListener tokens and web-search keys (Brave, Tavily, DeepSeek) are not
model keys and are unchanged.

There is no admin-only key screen. The admin path is the server
environment: provider keys live only in `backend/.env` on the host. That
keeps keys out of the database, out of the browser and out of chat.

## Catalog by function

Ids are stable and stored on chats and preferences; labels can change.
Members are tried in order; a member is skipped when its provider has no key
in the environment, and a member that fails before any output streams hands
the request to the next.

| Id | Label | Used for | Chain (default) |
| --- | --- | --- | --- |
| `nora-drafting` | NORA Drafting | Chat, reasoning, drafting motions and letters | Claude Sonnet 5.5 (Anthropic API) → Claude Sonnet 4.6 (Bedrock) → gpt-oss-120b (Bedrock) |
| `nora-quick` | NORA Quick | Fast extraction, short answers, titles | Claude Haiku 4.5 (Anthropic API) → Claude Haiku 4.5 (Bedrock) → Nova Pro (Bedrock) |
| `nora-docket` | NORA Docket Reader | Docket splitting and document classification | Claude Sonnet 4.6 (Bedrock) → Claude Sonnet 5.5 (Anthropic API) → Nova Pro (Bedrock) |

Bedrock notes from the December splitter test: on NORA's AWS account Claude
Sonnet 4.6 and Haiku 4.5 work, Claude 5.x models are not enabled, and Sonnet
4.6 is capped at 10 requests per minute until AWS raises quota
L-F6E116D7. Nova Pro and gpt-oss-120b also answered. The Bedrock ids in the
default chain (`us.anthropic.claude-sonnet-4-6`,
`us.anthropic.claude-haiku-4-5-20251001-v1:0`, `us.amazon.nova-pro-v1:0`,
`openai.gpt-oss-120b-1:0`) should be checked against the account's
inference profiles before relying on them; any can be replaced without a
code change.

## Configuration

```
NORA_MANAGED_MODELS=on
ANTHROPIC_API_KEY=...            # set by the hosting work, never per user
AWS_BEARER_TOKEN_BEDROCK=...     # optional fallback
BEDROCK_AWS_REGION=us-east-2
# Optional: replace the chains
NORA_MANAGED_MODELS_JSON={"models":[{"id":"nora-drafting","label":"NORA Drafting","function":"drafting","members":["claude-sonnet-5-5","bedrock/us.anthropic.claude-sonnet-4-6"]}]}
```

Override ids must start with `nora-`; members may be direct Anthropic,
OpenAI, Gemini or Mistral ids, or `bedrock/` and `vertex/` ids. Unknown
member shapes are never runnable, so a typo fails closed.

The docket splitter can use the same chain with
`DOCKET_SPLIT_MODEL=nora-docket` (it calls the shared `completeText`).

The frontend reads the mode from `GET /models/configured` (`managed: true`),
so no rebuild is needed. The older build flag `NEXT_PUBLIC_MANAGED_ROUTING`
still hides BYOK screens, and now shows the NORA picker instead of no picker.

## Code

- `backend/src/lib/llm/managed.ts`: catalog, env override, availability,
  primary member.
- `backend/src/lib/llm/providers.ts`: `runManagedChain` for streaming and
  one-shot calls; members always run with deployment keys.
- `backend/src/lib/llm/models.ts`, `backend/src/lib/modelSelection.ts`:
  managed ids resolve, map to their member's provider and reasoning levels,
  and are the only runnable ids in managed mode.
- `backend/src/lib/providerCredentials/`: saved model keys ignored and
  refused; key status hides vendor providers.
- Frontend: `useManagedModels`, `ModelToggle`, settings layout, API Keys
  page, `NoModelsWarningPopup`; new `managed-unavailable` reason in
  `@mike/client`.

## Not in this slice

- Usage metering and billing: designed in
  [nora-usage-billing.md](nora-usage-billing.md). The hook point is the
  `onUsage` callback in `backend/src/lib/llm/aiSdk.ts`.
- Rate-limit aware routing (for example, steering around Bedrock's 10 RPM
  Sonnet cap before it refuses) and circuit breaking.
- The Word add-in still shows its own picker.
- Model Preferences (Settings) still lists per-task preferences; in managed
  mode only NORA models are runnable there.

## Decisions for Pat

1. **Names.** NORA Drafting, NORA Quick, NORA Docket Reader. Keep, or
   rename? (Recommended: keep; ids stay fixed either way.)
2. **Primary provider.** Direct Anthropic API first, Bedrock as fallback
   (recommended, because Bedrock Sonnet is capped at 10 RPM and Claude 5.x
   is not enabled there). Or Bedrock first to keep AWS billing in one place.
3. **Non-Claude fallback.** Allow gpt-oss-120b and Nova Pro as last
   resorts (recommended for availability), or Claude-only chains so answers
   stay consistent.
4. **Old saved keys.** Ignore them and let people delete them (this PR), or
   delete all saved model keys with a migration once managed mode is
   confirmed (recommended after the alpha settles).
5. **Turn it on for the alpha VM** by setting `NORA_MANAGED_MODELS=on` in
   `backend/.env` once an Anthropic or Bedrock key is set there. Not done:
   waiting for your go-ahead.
