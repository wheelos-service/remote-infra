export function VehicleId({ id }: { id: string }) {
  return <details className="relative z-[2] w-fit max-w-full text-xs text-slate-400">
    <summary className="cursor-pointer">车辆 ID</summary>
    <code className="break-all">{id}</code>
  </details>
}
