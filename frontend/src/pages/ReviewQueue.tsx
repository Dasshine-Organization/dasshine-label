import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { message } from 'antd'
import { qualityApi } from '../services/api'
import { getAnnotatePath, resolveTaskMode } from '../utils/annotationRoutes'
import {
  useInvalidateReviewQueue,
  useReviewQueueQuery,
} from '../hooks/queries/useReviewQueue'
import Scene3DWorkspace from '../components/annotation/3d/Scene3DWorkspace'
import type { Box3D } from '../store/annotationStore'

type ReviewDetail = {
  id: number
  project_id: number
  project_name: string
  category?: string
  status: string
  data_url?: string
  filename?: string
  width?: number
  height?: number
  assignee_name?: string
  annotations2d: Array<{
    id?: string
    type?: string
    label?: string
    color?: string
    points?: Array<{ x: number; y: number } | [number, number]>
    bbox?: number[]
  }>
  embodied_preview?: {
    instruction?: string
    success?: string
    segments?: Array<{ start_frame?: number; end_frame?: number; action_id?: string }>
    grasps?: unknown[]
    trajectory_points?: number
    preferences?: number
    streams?: Array<{ id?: string; label?: string; src: string }>
    joints_source?: string
    force_source?: string
    tactile_source?: string
    quality?: {
      instruction_empty?: boolean
      segment_coverage?: number
      grasp_count?: number
      trajectory_points?: number
      preference_count?: number
      success?: string
    }
    total_frames?: number
  } | null
  modality_preview?: {
    modality?: string
    spans?: Array<{ id?: string; text?: string; label?: string; start?: number; end?: number }>
    transcript?: string
    speakers?: string[]
    segments?: unknown[]
    caption?: string
    clips?: Array<{ start?: number; end?: number; label?: string }>
    summary?: string
    translation?: string
    sentiment?: string | null
    classification_labels?: string[]
    qa_pairs?: Array<{ question?: string; answer?: string }>
    vqa?: { question?: string; answer?: string }
    span_count?: number
    frame_notes?: Record<string, string>
    track_count?: number
    tracks?: Array<{ track_id?: number; label?: string; keyframes?: unknown[] }>
    preferences?: Array<{ prompt?: string; winner?: string }>
    emotion?: string | null
    mos?: number | null
  } | null
  classification_labels?: string[]
  pointcloud_preview?: {
    point_cloud_url?: string
    boxes3d?: Array<Record<string, unknown>>
    box_count?: number
    point_label_count?: number
    cameras?: Array<Record<string, unknown>>
    manual_boxes?: Array<Record<string, unknown>>
    frame_index?: number
    frame_count?: number
  } | null
  annotation_id?: string
  canonical_annotation_id?: string | null
  versions?: Array<{
    annotation_id: string
    annotator_id?: number
    annotator_name?: string | null
    updated_at?: string | null
    work_time?: number
    annotations2d?: ReviewDetail['annotations2d']
    modality_preview?: ReviewDetail['modality_preview']
    pointcloud_preview?: ReviewDetail['pointcloud_preview']
    embodied_preview?: ReviewDetail['embodied_preview']
    is_canonical?: boolean
  }>
  last_reject_feedback?: string
}

function boxStyle(ann: ReviewDetail['annotations2d'][0], imgW: number, imgH: number) {
  let x = 0
  let y = 0
  let w = 0
  let h = 0
  if (ann.bbox && ann.bbox.length >= 4) {
    ;[x, y, w, h] = ann.bbox
  } else if (ann.points && ann.points.length >= 2) {
    const toXY = (p: { x: number; y: number } | [number, number]) =>
      Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y }
    const a = toXY(ann.points[0])
    const b = toXY(ann.points[1])
    x = Math.min(a.x, b.x)
    y = Math.min(a.y, b.y)
    w = Math.abs(b.x - a.x)
    h = Math.abs(b.y - a.y)
  }
  if (!imgW || !imgH) return null
  return {
    left: `${(x / imgW) * 100}%`,
    top: `${(y / imgH) * 100}%`,
    width: `${(w / imgW) * 100}%`,
    height: `${(h / imgH) * 100}%`,
    borderColor: ann.color || '#a78bfa',
  }
}

