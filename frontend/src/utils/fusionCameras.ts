/**
 * 默认三路虚拟相机（前 / 左 / 右），标定对齐 3D 场景坐标。
 * 没有真实相机图像时用示意图，投影框仍落在画面内，便于直接联合标注。
 */
import type { FusionCamera } from './fusionProjection'

const WIDTH = 960
const HEIGHT = 540

function schematicImage(title: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="hsl(${hue},28%,18%)"/>
      <stop offset="1" stop-color="hsl(${hue},18%,10%)"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#sky)"/>
  <polygon points="0,250 960,250 700,540 260,540" fill="hsl(${hue},12%,14%)"/>
  <polygon points="430,250 530,250 620,540 340,540" fill="hsl(${hue},10%,22%)"/>
  <line x1="480" y1="250" x2="480" y2="540" stroke="hsl(${hue},40%,42%)" stroke-width="2" stroke-dasharray="10 8"/>
  <text x="24" y="36" fill="rgba(255,255,255,0.55)" font-size="18" font-family="sans-serif">${title}</text>
  <text x="24" y="58" fill="rgba(255,255,255,0.28)" font-size="12" font-family="sans-serif">虚拟相机 · 可上传真实图像后手动画框关联</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export function defaultFusionCameras(): FusionCamera[] {
  const fx = 720
  const fy = 720
  const cx = WIDTH / 2
  const cy = HEIGHT / 2
  return [
    {
      id: 'cam_front',
      name: '前视',
      imageUrl: schematicImage('前视相机', 200),
      width: WIDTH,
      height: HEIGHT,
      fx,
      fy,
      cx,
      cy,
      position: { x: 0, y: 1.6, z: 10 },
      yawDeg: 0,
    },
    {
      id: 'cam_left',
      name: '左视',
      imageUrl: schematicImage('左视相机', 260),
      width: WIDTH,
      height: HEIGHT,
      fx,
      fy,
      cx,
      cy,
      position: { x: -8, y: 1.6, z: 0 },
      yawDeg: 90,
    },
    {
      id: 'cam_right',
      name: '右视',
      imageUrl: schematicImage('右视相机', 30),
      width: WIDTH,
      height: HEIGHT,
      fx,
      fy,
      cx,
      cy,
      position: { x: 8, y: 1.6, z: 0 },
      yawDeg: -90,
    },
  ]
}

const YAW_BY_INDEX = [0, 90, -90, 180]

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readImageUrl(obj: Record<string, unknown>): string {
  for (const key of ['imageUrl', 'image_url', 'url', 'data_url', 'src']) {
    const value = obj[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

function readMatrix(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length !== 16) return undefined
  const nums = value.map((item) => Number(item))
  if (nums.some((item) => !Number.isFinite(item))) return undefined
  return nums
}

/** 把任务里的相机或图像列表转成联合标注相机。没有图像时返回 null，工作台保持纯点云。 */
export function parseTaskCameras(task: unknown): FusionCamera[] | null {
  const root = asRecord(task)
  if (!root) return null
  const data = asRecord(root.data) ?? {}
  const meta = asRecord(root.task_metadata) ?? asRecord(root.metadata) ?? {}
  const buckets = [data.cameras, data.images, data.image_urls, meta.cameras, meta.images, meta.image_urls]
  const items: unknown[] = []
  for (const bucket of buckets) {
    if (Array.isArray(bucket)) items.push(...bucket)
  }
  if (typeof data.image_url === 'string') items.push(data.image_url)
  if (!items.length) return null

  const presets = defaultFusionCameras()
  const cameras: FusionCamera[] = []
  items.forEach((item, index) => {
    const preset = presets[index % presets.length]
    const record = typeof item === 'string' ? { url: item } : asRecord(item)
    if (!record) return
    const imageUrl = readImageUrl(record)
    if (!imageUrl) return
    const width = Number(record.width) || preset.width
    const height = Number(record.height) || preset.height
    let camera: FusionCamera = {
      ...preset,
      id: typeof record.id === 'string' && record.id ? record.id : `cam_task_${index}`,
      name: typeof record.name === 'string' && record.name ? record.name : `相机 ${index + 1}`,
      imageUrl,
      width,
      height,
      fromTask: true,
      customImage: false,
      yawDeg: Number.isFinite(Number(record.yawDeg ?? record.yaw))
        ? Number(record.yawDeg ?? record.yaw)
        : YAW_BY_INDEX[index % YAW_BY_INDEX.length],
    }
    const intrinsics = record.intrinsics ?? record.K
    if (Array.isArray(intrinsics) && intrinsics.length >= 9) {
      camera = {
        ...camera,
        fx: Number(intrinsics[0]) || camera.fx,
        fy: Number(intrinsics[4]) || camera.fy,
        cx: Number(intrinsics[2]) || camera.cx,
        cy: Number(intrinsics[5]) || camera.cy,
      }
    } else if (Array.isArray(intrinsics) && intrinsics.length === 4) {
      camera = {
        ...camera,
        fx: Number(intrinsics[0]) || camera.fx,
        fy: Number(intrinsics[1]) || camera.fy,
        cx: Number(intrinsics[2]) || camera.cx,
        cy: Number(intrinsics[3]) || camera.cy,
      }
    } else if (record.fx != null) {
      camera = {
        ...camera,
        fx: Number(record.fx) || camera.fx,
        fy: Number(record.fy) || Number(record.fx) || camera.fy,
        cx: Number(record.cx) || camera.cx,
        cy: Number(record.cy) || camera.cy,
      }
    }
    const position = asRecord(record.position)
    if (position) {
      camera = {
        ...camera,
        position: {
          x: Number(position.x) || 0,
          y: Number(position.y) || 0,
          z: Number(position.z) || 0,
        },
      }
    }
    const matrix = readMatrix(record.lidarToCamera ?? record.lidar_to_camera ?? record.extrinsics)
    if (matrix) camera = { ...camera, lidarToCamera: matrix }
    cameras.push(camera)
  })
  return cameras.length ? cameras : null
}

export function mergeFusionCameras(saved?: FusionCamera[] | null): FusionCamera[] {
  const base = defaultFusionCameras()
  if (!saved?.length) return base
  const extra = saved.filter((cam) => !base.some((item) => item.id === cam.id))
  const merged = base.map((cam) => {
    const next = saved.find((item) => item.id === cam.id)
    if (!next) return cam
    return {
      ...cam,
      ...next,
      id: cam.id,
      name: next.name || cam.name,
    }
  })
  return [...merged, ...extra]
}
