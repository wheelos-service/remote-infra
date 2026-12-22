type Vehicle = { vehicle_id: string; name: string }

// Compute labels before filtering so a search cannot change a vehicle's suffix.
export function vehicleNames(vehicles: Vehicle[]) {
  const groups = new Map<string, Vehicle[]>()
  const names = new Map<string, string>()
  for (const vehicle of vehicles) {
    const label = vehicle.name.trim() || vehicle.vehicle_id
    names.set(vehicle.vehicle_id, label)
    const key = label.toLowerCase()
    const group = groups.get(key)
    if (group) group.push(vehicle)
    else groups.set(key, [vehicle])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    let size = 6
    const max = group.reduce((length, item) => Math.max(length, item.vehicle_id.length), 0)
    while (size < max && new Set(group.map(item => item.vehicle_id.slice(-size))).size < group.length) size++
    for (const { vehicle_id: id } of group) names.set(id, `${names.get(id)} · ${id.slice(-size)}`)
  }
  return (id: string) => names.get(id) ?? id
}

export function namedVehicles<T extends Vehicle>(vehicles: T[]): T[] {
  const label = vehicleNames(vehicles)
  return vehicles.map(entry => ({ ...entry, name: label(entry.vehicle_id) }))
}
