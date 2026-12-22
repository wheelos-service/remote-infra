import { useRef, useState } from 'react'
import { adminErrorMessage } from '../lib/admin-api'

export function ManagementDialog({ label, description, initialName, confirmation, disabled, onSave }: {
  label: string
  description?: string
  initialName?: string
  confirmation?: string
  disabled?: boolean
  onSave: (name: string) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [value, setValue] = useState(initialName ?? '')
  const destructive = initialName === undefined
  const name = value.trim()
  const valid = destructive
    ? confirmation === undefined || (confirmation.length > 0 && value === confirmation)
    : Boolean(name) && !/[\u0000-\u001f\u007f-\u009f]/.test(name) && new TextEncoder().encode(name).length <= 200
  return <>
    <button type="button" className="action" disabled={disabled} onClick={() => {
      setError('')
      setValue(initialName ?? '')
      dialog.current?.showModal()
    }}>{label}</button>
    <dialog ref={dialog} aria-label={label} className="m-auto w-[min(90vw,26rem)] rounded-xl border border-slate-700 bg-slate-900 p-6 text-left text-slate-100 backdrop:bg-black/60"
      onCancel={event => { if (submitting.current) event.preventDefault() }}>
      <form className="space-y-4" onSubmit={async event => {
        event.preventDefault()
        if (disabled || submitting.current || !valid) return
        submitting.current = true
        setBusy(true)
        setError('')
        try {
          await onSave(name)
          dialog.current?.close()
        } catch (cause) {
          setError(adminErrorMessage(cause))
        } finally {
          submitting.current = false
          setBusy(false)
        }
      }}>
        <h2 className="text-lg font-semibold">{label}</h2>
        {description && <p className="break-words text-sm text-slate-300">{description}</p>}
        {(!destructive || confirmation !== undefined) && <label className="block">
          {destructive ? `输入组织名称「${confirmation}」以确认停用` : '新名称'}
          <input className="mt-2 w-full rounded border border-slate-600 bg-slate-950 p-2" required autoComplete="off"
            value={value} disabled={busy} onChange={event => setValue(event.target.value)} />
        </label>}
        {!destructive && value && !valid && <p role="alert">名称不能为空、包含控制字符或超过 200 字节。</p>}
        {error && <p role="alert" className="text-red-300">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="action" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" className={destructive ? 'action text-red-300' : 'action primary'} disabled={disabled || busy || !valid}>{busy ? '提交中…' : destructive ? '确认' + label : '保存'}</button>
        </div>
      </form>
    </dialog>
  </>
}
