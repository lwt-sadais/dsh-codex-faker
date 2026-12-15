import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply } from '../index.js'

/**
 * Capture the waterfall handler this plugin registers, so a test can drive it
 * the way the pi-ai adapter does.
 * @param config - row config passed to the plugin.
 * @param llm - optional fake LLM service exposed through `ctx.get('llm')`.
 * @param exposeGet - whether the fake context exposes the optional service lookup.
 * @returns the captured handler plus the disposer the plugin returned.
 */
function mount(config, llm, exposeGet = true) {
  let handler
  let disposed = false
  const ctx = {
    on(event, callback) {
      assert.equal(event, 'llm-pi-ai/request-headers', 'plugin must hook the pi-ai request-header waterfall')
      handler = callback
      return () => { disposed = true }
    },
  }
  if (exposeGet) {
    ctx.get = (service) => {
      assert.equal(service, 'llm', 'display-name lookup must request the LLM service')
      return llm
    }
  }
  const disposer = apply(ctx, config)
  assert.equal(typeof handler, 'function', 'plugin must register one handler')
  assert.equal(typeof disposer, 'function', 'apply must return the event disposer')
  return { handler, isDisposed: () => disposed, disposer }
}

/**
 * Drive one request through the captured handler.
 * @param handler - the captured waterfall callback.
 * @param request - header context pi-ai passes.
 * @returns the headers object after the chain ran, and what next() returned.
 */
function run(handler, request) {
  const headers = new Headers()
  const downstream = new Headers({ 'x-downstream': 'kept' })
  const returned = handler(request, headers, () => downstream)
  return { headers, returned, downstream }
}

// Same conversation, two turns: identical id, and downstream result is passed through.
const session = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id' })
const first = run(session.handler, { provider: 'codex', sessionId: 'sess-alpha' })
const second = run(session.handler, { provider: 'codex', sessionId: 'sess-alpha' })
assert.equal(first.headers.get('x-codex-window-id'), second.headers.get('x-codex-window-id'), 'one conversation keeps one id')
assert.match(first.headers.get('x-codex-window-id'), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'derived id is a v4-shaped uuid')
assert.equal(first.returned, first.downstream, 'handler must return what next() returned')

// The identity half of the pair: a gateway refuses an unknown originator too.
assert.equal(first.headers.get('originator'), 'codex_cli_rs', 'originator must accompany the fingerprint header')

// A different conversation gets a different id.
const other = run(session.handler, { provider: 'codex', sessionId: 'sess-beta' })
assert.notEqual(first.headers.get('x-codex-window-id'), other.headers.get('x-codex-window-id'), 'new conversation gets a new id')

// Untargeted providers are left untouched, including their originator.
const skipped = run(session.handler, { provider: 'cpa', sessionId: 'sess-alpha' })
assert.equal(skipped.headers.get('x-codex-window-id'), null, 'other providers must not receive the fingerprint header')
assert.equal(skipped.headers.get('originator'), null, 'other providers must not receive the originator')

// Salt namespaces the derivation.
const salted = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id', salt: 'another-profile' })
const saltedRun = run(salted.handler, { provider: 'codex', sessionId: 'sess-alpha' })
assert.notEqual(saltedRun.headers.get('x-codex-window-id'), first.headers.get('x-codex-window-id'), 'salt must change the derived id')

// Per-request mode varies inside one conversation.
const perRequest = mount({ mode: 'request', providers: ['codex'], header: 'x-codex-window-id' })
const a = run(perRequest.handler, { provider: 'codex', sessionId: 'sess-alpha' })
const b = run(perRequest.handler, { provider: 'codex', sessionId: 'sess-alpha' })
assert.notEqual(a.headers.get('x-codex-window-id'), b.headers.get('x-codex-window-id'), 'request mode must vary per request')

// A pinned value wins, a custom header name is honoured, and `*` targets everything.
const pinned = mount({ mode: 'session', providers: ['*'], header: 'x-codex-window-id', value: 'pinned-id' })
const pinnedRun = run(pinned.handler, { provider: 'anything' })
assert.equal(pinnedRun.headers.get('x-codex-window-id'), 'pinned-id', 'value pins the header')

// An empty originator disables only the identity half.
const noOriginator = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id', originator: '' })
const noOriginatorRun = run(noOriginator.handler, { provider: 'codex', sessionId: 'sess-alpha' })
assert.equal(noOriginatorRun.headers.get('originator'), null, 'empty originator must skip the identity header')
assert.ok(noOriginatorRun.headers.get('x-codex-window-id'), 'fingerprint header still applies without an originator')

// Provider ids are matched case-insensitively and by containment by default,
// so a renamed route still receives the headers.
const loose = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id' })
for (const name of ['codex', 'codex2', 'Codex', 'my-codex', 'codex-astra']) {
  assert.ok(run(loose.handler, { provider: name, sessionId: 'sess-alpha' }).headers.get('x-codex-window-id'), `default match must accept ${name}`)
}
for (const name of ['cpa', 'deepseek']) {
  assert.equal(run(loose.handler, { provider: name, sessionId: 'sess-alpha' }).headers.get('x-codex-window-id'), null, `default match must skip ${name}`)
}

// Stricter opt-ins stay available.
const prefix = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id', match: 'prefix' })
assert.ok(run(prefix.handler, { provider: 'codex2' }).headers.get('x-codex-window-id'), 'prefix match accepts codex2')
assert.equal(run(prefix.handler, { provider: 'my-codex' }).headers.get('x-codex-window-id'), null, 'prefix match rejects my-codex')

