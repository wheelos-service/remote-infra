import React from 'react'
import type { DashboardTrace } from '../lib/dashboard-trace'

export default function TraceDownload({ trace }: { trace: DashboardTrace }) {
  if (trace.file) {
    return <a className="action" href={trace.file.url} download={trace.file.name}>下载追踪</a>
  }
  const stopped = Boolean(trace.status?.stop_ms)
  return <button type="button" className="action" disabled={!stopped || trace.preparingFile}
    onClick={() => void trace.collect()}>
    {stopped ? (trace.preparingFile ? '正在准备追踪文件…' : '重试准备追踪文件') : '下载追踪'}
  </button>
}
