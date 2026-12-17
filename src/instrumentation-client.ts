import { initBotId } from 'botid/client/core'

import { BOTID_PROTECTED_ROUTES } from '@/lib/bot-check-routes'

// Vercel BotID, browser side: attaches the invisible challenge to the checkout
// Server Action. Does nothing in development. Server side: src/lib/bot-check.ts.
initBotId({ protect: BOTID_PROTECTED_ROUTES })
