import { stampedCameras } from './camera-view'
import { CAMERA_TIMING } from './control-timing'

// The generated 640x480 bench frame carries 12 bytes across its top row.
// Verify source identity, process epoch and CRC before reading the clock.
export interface BenchClock { epoch: number; elapsed_ms: number; started: number; received: number }

export const MAX_CAPTURE_AGE_MS = CAMERA_TIMING.maxCaptureAgeMs
export const CLOCK_DRIFT = 1.001
const CLOCK_VALID_MS = CAMERA_TIMING.clockValidMs

export function generatedFrameStamp(pixels: Uint8ClampedArray, camera: number, epoch: number): number | undefined {
  if (pixels.length !== 96 * 4 || camera < 0 || camera >= stampedCameras.length) return
  const bytes = new Uint8Array(12)
  for (let bit = 0; bit < 96; bit++) {
    const level = pixels[4 * bit]
    if (level > 84 && level < 172) return
    bytes[bit >> 3] |= Number(level >= 172) << (7 - bit % 8)
  }
  return decodeCaptureStamp(bytes, camera, epoch)
}

export function decodeCaptureStamp(bytes: Uint8Array, camera: number, epoch: number): number | undefined {
  if (bytes.length !== 12 || camera < 0 || camera >= stampedCameras.length || bytes[0] !== 0xb0 + camera) return
  if (new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1) !== epoch) return
  let crc = 0xffff
  for (const byte of bytes.subarray(0, 10)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff
  }
  if (crc !== (bytes[10] << 8 | bytes[11])) return
  return bytes.subarray(5, 10).reduce((value, byte) => value * 256 + byte, 0)
}

export function captureAgeMs(clock: BenchClock, stamp: number, now: number): number | undefined {
  const elapsed = now - clock.started
  if (now < clock.received || clock.received < clock.started || elapsed > CLOCK_VALID_MS) return
  // The Gateway sampled after request start. Include RTT, timer resolution and 1000 ppm drift.
  const age = clock.elapsed_ms + elapsed * CLOCK_DRIFT + 2 - stamp
  if (Number.isFinite(age) && age >= 0) return age
}

export function captureDeadline(clock: BenchClock, stamp: number, now: number): number {
  const age = captureAgeMs(clock, stamp, now)
  if (age === undefined || age >= MAX_CAPTURE_AGE_MS) return 0
  return Math.min(clock.started + CLOCK_VALID_MS, now + (MAX_CAPTURE_AGE_MS - age) / CLOCK_DRIFT)
}

export function readGeneratedFrame(video: HTMLVideoElement, context: CanvasRenderingContext2D,
  camera: number, epoch: number): number | undefined {
  if (!video.videoWidth || !video.videoHeight) return
  // Scale crop coordinates if the encoder adapted resolution.
  context.drawImage(video, 0, video.videoHeight * 6 / 480, video.videoWidth * 576 / 640,
    video.videoHeight * 4 / 480, 0, 0, 96, 1)
  return generatedFrameStamp(context.getImageData(0, 0, 96, 1).data, camera, epoch)
}
