import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { teleopConfig } from '../lib/teleop-config'
import { fetchMemberContext, safeReturnPath, setRequestOrganization, type MemberContext, type MemberOrganization } from '../lib/organization-context'

export interface OperatorClaims {
  Name?: string
  Roles?: string[]
  Organization?: string
}

interface AuthContextValue {
  accessToken?: string
  operator?: OperatorClaims
  loading: boolean
  error?: string
  isDevLoginAvailable: boolean
  signIn: () => Promise<void>
  signInWithDevToken: () => Promise<void>
  signOut: () => void
  organizations: MemberOrganization[]
  authorizationContext?: MemberContext
  organizationId: string
  selectOrganization: (id: string) => void
  controlBusy: boolean
  setControlBusy: (busy: boolean) => void
  refreshOrganizations: () => void
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

export function authCallbackRoute(search: string, returnPath: string | null): string | undefined {
  const query = new URLSearchParams(search)
  if (!query.has('code') && !query.has('error')) return undefined
  return safeReturnPath(returnPath)
}

function redirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`
}

export function restoreAuthenticatedRoute(returnPath: string): void {
  window.history.replaceState({}, document.title, `${redirectUri()}#${safeReturnPath(returnPath)}`)
  // HashRouter listens to popstate; replaceState does not emit it.
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function randomBase64Url(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function makeCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const bytes = new Uint8Array(digest)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function isLocalHost(): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
}

// Authentication responses and callback descriptions can contain private details.
function responseError(response: Response): Error {
  return new Error(response.status === 401 || response.status === 403
    ? '身份验证未通过，请重新登录' : '登录服务暂不可用，请稍后重试')
}

async function validateAccessToken(token: string): Promise<OperatorClaims> {
  const response = await fetch(`${teleopConfig.gatewayUrl.replace(/\/$/, '')}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw responseError(response)
  const claims = (await response.json()) as OperatorClaims
  if (!claims.Name) throw new Error('网关未返回有效的操作员身份')
  return claims
}

const sessionUrl = teleopConfig.gatewayUrl.replace(/\/$/, '') + '/api/auth/session'
const logoutKey = 'teleop.logout'
const controlLock = 'teleop.active-control'

interface BrowserSession {
  access_token: string
  operator: OperatorClaims
  expires_in: number
  session_expires_in: number
}

async function requestSession(login?: { code: string, code_verifier: string }): Promise<BrowserSession | undefined> {
  const response = await fetch(sessionUrl + (login ? '' : '/restore'), {
    method: 'POST', credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(login ?? {}),
  })
  if (!login && [401, 403].includes(response.status)) return undefined
  if (!response.ok) throw responseError(response)
  const session: BrowserSession = await response.json()
  if (!session.access_token || !session.operator?.Name ||
      !Number.isFinite(session.expires_in) || !Number.isFinite(session.session_expires_in)) {
    throw new Error('登录响应无效，请重新登录')
  }
  return session
}

export const AuthProvider: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [accessToken, setAccessToken] = useState<string>()
  const [operator, setOperator] = useState<OperatorClaims>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [organizations, setOrganizations] = useState<MemberOrganization[]>([])
  const [authorizationContext, setAuthorizationContext] = useState<MemberContext>()
  const [organizationId, setOrganizationId] = useState('')
  const [controlBusy, setControlBusy] = useState(false)
  const [contextRevision, setContextRevision] = useState(0)
  const generation = useRef(0)
  const sessionDeadline = useRef(0)
  const [renewAt, setRenewAt] = useState<number>()
  const isDevLoginAvailable = isLocalHost() && new URLSearchParams(window.location.search).get('dev') === '1'
  const selectOrganization = useCallback((id: string) => {
    if (controlBusy || !organizations.some(org => org.org_id === id)) return
    setRequestOrganization(id)
    setOrganizationId(id)
    sessionStorage.setItem('teleop.organization', id)
    window.localStorage?.setItem('teleop.organization', id)
  }, [controlBusy, organizations])
  const refreshOrganizations = useCallback(() => {
    if (!controlBusy) setContextRevision(value => value + 1)
  }, [controlBusy])

  useEffect(() => {
    setOrganizations([])
    setAuthorizationContext(undefined)
    setOrganizationId('')
    setRequestOrganization('')
    if (!accessToken) return
    const controller = new AbortController()
    void fetchMemberContext(accessToken, controller.signal).then(context => {
      if (controller.signal.aborted) return
      const stored = sessionStorage.getItem('teleop.organization') ?? window.localStorage?.getItem('teleop.organization')
      const id = context.organizations.find(org => org.org_id === stored)?.org_id ?? context.organizations[0]?.org_id ?? ''
      setOrganizations(context.organizations)
      setAuthorizationContext(context)
      setRequestOrganization(id)
      setOrganizationId(id)
      if (id) sessionStorage.setItem('teleop.organization', id)
      else sessionStorage.removeItem('teleop.organization')
      setError(undefined)
    }).catch(() => {
      if (!controller.signal.aborted) setError('组织信息暂不可用，请刷新组织或重新登录')
    })
    return () => controller.abort()
  }, [accessToken, contextRevision])

  const acceptToken = useCallback(async (token: string) => {
    const claims = await validateAccessToken(token)
    setAccessToken(token)
    setOperator(claims)
    setError(undefined)
  }, [])

  const clearLogin = useCallback(() => {
    generation.current++
    sessionDeadline.current = 0
    setRenewAt(undefined)
    setAccessToken(undefined)
    setOperator(undefined)
    setError(undefined)
    setRequestOrganization('')
    setOrganizationId('')
    setOrganizations([])
    setAuthorizationContext(undefined)
    setLoading(false)
  }, [])

  const applySession = useCallback((session?: BrowserSession) => {
    if (!session) return clearLogin()
    setAccessToken(session.access_token)
    setOperator(session.operator)
    setError(undefined)
    const now = Date.now()
    sessionDeadline.current = now + session.session_expires_in * 1000
    setRenewAt(now + Math.max(1, session.expires_in - 45) * 1000)
  }, [clearLogin])

  useEffect(() => {
    if (!controlBusy || !navigator.locks) return
    let release: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    void navigator.locks.request(controlLock, { mode: 'shared' }, () => held)
    return () => release()
  }, [controlBusy])

  useEffect(() => {
    if (!teleopConfig.clientId) return
    const onLogout = (event: StorageEvent) => {
      if (event.key === logoutKey) clearLogin()
    }
    window.addEventListener('storage', onLogout)
    return () => window.removeEventListener('storage', onLogout)
  }, [clearLogin])

  useEffect(() => {
    if (!renewAt) return
    const version = generation.current
    let pending = false
    let cancelled = false
    // Changing the bearer rebuilds the driving workbench. Wait for safe
    // release before updating it, without extending the login deadline.
    const nextCheck = controlBusy ? sessionDeadline.current : Math.min(renewAt, sessionDeadline.current)
    const renew = async () => {
      if (Date.now() >= sessionDeadline.current) return clearLogin()
      if (pending || controlBusy || Date.now() < renewAt) return
      pending = true
      try {
        const session = await requestSession()
        if (!cancelled && version === generation.current) applySession(session)
      } catch {
        if (!cancelled && version === generation.current) setRenewAt(Date.now() + 10000)
      }
    }
    // A 30-day timeout would overflow the browser's signed 32-bit timer.
    let timer: number
    const schedule = () => {
      const remaining = nextCheck - Date.now()
      if (remaining <= 0) void renew()
      else timer = window.setTimeout(schedule, Math.min(remaining, 86400000))
    }
    schedule()
    window.addEventListener('pageshow', renew)
    document.addEventListener('visibilitychange', renew)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.removeEventListener('pageshow', renew)
      document.removeEventListener('visibilitychange', renew)
    }
  }, [renewAt, applySession, clearLogin, controlBusy])

  useEffect(() => {
    const version = generation.current
    let cancelled = false
    const initialize = async () => {
      if (new URLSearchParams(window.location.search).get('preview') === '1') {
        setLoading(false)
        return
      }
      try {
        const callback = new URLSearchParams(window.location.search)
        const returnPath = safeReturnPath(sessionStorage.getItem('teleop.oidc.return-path'))
        if (callback.has('code') || callback.has('error')) {
          sessionStorage.removeItem('teleop.oidc.return-path')
        }
        const oauthError = callback.get('error')
        if (oauthError) {
          sessionStorage.removeItem('teleop.oidc.state')
          sessionStorage.removeItem('teleop.oidc.verifier')
          throw new Error('单点登录未完成，请重新登录')
        }

        const code = callback.get('code')
        if (!code) {
          if (!teleopConfig.clientId) return
          const session = await requestSession()
          if (!cancelled && version === generation.current) applySession(session)
          return
        }
        if (!teleopConfig.clientId) {
          throw new Error('此站点尚未配置登录服务，请联系管理员')
        }

        const expectedState = sessionStorage.getItem('teleop.oidc.state')
        const verifier = sessionStorage.getItem('teleop.oidc.verifier')
        sessionStorage.removeItem('teleop.oidc.state')
        sessionStorage.removeItem('teleop.oidc.verifier')
        if (!expectedState || !verifier || callback.get('state') !== expectedState) {
          throw new Error('登录状态校验失败，请重新登录')
        }

        const session = await requestSession({ code, code_verifier: verifier })
        if (cancelled || version !== generation.current) return
        applySession(session)
        restoreAuthenticatedRoute(returnPath)
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error && cause.name === 'Error' ? cause.message : '登录状态校验失败')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void initialize()
    return () => {
      cancelled = true
    }
  }, [applySession])

  const signIn = useCallback(async () => {
    if (new URLSearchParams(window.location.search).get('preview') === '1') return
    setError(undefined)
    try {
      if (!teleopConfig.authorizeUrl || !teleopConfig.clientId) {
        throw new Error('此站点尚未配置登录服务，请联系管理员')
      }
      const verifier = randomBase64Url(32)
      const state = randomBase64Url(24)
      sessionStorage.setItem('teleop.oidc.verifier', verifier)
      sessionStorage.setItem('teleop.oidc.state', state)
      sessionStorage.setItem('teleop.oidc.return-path', safeReturnPath(window.location.hash.slice(1)))
      const query = new URLSearchParams({
        response_type: 'code',
        prompt: 'login',
        client_id: teleopConfig.clientId,
        redirect_uri: redirectUri(),
        scope: 'openid profile teleop:observe',
        state,
        code_challenge: await makeCodeChallenge(verifier),
        code_challenge_method: 'S256',
      })
      window.location.assign(`${teleopConfig.authorizeUrl}?${query}`)
    } catch (cause) {
      setError(cause instanceof Error && cause.name === 'Error' ? cause.message : '无法启动登录流程')
    }
  }, [])

  const signInWithDevToken = useCallback(async () => {
    if (new URLSearchParams(window.location.search).get('preview') === '1') return
    if (!isDevLoginAvailable) {
      setError('开发令牌登录仅允许在本机 localhost 且 URL 带 dev=1 时使用')
      return
    }
    const token = window.prompt('输入本地开发环境的操作员令牌')
    if (!token) return
    try {
      await acceptToken(token)
    } catch (cause) {
      setError(cause instanceof Error && cause.name === 'Error' ? cause.message : '开发令牌校验失败')
    }
  }, [acceptToken, isDevLoginAvailable])

  const signOut = useCallback(async () => {
    if (controlBusy) return
    if (!renewAt) return clearLogin()
    const logout = async () => {
      const response = await fetch(sessionUrl, { method: 'DELETE', credentials: 'include' })
      if (!response.ok) throw responseError(response)
      clearLogin()
      localStorage.setItem(logoutKey, randomBase64Url(16))
      const url = new URL('/api/logout', teleopConfig.authorizeUrl)
      url.searchParams.set('client_id', teleopConfig.clientId)
      url.searchParams.set('post_logout_redirect_uri', redirectUri())
      window.location.assign(url.href)
    }
    try {
      if (!navigator.locks) return await logout()
      await navigator.locks.request(controlLock, { ifAvailable: true }, async lock => {
        if (lock) await logout()
        else setError('其他页面正在控制车辆，请先安全释放控制权')
      })
    } catch {
      setError('退出登录失败，请重试')
    }
  }, [controlBusy, renewAt, clearLogin])

  const value = useMemo<AuthContextValue>(
    () => ({
      accessToken,
      operator,
      loading,
      error,
      isDevLoginAvailable,
      signIn,
      signInWithDevToken,
      signOut,
      organizations, authorizationContext, organizationId, selectOrganization, controlBusy, setControlBusy, refreshOrganizations,
    }),
    [accessToken, operator, loading, error, isDevLoginAvailable, signIn, signInWithDevToken, signOut,
      organizations, authorizationContext, organizationId, selectOrganization, controlBusy, refreshOrganizations],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within AuthProvider')
  return context
}
