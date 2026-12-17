/**
 * Pages whose Server Action Vercel BotID protects. Server Actions POST to the
 * page URL, so this is the checkout page in every locale. Shared by the
 * browser side (src/instrumentation-client.ts) and the server check
 * (src/lib/bot-check.ts): if the browser did not attach the challenge to a
 * path the server checks, every real customer would look like a bot.
 */
export const BOTID_PROTECTED_ROUTES = [{ path: '/*/checkout', method: 'POST' as const }]
