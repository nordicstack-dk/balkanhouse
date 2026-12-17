import { checkBotId } from 'botid/server'

import { createLogger } from '@/lib/log'

const log = createLogger('botid')

type Verdict = { isBot: boolean }

export type BotCheckDeps = {
  check?: () => Promise<Verdict>
  env?: Record<string, string | undefined>
}

/**
 * Vercel BotID check for checkout (paths: src/lib/bot-check-routes.ts). Returns true when the order may proceed.
 *
 * - Off the Vercel platform (local dev, `next start`, CI, self-hosting) BotID
 *   cannot run: it needs Vercel's request context and OIDC token. The check is
 *   skipped there, so local testing and the e2e suite are unaffected.
 * - BOTID_DISABLED=1 is a kill switch in case real customers are blocked.
 * - If BotID itself fails (service error, OIDC disabled), the order is let
 *   through and the error is logged: losing real orders costs more than
 *   letting a bot through, and the firewall rate limits still apply.
 */
export async function isHumanCheckout(deps: BotCheckDeps = {}): Promise<boolean> {
  const env = deps.env ?? process.env
  if (!env.VERCEL) return true
  if (env.BOTID_DISABLED === '1' || env.BOTID_DISABLED === 'true') return true
  try {
    const verdict = await (deps.check ?? (() => checkBotId()))()
    if (verdict.isBot) {
      log.warn('checkout blocked as bot')
      return false
    }
    return true
  } catch (err) {
    log.error('BotID check failed; allowing the order', { err })
    return true
  }
}
