import { useEffect, useRef, useState } from 'react'
import {
  fetchVehicles,
  VehiclesApiError,
  type VehicleDirectoryEntry,
} from '../lib/vehicles-api'
import type { ReceivedVehicle } from '../lib/vehicle-telemetry'

export const VEHICLES_POLL_INTERVAL_MS = 2_000

export type VehiclesStatus = 'signed-out' | 'loading' | 'ready' | 'error'

export interface VehiclesState {
  entries: ReceivedVehicle[]
  status: VehiclesStatus
  error?: string
  updatedAtWallMs?: number
  requestFailed: boolean
}

const initialState: VehiclesState = {
  entries: [],
  status: 'signed-out',
  requestFailed: false,
}

export function useVehicles(accessToken?: string, organizationId = ''): VehiclesState {
  const [state, setState] = useState<VehiclesState>(initialState)
  const stateTokenRef = useRef<string | undefined>(undefined)
  const scope = accessToken ? `${accessToken}:${organizationId}` : undefined

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let activeController: AbortController | undefined

    if (!accessToken) {
      stateTokenRef.current = undefined
      setState(initialState)
      return () => {
        cancelled = true
      }
    }

    stateTokenRef.current = scope
    setState({ ...initialState, status: 'loading' })

    const poll = async () => {
      const controller = new AbortController()
      activeController = controller
      const receivedAtClientMs = performance.now()
      try {
        const entries: VehicleDirectoryEntry[] = await fetchVehicles(accessToken, controller.signal)
        if (cancelled || controller.signal.aborted) return
        const receivedAtWallMs = Date.now()
        setState({
          entries: entries.map((entry) => ({
            ...entry,
            receivedAtClientMs,
            receivedAtWallMs,
          })),
          status: 'ready',
          updatedAtWallMs: receivedAtWallMs,
          requestFailed: false,
        })
      } catch (error) {
        if (cancelled || controller.signal.aborted) return
        const message = !(error instanceof VehiclesApiError) ? '获取车辆目录失败'
          : !error.status || error.status === 401 || error.status === 403 ? error.message
            : '车辆目录暂不可用，将自动重试。缓存数据不能代表当前车辆状态。'
        setState((previous) => ({
          ...previous,
          status: 'error',
          error: message,
          requestFailed: true,
        }))
      } finally {
        if (!cancelled) timer = setTimeout(poll, VEHICLES_POLL_INTERVAL_MS)
      }
    }

    void poll()
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
      activeController?.abort()
    }
  }, [accessToken, scope])

  if (stateTokenRef.current !== scope) {
    return accessToken ? { ...initialState, status: 'loading' } : initialState
  }
  return state
}
