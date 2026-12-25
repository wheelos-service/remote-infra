// Only substituted by the signed-in HUD browser tests. Keep the SDK's events,
// participant map and unmodified viewing lifecycle without opening a network room.
import { DataPacket_Kind, Room as LiveRoom, RoomEvent, type RemoteParticipant, type RemoteTrackPublication } from 'livekit-client'
export { DataPacket_Kind, DisconnectReason, RoomEvent, Track } from 'livekit-client'

export class Room extends LiveRoom {
  private readonly publisher = {
    identity: new URLSearchParams(location.search).has('control-fixture') ? 'vehicle-sim-001' : 'vehicle-test-one',
    trackPublications: new Map(),
  } as RemoteParticipant
  private readonly receive = (event: Event) => {
    const packet = new TextEncoder().encode(JSON.stringify((event as CustomEvent).detail))
    if (event.type === 'test-corridor') {
      this.emit(RoomEvent.DataReceived, packet, this.publisher, DataPacket_Kind.LOSSY, 'vehicle.corridor.v1')
      return
    }
    const topic = event.type === 'test-control-feedback' ? 'vehicle.control.feedback.v2' : 'vehicle.state'
    this.emit(RoomEvent.DataReceived, packet, this.publisher, DataPacket_Kind.RELIABLE, topic)
  }
  private readonly publishTrack = (event: Event) => {
    const publication = (event as CustomEvent<RemoteTrackPublication>).detail
    this.publisher.trackPublications.set(publication.trackSid, publication)
    this.emit(RoomEvent.TrackPublished, publication, this.publisher)
  }
  connect = async () => {
    this.localParticipant.publishData = async (body, options) => {
      if (options?.topic === 'vehicle.control.v2') {
        const { sequence, command } = JSON.parse(new TextDecoder().decode(body))
        window.dispatchEvent(new CustomEvent('test-control-published', { detail: { sequence, command } }))
        return
      }
      if (options?.topic !== 'vehicle.control.transport-ready') throw new Error('Unexpected test publication')
    }
    this.remoteParticipants.set(this.publisher.identity, this.publisher)
    window.addEventListener('test-track', this.publishTrack)
    window.addEventListener('test-vehicle-state', this.receive)
    window.addEventListener('test-corridor', this.receive)
    window.addEventListener('test-control-feedback', this.receive)
    document.body.dataset.testRoom = 'connected'
  }
  disconnect = async () => {
    window.removeEventListener('test-track', this.publishTrack)
    window.removeEventListener('test-vehicle-state', this.receive)
    window.removeEventListener('test-corridor', this.receive)
    window.removeEventListener('test-control-feedback', this.receive)
    delete document.body.dataset.testRoom
    this.remoteParticipants.clear()
  }
}
