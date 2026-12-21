import { CameraView } from '@livekit-infra/teleop-shared/camera-view'
export { CameraView }
export type { ViewMode } from '@livekit-infra/teleop-shared/camera-view'

const singleCamera = { name: 'front', label: '前视（单路）' } as const
export const frontCameras = [
  { name: 'left', label: '前左' }, { name: 'center', label: '前中' }, { name: 'right', label: '前右' },
] as const
export const rearCamera = { name: 'rear-center', label: '后中' } as const
export const cameras = [
  singleCamera, ...frontCameras,
  { name: 'rear-left', label: '后左' }, rearCamera, { name: 'rear-right', label: '后右' },
] as const
export type CameraName = typeof cameras[number]['name']
// Wire order is also the camera index in each capture stamp.
export const stampedCameras = [...frontCameras, rearCamera].map(camera => camera.name)
export type StampedCamera = typeof stampedCameras[number]
export type DrivingCamera = 'front' | StampedCamera
export type FrontCamera = Exclude<DrivingCamera, 'rear-center'>

export function isSupportedCamera(name?: string): name is DrivingCamera {
  return name === 'front' || stampedCameras.some(camera => camera === name)
}

export function trackCameraName(trackName: string): CameraName | undefined {
  const normalized = trackName === 'camera' || trackName === 'camera0'
    ? 'front' : trackName.replace(/^camera-/, '')
  return cameras.find(({ name }) => name === normalized)?.name
}

export function isSingleFront(available: Partial<Record<FrontCamera, unknown>>) {
  return Boolean(available.front && !available.left && !available.center && !available.right)
}

export function visibleCameras(group: 'front' | 'rear', available: Partial<Record<CameraName, unknown>>) {
  if (isSingleFront(available)) return [singleCamera] as const
  return group === 'rear' ? [frontCameras[0], rearCamera, frontCameras[2]] as const : frontCameras
}
