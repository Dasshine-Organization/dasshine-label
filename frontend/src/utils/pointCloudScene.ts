/**
 * 点云序列：帧来源、track_id，以及把当前帧的框复制到下一帧。
 * 同一 trackId 在下一帧已存在时更新位姿，不另建一条轨迹。
 */
import type { Box3D } from '../store/annotationStore'
import type { FusionSessionSlice } from '../store/fusionAnnotationStore'
import { parseTaskCameras } from './fusionCameras'
import type { FusionCamera } from './fusionProjection'

export interface SceneFrameSource {
  index: number
  key: string
  name: string
  pointCloudUrl?: string
  cameras: FusionCamera[] | null
}

export interface SceneFrameLabels {
  index: number
  boxes3d: Box3D[]
  pointLabels?: Record<string, string>
  fusion?: FusionSessionSlice
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readCloudUrl(record: Record<string, unknown> | null): string | undefined {
  if (!record) return undefined
  for (const key of ['point_cloud_url', 'pointCloudUrl', 'data_url', 'url']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

export function parseSceneFrames(task: unknown): SceneFrameSource[] {
  const root = asRecord(task)
  const data = asRecord(root?.data) ?? {}
  const rawFrames = Array.isArray(data.frames) ? data.frames : []
  if (rawFrames.length > 0) {
    return rawFrames.map((item, index) => {
      const record = asRecord(item) ?? {}
      const key = typeof record.key === 'string' && record.key ? record.key : String(index)
      const filename = typeof record.filename === 'string' && record.filename
        ? record.filename
        : typeof record.file_name === 'string' && record.file_name
          ? record.file_name
          : key
      return {
        index,
        key,
        name: filename,
        pointCloudUrl: readCloudUrl(record) || (index === 0 ? readCloudUrl(data) || readCloudUrl(root) : undefined),
        cameras: parseTaskCameras({ data: record }),
      }
    })
  }
  const filename = typeof data.filename === 'string' && data.filename
    ? data.filename
    : typeof data.file_name === 'string' && data.file_name
      ? data.file_name
      : 'frame'
  return [{
    index: 0,
    key: '0',
    name: filename,
    pointCloudUrl: (typeof root?.data_url === 'string' && root.data_url) || readCloudUrl(data),
    cameras: parseTaskCameras(task),
  }]
}

export function emptyFrameLabels(index: number): SceneFrameLabels {
  return { index, boxes3d: [], pointLabels: {} }
}

export function nextTrackId(frameBoxes: Box3D[][], current: Box3D[] = []): number {
  let max = 0
  const visit = (box: Box3D) => {
    if (typeof box.trackId === 'number' && Number.isFinite(box.trackId) && box.trackId > max) {
      max = box.trackId
    }
  }
  frameBoxes.forEach((list) => list.forEach(visit))
  current.forEach(visit)
  return max + 1
}

export function assignTrackId(box: Box3D, frameBoxes: Box3D[][], current: Box3D[]): Box3D {
  if (typeof box.trackId === 'number' && Number.isFinite(box.trackId)) return box
  return { ...box, trackId: nextTrackId(frameBoxes, current) }
}

function cloneBox(box: Box3D): Box3D {
  return JSON.parse(JSON.stringify(box)) as Box3D
}

export function copyBoxesOntoFrame(
  sourceBoxes: Box3D[],
  targetBoxes: Box3D[],
  selectedIds: string[] | null,
  newId: () => string,
): { source: Box3D[]; target: Box3D[]; copied: number; trackIds: number[] } {
  const chosen = (selectedIds && selectedIds.length
    ? sourceBoxes.filter((box) => selectedIds.includes(box.id))
    : sourceBoxes.filter((box) => box.visible !== false)
  )
  const source = sourceBoxes.map(cloneBox)
  const target = targetBoxes.map(cloneBox)
  if (!chosen.length) return { source, target, copied: 0, trackIds: [] }

  const byId = new Map(source.map((box) => [box.id, box]))
  let maxId = nextTrackId([source, target], []) - 1
  for (const box of chosen) {
    const live = byId.get(box.id)
    if (live && typeof live.trackId !== 'number') {
      maxId += 1
      live.trackId = maxId
    }
  }

  const trackIds: number[] = []
  let copied = 0
  for (const box of chosen) {
    const live = byId.get(box.id)
    if (!live || typeof live.trackId !== 'number') continue
    const pose = cloneBox(live)
    const existing = target.findIndex((item) => item.trackId === live.trackId)
    if (existing >= 0) {
      pose.id = target[existing].id
      target[existing] = pose
    } else {
      pose.id = newId()
      target.push(pose)
    }
    trackIds.push(live.trackId)
    copied += 1
  }
  return { source, target, copied, trackIds }
}

export function normalizeFrameLabels(value: unknown): SceneFrameLabels[] | null {
  if (!Array.isArray(value)) return null
  const frames: SceneFrameLabels[] = []
  for (const item of value) {
    const record = asRecord(item)
    if (!record) continue
    const boxes = Array.isArray(record.boxes3d) ? (JSON.parse(JSON.stringify(record.boxes3d)) as Box3D[]) : []
    const pointLabels = record.pointLabels && typeof record.pointLabels === 'object' && !Array.isArray(record.pointLabels)
      ? { ...(record.pointLabels as Record<string, string>) }
      : {}
    const fusion = record.fusion && typeof record.fusion === 'object' && !Array.isArray(record.fusion)
      ? (JSON.parse(JSON.stringify(record.fusion)) as FusionSessionSlice)
      : undefined
    frames.push({
      index: frames.length,
      boxes3d: boxes,
      pointLabels,
      ...(fusion ? { fusion } : {}),
    })
  }
  return frames.length ? frames : null
}
