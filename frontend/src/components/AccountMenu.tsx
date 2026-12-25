import { useAuth } from '../app/AuthProvider'
import { renameSelf } from '../lib/admin-api'
import { ManagementDialog } from './ManagementDialog'

export function AccountMenu({ disabled, onChange }: { disabled?: boolean; onChange?: () => void }) {
  const auth = useAuth()
  const token = auth.accessToken
  const profile = auth.authorizationContext?.mode === 'managed' ? auth.authorizationContext : undefined
  const name = profile?.username?.trim() || auth.operator?.Name || profile?.user_id || '我的账号'
  const busy = disabled || auth.controlBusy
  if (!token) return null
  return <details className="relative">
    <summary className="operator-name cursor-pointer" title={name}>{name} ▾</summary>
    <div className="absolute right-0 z-50 mt-2 grid min-w-40 gap-2 rounded-lg border border-slate-700 bg-slate-900 p-3 shadow-xl">
      {profile?.user_id && <details className="max-w-56 text-xs text-slate-400">
        <summary className="cursor-pointer">账号详情</summary>
        <p className="break-all">用户 ID · {profile.user_id}</p>
      </details>}
      {profile && <ManagementDialog label="修改用户名" initialName={profile.username ?? ''} disabled={busy}
        description="适用于所有组织。Casdoor 登录名和密码保持不变。"
        onSave={async value => {
          await renameSelf(token, value)
          auth.refreshOrganizations()
          onChange?.()
        }} />}
      <button type="button" className="action" disabled={busy} onClick={auth.signOut}>退出登录</button>
    </div>
  </details>
}
