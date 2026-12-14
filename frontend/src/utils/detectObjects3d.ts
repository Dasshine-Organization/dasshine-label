/**
 * 从当前帧点云里检出 3D 框。
 * 先找地面高度，再按体素连通聚类，用最小面积矩形拟合朝向，
 * 按长宽高匹配类别，置信度来自和该类典型尺寸的接近程度。
 */

export interface DetectedObject3D {
  label: string
  center: { x: number; y: number; z: number }
  size: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  score: number
}

const VOXEL = 0.5
const MIN_POINTS = 18
const MAX_BOXES = 40

interface Cluster {
  indices: number[]
}

function estimateGroundY(positions: Float32Array): number {
  const n = positions.length / 3
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 0; i < n; i++) {
    const y = positions[i * 3 + 1]
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const bin = 0.12
  const span = Math.max(maxY - minY, bin)
  const limit = minY + span * 0.55
  const counts = new Map<number, number>()
  for (let i = 0; i < n; i++) {
    const y = positions[i * 3 + 1]
    if (y > limit) continue
    const key = Math.round((y - minY) / bin)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let bestKey = 0
  let bestCount = -1
  for (const [key, count] of counts) {
    if (count > bestCount) {
      bestCount = count
      bestKey = key
    }
  }
  return minY + bestKey * bin
}

function clusterPoints(positions: Float32Array, groundY: number): Cluster[] {
  const n = positions.length / 3
  const cells = new Map<string, number[]>()
  const coords = new Map<string, [number, number, number]>()
  const cut = groundY + 0.38
  const ceiling = groundY + 6

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    if (y < cut || y > ceiling) continue
    const ix = Math.floor(x / VOXEL)
    const iy = Math.floor(y / VOXEL)
    const iz = Math.floor(z / VOXEL)
    const key = `${ix},${iy},${iz}`
    const list = cells.get(key)
    if (list) list.push(i)
    else {
      cells.set(key, [i])
      coords.set(key, [ix, iy, iz])
    }
  }

  const seen = new Set<string>()
  const clusters: Cluster[] = []
  for (const start of cells.keys()) {
    if (seen.has(start)) continue
    const indices: number[] = []
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const key = queue.pop() as string
      const points = cells.get(key)
      if (points) indices.push(...points)
      const [ix, iy, iz] = coords.get(key) as [number, number, number]
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dz = -1; dz <= 1; dz++) {
            if (dx === 0 && dy === 0 && dz === 0) continue
            const next = `${ix + dx},${iy + dy},${iz + dz}`
            if (!cells.has(next) || seen.has(next)) continue
            seen.add(next)
            queue.push(next)
          }
        }
      }
    }
    if (indices.length >= MIN_POINTS) clusters.push({ indices })
  }
  return clusters
}

function fitYaw(xs: number[], zs: number[]): {
  yaw: number
  width: number
  depth: number
  cx: number
  cz: number
} {
  let bestArea = Infinity
  let best = { yaw: 0, minA: 0, maxA: 0, minB: 0, maxB: 0, c: 1, s: 0 }
  for (let deg = 0; deg < 90; deg += 3) {
    const yaw = (deg * Math.PI) / 180
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    let minA = Infinity
    let maxA = -Infinity
    let minB = Infinity
    let maxB = -Infinity
    for (let i = 0; i < xs.length; i++) {
      const a = xs[i] * c + zs[i] * s
      const b = -xs[i] * s + zs[i] * c
      if (a < minA) minA = a
      if (a > maxA) maxA = a
      if (b < minB) minB = b
      if (b > maxB) maxB = b
    }
    const area = (maxA - minA) * (maxB - minB)
    if (area < bestArea) {
      bestArea = area
      best = { yaw, minA, maxA, minB, maxB, c, s }
    }
  }

  const spanA = best.maxA - best.minA
  const spanB = best.maxB - best.minB
  const midA = (best.minA + best.maxA) / 2
  const midB = (best.minB + best.maxB) / 2
  const cx = midA * best.c - midB * best.s
  const cz = midA * best.s + midB * best.c
  const longIsA = spanA >= spanB
  // 局部 +Z 在场景地面上的方向是 (sin(rotY), cos(rotY))
  const rotY = longIsA ? Math.PI / 2 - best.yaw : -best.yaw
  return {
    yaw: rotY,
    width: Math.min(spanA, spanB),
    depth: Math.max(spanA, spanB),
    cx,
    cz,
  }
}

function classify(width: number, height: number, depth: number): { label: string; score: number } | null {
  const length = Math.max(width, depth)
  const across = Math.min(width, depth)
  if (height < 0.45 || length < 0.2 || length > 28) return null

  if (across < 0.75 && height > 1.3) {
    if (height >= 2.2) {
      const thin = across / height
      return { label: 'traffic_sign', score: thin < 0.2 ? 0.74 : 0.52 }
    }
    const personErr = Math.abs(height - 1.7) + Math.abs(across - 0.55)
    return { label: 'pedestrian', score: Math.max(0.45, Math.min(0.88, 0.8 - personErr * 0.25)) }
  }

  const protos = [
    { label: 'car', w: 1.8, h: 1.55, d: 4.2 },
    { label: 'truck', w: 2.5, h: 2.7, d: 7.5 },
    { label: 'bus', w: 2.6, h: 3.2, d: 12 },
    { label: 'bicycle', w: 0.6, h: 1.15, d: 1.8 },
    { label: 'motorcycle', w: 0.75, h: 1.4, d: 2.1 },
  ]
  let bestLabel = ''
  let bestErr = Infinity
  for (const proto of protos) {
    const err =
      Math.abs(Math.log((across + 0.2) / proto.w)) +
      Math.abs(Math.log((height + 0.2) / proto.h)) +
      Math.abs(Math.log((length + 0.2) / proto.d))
    if (err < bestErr) {
      bestErr = err
      bestLabel = proto.label
    }
  }
  if (!bestLabel || bestErr > 1.55) return null
  const score = Math.max(0.4, Math.min(0.96, Math.exp(-bestErr * 0.9)))
  return { label: bestLabel, score }
}

export function detectObjects3d(positions: Float32Array): DetectedObject3D[] {
  const n = positions.length / 3
  if (n < MIN_POINTS) return []
  const groundY = estimateGroundY(positions)
  const clusters = clusterPoints(positions, groundY)
  const found: DetectedObject3D[] = []

  for (const cluster of clusters) {
    const xs: number[] = []
    const zs: number[] = []
    let minY = Infinity
    let maxY = -Infinity
    for (const index of cluster.indices) {
      const x = positions[index * 3]
      const y = positions[index * 3 + 1]
      const z = positions[index * 3 + 2]
      xs.push(x)
      zs.push(z)
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    const fitted = fitYaw(xs, zs)
    const height = maxY - minY
    const kind = classify(fitted.width, height, fitted.depth)
    if (!kind) continue
    const density = cluster.indices.length / Math.max(fitted.width * fitted.depth * height, 0.2)
    const score = Math.max(0.35, Math.min(0.97, kind.score * (density > 8 ? 1 : 0.85)))
    found.push({
      label: kind.label,
      center: { x: fitted.cx, y: (minY + maxY) / 2, z: fitted.cz },
      size: {
        x: Math.max(0.3, fitted.width),
        y: Math.max(0.3, height),
        z: Math.max(0.3, fitted.depth),
      },
      rotation: { x: 0, y: fitted.yaw, z: 0 },
      score,
    })
  }

  found.sort((a, b) => b.score - a.score)
  return found.slice(0, MAX_BOXES)
}
