import useAnnotationStore, { Box3D, LabelClass } from '../store/annotationStore'
import type { FusionSessionSlice } from '../store/fusionAnnotationStore'
import { usePointCloudSceneStore } from '../store/pointCloudSceneStore'
import type { SceneFrameLabels, SceneFrameSource } from './pointCloudScene'

export const POINTCLOUD_SESSION_SCHEMA = 'dasshine.pointcloud3d.v1' as const
export const POINTCLOUD_SESSION_SCHEMA_V2 = 'dasshine.pointcloud3d.v2' as const

export interface PointCloudAnnotationSession {
  schema: typeof POINTCLOUD_SESSION_SCHEMA | typeof POINTCLOUD_SESSION_SCHEMA_V2
  taskId: string
  boxes3d: Box3D[]
  labelClasses: LabelClass[]
  savedAt: string
  pointLabels?: Record<string, string>
  /** 缺省表示纯点云。有相机图或手动画的 2D 框时才写入 */
  fusion?: FusionSessionSlice
  /** 多帧序列才写入。boxes3d 始终是当前帧的镜像 */
  frameIndex?: number
  frames?: SceneFrameLabels[]
}

export function pointCloudSessionStorageKey(taskId: string) {
  return `dasshine_pointcloud_session_${taskId}`
}

function draftKey(taskId: string, imageIndex: number) {
  return `${taskId}:${imageIndex}`
}

export function readPointCloudSession(taskId: string): PointCloudAnnotationSession | null {
  try {
    const raw = localStorage.getItem(pointCloudSessionStorageKey(taskId))
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<PointCloudAnnotationSession>
    const schemaOk = data.schema === POINTCLOUD_SESSION_SCHEMA || data.schema === POINTCLOUD_SESSION_SCHEMA_V2
    if (schemaOk && data.taskId === taskId && (Array.isArray(data.boxes3d) || Array.isArray(data.frames))) {
      return data as PointCloudAnnotationSession
    }
  } catch {
    /* ignore */
  }
  return null
}

export function writePointCloudSession(session: PointCloudAnnotationSession) {
  try {
    localStorage.setItem(pointCloudSessionStorageKey(session.taskId), JSON.stringify(session))
  } catch {
    /* quota */
  }
}

function readFusion(payload: Record<string, unknown>): FusionSessionSlice | undefined {
  const fusion = payload.fusion
  if (!fusion || typeof fusion !== 'object' || Array.isArray(fusion)) return undefined
  return JSON.parse(JSON.stringify(fusion)) as FusionSessionSlice
}

function readFrames(payload: Record<string, unknown>): SceneFrameLabels[] | undefined {
  if (!Array.isArray(payload.frames)) return undefined
  const frames: SceneFrameLabels[] = []
  for (const item of payload.frames) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const boxes = Array.isArray(record.boxes3d) ? record.boxes3d : []
    frames.push({
      index: frames.length,
      boxes3d: JSON.parse(JSON.stringify(boxes)) as Box3D[],
      pointLabels:
        record.pointLabels && typeof record.pointLabels === 'object' && !Array.isArray(record.pointLabels)
          ? (JSON.parse(JSON.stringify(record.pointLabels)) as Record<string, string>)
          : {},
      ...(readFusion(record) ? { fusion: readFusion(record) } : {}),
    })
  }
  return frames.length ? frames : undefined
}

function sessionFromBoxes(
  taskId: string,
  payload: Record<string, unknown>,
  boxes: unknown[],
): PointCloudAnnotationSession {
  const frames = readFrames(payload)
  const frameIndex = typeof payload.frameIndex === 'number' ? payload.frameIndex : undefined
  const multi = Boolean(frames && frames.length > 1)
  return {
    schema: multi || payload.schema === POINTCLOUD_SESSION_SCHEMA_V2
      ? POINTCLOUD_SESSION_SCHEMA_V2
      : POINTCLOUD_SESSION_SCHEMA,
    taskId: String(payload.taskId ?? taskId),
    boxes3d: JSON.parse(JSON.stringify(boxes)) as Box3D[],
    labelClasses: Array.isArray(payload.labelClasses)
      ? (JSON.parse(JSON.stringify(payload.labelClasses)) as LabelClass[])
      : [],
    savedAt: typeof payload.savedAt === 'string' ? payload.savedAt : new Date().toISOString(),
    pointLabels:
      payload.pointLabels && typeof payload.pointLabels === 'object'
        ? (JSON.parse(JSON.stringify(payload.pointLabels)) as Record<string, string>)
        : {},
    ...(readFusion(payload) ? { fusion: readFusion(payload) } : {}),
    ...(frames ? { frames, frameIndex: frameIndex ?? 0 } : {}),
  }
}
export function parsePointCloudPayload(
  taskId: string,
  payload: Record<string, unknown> | null | undefined,
): PointCloudAnnotationSession | null {
  if (!payload || typeof payload !== 'object') return null

  const schema = payload.schema as string | undefined
  const frames = readFrames(payload)
  const boxes = Array.isArray(payload.boxes3d)
    ? payload.boxes3d
    : frames?.[typeof payload.frameIndex === 'number' ? payload.frameIndex : 0]?.boxes3d
  const knownSchema = schema === POINTCLOUD_SESSION_SCHEMA || schema === POINTCLOUD_SESSION_SCHEMA_V2
  if ((knownSchema || frames) && Array.isArray(boxes)) {
    return sessionFromBoxes(taskId, payload, boxes)
  }

  if (Array.isArray(payload.boxes3d)) {
    return sessionFromBoxes(taskId, payload, payload.boxes3d)
  }

  return null
}

