import { createHash, randomUUID } from 'node:crypto'

/**
 * Row-config defaults. A row that omits a field inherits it, so the patch only
 * has to declare what it changes.
 */
const DEFAULTS = Object.freeze({
  mode: 'session',
  match: 'contains',
  header: 'x-codex-window-id',
  originatorHeader: 'originator',
  originator: 'codex_cli_rs',
  providers: ['codex'],
  salt: '',
  value: '',
})

/** Accepted values of `mode`; `session` reuses one id per conversation. */
const MODES = new Set(['session', 'request'])

/** Accepted values of `match`; how a provider id is compared to `providers`. */
const MATCHES = new Set(['contains', 'prefix', 'exact'])

/**
 * Validate the row config and fold defaults in, so request handling never
 * re-checks types.
 * @param raw - the row's `config` object, possibly `undefined`.
 * @returns the resolved settings this plugin acts on.
 * @throws Error when a field has a type or value the plugin cannot honour.
 */
function normalizeConfig(raw) {
  const source = raw ?? {}
  const mode = source.mode ?? DEFAULTS.mode
  if (typeof mode !== 'string' || !MODES.has(mode)) {
    throw new Error(`mode must be one of ${[...MODES].join(', ')}; got ${JSON.stringify(mode)}`)
  }

  const match = source.match ?? DEFAULTS.match
  if (typeof match !== 'string' || !MATCHES.has(match)) {
    throw new Error(`match must be one of ${[...MATCHES].join(', ')}; got ${JSON.stringify(match)}`)
  }

  const header = source.header ?? DEFAULTS.header
  if (typeof header !== 'string' || header.trim() === '') {
    throw new Error('header must be a non-empty string')
  }

  const originatorHeader = source.originatorHeader ?? DEFAULTS.originatorHeader
  if (typeof originatorHeader !== 'string' || originatorHeader.trim() === '') {
    throw new Error('originatorHeader must be a non-empty string')
  }

  // An empty originator turns the identity half of the pair off, for gateways
  // that only check the fingerprint header.
  const originator = source.originator ?? DEFAULTS.originator
  if (typeof originator !== 'string') {
    throw new Error('originator must be a string')
  }

  const providers = source.providers ?? DEFAULTS.providers
  if (!Array.isArray(providers) || providers.some(entry => typeof entry !== 'string' || entry.trim() === '')) {
    throw new Error('providers must be an array of non-empty provider ids')
  }

  const salt = source.salt ?? DEFAULTS.salt
  if (typeof salt !== 'string') {
    throw new Error('salt must be a string')
  }

  const value = source.value ?? DEFAULTS.value
  if (typeof value !== 'string') {
    throw new Error('value must be a string')
  }

  return { mode, match, header, originatorHeader, originator, providers, salt, value }
}

/**
 * Whether this request belongs to a provider the row targets.
 * Provider ids are matched case-insensitively; `contains` is the default so a
 * route named `codex2` or `my-codex` still receives the headers.
 * @param request - the header context pi-ai hands to the waterfall.
 * @param settings - resolved row settings.
 * @returns whether the headers should be set on this request.
 */
function targetsProvider(request, settings) {
  const providers = settings.providers
  if (providers.includes('*')) return true
  if (typeof request?.provider !== 'string') return false
  const name = request.provider.toLowerCase()
  return providers.some((entry) => {
    const needle = entry.toLowerCase()
    if (settings.match === 'exact') return name === needle
    if (settings.match === 'prefix') return name.startsWith(needle)
    return name.includes(needle)
  })
}

/**
 * Fall back to a provider's current display name when its id misses the row's
 * provider list. Display names always use trimmed, case-insensitive exact
 * matching, so partial labels such as "Codex 备用" do not capture traffic.
 * @param request - the header context pi-ai hands to the waterfall.
 * @param settings - resolved row settings.
 * @param ctx - the plugin context used to read the optional LLM provider directory.
 * @returns whether the provider's display name matches a configured entry.
 */
function matchesDisplayName(request, settings, ctx) {
  if (typeof request?.provider !== 'string' || typeof ctx?.get !== 'function') return false

  let providers
  try {
    const llm = ctx.get('llm')
    if (typeof llm?.listProviders !== 'function') return false
    providers = llm.listProviders()
  } catch {
    return false
  }
  if (!Array.isArray(providers)) return false

  const provider = providers.find(entry => entry?.id === request.provider)
  if (typeof provider?.name !== 'string') return false
  const displayName = provider.name.trim().toLowerCase()
  if (displayName === '') return false
  return settings.providers.some(entry => entry.trim().toLowerCase() === displayName)
}

/**
 * Derive a stable RFC 4122 version-4-shaped UUID from a seed, so the same
 * conversation always maps to the same id without keeping state.
 * @param seed - the value to derive from, already namespaced by the salt.
 * @returns a lowercase UUID string.
 */
function uuidFromSeed(seed) {
  const digest = createHash('sha256').update(seed).digest()
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/**
 * Pick the header value for one request.
 * @param request - the header context pi-ai hands to the waterfall.
 * @param settings - resolved row settings.
 * @returns the value to send.
 */
function resolveValue(request, settings) {
  if (settings.value !== '') return settings.value
  if (settings.mode === 'request') return randomUUID()
  const seed = request?.sessionId ?? request?.purpose ?? ''
  if (seed === '') return randomUUID()
  return uuidFromSeed(`${settings.salt}\u0000${seed}`)
}

/**
 * Add the Codex identity headers to every request a targeted provider makes.
 * Gateways built on the Codex backend check two independent things: that the
 * `originator` names a client it knows, and that at least one `x-codex-*`
 * header is present. Sending only one of them is still refused.
 * @param ctx - the plugin context; the waterfall event belongs to the pi-ai adapter.
 * @param config - the row's `config` object.
 * @returns the event disposer, so the headers stop being added on unload.
 */
export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  return ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    if (targetsProvider(request, settings) || matchesDisplayName(request, settings, ctx)) {
      if (settings.originator !== '') {
        headers.set(settings.originatorHeader, settings.originator)
      }
      headers.set(settings.header, resolveValue(request, settings))
    }
    // Waterfall hooks own the chain: skipping next() would drop every later hook.
    return next()
  })
}