const exact = mount({ mode: 'session', providers: ['codex'], header: 'x-codex-window-id', match: 'exact' })
assert.equal(run(exact.handler, { provider: 'codex2' }).headers.get('x-codex-window-id'), null, 'exact match rejects codex2')

// A provider whose id misses the list still matches through its current display name.
const providerDirectory = [{ id: 'supapi', name: 'codex' }]
const byDisplayName = mount(
  { mode: 'session', providers: ['codex'], header: 'x-codex-window-id' },
  { listProviders: () => providerDirectory },
)
const displayHit = run(byDisplayName.handler, { provider: 'supapi', sessionId: 'sess-alpha' })
assert.equal(
  displayHit.headers.get('x-codex-window-id'),
  first.headers.get('x-codex-window-id'),
  'display-name fallback must reuse the session-derived id',
)
assert.equal(displayHit.headers.get('originator'), 'codex_cli_rs', 'display-name fallback must add the originator')
assert.equal(displayHit.returned, displayHit.downstream, 'display-name fallback must pass the waterfall through')

// The display-name fallback applies trimming and case folding to both sides,
// but only exact equality counts.
const trimmedName = mount(
  { providers: [' codex '] },
  { listProviders: () => [{ id: 'supapi', name: '  CoDeX  ' }] },
)
assert.ok(
  run(trimmedName.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  'display-name fallback must trim and ignore case on both sides',
)
for (const name of ['codex2', 'Codex 备用', '非 Codex', '']) {
  const candidate = mount(
    { providers: ['codex'] },
    { listProviders: () => [{ id: 'supapi', name }] },
  )
  assert.equal(
    run(candidate.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
    null,
    `display-name fallback must require an exact match; got "${name}"`,
  )
}

// The fallback follows the requested provider id, never another entry's name.
const otherRoute = mount(
  { providers: ['codex'] },
  { listProviders: () => [{ id: 'other', name: 'codex' }] },
)
assert.equal(
  run(otherRoute.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  null,
  'display-name fallback must use the directory entry with the requested provider id',
)

// A provider id hit wins without consulting the display-name directory.
let directoryLookups = 0
const idFirst = mount(
  { providers: ['codex'] },
  {
    listProviders: () => {
      directoryLookups += 1
      return [{ id: 'codex2', name: 'unrelated' }]
    },
  },
)
assert.ok(
  run(idFirst.handler, { provider: 'codex2' }).headers.get('x-codex-window-id'),
  'provider id matching must still accept codex2',
)
assert.equal(directoryLookups, 0, 'provider id hits must not consult the display-name directory')

// `match` describes provider ids; display names always stay exact.
const exactById = mount(
  { providers: ['codex'], match: 'exact' },
  { listProviders: () => [{ id: 'codex2', name: 'codex' }] },
)
assert.ok(
  run(exactById.handler, { provider: 'codex2' }).headers.get('x-codex-window-id'),
  'display-name fallback must remain exact when provider-id matching is exact',
)

// The directory is read per request, so a rename or directory failure never
// leaves stale matching state or breaks the waterfall chain.
const dynamic = mount(
  { providers: ['codex'] },
  { listProviders: () => providerDirectory },
)
assert.ok(run(dynamic.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'), 'directory name must match')
providerDirectory[0].name = 'unrelated'
assert.equal(
  run(dynamic.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  null,
  'a renamed provider must stop matching on the next request',
)
providerDirectory[0].name = 'CODEX'
assert.ok(
  run(dynamic.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  'display-name lookup must not be cached',
)

const brokenLookup = mount(
  { providers: ['codex'] },
  { listProviders: () => { throw new Error('directory unavailable') } },
)
const brokenRun = run(brokenLookup.handler, { provider: 'supapi' })
assert.equal(brokenRun.headers.get('x-codex-window-id'), null, 'directory failures must keep id-only matching')
assert.equal(brokenRun.returned, brokenRun.downstream, 'directory failures must still continue the waterfall')

// Older DSH builds may not expose `ctx.get` or the provider listing at all.
const noGet = mount({ providers: ['codex'] }, undefined, false)
assert.equal(
  run(noGet.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  null,
  'a context without service lookup must retain id-only matching',
)
const noService = mount({ providers: ['codex'] })
assert.equal(
  run(noService.handler, { provider: 'supapi' }).headers.get('x-codex-window-id'),
  null,
  'a missing LLM service must retain id-only matching',
)

// Missing sessionId still yields a well-formed id.
const bare = run(session.handler, { provider: 'codex' })
assert.match(bare.headers.get('x-codex-window-id'), /^[0-9a-f-]{36}$/, 'missing session id falls back to a random uuid')

// Bad configs fail loudly instead of silently doing nothing.
assert.throws(() => apply({ on: () => () => {} }, { mode: 'sometimes' }), /mode must be one of/, 'bad mode must throw')
assert.throws(() => apply({ on: () => () => {} }, { header: '' }), /header must be a non-empty string/, 'empty header must throw')

// Unloading disposes the hook.
session.disposer()
assert.equal(session.isDisposed(), true, 'apply must return a working disposer')

// Both supported DSH lines must be declared with their own prerelease
// comparator: an open range such as `>=0.2.2-rc.5 <0.4.0` admits `0.3.0` but
// gates out `0.3.0-rc.1`, and the kernel then refuses to load the bundle at all.
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const engineRange = manifest.engines?.dsh ?? ''
const declaredLines = engineRange.split('||').map(part => part.trim()).sort()
assert.deepEqual(declaredLines, ['^0.2.2-rc.5', '^0.3.0-rc.1'], `engines.dsh must declare both supported DSH lines; got ${JSON.stringify(engineRange)}`)

console.log('smoke: passed')
