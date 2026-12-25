import React from 'react'
import type { ReceivedCorridor } from '../lib/vehicle-corridor'

export default function VehicleCorridorOverlay({ corridor, video }: {
  corridor?: ReceivedCorridor; video: HTMLVideoElement | null
}) {
  if (!corridor || performance.now() >= corridor.expiresAtMs || !video ||
      video.videoWidth !== corridor.body.image_width || video.videoHeight !== corridor.body.image_height) return null
  const { body } = corridor
  return <svg aria-label="车辆转向预测轨迹（非规划路径）" className="pointer-events-none absolute inset-0 h-full w-full"
    viewBox={`0 0 ${body.image_width} ${body.image_height}`} preserveAspectRatio="xMidYMid meet">
    {body.triangles.map((face, index) => {
      const vertices = face.slice(1).map(vertex => body.vertices[vertex])
      const distance = vertices.reduce((total, point) => total + point[2], 0) / 3
      return <polygon key={index}
        points={vertices.map(point => `${point[0] * body.image_width / 4096},${point[1] * body.image_height / 4096}`).join(' ')}
        fill={distance <= 1500 ? '#ff6400' : '#00ffdc'}
        fillOpacity={0.65 * Math.max(0, 1 - distance / body.max_distance_mm)} />
    })}
  </svg>
}
