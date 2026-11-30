import { useEffect, useState } from 'react'
import { Room, RoomEvent, Track, type RemoteParticipant, type RemoteTrackPublication, type RemoteVideoTrack } from 'livekit-client'
import { ViewingLifecycle } from '../lib/viewing-lifecycle'
import { newViewingId, isVehicleVideoSender } from '../lib/viewing-api'
import { teleopConfig } from '../lib/teleop-config'
import { trackCameraName } from '../lib/camera-view'
import { CorridorReceiver, type ReceivedCorridor } from '../lib/vehicle-corridor'
import type { FrontCamera } from '../pages/ThreeCameraView'

export function useDrivingCameras(vehicleId: string, bearer: string) {
  const [tracks, setTracks] = useState<Partial<Record<FrontCamera, RemoteVideoTrack>>>({})
  const [connected, setConnected] = useState(false)
  const [corridors, setCorridors] = useState<Partial<Record<FrontCamera, ReceivedCorridor>>>({})
  const [error, setError] = useState('')
  useEffect(() => {
    let disposed = false
    let room: Room | undefined
    const receiver = new CorridorReceiver(vehicleId, ['camera0', 'camera', 'camera-left', 'camera-center', 'camera-right'])
    const refreshCorridors = () => {
      const next: Partial<Record<FrontCamera, ReceivedCorridor>> = {}
      for (const [track, corridor] of Object.entries(lifecycle.active ? receiver.snapshot(performance.now()) : {})) {
        const name = trackCameraName(track)
        if (name === 'front' || name === 'left' || name === 'center' || name === 'right') next[name] = corridor
      }
      if (!disposed) setCorridors(previous =>
        Object.keys(previous).length === Object.keys(next).length &&
        Object.entries(next).every(([name, corridor]) => previous[name as FrontCamera] === corridor) ? previous : next)
    }
    setTracks({})
    setCorridors({})
    setConnected(false)
    setError('')
    const failure = (cause: unknown) => {
      if (disposed) return
      setTracks({})
      setCorridors({})
      setConnected(false)
      setError(cause instanceof Error ? cause.message : '视频连接失败')
    }
    const lifecycle = new ViewingLifecycle({
      vehicleId, bearer, clientInstanceId: newViewingId(),
      createObserver: (token) => {
        const observer = new Room({ adaptiveStream: false, dynacast: false })
        room = observer
        const subscribe = (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
          const camera = trackCameraName(publication.trackName)
          if (isVehicleVideoSender(participant.identity, vehicleId) &&
              (camera === 'front' || camera === 'left' || camera === 'center' || camera === 'right')) {
            publication.setSubscribed(true)
          }
        }
        observer.on(RoomEvent.TrackPublished, subscribe)
        observer.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
          if (!disposed && lifecycle.active &&
              receiver.accept(payload, participant?.identity ?? '', topic, performance.now())) refreshCorridors()
        })
        observer.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
          if (disposed || !lifecycle.active || !isVehicleVideoSender(participant.identity, vehicleId) || track.kind !== Track.Kind.Video) return
          const name = trackCameraName(publication.trackName)
          if (name === 'front' || name === 'left' || name === 'center' || name === 'right') {
            setTracks(previous => ({ ...previous, [name]: track as RemoteVideoTrack }))
          }
        })
        observer.on(RoomEvent.TrackUnsubscribed, track => {
          if (disposed) return
          setTracks(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => value !== track)))
        })
        observer.on(RoomEvent.TrackMuted, publication => {
          if (disposed) return
          setTracks(previous => Object.fromEntries(Object.entries(previous).filter(([, value]) => value !== publication.track)))
        })
        observer.on(RoomEvent.TrackUnmuted, (publication, participant) => {
          if (disposed || !lifecycle.active || !isVehicleVideoSender(participant.identity, vehicleId)) return
          const name = trackCameraName(publication.trackName)
          if ((name === 'front' || name === 'left' || name === 'center' || name === 'right') && publication.track?.kind === Track.Kind.Video) {
            setTracks(previous => ({ ...previous, [name]: publication.track as RemoteVideoTrack }))
          }
        })
        observer.on(RoomEvent.TrackSubscriptionFailed, () => lifecycle.fail(new Error('相机订阅失败；请重新连接监看')))
        observer.on(RoomEvent.Reconnecting, () => lifecycle.fail(new Error('视频连接中断；必须重新连接监看和申请控制')))
        observer.on(RoomEvent.Disconnected, () => {
          if (!disposed && lifecycle.active) lifecycle.fail(new Error('视频已断开'))
        })
        return {
          connect: async () => {
            await observer.connect(teleopConfig.livekitUrl, token, { autoSubscribe: false })
            if (!lifecycle.active || disposed) return
            for (const participant of observer.remoteParticipants.values()) {
              for (const publication of participant.trackPublications.values()) subscribe(publication, participant)
            }
          },
          disconnect: () => observer.disconnect(),
        }
      },
      onConnected: () => { if (!disposed) setConnected(true) },
      onError: failure,
      onCleanupError: () => {
        console.error('监看资源释放失败；租约将按 TTL 失效')
        if (!disposed) setError('监看资源释放失败；租约将按 TTL 失效')
      },
    })
    const hidden = () => { if (document.hidden) lifecycle.fail(new Error('页面隐藏，监看已停止')) }
    const leave = () => { void lifecycle.stop() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leave)
    const corridorTimer = setInterval(refreshCorridors, 50)
    void lifecycle.start()
    return () => {
      disposed = true
      clearInterval(corridorTimer)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leave)
      void lifecycle.stop()
      room?.removeAllListeners()
    }
  }, [vehicleId, bearer])
  return { tracks, corridors, connected, error }
}
