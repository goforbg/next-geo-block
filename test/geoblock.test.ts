import { describe, it, expect } from 'vitest'
import { NextRequest } from 'next/server'
import {
  createGeoBlock,
  getCountry,
  timezoneToCountry,
} from '../src/index.js'

function makeRequest(
  path: string,
  headers: Record<string, string> = {},
  cookies: Record<string, string> = {},
): NextRequest {
  const url = new URL(path, 'https://example.com')
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ')
  const allHeaders = cookieHeader
    ? { ...headers, cookie: cookieHeader }
    : headers
  return new NextRequest(url, { headers: allHeaders })
}

describe('getCountry', () => {
  it('reads x-vercel-ip-country', () => {
    const r = makeRequest('/', { 'x-vercel-ip-country': 'us' })
    expect(getCountry(r)).toBe('US')
  })

  it('falls back to cf-ipcountry', () => {
    const r = makeRequest('/', { 'cf-ipcountry': 'de' })
    expect(getCountry(r)).toBe('DE')
  })

  it('falls back to x-country-code', () => {
    const r = makeRequest('/', { 'x-country-code': 'jp' })
    expect(getCountry(r)).toBe('JP')
  })

  it('supports custom headers, tried first', () => {
    const r = makeRequest('/', {
      'x-my-country': 'fr',
      'x-vercel-ip-country': 'us',
    })
    expect(getCountry(r, ['x-my-country'])).toBe('FR')
  })

  it('returns undefined when no header is present', () => {
    expect(getCountry(makeRequest('/'))).toBeUndefined()
  })

  it('treats Cloudflare "XX" sentinel as missing', () => {
    const r = makeRequest('/', { 'cf-ipcountry': 'XX' })
    expect(getCountry(r)).toBeUndefined()
  })

  it('skips XX-emitting header and falls to next header', () => {
    const r = makeRequest('/', {
      'cf-ipcountry': 'XX',
      'x-vercel-ip-country': 'US',
    })
    expect(getCountry(r)).toBe('US')
  })
})