function ReviewFusionCamera({
  camera,
  boxes,
}: {
  camera: Record<string, unknown>
  boxes: Array<Record<string, unknown>>
}) {
  const [size, setSize] = useState({
    w: Number(camera.width) || 0,
    h: Number(camera.height) || 0,
  })
  const id = String(camera.id || '')
  const src = String(camera.image_url || camera.imageUrl || '')
  return (
    <div className="relative shrink-0 w-56 bg-black">
      {src ? (
        <img
          src={src}
          alt={id}
          className="w-full h-auto block"
          onLoad={(e) =>
            setSize({
              w: e.currentTarget.naturalWidth || size.w,
              h: e.currentTarget.naturalHeight || size.h,
            })
          }
        />
      ) : null}
      {size.w > 0 &&
        size.h > 0 &&
        boxes.map((b, i) => (
          <div
            key={String(b.id || i)}
            className="absolute border border-amber-300 pointer-events-none"
            style={{
              left: `${((Number(b.x) || 0) / size.w) * 100}%`,
              top: `${((Number(b.y) || 0) / size.h) * 100}%`,
              width: `${((Number(b.w) || 0) / size.w) * 100}%`,
              height: `${((Number(b.h) || 0) / size.h) * 100}%`,
            }}
          />
        ))}
      <div className="absolute bottom-1 left-1 text-[10px] text-white/80 bg-black/50 px-1 rounded">
        {String(camera.name || id || 'camera')}
      </div>
    </div>
  )
}

function asReviewBoxes3d(raw: unknown): Box3D[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((b): b is Record<string, unknown> => !!b && typeof b === 'object')
    .map((b, i) => {
      const center = (b.center as { x?: number; y?: number; z?: number }) || {}
      const size = (b.size as { x?: number; y?: number; z?: number }) || {}
      const rotation = (b.rotation as { x?: number; y?: number; z?: number }) || {}
      return {
        id: String(b.id || `rev3d_${i}`),
        label: String(b.label || 'object'),
        color: String(b.color || '#a78bfa'),
        center: { x: Number(center.x) || 0, y: Number(center.y) || 0, z: Number(center.z) || 0 },
        size: {
          x: Number(size.x) || 1,
          y: Number(size.y) || 1,
          z: Number(size.z) || 1,
        },
        rotation: {
          x: Number(rotation.x) || 0,
          y: Number(rotation.y) || 0,
          z: Number(rotation.z) || 0,
        },
        visible: b.visible !== false,
        locked: true,
        score: typeof b.score === 'number' ? b.score : undefined,
        isAI: Boolean(b.isAI),
      }
    })
}

