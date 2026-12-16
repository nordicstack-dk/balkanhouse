import { randomBytes } from 'node:crypto'

import { NextResponse } from 'next/server'

/**
 * Generic 500 for the admin API routes (audit SUPPLY-15). The raw error
 * (driver text, SQL, table/column names, stack) is logged server-side only;
 * the browser gets a fixed message plus a short id to find the log line.
 * The `error` key stays a string so the admin panels keep showing it.
 */
export function internalErrorResponse(
  scope: string,
  error: unknown,
  publicMessage: string,
): NextResponse<{ error: string; errorId: string }> {
  const errorId = randomBytes(4).toString('hex')
  console.error(`[${scope}] error ${errorId}:`, error)
  return NextResponse.json(
    { error: `${publicMessage} (error id ${errorId})`, errorId },
    { status: 500 },
  )
}
