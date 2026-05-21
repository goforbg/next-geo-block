/**
 * Smoke test against the BUILT artifact in dist/.
 *
 * Catches regressions where the source is correct but the bundler config,
 * exports map, or type definitions break what npm consumers actually get.
 *
 * Run AFTER `npm run build`.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { NextRequest } from 'next/server'

const DIST = resolve(__dirname, '../dist')

describe('dist artifact', () => {
  beforeAll(() => {
    if (!existsSync(`${DIST}/index.js`)) {
      throw new Error(
        'dist/index.js not found. Run `npm run build` before the smoke test.',
      )
    }
  })

  it('ESM build exports createGeoBlock and timezoneToCountry', async () => {
    const mod = await import(`${DIST}/index.js`)
    expect(typeof mod.createGeoBlock).toBe('function')
    expect(typeof mod.timezoneToCountry).toBe('function')
    expect(typeof mod.getCountry).toBe('function')
  })

  it('CJS build exports createGeoBlock and timezoneToCountry', () => {
    // require() avoids ESM/CJS interop weirdness in vitest.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createRequire } = require('node:module')
    const requireFn = createRequire(import.meta.url)
    const mod = requireFn(`${DIST}/index.cjs`)
    expect(typeof mod.createGeoBlock).toBe('function')
    expect(typeof mod.timezoneToCountry).toBe('function')
  })

  it('type definitions exist for both module formats', () => {
    expect(existsSync(`${DIST}/index.d.ts`)).toBe(true)
    expect(existsSync(`${DIST}/index.d.cts`)).toBe(true)
  })

  it('type definitions declare the public API surface', () => {
    const dts = readFileSync(`${DIST}/index.d.ts`, 'utf8')
    expect(dts).toContain('createGeoBlock')
    expect(dts).toContain('timezoneToCountry')
    expect(dts).toContain('GeoBlockRule')
    expect(dts).toContain('GeoBlockOptions')
    expect(dts).toContain('TimezoneFallback')
  })

  it('built createGeoBlock behaves identically to source — blocks matching country', async () => {
    const { createGeoBlock } = await import(`${DIST}/index.js`)
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/checkout/*'], block: ['CN', 'RU'] }],
    })
    const req = new NextRequest(new URL('/checkout/cart', 'https://x.com'), {
      headers: { 'x-vercel-ip-country': 'RU' },
    })
    const res = await geoBlock(req)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('built version honors timezone fallback', async () => {
    const { createGeoBlock } = await import(`${DIST}/index.js`)
    const geoBlock = createGeoBlock({
      rules: [{ paths: ['/x'], block: ['IN'] }],
      fallbackTimezone: true,
    })
    const req = new NextRequest(new URL('/x', 'https://x.com'), {
      headers: { cookie: 'client_tz=Asia%2FKolkata' },
    })
    const res = await geoBlock(req)
    expect(res.headers.get('x-middleware-rewrite')).toContain('/blocked')
  })

  it('bundled tz map ships meaningful coverage', async () => {
    const { timezoneToCountry } = await import(`${DIST}/index.js`)
    // Sample across continents — proves the map made it into the bundle.
    expect(timezoneToCountry('Asia/Kolkata')).toBe('IN')
    expect(timezoneToCountry('America/Los_Angeles')).toBe('US')
    expect(timezoneToCountry('Europe/Berlin')).toBe('DE')
    expect(timezoneToCountry('Africa/Lagos')).toBe('NG')
    expect(timezoneToCountry('Australia/Sydney')).toBe('AU')
    expect(timezoneToCountry('Pacific/Auckland')).toBe('NZ')
  })

  it('built bundle has no Node-only imports (edge-safe)', () => {
    const esm = readFileSync(`${DIST}/index.js`, 'utf8')
    // Edge runtime forbids these. tsup output should have none.
    expect(esm).not.toMatch(/require\s*\(\s*['"]node:/)
    expect(esm).not.toMatch(/from\s+['"]node:/)
    expect(esm).not.toMatch(/require\s*\(\s*['"]fs['"]/)
    expect(esm).not.toMatch(/require\s*\(\s*['"]path['"]/)
  })

  it('package.json exports map points at real files', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(__dirname, '../package.json'), 'utf8'),
    )
    expect(existsSync(resolve(__dirname, '..', pkg.main))).toBe(true)
    expect(existsSync(resolve(__dirname, '..', pkg.module))).toBe(true)
    expect(existsSync(resolve(__dirname, '..', pkg.types))).toBe(true)
    for (const key of Object.keys(pkg.exports['.'])) {
      const p = pkg.exports['.'][key]
      expect(existsSync(resolve(__dirname, '..', p))).toBe(true)
    }
  })
})
