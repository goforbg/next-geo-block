import { createGeoBlock } from 'next-geo-block'

export const middleware = createGeoBlock({
  rules: [
    { paths: ['/checkout', '/checkout/*'], block: ['CN', 'RU'] },
    { paths: ['/admin/*'], block: ['CN', 'RU', 'KP', 'IR'] },
  ],
  fallbackTimezone: true,
  blockedPath: '/blocked',
  failOpen: true,
})

export const config = {
  matcher: ['/((?!_next|api|blocked|favicon.ico|.*\\..*).*)'],
}