export function syncPointCloudDraftToStore(taskId: string, savedAt: string, boxes3d: Box3D[]) {
  const key = draftKey(taskId, 0)
  const store = useAnnotationStore.getState()
  useAnnotationStore.setState({
    drafts: {
      ...store.drafts,
      [key]: {
        taskId,
        imageIndex: 0,
        annotations2d: [],
        boxes3d: JSON.parse(JSON.stringify(boxes3d)) as Box3D[],
        savedAt,
        isSubmitted: false,
      },
    },
    currentTaskId: taskId,
    currentImageIndex: 0,
  })
}

export function applyPointCloudSessionToStore(
  session: PointCloudAnnotationSession,
  sources: SceneFrameSource[],
) {
  const meta = useAnnotationStore.getState().autoSaveMeta
  useAnnotationStore.setState({
    ...(session.labelClasses?.length
      ? {
          labelClasses: JSON.parse(JSON.stringify(session.labelClasses)) as LabelClass[],
          activeLabel: session.labelClasses[0]?.name ?? 'car',
        }
      : {}),
    autoSaveMeta: {
      ...meta,
      isDirty: false,
      lastSavedAt: session.savedAt,
      error: null,
    },
  })
  usePointCloudSceneStore.getState().hydrate(session, sources)
  const scene = usePointCloudSceneStore.getState()
  const boxes = scene.labels[scene.frameIndex]?.boxes3d ?? session.boxes3d
  syncPointCloudDraftToStore(session.taskId, session.savedAt, boxes)
}

function captureSession(taskId: string): PointCloudAnnotationSession {
  usePointCloudSceneStore.getState().commitCurrent()
  const scene = usePointCloudSceneStore.getState()
  const { labelClasses } = useAnnotationStore.getState()
  const current = scene.labels[scene.frameIndex]
  const multi = scene.sources.length > 1
  const savedAt = new Date().toISOString()
  return {
    schema: multi ? POINTCLOUD_SESSION_SCHEMA_V2 : POINTCLOUD_SESSION_SCHEMA,
    taskId,
    boxes3d: JSON.parse(JSON.stringify(current?.boxes3d ?? [])) as Box3D[],
    labelClasses: JSON.parse(JSON.stringify(labelClasses)) as LabelClass[],
    savedAt,
    pointLabels: { ...(current?.pointLabels ?? {}) },
    ...(current?.fusion ? { fusion: JSON.parse(JSON.stringify(current.fusion)) as FusionSessionSlice } : {}),
    ...(multi
      ? {
          frameIndex: scene.frameIndex,
          frames: JSON.parse(JSON.stringify(scene.labels)) as SceneFrameLabels[],
        }
      : {}),
  }
}

export function persistPointCloudSession(taskId: string): string {
  const session = captureSession(taskId)
  writePointCloudSession(session)
  syncPointCloudDraftToStore(taskId, session.savedAt, session.boxes3d)
  const meta = useAnnotationStore.getState().autoSaveMeta
  useAnnotationStore.setState({
    autoSaveMeta: { ...meta, isDirty: false, lastSavedAt: session.savedAt, error: null },
  })
  return session.savedAt
}

export function exportPointCloudSessionPayload(taskId: string): PointCloudAnnotationSession | null {
  return captureSession(taskId)
}

export function countPointCloudLabeled(boxes3d: Box3D[]): number {
  const scene = usePointCloudSceneStore.getState()
  if (scene.sources.length <= 1) return boxes3d.length > 0 || Object.keys(useAnnotationStore.getState().pointLabels).length > 0 ? 1 : 0
  const pointsNow = useAnnotationStore.getState().pointLabels
  return scene.labels.filter((frame, index) => {
    const boxes = index === scene.frameIndex ? boxes3d : frame.boxes3d
    const points = index === scene.frameIndex ? pointsNow : frame.pointLabels
    return boxes.length > 0 || Object.keys(points ?? {}).length > 0
  }).length
}

/** 合并本地与服务端草稿，优先较新的 savedAt；服务端有框时优先保证框不丢 */
export function mergePointCloudSessions(
  local: PointCloudAnnotationSession | null,
  remote: PointCloudAnnotationSession | null,
  remoteUpdatedAt?: string | null,
): PointCloudAnnotationSession | null {
  if (!local && !remote) return null
  if (!local) return remote
  if (!remote) return local

  const localTs = Date.parse(local.savedAt) || 0
  const remoteTs = Date.parse(remote.savedAt) || Date.parse(remoteUpdatedAt ?? '') || 0

  const remoteCount = sceneBoxCount(remote)
  const localCount = sceneBoxCount(local)
  if (remoteCount > 0 && localCount === 0) return keepFusion(remote, local)
  if (localCount > 0 && remoteCount === 0) return keepFusion(local, remote)
  return keepFusion(remoteTs >= localTs ? remote : local, remoteTs >= localTs ? local : remote)
}

function sceneBoxCount(session: PointCloudAnnotationSession): number {
  if (session.frames?.length) {
    return session.frames.reduce((sum, frame) => sum + (frame.boxes3d?.length ?? 0), 0)
  }
  return session.boxes3d.length
}

/** 较新的一份如果没有 2D 关联框，仍保留另一份里已经画过的框 */
function keepFusion(
  primary: PointCloudAnnotationSession,
  secondary: PointCloudAnnotationSession,
): PointCloudAnnotationSession {
  if (!secondary.fusion) return primary
  if (!primary.fusion) return { ...primary, fusion: secondary.fusion }
  const primaryBoxes = primary.fusion.manualBoxes ?? []
  const secondaryBoxes = secondary.fusion.manualBoxes ?? []
  if (!primaryBoxes.length && secondaryBoxes.length) {
    return {
      ...primary,
      fusion: { ...primary.fusion, manualBoxes: secondaryBoxes },
    }
  }
  return primary
}
