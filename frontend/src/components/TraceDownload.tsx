import React from 'react'
import type { DashboardTrace } from '../lib/dashboard-trace'

export default function TraceDownload({ trace }: { trace: DashboardTrace }) {
  const style = 'rounded border px-3 py-2 disabled:opacity-40'
  if (trace.file) {
    return <a className={style} href={trace.file.url} download={trace.file.name}>下载追踪</a>
  }
  const stopped = Boolean(trace.status?.stop_ms)
  return <button type="button" className={style} disabled={!stopped || trace.preparingFile}
    onClick={() => void trace.collect()}>
    {stopped ? (trace.preparingFile ? '正在准备追踪文件…' : '重试准备追踪文件') : '下载追踪'}
  </button>
}
