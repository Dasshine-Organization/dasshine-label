import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { message } from 'antd'
import { v4 as uuid } from 'uuid'
import useAnnotationStore from '../store/annotationStore'
import { useAnnotationHotkeys } from '../hooks/useAnnotation'
import '../components/annotation/annotation.css'

import AnnotationTopBar from '../components/annotation/AnnotationTopBar'
import AnnotationToolbar from '../components/annotation/AnnotationToolbar'
import Scene3DWorkspace from '../components/annotation/3d/Scene3DWorkspace'
import RightPanel from '../components/annotation/RightPanel'
import ExportPanel from '../components/annotation/ExportPanel'
import CollabPresenceBar from '../components/CollabPresenceBar'
import useAuthStore from '../store/authStore'
import type { Box3D } from '../store/annotationStore'
import { taskApi } from '../services/api'
import { useYjsCollab } from '../hooks/useYjsCollab'
import { getAnnotateBackHref, isDemoTaskId } from '../utils/annotationRoutes'
import { useProjectAnnotationQueue } from '../hooks/useProjectAnnotationQueue'
import { emitProjectTaskStatus } from '../utils/projectTaskStatus'
import { assignTrackId, parseSceneFrames } from '../utils/pointCloudScene'
import { detectObjects3d } from '../utils/detectObjects3d'
import { getLoadedPointCloud } from '../utils/loadedPointCloud'
import {
  applyPointCloudSessionToStore,
  countPointCloudLabeled,
  exportPointCloudSessionPayload,
  mergePointCloudSessions,
  parsePointCloudPayload,
  persistPointCloudSession,
  readPointCloudSession,
} from '../utils/pointCloudAnnotationSession'
import { acknowledgeManualDraftSave } from '../utils/draftSaveNotify'
import { useFusionStore } from '../store/fusionAnnotationStore'
import { usePointCloudSceneStore } from '../store/pointCloudSceneStore'
import FusionCameraPanel from '../components/annotation/3d/FusionCameraPanel'
import PointCloudTimeline from '../components/annotation/3d/PointCloudTimeline'

const TASK_STATUS_LABEL: Record<string, string> = {
  pending: '待领取',
  assigned: '已分配',
  annotating: '标注中',
  submitted: '已提交',
  approved: '已通过',
}

