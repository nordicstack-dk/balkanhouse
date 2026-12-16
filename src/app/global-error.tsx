'use client'

import { useEffect } from 'react'

/**
 * Last-resort error page (audit item 21), used when the root layout itself
 * fails, so no translations or styles are available: a plain page in the
 * shop's three languages.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    console.error('[global] render error', error.digest ?? '', error)
  }, [error])

  return (
    <html lang="ro">
      <body
        style={{
          fontFamily: 'system-ui, sans-serif',
          maxWidth: '32rem',
          margin: '15vh auto',
          padding: '0 1.5rem',
          color: '#2b2118',
          background: '#faf6ef',
          lineHeight: 1.5,
        }}
      >
        <h1 style={{ fontSize: '1.5rem' }}>Balkan House</h1>
        <p lang="ro">Ceva nu a funcționat. Încearcă din nou peste câteva momente.</p>
        <p lang="da">Noget gik galt. Prøv igen om et øjeblik.</p>
        <p lang="en">Something went wrong. Please try again in a moment.</p>
        <button
          type="button"
          onClick={reset}
          style={{
            marginTop: '1rem',
            padding: '0.6rem 1.4rem',
            borderRadius: '999px',
            border: 0,
            background: '#6b1d2a',
            color: '#fff',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Reîncearcă / Prøv igen / Try again
        </button>
        {error.digest && <p style={{ fontSize: '0.75rem', opacity: 0.7 }}>Ref: {error.digest}</p>}
      </body>
    </html>
  )
}
