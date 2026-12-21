// Only substituted by the signed-in HUD browser tests. Keep the SDK's events,
// participant map and unmodified viewing lifecycle without opening a network room.
import { DataPacket_Kind, Room as LiveRoom, RoomEvent, type RemoteParticipant } from 'livekit-client'
export { DataPacket_Kind, DisconnectReason, RoomEvent, Track } from 'livekit-client'

export class Room extends LiveRoom {
  private readonly publisher = {
    identity: location.search === '?control-fixture' ? 'vehicle-sim-001' : 'vehicle-test-one',
    trackPublications: new Map(),
  } as RemoteParticipant
  private readonly receive = (event: Event) => {
    const packet = new TextEncoder().encode(JSON.stringify((event as CustomEvent).detail))
    this.emit(RoomEvent.DataReceived, packet, this.publisher, DataPacket_Kind.RELIABLE, 'vehicle.state')
  }
  connect = async () => {
    this.localParticipant.publishData = async (_, options) => {
      if (options?.topic !== 'vehicle.control.transport-ready') throw new Error('Unexpected test publication')
    }
    this.remoteParticipants.set(this.publisher.identity, this.publisher)
    window.addEventListener('test-vehicle-state', this.receive)
    document.body.dataset.testRoom = 'connected'
  }
  disconnect = async () => {
    window.removeEventListener('test-vehicle-state', this.receive)
    delete document.body.dataset.testRoom
    this.remoteParticipants.clear()
  }
}