export default function ReviewQueue() {
  const [searchParams] = useSearchParams()
  const projectFilter = searchParams.get('projectId')
  const { data: items = [], isLoading: loading, isError, error, refetch } = useReviewQueueQuery(projectFilter)
  const invalidateQueue = useInvalidateReviewQueue()
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [detail, setDetail] = useState<ReviewDetail | null>(null)
  const [feedback, setFeedback] = useState('')
  const [acting, setActing] = useState(false)
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null)
  const [imgSize, setImgSize] = useState({ w: 0, h: 0 })
  const [rejectTargets, setRejectTargets] = useState<
    Array<{ object_id: string; label?: string; note?: string }>
  >([])

  useEffect(() => {
    if (isError) {
      const err = error as { response?: { data?: { detail?: string } } }
      message.error(err?.response?.data?.detail ?? '加载审核队列失败')
    }
  }, [isError, error])

  useEffect(() => {
    setSelectedId(prev => {
      if (prev && items.some(i => i.id === prev)) return prev
      return items[0]?.id ?? null
    })
  }, [items])

  const load = () => {
    void invalidateQueue(projectFilter)
    return refetch()
  }

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const { data } = await qualityApi.getTaskDetail(selectedId)
        if (!cancelled) {
          setDetail(data)
          setFeedback('')
          setRejectTargets([])
          const versions = (data.versions || []) as ReviewDetail['versions']
          const initial =
            data.canonical_annotation_id ||
            versions?.find(v => v.is_canonical)?.annotation_id ||
            versions?.[0]?.annotation_id ||
            data.annotation_id ||
            null
          setSelectedVersionId(initial ? String(initial) : null)
          setImgSize({
            w: Number(data.width) || 0,
            h: Number(data.height) || 0,
          })
        }
      } catch {
        if (!cancelled) {
          setDetail(null)
          message.error('加载审核详情失败')
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedId])

  const title = useMemo(
    () =>
      projectFilter ? `项目 #${projectFilter} 审核队列` : '审核工作台',
    [projectFilter],
  )

  const view = useMemo(() => {
    if (!detail) return null
    const versions = detail.versions || []
    if (!versions.length || !selectedVersionId) return detail
    const v = versions.find(x => String(x.annotation_id) === String(selectedVersionId))
    if (!v) return detail
    return {
      ...detail,
      annotations2d: v.annotations2d ?? detail.annotations2d,
      modality_preview: v.modality_preview ?? detail.modality_preview,
      pointcloud_preview: v.pointcloud_preview ?? detail.pointcloud_preview,
      embodied_preview: v.embodied_preview ?? detail.embodied_preview,
      annotation_id: v.annotation_id,
      assignee_name: v.annotator_name ?? detail.assignee_name,
    }
  }, [detail, selectedVersionId])

  const rejectableObjects = useMemo(() => {
    if (!view) return [] as Array<{ object_id: string; label: string }>
    const out: Array<{ object_id: string; label: string }> = []
    for (const ann of view.annotations2d || []) {
      const id = String(ann.id || '')
      if (!id) continue
      out.push({ object_id: id, label: String(ann.label || ann.type || id) })
    }
    for (const sp of view.modality_preview?.spans || []) {
      const id = String(sp.id || '')
      if (!id) continue
      out.push({
        object_id: id,
        label: String(sp.label || sp.text || id),
      })
    }
    return out
  }, [view])

  function toggleRejectTarget(objectId: string, label: string) {
    setRejectTargets(prev => {
      if (prev.some(t => t.object_id === objectId)) {
        return prev.filter(t => t.object_id !== objectId)
      }
      return [...prev, { object_id: objectId, label }]
    })
  }

  async function decide(decision: 'approved' | 'rejected') {
    if (!selectedId) return
    if (decision === 'rejected' && !feedback.trim()) {
      message.warning('驳回请填写反馈意见')
      return
    }
    const versions = detail?.versions || []
    if (decision === 'approved' && versions.length > 1 && !selectedVersionId) {
      message.warning('多人共标请先选定导出真源版本')
      return
    }
    setActing(true)
    try {
      const { data } = await qualityApi.review({
        task_id: selectedId,
        decision,
        feedback: feedback.trim() || undefined,
        canonical_annotation_id:
          decision === 'approved' ? selectedVersionId || undefined : undefined,
        targets: decision === 'rejected' && rejectTargets.length > 0 ? rejectTargets : undefined,
      })
      message.success(data.message ?? (decision === 'approved' ? '已通过' : '已驳回'))
      setSelectedId(null)
      setDetail(null)
      setSelectedVersionId(null)
      setRejectTargets([])
      await load()
    } catch (e: unknown) {
      const err = e as { response?: { data?: { detail?: string } } }
      message.error(err.response?.data?.detail ?? '审核失败')
    } finally {
      setActing(false)
    }
  }

  function openAnnotate() {
    if (!detail) return
    const mode = resolveTaskMode({
      taskId: detail.id,
      category: detail.category,
    })
    const base = getAnnotatePath(detail.id, mode)
    const sep = base.includes('?') ? '&' : '?'
    window.open(`${base}${sep}projectId=${detail.project_id}`, '_blank')
  }

  return (
    <div className="p-8 max-w-6xl">
      <div className="flex items-start justify-between mb-6 gap-4">
        <div>
          <h1 className="text-xl font-semibold">{title}</h1>
          <p className="text-xs text-white/30 mt-1">
            审核已提交任务 · 通过后可导出 COCO · 驳回回流标注中
          </p>
        </div>
        <div className="flex items-center gap-2">
          {projectFilter && (
            <Link
              to={`/projects/${projectFilter}/tasks`}
              className="text-xs px-3 py-1.5 rounded-lg border border-[#1e1e2e] text-white/40 hover:text-white/70"
            >
              项目任务
            </Link>
          )}
          <button
            type="button"
            onClick={load}
            disabled={loading}
            className="text-xs px-3 py-1.5 rounded-lg border border-[#1e1e2e] text-white/40 hover:text-white/70 disabled:opacity-40"
          >
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[60vh]">
        <aside className="lg:col-span-4 bg-[#12121a] border border-[#1e1e2e] rounded-xl overflow-hidden flex flex-col">
          <div className="px-3 py-2 border-b border-[#1e1e2e] text-[11px] text-white/35 uppercase tracking-wider">
            待审 {items.length}
          </div>
          <div className="flex-1 overflow-y-auto">
            {loading && items.length === 0 ? (
              <div className="p-6 text-xs text-white/30 text-center">加载中…</div>
            ) : items.length === 0 ? (
              <div className="p-8 text-center text-xs text-white/30">暂无待审核任务</div>
            ) : (
              items.map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full text-left px-3 py-3 border-b border-[#1e1e2e]/60 transition-colors
                    ${selectedId === item.id ? 'bg-[#a78bfa]/10' : 'hover:bg-white/[0.02]'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-white/60">#{item.id}</span>
                    <span className="text-[10px] text-[#a78bfa]">{item.status}</span>
                  </div>
                  <div className="text-xs text-white/70 truncate mt-1">{item.project_name}</div>
                  <div className="text-[10px] text-white/30 mt-0.5 truncate">
                    {item.assignee_name ?? '未分配'} · {item.box_count ?? 0} 框
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        <section className="lg:col-span-8 bg-[#12121a] border border-[#1e1e2e] rounded-xl overflow-hidden flex flex-col">
          {!view ? (
            <div className="flex-1 flex items-center justify-center text-xs text-white/30">
              选择左侧任务开始审核
            </div>
          ) : (
            <>
              <div className="px-4 py-3 border-b border-[#1e1e2e] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm text-white/80">
                    #{view.id} · {view.project_name}
                  </div>
                  <div className="text-[11px] text-white/35 mt-0.5">
                    {view.assignee_name ?? '—'} · {view.filename ?? view.data_url ?? ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={openAnnotate}
                  className="text-xs text-[#00d4ff] hover:underline"
                >
                  在工作台查看
                </button>
              </div>

              {(detail?.versions?.length || 0) > 1 && (
                <div className="px-4 py-2 border-b border-[#1e1e2e] flex flex-wrap gap-2 items-center">
                  <span className="text-[10px] text-white/35">共标版本（通过时作为导出真源）</span>
                  {detail!.versions!.map(v => (
                    <button
                      key={v.annotation_id}
                      type="button"
                      onClick={() => setSelectedVersionId(String(v.annotation_id))}
                      className={`text-[11px] px-2.5 py-1 rounded-md border transition-colors ${
                        String(selectedVersionId) === String(v.annotation_id)
                          ? 'border-[#a78bfa] bg-[#a78bfa]/15 text-[#c4b5fd]'
                          : 'border-[#1e1e2e] text-white/45 hover:text-white/70'
                      }`}
                    >
                      {v.annotator_name || `annotator#${v.annotator_id}`}
                      {v.is_canonical ? ' · 已定' : ''}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex-1 relative bg-[#0a0a0f] min-h-[280px] flex items-center justify-center overflow-hidden">
                {view.embodied_preview ? (
                  <div className="w-full h-full p-4 overflow-y-auto space-y-3">
                    <div className="text-xs text-white/70 space-y-1">
                      <div>
                        <span className="text-white/35">指令：</span>
                        {view.embodied_preview.instruction || '（空）'}
                      </div>
                      <div>
                        <span className="text-white/35">结果：</span>
                        {view.embodied_preview.success || 'unknown'}
                        {view.embodied_preview.joints_source && (
                          <span className="text-white/30 ml-2">
                            · joints={view.embodied_preview.joints_source}
                          </span>
                        )}
                      </div>
                      <div className="text-white/35">
                        区间 {(view.embodied_preview.segments || []).length} · 抓取{' '}
                        {(view.embodied_preview.grasps || []).length} · 轨迹点{' '}
                        {view.embodied_preview.trajectory_points ?? 0} · 偏好{' '}
                        {view.embodied_preview.preferences ?? 0}
                      </div>
                      {view.embodied_preview.quality && (
                        <div className="text-white/30 font-mono">
                          覆盖{' '}
                          {((view.embodied_preview.quality.segment_coverage ?? 0) * 100).toFixed(0)}%
                          {view.embodied_preview.quality.instruction_empty ? ' · 指令空' : ''}
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {(view.embodied_preview.streams || []).map((s, i) => (
                        <div
                          key={s.id ?? i}
                          className="rounded-lg border border-[#1e1e2e] overflow-hidden bg-black aspect-video relative"
                        >
                          <video
                            src={s.src}
                            muted
                            playsInline
                            preload="metadata"
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute bottom-1 left-1 text-[10px] text-white/70 bg-black/50 px-1 rounded">
                            {s.label || s.id || `cam${i}`}
                          </div>
                        </div>
                      ))}
                    </div>
                    {(view.embodied_preview.segments || []).length > 0 && (
                      <div className="text-[11px] text-white/45 font-mono space-y-0.5">
                        {(view.embodied_preview.segments || []).slice(0, 8).map((s, i) => (
                          <div key={i}>
                            [{s.start_frame}–{s.end_frame}] {s.action_id}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : view.pointcloud_preview ? (
                  <div className="w-full h-full min-h-[320px] flex flex-col">
                    {(view.pointcloud_preview.frame_count ?? 0) > 1 && (
                      <div className="px-3 py-1.5 text-[11px] text-white/50 border-b border-white/10">
                        场景 {view.pointcloud_preview.frame_count} 帧 · 预览第 {(view.pointcloud_preview.frame_index ?? 0) + 1} 帧
                      </div>
                    )}
                    <div className="flex-1 min-h-[240px]">
                      <Scene3DWorkspace
                        taskId={String(view.id)}
                        pointCloudUrl={
                          view.pointcloud_preview.point_cloud_url || view.data_url
                        }
                        readOnly
                        boxesOverride={asReviewBoxes3d(view.pointcloud_preview.boxes3d)}
                      />
                    </div>
                    {(view.pointcloud_preview.cameras || []).length > 0 && (
                      <div className="flex gap-2 overflow-x-auto p-2 border-t border-white/10 bg-black/40 max-h-44">
                        {(view.pointcloud_preview.cameras || []).map((cam, i) => {
                          const id = String(cam.id || i)
                          const boxes = (view.pointcloud_preview?.manual_boxes || []).filter(
                            (b) => String(b.cameraId || b.camera_id || '') === id,
                          )
                          return <ReviewFusionCamera key={id} camera={cam} boxes={boxes} />
                        })}
                      </div>
                    )}
                  </div>
                ) : view.modality_preview && !view.data_url ? (
                  <div className="w-full h-full p-4 overflow-y-auto text-xs text-white/70 space-y-2">
                    <div className="text-white/35 uppercase tracking-wider text-[10px]">
                      {view.modality_preview.modality || 'modality'} 预览
                    </div>
                    {view.modality_preview.transcript && (
                      <div>
                        <span className="text-white/35">转写：</span>
                        {view.modality_preview.transcript}
                      </div>
                    )}
                    {view.modality_preview.caption && (
                      <div>
                        <span className="text-white/35">描述：</span>
                        {view.modality_preview.caption}
                      </div>
                    )}
                    {view.modality_preview.summary && (
                      <div>
                        <span className="text-white/35">摘要：</span>
                        {view.modality_preview.summary}
                      </div>
                    )}
                    {view.modality_preview.sentiment && (
                      <div>
                        <span className="text-white/35">情感：</span>
                        {view.modality_preview.sentiment}
                      </div>
                    )}
                    {(view.modality_preview.spans || []).length > 0 && (
                      <div className="font-mono space-y-0.5 text-white/50">
                        {(view.modality_preview.spans || []).slice(0, 20).map((s, i) => (
                          <div key={s.id ?? i}>
                            [{s.label || 'span'}] {s.text || `${s.start}-${s.end}`}
                          </div>
                        ))}
                      </div>
                    )}
                    {(view.modality_preview.clips || []).length > 0 && (
                      <div className="font-mono space-y-0.5 text-white/50">
                        {(view.modality_preview.clips || []).slice(0, 12).map((c, i) => (
                          <div key={i}>
                            [{c.start}–{c.end}] {c.label}
                          </div>
                        ))}
                      </div>
                    )}
                    {view.modality_preview.vqa?.question && (
                      <div>
                        Q: {view.modality_preview.vqa.question}
                        <br />
                        A: {view.modality_preview.vqa.answer}
                      </div>
                    )}
                    {(view.modality_preview.track_count ?? 0) > 0 && (
                      <div className="text-white/50">
                        轨迹 {view.modality_preview.track_count} 条
                        {(view.modality_preview.tracks || []).slice(0, 8).map((t, i) => (
                          <div key={i} className="font-mono text-[10px]">
                            #{t.track_id} {t.label} · {(t.keyframes || []).length} kf
                          </div>
                        ))}
                      </div>
                    )}
                    {(view.modality_preview.preferences || []).length > 0 && (
                      <div className="text-white/50">
                        偏好 {(view.modality_preview.preferences || []).length} 对
                      </div>
                    )}
                    {view.modality_preview.emotion && (
                      <div>情绪：{view.modality_preview.emotion}</div>
                    )}
                    {view.modality_preview.mos != null && <div>MOS：{view.modality_preview.mos}</div>}
                  </div>
                ) : view.data_url ? (
                  <div className="relative max-w-full max-h-[52vh]">
                    <img
                      src={view.data_url}
                      alt=""
                      className="max-h-[52vh] max-w-full object-contain"
                      onLoad={e => {
                        const img = e.currentTarget
                        if (!imgSize.w || !imgSize.h) {
                          setImgSize({ w: img.naturalWidth, h: img.naturalHeight })
                        }
                      }}
                    />
                    {imgSize.w > 0 &&
                      view.annotations2d.map((ann, i) => {
                        const st = boxStyle(ann, imgSize.w, imgSize.h)
                        if (!st) return null
                        return (
                          <div
                            key={ann.id ?? i}
                            className="absolute border-2 pointer-events-none"
                            style={st}
                            title={ann.label || (ann as { text?: string }).text}
                          />
                        )
                      })}
                    {view.modality_preview?.modality === 'ocr' && (
                      <div className="absolute bottom-2 left-2 right-2 text-[10px] text-white/70 bg-black/55 rounded px-2 py-1 max-h-16 overflow-y-auto">
                        OCR {(view.modality_preview.span_count ?? view.modality_preview.spans?.length) || 0} 条
                      </div>
                    )}
                    {(view.classification_labels || []).length > 0 && (
                      <div className="absolute top-2 left-2 text-[10px] text-white/80 bg-black/55 rounded px-2 py-1">
                        分类 {(view.classification_labels || []).join(', ')}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-xs text-white/30 p-8 text-center">
                    无预览图（非图像任务可在工作台查看标注）
                    <div className="mt-2 font-mono text-white/40">
                      {view.annotations2d.length} 条标注对象
                    </div>
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-[#1e1e2e] space-y-3">
                {view.last_reject_feedback && (
                  <div className="text-[11px] text-[#f59e0b]/90 bg-[#f59e0b]/10 border border-[#f59e0b]/20 rounded-lg px-3 py-2">
                    上次驳回：{view.last_reject_feedback}
                  </div>
                )}
                <textarea
                  rows={2}
                  value={feedback}
                  onChange={e => setFeedback(e.target.value)}
                  placeholder="审核意见（驳回时必填）"
                  className="w-full bg-[#0a0a0f] border border-[#1e1e2e] rounded-lg px-3 py-2 text-sm text-white/80 resize-none"
                />
                {rejectableObjects.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] text-white/35">驳回定位（可选，点选问题对象）</div>
                    <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {rejectableObjects.map(obj => {
                        const on = rejectTargets.some(t => t.object_id === obj.object_id)
                        return (
                          <button
                            key={obj.object_id}
                            type="button"
                            onClick={() => toggleRejectTarget(obj.object_id, obj.label)}
                            className={`text-[10px] px-2 py-1 rounded-md border transition-colors ${
                              on
                                ? 'border-[#ef4444]/50 bg-[#ef4444]/15 text-[#ef4444]'
                                : 'border-white/10 text-white/45 hover:border-white/25'
                            }`}
                            title={obj.object_id}
                          >
                            {obj.label}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={acting}
                    onClick={() => decide('rejected')}
                    className="flex-1 py-2.5 rounded-xl text-sm border border-[#ef4444]/35 text-[#ef4444] hover:bg-[#ef4444]/10 disabled:opacity-40"
                  >
                    驳回回流
                  </button>
                  <button
                    type="button"
                    disabled={acting}
                    onClick={() => decide('approved')}
                    className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-[#10b981]/20 text-[#10b981] border border-[#10b981]/35 hover:bg-[#10b981]/30 disabled:opacity-40"
                  >
                    通过
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  )
}