describe('createGeoBlock — path matching', () => {
  const geoBlock = createGeoBlock({
    rules: [
      { paths: ['/checkout', '/checkout/*'], block: ['CN', 'RU'] },
      { paths: ['/admin/*'], block: ['CN', 'RU', 'KP', 'IR'] },
      { paths: [/^\/api\/v\d+\/private/], block: ['KP'] },
    ],
    failOpen: true,
  })

  it('passes through paths with no matching rule', async () => {
    const res = await geoBlock(
      makeRequest('/about', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('blocks exact path match', async () => {
    const res = await geoBlock(
      makeRequest('/checkout', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('blocks wildcard path match', async () => {
    const res = await geoBlock(
      makeRequest('/checkout/cart', { 'x-vercel-ip-country': 'RU' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('blocks deep wildcard path match', async () => {
    const res = await geoBlock(
      makeRequest('/admin/users/123/edit', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('allows countries not in the rule', async () => {
    const res = await geoBlock(
      makeRequest('/checkout', { 'x-vercel-ip-country': 'US' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('different rules apply to different paths', async () => {
    // KP is not blocked on /checkout (only CN, RU are).
    const checkout = await geoBlock(
      makeRequest('/checkout', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(checkout.headers.get('x-middleware-next')).toBe('1')

    // KP IS blocked on /admin/*.
    const admin = await geoBlock(
      makeRequest('/admin/dashboard', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(admin.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('regex path patterns match', async () => {
    const res = await geoBlock(
      makeRequest('/api/v2/private/keys', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('regex path patterns do not over-match', async () => {
    const res = await geoBlock(
      makeRequest('/api/v2/public/posts', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })
})

describe('createGeoBlock — fail-open vs fail-closed', () => {
  it('fail-open (default): missing country passes through', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout'], block: ['CN'] }],
    })
    const res = await geoBlock(makeRequest('/checkout'))
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('fail-closed: missing country is blocked', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout'], block: ['CN'] }],
      failOpen: false,
    })
    const res = await geoBlock(makeRequest('/checkout'))
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })
})

describe('createGeoBlock — block response', () => {
  it('uses custom blockedPath', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      blockedPath: '/unavailable',
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/unavailable')
  })

  it('returns 451 when blockedPath is null and no onBlock', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      blockedPath: null,
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.status).toBe(451)
  })

  it('uses onBlock callback when provided', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      onBlock: ({ country, pathname }) =>
        new Response(JSON.stringify({ country, pathname }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body).toEqual({ country: 'CN', pathname: '/x' })
  })
})

describe('timezoneToCountry', () => {
  it('maps common canonical zones', () => {
    expect(timezoneToCountry('Asia/Kolkata')).toBe('IN')
    expect(timezoneToCountry('America/New_York')).toBe('US')
    expect(timezoneToCountry('Europe/London')).toBe('GB')
    expect(timezoneToCountry('Australia/Sydney')).toBe('AU')
  })

  it('maps legacy aliases', () => {
    expect(timezoneToCountry('Asia/Calcutta')).toBe('IN')
    expect(timezoneToCountry('Europe/Kiev')).toBe('UA')
    expect(timezoneToCountry('Asia/Saigon')).toBe('VN')
  })

  it('returns undefined for UTC / Etc zones', () => {
    expect(timezoneToCountry('UTC')).toBeUndefined()
    expect(timezoneToCountry('Etc/GMT+5')).toBeUndefined()
  })

  it('returns undefined for unknown zones', () => {
    expect(timezoneToCountry('Asia/Atlantis')).toBeUndefined()
    expect(timezoneToCountry('')).toBeUndefined()
  })
})

describe('createGeoBlock — timezone fallback', () => {
  it('disabled by default — missing country still fails open', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
    })
    const res = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Asia/Kolkata' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('reads country from default tz cookie when header missing', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const res = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Asia/Kolkata' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('reads country from default tz header when cookie missing', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-client-timezone': 'Asia/Kolkata' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('honors custom cookie and header names', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: { cookie: 'tz', header: 'x-tz' },
    })
    const cookieRes = await geoBlock(
      makeRequest('/x', {}, { tz: 'Asia/Kolkata' }),
    )
    expect(cookieRes.headers.get('x-middleware-rewrite')).toContain('/blocked')

    const headerRes = await geoBlock(
      makeRequest('/x', { 'x-tz': 'Asia/Kolkata' }),
    )
    expect(headerRes.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('country header beats timezone fallback', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    // Header says US (allowed); cookie says IN (would be blocked).
    const res = await geoBlock(
      makeRequest(
        '/x',
        { 'x-vercel-ip-country': 'US' },
        { client_tz: 'Asia/Kolkata' },
      ),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('falls back to timezone when no country header is present', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['RU'] }],
      fallbackTimezone: true,
    })
    const blocked = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Europe/Moscow' }),
    )
    expect(blocked.headers.get('x-middleware-rewrite')).toContain('/blocked')

    const allowed = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Europe/London' }),
    )
    expect(allowed.headers.get('x-middleware-next')).toBe('1')
  })

  it('unknown timezone with failOpen=true passes through', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const res = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Asia/Atlantis' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('custom resolve fn is honored', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      fallbackTimezone: {
        resolve: (tz) => (tz === 'Custom/Beijing' ? 'CN' : undefined),
      },
    })
    const res = await geoBlock(
      makeRequest('/x', {}, { client_tz: 'Custom/Beijing' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('onBlock receives source=timezone when tz fallback fires', async () => {
    let captured: { country?: string; source?: string } = {}
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
      onBlock: ({ country, source }) => {
        captured = { country, source }
        return new Response('blocked', { status: 403 })
      },
    })
    await geoBlock(makeRequest('/x', {}, { client_tz: 'Asia/Kolkata' }))
    expect(captured).toEqual({ country: 'IN', source: 'timezone' })
  })
})

describe('createGeoBlock — case insensitivity', () => {
  it('normalizes country code casing in rule and header', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['cn'] }],
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': 'cn' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })
})

describe('createGeoBlock — rule ordering and shape', () => {
  it('first matching rule wins (overlapping patterns)', async () => {
    // Both rules match /admin/users. First should win → CN blocked but KP allowed.
    const geoBlock = createGeoBlock({
      rules: [
        { paths: ['/admin/users'], block: ['CN'] },
        { paths: ['/admin/*'], block: ['CN', 'KP'] },
      ],
    })
    const kp = await geoBlock(
      makeRequest('/admin/users', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(kp.headers.get('x-middleware-next')).toBe('1')

    const cn = await geoBlock(
      makeRequest('/admin/users', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(cn.headers.get('x-middleware-rewrite')).toContain('/blocked')

    // /admin/dashboard only matches the second rule.
    const kp2 = await geoBlock(
      makeRequest('/admin/dashboard', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(kp2.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('empty rules array passes all requests through', async () => {
    const geoBlock = createGeoBlock({ rules: [] })
    const res = await geoBlock(
      makeRequest('/anything', { 'x-vercel-ip-country': 'KP' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('rule with empty block array never blocks (even matching paths)', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout'], block: [] }],
    })
    const res = await geoBlock(
      makeRequest('/checkout', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('multiple paths in one rule all match', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/a', '/b', '/c/*'], block: ['CN'] }],
    })
    for (const path of ['/a', '/b', '/c/deep/nested']) {
      const res = await geoBlock(
        makeRequest(path, { 'x-vercel-ip-country': 'CN' }),
      )
      expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
    }
  })
})

describe('createGeoBlock — URL quirks', () => {
  it('ignores query string when matching paths', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout'], block: ['CN'] }],
    })
    const res = await geoBlock(
      makeRequest('/checkout?step=2&ref=abc', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('matches paths with trailing slash via /?', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout'], block: ['CN'] }],
    })
    const res = await geoBlock(
      makeRequest('/checkout/', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('preserves the original host in the rewrite URL', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
    })
    const url = new URL('/x', 'https://shop.example.com:3000')
    const req = new NextRequest(url, {
      headers: { 'x-vercel-ip-country': 'CN' },
    })
    const res = await geoBlock(req)
    const rewrite = res.headers.get('x-middleware-rewrite')
    expect(rewrite).toContain('shop.example.com')
    expect(rewrite).toContain('/blocked')
  })
})

describe('createGeoBlock — header edge cases', () => {
  it('treats empty country header as missing', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': '' }),
    )
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('custom header takes precedence over built-in', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      countryHeaders: ['x-my-country'],
    })
    // Custom says IN (blocked), built-in says US (allowed). Custom should win.
    const res = await geoBlock(
      makeRequest('/x', {
        'x-my-country': 'IN',
        'x-vercel-ip-country': 'US',
      }),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })
})

describe('createGeoBlock — onBlock behavior', () => {
  it('async onBlock that returns NextResponse.next() acts as soft-block', async () => {
    let called = false
    const { NextResponse } = await import('next/server')
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      onBlock: async () => {
        called = true
        await new Promise((r) => setTimeout(r, 1))
        return NextResponse.next()
      },
    })
    const res = await geoBlock(
      makeRequest('/x', { 'x-vercel-ip-country': 'CN' }),
    )
    expect(called).toBe(true)
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('onBlock receives the matched rule object', async () => {
    let receivedRule: unknown = null
    const rule = { paths: ['/x'], block: ['CN'] }
    const geoBlock = createGeoBlock({
      rules: [rule],
      onBlock: ({ matchedRule }) => {
        receivedRule = matchedRule
        return new Response('blocked', { status: 403 })
      },
    })
    await geoBlock(makeRequest('/x', { 'x-vercel-ip-country': 'CN' }))
    expect(receivedRule).toBe(rule)
  })

  it('onBlock fires with empty country on fail-closed missing-header path', async () => {
    let captured: { country?: string; source?: string } = {}
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['CN'] }],
      failOpen: false,
      onBlock: ({ country, source }) => {
        captured = { country, source }
        return new Response('blocked', { status: 403 })
      },
    })
    await geoBlock(makeRequest('/x'))
    expect(captured.country).toBe('')
    expect(captured.source).toBe('header')
  })
})

describe('createGeoBlock — timezone fallback edge cases', () => {
  it('URL-encoded cookie value (Asia%2FKolkata) decodes correctly', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    // Cookie value with literal %2F instead of /
    const url = new URL('/x', 'https://example.com')
    const req = new NextRequest(url, {
      headers: { cookie: 'client_tz=Asia%2FKolkata' },
    })
    const res = await geoBlock(req)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('malformed cookie value falls through safely', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const url = new URL('/x', 'https://example.com')
    // %ZZ is invalid percent-encoding — should not throw.
    const req = new NextRequest(url, {
      headers: { cookie: 'client_tz=%ZZbad' },
    })
    const res = await geoBlock(req)
    // Unknown tz → failOpen passes through
    expect(res.headers.get('x-middleware-next')).toBe('1')
  })

  it('Cloudflare XX header falls through to timezone', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const res = await geoBlock(
      makeRequest(
        '/x',
        { 'cf-ipcountry': 'XX' },
        { client_tz: 'Asia/Kolkata' },
      ),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('cookie beats header when both present', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    // Cookie says IN (blocked), header says US tz (allowed).
    // Cookie is checked first per implementation; verify behavior is documented.
    const res = await geoBlock(
      makeRequest(
        '/x',
        { 'x-client-timezone': 'America/New_York' },
        { client_tz: 'Asia/Kolkata' },
      ),
    )
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('tz fallback with failOpen=false blocks when no signal at all', async () => {
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
      failOpen: false,
    })
    const res = await geoBlock(makeRequest('/x'))
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })
})
