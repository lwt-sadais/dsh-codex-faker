# Context window id

Some Codex-shaped gateways reject a request unless it carries at least one
`x-codex-*` header. A client that speaks plain OpenAI Responses sends none, so
the gateway answers `403 This account only allows Codex official clients` — an
error most clients then report as an invalid API key.

This plugin listens to the `llm-pi-ai/request-headers` waterfall that the pi-ai
adapter fires once per model request and adds the header before the request
leaves. Nothing else changes: no proxy, no base URL rewrite, no header written
by hand in a profile.

## Behaviour

- Default header name: `x-codex-window-id`. Configurable, including any other
  `x-codex-*` name a gateway asks for.
- Default granularity: one id per conversation. The id is derived from the
  session id with SHA-256, so it stays the same across turns of one
  conversation and differs between conversations, without keeping state.
- `mode: request` instead generates a fresh UUID for every request.
- `value` pins one literal string, for debugging a gateway by hand.
- Only requests whose provider is listed in `providers` are touched. `["*"]`
  targets every provider.

## Configuration

| Field | Type | Default | Meaning |
|---|---|---|---|
| `mode` | `session` \| `request` | `session` | Reuse one id per conversation, or generate one per request. |
| `header` | string | `x-codex-window-id` | Header name to set. |
| `providers` | string[] | `["codex"]` | Provider ids to target; `["*"]` targets all. |
| `salt` | string | `""` | Namespaces the derivation, so two profiles never share ids. |
| `value` | string | `""` | Non-empty pins this literal value and ignores `mode`. |

The bundle's patch sets `mode: session`, `header: x-codex-window-id` and
`providers: [codex]`. Edit the row's `config` in **Plugins** rather than editing
the installed package.

## Verification

1. Install the bundle, confirm the **Context window id** row exists and is enabled.
2. Start a new conversation against the affected provider; the previous
   `403` becomes a normal streamed response.
3. To prove the id changes per conversation, watch the gateway's request log for
   two conversations: the two `x-codex-window-id` values differ, while turns
   inside one conversation share a value.

## Limitations

- The id is derived, not registered anywhere. A gateway that expects its own
  issued id cannot be satisfied by this plugin.
- `sessionId` is absent for some internal calls such as conversation-title
  generation; those requests fall back to a random id.
- The event is an internal DSH API. A future release may change its signature;
  re-read `dsh-llm-pi-ai` before upgrading.
- This only satisfies a header-presence check. A gateway that gates on plan
  entitlement still refuses the request.

## Development

```bash
node test/smoke.mjs
```

## Licence

MIT. See `LICENSE`.
