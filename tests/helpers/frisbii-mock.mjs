/**
 * Stand-in for the Frisbii payment API during e2e runs, on 127.0.0.1:3999.
 * playwright.config.ts points FLATPAY_API_BASE_URL and
 * FLATPAY_CHECKOUT_API_BASE_URL here, so the dev server never calls the real
 * gateway. Answers only the calls the shop makes:
 *
 *   POST   /checkout/session/charge  create a payment session (payment link)
 *   DELETE /checkout/session/:id     cancel it
 *   GET    /api/charge/:handle       charge state, read on the customer's return
 *   GET    /pay/:id                  the "payment page": marks the charge settled
 *                                    and sends the browser back to accept_url
 */
import http from 'node:http'

const PORT = 3999
const sessions = new Map() // session id -> { handle, acceptUrl }
const charges = new Map() // order handle -> { state, amount }
let next = 1

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(body === undefined ? '' : JSON.stringify(body))
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'))
      } catch {
        resolve({})
      }
    })
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
  const parts = url.pathname.split('/').filter(Boolean)

  if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true })

  const needsAuth = parts[0] === 'api' || parts[0] === 'checkout'
  if (needsAuth && !String(req.headers.authorization ?? '').startsWith('Basic ')) {
    return send(res, 401, { error: 'missing basic auth' })
  }

  if (req.method === 'POST' && url.pathname === '/checkout/session/charge') {
    const body = await readJson(req)
    const handle = body?.order?.handle
    const acceptUrl = body?.accept_url
    if (!handle || !acceptUrl) return send(res, 400, { error: 'order.handle and accept_url required' })
    const id = `cs_e2e_${next++}`
    sessions.set(id, { handle, acceptUrl })
    charges.set(handle, { state: 'created', amount: body.order.amount })
    return send(res, 200, { id, url: `http://localhost:${PORT}/pay/${id}` })
  }

  if (req.method === 'DELETE' && parts[0] === 'checkout' && parts[1] === 'session' && parts[2]) {
    const session = sessions.get(parts[2])
    if (session) charges.set(session.handle, { ...charges.get(session.handle), state: 'cancelled' })
    return send(res, 200, {})
  }

  if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'charge' && parts[2]) {
    const charge = charges.get(decodeURIComponent(parts[2]))
    if (!charge) return send(res, 404, { error: 'not found' })
    return send(res, 200, { state: charge.state, amount: charge.amount, currency: 'DKK' })
  }

  if (req.method === 'GET' && parts[0] === 'pay' && parts[1]) {
    const session = sessions.get(parts[1])
    if (!session) return send(res, 404, { error: 'unknown session' })
    const target = new URL(session.acceptUrl)
    // Only ever send the browser back to the local shop.
    if (target.hostname !== 'localhost' && target.hostname !== '127.0.0.1') {
      return send(res, 400, { error: 'accept_url must be local' })
    }
    charges.set(session.handle, { ...charges.get(session.handle), state: 'settled' })
    res.writeHead(302, { Location: target.toString() })
    return res.end()
  }

  send(res, 404, { error: 'not mocked' })
})

server.listen(PORT, '127.0.0.1', () => console.log(`frisbii mock on http://127.0.0.1:${PORT}`))
