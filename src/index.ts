import { NextResponse, type NextRequest } from 'next/server'
import { timezoneToCountry } from './tz-country.js'

export type CountryCode = string

export interface GeoBlockRule {
  /**
   * Path patterns this rule applies to. Supports:
   *   - exact paths:        '/checkout'
   *   - trailing wildcard:  '/admin/*'        (any depth under /admin)
   *   - single-segment '*': '/u/* /settings'  (matches /u/<anything>/settings)
   *   - regex (anchored):   /^\/api\/v\d+\/private/
   */
  paths: Array<string | RegExp>
  /** ISO 3166-1 alpha-2 codes to block on these paths. Case-insensitive. */
  block: CountryCode[]
}

export type OnBlock = (ctx: {
  request: NextRequest
  country: CountryCode
  pathname: string
  matchedRule: GeoBlockRule
  /** How the country was resolved. */
  source: 'header' | 'timezone'
}) => Response | NextResponse | Promise<Response | NextResponse>

/**
 * Use the client's local timezone as a country fallback when no country
 * header is present. The client must have already populated a cookie or
 * header — middleware/proxy cannot read `Intl.DateTimeFormat()` directly.
 * See README for the client snippet.
 *
 * Pass `true` for defaults (cookie `client_tz`, header `x-client-timezone`).
 */
export type TimezoneFallback =
  | boolean
  | {
      cookie?: string
      header?: string
      /**
       * Custom IANA → ISO 3166-1 alpha-2 resolver. Overrides the bundled map.
       */
      resolve?: (tz: string) => CountryCode | undefined
    }

export interface GeoBlockOptions {
  rules: GeoBlockRule[]
  /**
   * Path to rewrite blocked requests to. Defaults to '/blocked'.
   * Set to `null` to skip the default rewrite and use `onBlock` (or a 451).
   */
  blockedPath?: string | null
  /**
   * When the country still can't be resolved (no header, no timezone),
   * let the request through (true) or treat it as blocked (false). Default: true.
   */
  failOpen?: boolean
  /**
   * Custom response when a request is blocked. Overrides `blockedPath`.
   */
  onBlock?: OnBlock
  /**
   * Additional headers to read country from, tried first.
   * Built-ins: x-vercel-ip-country, cf-ipcountry, x-country-code.
   */
  countryHeaders?: string[]
  /** See {@link TimezoneFallback}. Default: false. */
  fallbackTimezone?: TimezoneFallback
}

const DEFAULT_HEADERS = [
  'x-vercel-ip-country',
  'cf-ipcountry',
  'x-country-code',
] as const

const DEFAULT_TZ_COOKIE = 'client_tz'
const DEFAULT_TZ_HEADER = 'x-client-timezone'

export function getCountry(
  request: NextRequest,
  extraHeaders: string[] = [],
): CountryCode | undefined {
  for (const header of [...extraHeaders, ...DEFAULT_HEADERS]) {
    const value = request.headers.get(header)
    if (!value) continue
    const code = value.toUpperCase()
    // Cloudflare emits "XX" when it can't determine the country.
    // Treat that as "unknown" so timezone fallback can still fire.
    if (code === 'XX') continue
    return code
  }
  return undefined
}

interface TimezoneFallbackConfig {
  cookie: string
  header: string
  resolve: (tz: string) => CountryCode | undefined
}

function normalizeTimezoneFallback(
  fb: TimezoneFallback | undefined,
): TimezoneFallbackConfig | undefined {
  if (!fb) return undefined
  if (fb === true) {
    return {
      cookie: DEFAULT_TZ_COOKIE,
      header: DEFAULT_TZ_HEADER,
      resolve: timezoneToCountry,
    }
  }
  return {
    cookie: fb.cookie ?? DEFAULT_TZ_COOKIE,
    header: fb.header ?? DEFAULT_TZ_HEADER,
    resolve: fb.resolve ?? timezoneToCountry,
  }
}

function getCountryFromTimezone(
  request: NextRequest,
  cfg: TimezoneFallbackConfig,
): CountryCode | undefined {
  const raw =
    request.cookies.get(cfg.cookie)?.value ??
    request.headers.get(cfg.header) ??
    undefined
  if (!raw) return undefined
  // Cookie values are URI-encoded by our recommended client snippet.
  let tz: string
  try {
    tz = decodeURIComponent(raw)
  } catch {
    tz = raw
  }
  const country = cfg.resolve(tz)
  return country ? country.toUpperCase() : undefined
}

function patternToRegex(pattern: string): RegExp {
  // '*' → match a single path segment (no slashes)
  // trailing '/*' or '/**' → match any depth
  let body = pattern
  let suffix = ''
  const trailing = body.match(/\/\*\*?$/)
  if (trailing) {
    body = body.slice(0, -trailing[0].length)
    suffix = '(?:/.*)?'
  }
  const escaped = body
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]+')
  return new RegExp(`^${escaped}${suffix}/?$`)
}

interface CompiledRule {
  matchers: RegExp[]
  block: Set<CountryCode>
  source: GeoBlockRule
}

function compileRules(rules: GeoBlockRule[]): CompiledRule[] {
  return rules.map((rule) => ({
    matchers: rule.paths.map((p) =>
      p instanceof RegExp ? p : patternToRegex(p),
    ),
    block: new Set(rule.block.map((c) => c.toUpperCase())),
    source: rule,
  }))
}

function matchRule(
  compiled: CompiledRule[],
  pathname: string,
): CompiledRule | undefined {
  return compiled.find((rule) =>
    rule.matchers.some((re) => re.test(pathname)),
  )
}

export function createGeoBlock(options: GeoBlockOptions) {
  const compiled = compileRules(options.rules)
  const blockedPath =
    options.blockedPath === undefined ? '/blocked' : options.blockedPath
  const failOpen = options.failOpen ?? true
  const extraHeaders = options.countryHeaders ?? []
  const tzFallback = normalizeTimezoneFallback(options.fallbackTimezone)

  return async function geoBlock(
    request: NextRequest,
  ): Promise<NextResponse | Response> {
    const pathname = request.nextUrl.pathname
    const rule = matchRule(compiled, pathname)

    // No rule for this path → pass through.
    if (!rule) return NextResponse.next()

    let country = getCountry(request, extraHeaders)
    let source: 'header' | 'timezone' = 'header'

    if (!country && tzFallback) {
      const tzCountry = getCountryFromTimezone(request, tzFallback)
      if (tzCountry) {
        country = tzCountry
        source = 'timezone'
      }
    }

    if (!country) {
      if (failOpen) return NextResponse.next()
      return blockResponse(request, rule.source, '', source, options, blockedPath)
    }

    if (rule.block.has(country)) {
      return blockResponse(
        request,
        rule.source,
        country,
        source,
        options,
        blockedPath,
      )
    }

    return NextResponse.next()
  }
}

async function blockResponse(
  request: NextRequest,
  matchedRule: GeoBlockRule,
  country: CountryCode,
  source: 'header' | 'timezone',
  options: GeoBlockOptions,
  blockedPath: string | null,
): Promise<NextResponse | Response> {
  if (options.onBlock) {
    return options.onBlock({
      request,
      country,
      pathname: request.nextUrl.pathname,
      matchedRule,
      source,
    })
  }
  if (blockedPath) {
    return NextResponse.rewrite(new URL(blockedPath, request.url))
  }
  return new NextResponse('Not available in your region', { status: 451 })
}

export { timezoneToCountry } from './tz-country.js'
export type { NextRequest }
