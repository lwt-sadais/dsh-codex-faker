import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { apply } from '../index.js'

/**
 * Capture the waterfall handler this plugin registers, so a test can drive it
 * the way the pi-ai adapter does.
 * @param config - row config passed to the plugin.
 * @returns the captured handler plus the disposer the plugin returned.
 */
function mount(config) {
  let handler
  let disposed = false
  const ctx = {
    on(event, callback) {
      assert.equal(event, 'llm-pi-ai/request-headers', 'plugin must hook the pi-ai request-header waterfall')
      handler = callback
      return () => { disposed = true }
    },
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

console.log('smoke: 20 assertions passed')
