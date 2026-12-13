/**
 * 点云序列的当前帧。框和点标签仍放在 annotation store，这里记住每一帧的副本。
 */
import { create } from 'zustand'
import { v4 as uuid } from 'uuid'
import useAnnotationStore, { type Box3D } from './annotationStore'
import { useFusionStore } from './fusionAnnotationStore'
import {
  copyBoxesOntoFrame,
  emptyFrameLabels,
  normalizeFrameLabels,
  type SceneFrameLabels,
  type SceneFrameSource,
} from '../utils/pointCloudScene'

interface SceneState {
  sources: SceneFrameSource[]
  labels: SceneFrameLabels[]
  frameIndex: number
  reset: () => void
  setSources: (sources: SceneFrameSource[]) => void
  hydrate: (
    session: {
      frames?: SceneFrameLabels[]
      frameIndex?: number
      boxes3d: Box3D[]
      pointLabels?: Record<string, string>
      fusion?: SceneFrameLabels['fusion']
    },
    sources: SceneFrameSource[],
  ) => void
  commitCurrent: () => void
  goTo: (index: number) => void
  copyToNext: (selectedIds: string[]) => { copied: number; reason?: 'last' | 'empty' }
  applyRemote: (draft: Record<string, unknown>) => void
}

const fallbackSource: SceneFrameSource = {
  index: 0,
  key: '0',
  name: 'frame',
  cameras: null,
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function applyFrame(label: SceneFrameLabels, source?: SceneFrameSource) {
  useAnnotationStore.setState({
    boxes3d: clone(label.boxes3d),
    pointLabels: { ...(label.pointLabels ?? {}) },
    selectedIds3d: [],
    past: [],
    future: [],
  })
  if (source?.cameras?.length) {
    useFusionStore.getState().applyTaskCameras(source.cameras)
  } else {
    useFusionStore.setState({ taskCameras: null })
  }
  const manualBoxes = label.fusion?.manualBoxes ?? []
  const enabled = label.fusion?.enabled
  useFusionStore.setState((state) => ({
    manualBoxes,
    ...(enabled === false ? { enabled: false, preferLidar: true, open: false } : {}),
    ...(enabled === true ? { enabled: true, preferLidar: false, open: true } : {}),
    revision: state.revision + 1,
  }))
}

function padLabels(labels: SceneFrameLabels[], count: number): SceneFrameLabels[] {
  const next = labels.map((frame, index) => ({ ...frame, index }))
  while (next.length < count) next.push(emptyFrameLabels(next.length))
  return next
}

export const usePointCloudSceneStore = create<SceneState>((set, get) => ({
  sources: [fallbackSource],
  labels: [emptyFrameLabels(0)],
  frameIndex: 0,

  reset: () => set({
    sources: [fallbackSource],
    labels: [emptyFrameLabels(0)],
    frameIndex: 0,
  }),

  setSources: (sources) => {
    const list = sources.length ? sources : [fallbackSource]
    const labels = list.map((_, index) => emptyFrameLabels(index))
    set({ sources: list, labels, frameIndex: 0 })
    applyFrame(labels[0], list[0])
  },

  hydrate: (session, sources) => {
    const list = sources.length ? sources : [fallbackSource]
    const fromSession = session.frames?.length
      ? session.frames.map((frame, index) => ({
          index,
          boxes3d: clone(frame.boxes3d ?? []),
          pointLabels: { ...(frame.pointLabels ?? {}) },
          ...(frame.fusion ? { fusion: clone(frame.fusion) } : {}),
        }))
      : [{
          index: 0,
          boxes3d: clone(session.boxes3d ?? []),
          pointLabels: { ...(session.pointLabels ?? {}) },
          ...(session.fusion ? { fusion: clone(session.fusion) } : {}),
        }]
    const labels = padLabels(fromSession, Math.max(list.length, fromSession.length))
    const frameIndex = Math.min(
      Math.max(0, session.frameIndex ?? 0),
      labels.length - 1,
    )
    set({ sources: list, labels, frameIndex })
    applyFrame(labels[frameIndex], list[frameIndex] ?? list[0])
  },

  commitCurrent: () => {
    const { frameIndex, labels } = get()
    const { boxes3d, pointLabels } = useAnnotationStore.getState()
    const fusion = useFusionStore.getState().exportSlice()
    const next = padLabels(labels, frameIndex + 1).map((frame, index) => {
      if (index !== frameIndex) return frame
      return {
        index,
        boxes3d: clone(boxes3d),
        pointLabels: { ...pointLabels },
        ...(fusion ? { fusion } : {}),
      }
    })
    set({ labels: next })
  },

  goTo: (index) => {
    const { sources, frameIndex, labels } = get()
    if (index === frameIndex || index < 0 || index >= sources.length) return
    get().commitCurrent()
    const stored = get().labels[index] ?? labels[index] ?? emptyFrameLabels(index)
    set({ frameIndex: index })
    applyFrame(stored, sources[index])
  },

  copyToNext: (selectedIds) => {
    const { sources, frameIndex } = get()
    if (frameIndex >= sources.length - 1) return { copied: 0, reason: 'last' }
    get().commitCurrent()
    const labels = get().labels
    const result = copyBoxesOntoFrame(
      labels[frameIndex]?.boxes3d ?? [],
      labels[frameIndex + 1]?.boxes3d ?? [],
      selectedIds.length ? selectedIds : null,
      () => uuid(),
    )
    if (!result.copied) return { copied: 0, reason: 'empty' }
    const nextLabels = labels.map((frame, index) => {
      if (index === frameIndex) return { ...frame, index, boxes3d: result.source }
      if (index === frameIndex + 1) return { ...frame, index, boxes3d: result.target }
      return frame
    })
    set({ labels: nextLabels, frameIndex: frameIndex + 1 })
    applyFrame(nextLabels[frameIndex + 1], sources[frameIndex + 1])
    const selected = result.target
      .filter((box) => typeof box.trackId === 'number' && result.trackIds.includes(box.trackId))
      .map((box) => box.id)
    useAnnotationStore.getState().selectBoxes3d(selected)
    return { copied: result.copied }
  },

  applyRemote: (draft) => {
    const localIndex = get().frameIndex
    const remoteIndex = typeof draft.frameIndex === 'number' ? draft.frameIndex : localIndex
    const remoteFrames = normalizeFrameLabels(draft.frames)
    let labels = get().labels
    if (remoteFrames) {
      const count = Math.max(labels.length, remoteFrames.length, get().sources.length)
      labels = Array.from({ length: count }, (_, index) => {
        const keepLocal = index === localIndex && remoteIndex !== localIndex
        if (keepLocal) return labels[index] ?? emptyFrameLabels(index)
        const remote = remoteFrames[index]
        if (index === remoteIndex && Array.isArray(draft.boxes3d)) {
          const pointLabels = draft.pointLabels && typeof draft.pointLabels === 'object' && !Array.isArray(draft.pointLabels)
            ? { ...(draft.pointLabels as Record<string, string>) }
            : { ...(remote?.pointLabels ?? {}) }
          return {
            index,
            boxes3d: clone(draft.boxes3d as Box3D[]),
            pointLabels,
            ...(remote?.fusion ? { fusion: remote.fusion } : {}),
          }
        }
        return remote ?? labels[index] ?? emptyFrameLabels(index)
      })
      set({ labels })
    }
    if (remoteIndex !== localIndex || !Array.isArray(draft.boxes3d)) return
    const nextBoxes = clone(draft.boxes3d as Box3D[])
    const current = useAnnotationStore.getState().boxes3d
    if (JSON.stringify(current) !== JSON.stringify(nextBoxes)) {
      useAnnotationStore.setState({ boxes3d: nextBoxes })
    }
    if (draft.pointLabels && typeof draft.pointLabels === 'object' && !Array.isArray(draft.pointLabels)) {
      const pointLabels = { ...(draft.pointLabels as Record<string, string>) }
      const currentPoints = useAnnotationStore.getState().pointLabels
      if (JSON.stringify(currentPoints) !== JSON.stringify(pointLabels)) {
        useAnnotationStore.setState({ pointLabels })
      }
    }
  },
}))
