import { initBotId } from 'botid/client/core'

import { BOTID_PROTECTED_ROUTES } from '@/lib/bot-check-routes'

// Vercel BotID, browser side: attaches the invisible challenge to the checkout
// Server Action. Only on Vercel, where its script is served; the server check
// (src/lib/bot-check.ts) keys on the same variable.
if (process.env.NEXT_PUBLIC_VERCEL_ENV) initBotId({ protect: BOTID_PROTECTED_ROUTES })
