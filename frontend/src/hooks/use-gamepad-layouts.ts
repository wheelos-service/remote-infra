import { useEffect, useState } from 'react'
import { parseGamepadLayouts, type GamepadLayouts } from '../lib/control-input-adapter'

export function useGamepadLayouts() {
  const [layouts, setLayouts] = useState<GamepadLayouts>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    fetch('gamepad-layouts.json', { cache: 'no-store', signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error('Gamepad configuration unavailable')
        return response.json()
      })
      .then(parseGamepadLayouts)
      .then(setLayouts)
      .catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [])
  return { layouts, failed }
}
