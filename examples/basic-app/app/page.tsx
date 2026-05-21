export default function Home() {
  return (
    <main>
      <h1>next-geo-block — example</h1>
      <p>
        This demo blocks <code>/checkout/*</code> from CN and RU, and{' '}
        <code>/admin/*</code> from CN/RU/KP/IR.
      </p>
      <ul>
        <li>
          <a href="/checkout">/checkout</a>
        </li>
        <li>
          <a href="/admin/dashboard">/admin/dashboard</a>
        </li>
        <li>
          <a href="/blocked">/blocked</a>
        </li>
      </ul>
      <p>
        Try simulating a blocked country:{' '}
        <code>
          curl -H &quot;x-vercel-ip-country: CN&quot; http://localhost:3001/checkout
        </code>
      </p>
    </main>
  )
}