export default function PointCloudAnnotation() {
  const { taskId = '1001' } = useParams<{ taskId: string }>()
  const [searchParams] = useSearchParams()
  const projectId = searchParams.get('projectId')
  const { token } = useAuthStore()
  const projectQueue = useProjectAnnotationQueue(projectId, taskId)

  const [showExport, setShowExport] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [hydrated, setHydrated] = useState(false)
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null)
  const { boxes3d, labelClasses, pointLabels } = useAnnotationStore()
  const fusionEnabled = useFusionStore((s) => s.enabled)
  const fusionRev = useFusionStore((s) => s.revision)
  const frameIndex = usePointCloudSceneStore((s) => s.frameIndex)
  const sceneSources = usePointCloudSceneStore((s) => s.sources)
  const pointCloudUrl = sceneSources[frameIndex]?.pointCloudUrl

  const numericTaskId = Number(taskId)
  const useBackendTask =
    Boolean(token) &&
    Number.isFinite(numericTaskId) &&
    numericTaskId > 0 &&
    !isDemoTaskId(taskId)

  const { peers, connected, pushDraft } = useYjsCollab(
    taskId,
    useBackendTask,
    useCallback((draft: Record<string, unknown>) => {
      const scene = usePointCloudSceneStore.getState()
      const remoteIndex = typeof draft.frameIndex === 'number' ? draft.frameIndex : scene.frameIndex
      scene.applyRemote(draft)
      if (remoteIndex === usePointCloudSceneStore.getState().frameIndex && draft.fusion && typeof draft.fusion === 'object') {
        useFusionStore.getState().hydrate(draft.fusion as { enabled?: boolean })
      }
    }, []),
  )

  useEffect(() => {
    if (!useBackendTask || !connected || !hydrated) return
    usePointCloudSceneStore.getState().commitCurrent()
    const scene = usePointCloudSceneStore.getState()
    const fusion = useFusionStore.getState().exportSlice()
    pushDraft({
      boxes3d,
      labelClasses,
      pointLabels,
      frameIndex: scene.frameIndex,
      frames: JSON.parse(JSON.stringify(scene.labels)),
      ...(fusion ? { fusion } : {}),
    })
  }, [boxes3d, labelClasses, pointLabels, fusionRev, frameIndex, hydrated, useBackendTask, connected, pushDraft])

  const workStartRef = useRef(Date.now())
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const notifyTaskStatus = useCallback(
    (status: string) => {
      if (!useBackendTask) return
      projectQueue.patchTaskStatus(numericTaskId, status)
      if (projectId) {
        emitProjectTaskStatus({
          projectId: Number(projectId),
          taskId: numericTaskId,
          status,
        })
      }
    },
    [useBackendTask, projectQueue, numericTaskId, projectId],
  )

  const syncToServer = useCallback(async () => {
    if (!useBackendTask) return
    const payload = exportPointCloudSessionPayload(taskId)
    if (!payload) return
    try {
      const { data } = await taskApi.saveAnnotationDraft(
        numericTaskId,
        payload as unknown as Record<string, unknown>,
      )
      if (data.task_status) notifyTaskStatus(data.task_status)
    } catch {
      /* 离线或网络异常时保留本地会话 */
    }
  }, [useBackendTask, taskId, numericTaskId, notifyTaskStatus])

  const persistNow = useCallback(
    (showSavedToast = false) => {
      const savedAt = persistPointCloudSession(taskId)
      setLastSavedAt(savedAt)
      if (showSavedToast) acknowledgeManualDraftSave()
      if (useBackendTask) {
        if (syncTimerRef.current) clearTimeout(syncTimerRef.current)
        syncTimerRef.current = setTimeout(() => {
          void syncToServer()
        }, 800)
      }
    },
    [taskId, useBackendTask, syncToServer],
  )

  const handleSubmit = useCallback(async () => {
    persistNow(true)
    if (!useBackendTask) {
      message.success({ content: '标注已提交', duration: 2 })
      return
    }
    const payload = exportPointCloudSessionPayload(taskId)
    const frameHasWork = (payload?.frames ?? []).some(
      (frame) =>
        frame.boxes3d.length > 0 ||
        Object.keys(frame.pointLabels || {}).length > 0 ||
        (frame.fusion?.manualBoxes?.length ?? 0) > 0,
    )
    if (
      !payload ||
      (!frameHasWork &&
        payload.boxes3d.length === 0 &&
        Object.keys(payload.pointLabels || {}).length === 0 &&
        !(payload.fusion?.manualBoxes?.length))
    ) {
      message.warning('暂无 3D 标注可提交')
      return
    }
    try {
      const workTime = Math.round((Date.now() - workStartRef.current) / 1000)
      const { data } = await taskApi.submitPointCloudAnnotation(numericTaskId, {
        payload: payload as unknown as Record<string, unknown>,
        work_time: workTime,
      })
      if (data.task_status) notifyTaskStatus(data.task_status)
      await projectQueue.refreshTasks()
      message.success({ content: data.message ?? '标注已提交', duration: 2 })
    } catch (err: unknown) {
      const detail =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
        '提交失败'
      message.error(detail)
    }
  }, [
    persistNow,
    useBackendTask,
    taskId,
    numericTaskId,
    notifyTaskStatus,
    projectQueue.refreshTasks,
  ])

  useEffect(() => {
    let cancelled = false
    workStartRef.current = Date.now()
    setHydrated(false)
    usePointCloudSceneStore.getState().reset()
    useAnnotationStore.getState().setMode('3d')
    useAnnotationStore.getState().setCurrentTask(taskId, 0)
    useFusionStore.getState().reset()
    useAnnotationStore.setState({
      boxes3d: [],
      selectedIds3d: [],
      past: [],
      future: [],
      autoSaveMeta: {
        lastSavedAt: null,
        isDirty: false,
        saveCount: 0,
        error: null,
      },
    })

    ;(async () => {
      try {
        const local = readPointCloudSession(taskId)
        let merged = local
        let sources = parseSceneFrames(null)

        if (useBackendTask) {
          try {
            const { data: task } = await taskApi.getById(numericTaskId)
            if (cancelled) return
            sources = parseSceneFrames(task)
            if (typeof task?.ann_type === 'string') {
              if (task.ann_type === 'lidar_seg') {
                useAnnotationStore.getState().setTool3d('point')
              } else {
                useAnnotationStore.getState().setTool3d('box3d')
              }
            }
          } catch {
            /* 无 data_url 时回退 demo / 合成点云 */
          }
          try {
            const { data } = await taskApi.getAnnotationDraft(numericTaskId)
            if (cancelled) return
            const remote = parsePointCloudPayload(
              taskId,
              (data.payload ?? {}) as Record<string, unknown>,
            )
            merged = mergePointCloudSessions(local, remote, data.updated_at ?? null)
          } catch {
            /* 使用本地会话 */
          }
        }

        if (cancelled) return
        if (merged) {
          applyPointCloudSessionToStore(merged, sources)
          setLastSavedAt(merged.savedAt)
        } else {
          usePointCloudSceneStore.getState().setSources(sources)
        }
      } finally {
        if (!cancelled) setHydrated(true)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [taskId, useBackendTask, numericTaskId])

  useEffect(() => {
    if (!hydrated) return
    const t = window.setTimeout(() => persistNow(), 500)
    return () => window.clearTimeout(t)
  }, [boxes3d, labelClasses, pointLabels, fusionRev, taskId, hydrated, persistNow])

  useEffect(() => {
    if (!hydrated) return
    const id = window.setInterval(() => persistNow(), 12_000)
    return () => window.clearInterval(id)
  }, [hydrated, persistNow])

  useAnnotationHotkeys({ onSave: () => persistNow(true) })

  const copyToNextFrame = useCallback(() => {
    const selected = useAnnotationStore.getState().selectedIds3d
    const result = usePointCloudSceneStore.getState().copyToNext(selected)
    if (result.reason === 'last') message.info('已经是最后一帧')
    else if (result.copied === 0) message.info('当前帧没有可复制的 3D 框')
    else message.success(`已把 ${result.copied} 个目标复制到下一帧`)
  }, [])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const tag = (event.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (usePointCloudSceneStore.getState().sources.length < 2) return
      if (event.key === 'ArrowRight' && event.shiftKey) {
        event.preventDefault()
        copyToNextFrame()
        return
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        const scene = usePointCloudSceneStore.getState()
        scene.goTo(scene.frameIndex + (event.key === 'ArrowRight' ? 1 : -1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [copyToNextFrame])

  const labeledFrames = useMemo(
    () => countPointCloudLabeled(boxes3d),
    [boxes3d, pointLabels, frameIndex, sceneSources.length],
  )

  function loadAI3D() {
    const positions = getLoadedPointCloud()
    if (!positions) {
      message.warning('点云还没加载完')
      return
    }
    setAiLoading(true)
    window.setTimeout(() => {
      const detected = detectObjects3d(positions)
      const state = useAnnotationStore.getState()
      const kept = state.boxes3d.filter((box) => !box.isAI)
      if (detected.length === 0) {
        setAiLoading(false)
        message.info('当前点云里没有分出带类别的目标')
        return
      }
      const scene = usePointCloudSceneStore.getState()
      const frameBoxes = scene.labels.map((frame) => frame.boxes3d)
      let stamped: Box3D[] = [...kept]
      const created = detected.map((item) => {
        const color = state.labelClasses.find((label) => label.name === item.label)?.color ?? '#a78bfa'
        const box: Box3D = {
          id: uuid(),
          label: item.label,
          color,
          center: item.center,
          size: item.size,
          rotation: item.rotation,
          visible: true,
          locked: false,
          score: item.score,
          isAI: true,
        }
        const next = assignTrackId(box, frameBoxes, stamped)
        stamped = [...stamped, next]
        return next
      })
      state.pushHistory()
      useAnnotationStore.setState({ boxes3d: [...kept, ...created] })
      state.markDirty()
      setAiLoading(false)
      const counts = new Map<string, number>()
      for (const box of created) counts.set(box.label, (counts.get(box.label) ?? 0) + 1)
      const summary = [...counts.entries()].map(([label, count]) => `${label} ×${count}`).join('，')
      message.success({
        content: `已从点云检出 ${created.length} 个目标（${summary}），带类别和置信度`,
        duration: 3,
      })
    }, 0)
  }

  if (!hydrated) {
    return (
      <div className="flex flex-col h-screen bg-[#0a0a0f] text-white items-center justify-center">
        <span className="w-8 h-8 border-2 border-[#00d4ff]/20 border-t-[#00d4ff] rounded-full animate-spin" />
        <p className="text-xs text-white/40 mt-4">加载标注数据…</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-screen bg-[#0a0a0f] text-white overflow-hidden select-none">
      <CollabPresenceBar peers={peers} connected={connected} />
      <AnnotationTopBar
        taskName={
          sceneSources.length > 1
            ? `Task #${taskId} — ${sceneSources[frameIndex]?.name ?? '点云序列'}`
            : `Task #${taskId} — 自动驾驶点云标注（路口场景）`
        }
        totalImages={Math.max(1, sceneSources.length)}
        currentImage={frameIndex + 1}
        labeledFrames={labeledFrames}
        onPrev={() => usePointCloudSceneStore.getState().goTo(frameIndex - 1)}
        onNext={() => usePointCloudSceneStore.getState().goTo(frameIndex + 1)}
        onExport={() => setShowExport(v => !v)}
        saveHint={
          lastSavedAt ? `已保存 ${new Date(lastSavedAt).toLocaleTimeString()}` : undefined
        }
        onManualSave={() => persistNow(true)}
        onSubmit={() => void handleSubmit()}
        backHref={getAnnotateBackHref({ projectId, category: 'pointcloud_3d' })}
        projectTaskIndex={projectQueue.hasQueue ? projectQueue.taskIndex : undefined}
        projectTaskTotal={projectQueue.hasQueue ? projectQueue.taskTotal : undefined}
        onPrevTask={projectQueue.hasQueue ? projectQueue.goPrevTask : undefined}
        onNextTask={projectQueue.hasQueue ? projectQueue.goNextTask : undefined}
        taskStatusLabel={
          projectQueue.currentTask?.status
            ? TASK_STATUS_LABEL[projectQueue.currentTask.status] ??
              projectQueue.currentTask.status
            : undefined
        }
      />
      <div className="flex flex-1 overflow-hidden min-h-0">
        <AnnotationToolbar />
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
        <div className="flex-1 relative min-h-0 overflow-hidden">
          <Scene3DWorkspace taskId={taskId} pointCloudUrl={pointCloudUrl} />

          <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 z-20 pointer-events-auto">
            {Object.keys(pointLabels).length > 0 && (
              <div className="flex items-center gap-2 bg-black/50 backdrop-blur-sm border border-[#a78bfa]/20 text-[#a78bfa]/80 text-[10px] px-2.5 py-1.5 rounded-lg">
                点标签 {Object.keys(pointLabels).length}
              </div>
            )}
            <button
              type="button"
              onClick={() => useFusionStore.getState().setEnabled(!fusionEnabled)}
              className={`px-3 py-1.5 rounded-lg text-xs border backdrop-blur-sm transition-all
                ${
                  fusionEnabled
                    ? 'bg-[#00d4ff]/15 border-[#00d4ff]/40 text-[#00d4ff]'
                    : 'bg-black/50 border-white/15 text-white/70 hover:text-white'
                }`}
            >
              {fusionEnabled ? '仅点云' : '联合 2D'}
            </button>
            <button
              onClick={loadAI3D}
              disabled={aiLoading}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs border backdrop-blur-sm transition-all active:scale-95
                ${
                  aiLoading
                    ? 'bg-black/40 border-[#a78bfa]/15 text-[#a78bfa]/40 cursor-not-allowed'
                    : 'bg-black/50 border-[#a78bfa]/30 text-[#a78bfa] hover:bg-[#7c3aed]/15'
                }`}
            >
              {aiLoading ? (
                <span className="w-3 h-3 border border-[#a78bfa]/30 border-t-[#a78bfa] rounded-full animate-spin" />
              ) : (
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  className="w-3.5 h-3.5"
                >
                  <path
                    d="M8 1l1.5 3 3.5.5-2.5 2.5.5 3.5L8 9l-3 1.5.5-3.5L3 4.5 6.5 4 8 1z"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
              {aiLoading ? 'AI 3D 预标注中…' : 'AI 3D 预标注'}
            </button>
            {boxes3d.filter(b => b.isAI).length > 0 && (
              <div className="flex items-center gap-2 bg-black/50 backdrop-blur-sm border border-[#a78bfa]/20 text-[#a78bfa]/70 text-[10px] px-2.5 py-1.5 rounded-lg">
                <span className="w-1.5 h-1.5 rounded-full bg-[#a78bfa] animate-pulse" />
                {boxes3d.filter(b => b.isAI).length} AI 候选 3D 框
              </div>
            )}
          </div>

          {showExport && (
            <div className="absolute top-12 right-4 z-30">
              <ExportPanel taskId={taskId} onClose={() => setShowExport(false)} />
            </div>
          )}
        </div>
        <PointCloudTimeline onCopy={copyToNextFrame} />
        {fusionEnabled && <FusionCameraPanel />}
        </div>
        <RightPanel taskId={taskId} />
      </div>
    </div>
  )
}
