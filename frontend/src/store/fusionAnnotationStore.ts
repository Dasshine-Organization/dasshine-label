/**
 * 3D 点云页的联合 2D 状态：相机、手动画的关联框、投影开关。
 * 与图像工作台的 annotations2d 分开，避免两套页面互相覆盖。
 */
import { create } from 'zustand'
import useAnnotationStore from './annotationStore'
import {
  defaultFusionCameras,
  mergeFusionCameras,
} from '../utils/fusionCameras'
import type { FusionBox2D, FusionCamera } from '../utils/fusionProjection'
import { registerHistoryExtra } from '../utils/historyExtra'

export interface FusionSessionSlice {
  /** false = 这份草稿按纯点云打开；缺省且没有框时也不进入联合模式 */
  enabled?: boolean
  cameras?: FusionCamera[]
  manualBoxes?: FusionBox2D[]
}

interface FusionState {
  /** 联合 2D 是否打开。false 时界面与以前的纯点云工作台一致 */
  enabled: boolean
  /** 用户在本任务上明确选了「仅点云」，即使任务带相机图也不自动展开 */
  preferLidar: boolean
  taskCameras: FusionCamera[] | null
  open: boolean
  tool: 'select' | 'bbox'
  showProjection: boolean
  activeCameraId: string
  cameras: FusionCamera[]
  manualBoxes: FusionBox2D[]
  revision: number
  setEnabled: (enabled: boolean) => void
  setOpen: (open: boolean) => void
  setTool: (tool: 'select' | 'bbox') => void
  setShowProjection: (show: boolean) => void
  setActiveCameraId: (id: string) => void
  addManualBox: (box: FusionBox2D) => void
  updateManualBox: (id: string, patch: Partial<Pick<FusionBox2D, 'x' | 'y' | 'w' | 'h'>>) => void
  removeManualBox: (id: string) => void
  removeManualBoxesFor3d: (box3dIds: string[]) => void
  setCameraImage: (cameraId: string, imageUrl: string, width: number, height: number) => void
  reset: () => void
  hydrate: (slice: FusionSessionSlice | null | undefined) => void
  /** 任务自带相机图时进入联合模式；用户已选「仅点云」则只记下相机，不展开 */
  applyTaskCameras: (cameras: FusionCamera[]) => void
  /** 纯点云且没有手动画框时返回 null，草稿里不写 fusion 字段 */
  exportSlice: () => FusionSessionSlice | null
}

function touch() {
  useAnnotationStore.getState().markDirty()
}

const initialCameras = defaultFusionCameras()

function overlayCustom(base: FusionCamera[], current: FusionCamera[]): FusionCamera[] {
  return base.map((cam) => {
    const custom = current.find((item) => item.id === cam.id && item.customImage)
    return custom ? { ...cam, ...custom, fromTask: cam.fromTask } : cam
  })
}

export const useFusionStore = create<FusionState>((set, get) => ({
  enabled: false,
  preferLidar: false,
  taskCameras: null,
  open: false,
  tool: 'select',
  showProjection: true,
  activeCameraId: initialCameras[0].id,
  cameras: initialCameras,
  manualBoxes: [],
  revision: 0,

  setEnabled: (enabled) => {
    if (enabled) {
      const taskCameras = get().taskCameras
      const cameras = taskCameras?.length
        ? overlayCustom(taskCameras, get().cameras)
        : get().cameras
      set((s) => ({
        enabled: true,
        preferLidar: false,
        open: true,
        cameras,
        activeCameraId: cameras.some((cam) => cam.id === s.activeCameraId)
          ? s.activeCameraId
          : cameras[0].id,
        revision: s.revision + 1,
      }))
    } else {
      set((s) => ({ enabled: false, preferLidar: true, open: false, revision: s.revision + 1 }))
    }
    touch()
  },

  setOpen: (open) => set({ open }),
  setTool: (tool) => set({ tool }),
  setShowProjection: (showProjection) => set({ showProjection }),
  setActiveCameraId: (activeCameraId) => set({ activeCameraId }),

  addManualBox: (box) => {
    set((s) => ({ manualBoxes: [...s.manualBoxes, box], revision: s.revision + 1 }))
    touch()
  },

  updateManualBox: (id, patch) => {
    set((s) => ({
      manualBoxes: s.manualBoxes.map((box) => (box.id === id ? { ...box, ...patch } : box)),
      revision: s.revision + 1,
    }))
    touch()
  },

  removeManualBox: (id) => {
    set((s) => ({
      manualBoxes: s.manualBoxes.filter((box) => box.id !== id),
      revision: s.revision + 1,
    }))
    touch()
  },

  removeManualBoxesFor3d: (box3dIds) => {
    if (!box3dIds.length) return
    const drop = new Set(box3dIds)
    set((s) => ({
      manualBoxes: s.manualBoxes.filter((box) => !box.box3dId || !drop.has(box.box3dId)),
      revision: s.revision + 1,
    }))
    touch()
  },

  setCameraImage: (cameraId, imageUrl, width, height) => {
    set((s) => ({
      revision: s.revision + 1,
      cameras: s.cameras.map((cam) => {
        if (cam.id !== cameraId) return cam
        const scaleX = width / cam.width
        const scaleY = height / cam.height
        return {
          ...cam,
          imageUrl,
          width,
          height,
          fx: cam.fx * scaleX,
          fy: cam.fy * scaleY,
          cx: cam.cx * scaleX,
          cy: cam.cy * scaleY,
          customImage: true,
          fromTask: false,
        }
      }),
    }))
    touch()
  },

  reset: () => {
    const cameras = defaultFusionCameras()
    set({
      enabled: false,
      preferLidar: false,
      taskCameras: null,
      open: false,
      tool: 'select',
      showProjection: true,
      activeCameraId: cameras[0].id,
      cameras,
      manualBoxes: [],
    })
  },

  hydrate: (slice) => {
    if (!slice) return
    const cameras = slice.cameras?.length ? mergeFusionCameras(slice.cameras) : get().cameras
    const hasContent = Boolean(slice.manualBoxes?.length || slice.cameras?.length)
    const enabled = slice.enabled === true || (slice.enabled !== false && hasContent)
    set({
      preferLidar: slice.enabled === false,
      enabled,
      open: enabled,
      cameras,
      activeCameraId: cameras.some((cam) => cam.id === get().activeCameraId)
        ? get().activeCameraId
        : cameras[0].id,
      manualBoxes: Array.isArray(slice.manualBoxes) ? slice.manualBoxes : [],
    })
  },

  applyTaskCameras: (cameras: FusionCamera[]) => {
    set({ taskCameras: cameras })
    if (get().preferLidar) return
    const next = overlayCustom(cameras, get().cameras)
    set({
      enabled: true,
      open: true,
      cameras: next,
      activeCameraId: next[0]?.id ?? get().activeCameraId,
    })
  },

  exportSlice: () => {
    const { enabled, cameras, manualBoxes } = get()
    const custom = cameras.filter((cam) => cam.customImage && !cam.fromTask)
    if (!enabled && !manualBoxes.length && !custom.length) return null
    const slice: FusionSessionSlice = { enabled }
    if (custom.length) slice.cameras = custom
    if (manualBoxes.length) slice.manualBoxes = manualBoxes
    return slice
  },
}))

registerHistoryExtra({
  capture: () => JSON.parse(JSON.stringify(useFusionStore.getState().manualBoxes)) as FusionBox2D[],
  restore: (value) => {
    if (!Array.isArray(value)) return
    useFusionStore.setState((s) => ({
      manualBoxes: value as FusionBox2D[],
      revision: s.revision + 1,
    }))
    touch()
  },
})
