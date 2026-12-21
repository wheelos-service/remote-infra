export interface VideoSample {
  id: string
  timestamp: number
  bytes: number
  resolution?: string
  bitrate?: number
}

// LiveKit returns the receiver's local WebRTC statistics. Exclude repair
// streams and prefer the most recently active SSRC during a layer switch.
export function videoSample(report?: RTCStatsReport, previous?: VideoSample): VideoSample | undefined {
  let sample: VideoSample | undefined
  let latest = -Infinity
  report?.forEach(row => {
    if (row.type !== 'inbound-rtp' || (row.kind ?? row.mediaType) !== 'video' ||
        !Number.isFinite(row.timestamp) || !Number.isSafeInteger(row.bytesReceived) || row.bytesReceived < 0) return
    const codec = row.codecId && report.get(row.codecId)?.mimeType
    if (codec && /\/(rtx|red|ulpfec|flexfec)/i.test(codec)) return
    const activity = row.lastPacketReceivedTimestamp ?? row.timestamp
    if (activity < latest) return
    latest = activity
    const id = JSON.stringify([row.id, row.ssrc])
    const bytes = row.bytesReceived
    const timestamp = row.timestamp
    const elapsed = previous && timestamp - previous.timestamp
    const bitrate = previous?.id === id && elapsed && elapsed > 0 && bytes >= previous.bytes
      ? (bytes - previous.bytes) * 8000 / elapsed : undefined
    const resolution = Number.isSafeInteger(row.frameWidth) && row.frameWidth > 0 &&
      Number.isSafeInteger(row.frameHeight) && row.frameHeight > 0 ? `${row.frameWidth} × ${row.frameHeight}` : undefined
    sample = { id, timestamp, bytes, resolution, bitrate }
  })
  return sample
}

export function formatBitrate(bps?: number) {
  if (bps === undefined || !Number.isFinite(bps)) return '—'
  return bps >= 1e6 ? (bps / 1e6).toFixed(2) + ' Mbps' : Math.round(bps / 1000) + ' kbps'
}
