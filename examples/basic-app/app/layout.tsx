import Script from 'next/script'

export const metadata = {
  title: 'next-geo-block example',
  description: 'Per-page geo-blocking demo',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <head>
        <Script id="next-geo-block-tz" strategy="beforeInteractive">
          {`try{document.cookie='client_tz='+encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)+';path=/;max-age=31536000;samesite=lax'}catch(e){}`}
        </Script>
      </head>
      <body
        style={{
          fontFamily: 'system-ui, sans-serif',
          maxWidth: 720,
          margin: '40px auto',
          padding: '0 20px',
        }}
      >
        {children}
      </body>
    </html>
  )
}
