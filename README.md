# dsh-codex-faker

A Codex-backed gateway — OpenAI's own `chatgpt.com/backend-api/codex`, or a
relay shaped like it such as sub2api with a client allowlist — checks two
independent things on every request:

1. the `originator` header names a client it recognises, and
2. at least one `x-codex-*` header is present.

A plain OpenAI Responses client satisfies neither, so the gateway answers
`403 This account only allows Codex official clients`. Most clients then report
that as an invalid API key, because 401 and 403 share one failure category.

Sending only one of the two is still refused: an `originator` alone, or a
fingerprint header alone, both stay 403. This plugin adds both, once per model
request, through the `llm-pi-ai/request-headers` waterfall that the pi-ai
adapter fires. Nothing else changes: no proxy, no base URL rewrite, no header
hard-coded in a profile.

## Compatibility

`engines.dsh` is `^0.2.2-rc.5 || ^0.3.0-rc.1`, so one build serves both the
0.2.2 line from `0.2.2-rc.5` up and the 0.3.0 line from `0.3.0-rc.1` up. The
plugin adds headers through one DSH surface, the `llm-pi-ai/request-headers`
waterfall, and that surface is identical in both lines: the hook signature
`(request, headers, next) => Headers`, the `provider` / `model` / `sessionId` /
`purpose` / `baseURL` fields of the request context, the loader row shape
(`id`, `name`, `config`), the `dsh.bundle.patch` manifest field, and the
disposer an event registration returns. Display-name matching reads the
optional `llm.listProviders()` directory; when the service or listing is
unavailable, the plugin keeps provider-id-only matching.

The two lines are a union rather than one open range on purpose. A lower bound
that carries a prerelease only admits prereleases of that same version tuple,
so `>=0.2.2-rc.5 <0.4.0` would accept `0.3.0` but reject `0.3.0-rc.1`; each
line therefore needs its own comparator with the prerelease it supports.

## Behaviour

- Sets `originator: codex_cli_rs` and one `x-codex-window-id` per request.
- Default granularity of the window id: one per conversation. It is derived
  from the session id with SHA-256, so it stays the same across turns of one
  conversation and differs between conversations, without keeping state.
- `mode: request` instead generates a fresh UUID for every request.
- `value` pins one literal string, for debugging a gateway by hand.
- `originator: ""` drops the identity header, for a gateway that only checks
  the fingerprint.
- Requests are matched by provider id first. Id matching is case-insensitive
  and, by default, by containment: `codex` also covers `codex2`, `codex-astra`,
  and `my-codex`.
- If no provider id matches, the provider's current display name is read from
  `llm.listProviders()` and compared with `providers` after trimming and
  ignoring case. This fallback always uses exact equality, regardless of
  `match`, so a route with id `supapi` and `displayName: codex` is targeted by
  the default list, while display names such as `Codex 备用` are not. Display
  names are read per request; a failed lookup leaves the header chain running
  with provider-id matching only.
- `["*"]` targets every provider.

## Configuration

| Field | Type | Default | Meaning |
|---|---|---|---|
| `mode` | `session` \| `request` | `session` | Reuse one id per conversation, or generate one per request. |
| `match` | `contains` \| `prefix` \| `exact` | `contains` | How a provider id is compared to `providers`; display names always use exact matching. |
| `header` | string | `x-codex-window-id` | Fingerprint header name to set. |
| `originatorHeader` | string | `originator` | Identity header name to set. |
| `originator` | string | `codex_cli_rs` | Identity value; empty string skips this header. |
| `providers` | string[] | `["codex"]` | Provider ids and display-name targets; `["*"]` targets all. |
| `salt` | string | `""` | Namespaces the derivation, so two profiles never share ids. |
| `value` | string | `""` | Non-empty pins this literal value and ignores `mode`. |

The bundle's patch sets `mode: session`, `header: x-codex-window-id`,
`originator: codex_cli_rs` and `providers: [codex]`. Edit the row's `config` in
**Plugins** rather than editing the installed package.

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
- This only satisfies a client-identity check. A gateway that gates on plan
  entitlement still refuses the request.

## Development

```bash
node test/smoke.mjs
```

## Licence

MIT. See `LICENSE`.
