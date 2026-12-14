/**
 * 点云工作台底部的联合相机条。
 * 投影框来自当前 3D 框；手动画的框会盖住同一 3D 框的投影，并随草稿保存。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { v4 as uuid } from 'uuid'
import useAnnotationStore, { type Box3D } from '../../../store/annotationStore'
import { useFusionStore } from '../../../store/fusionAnnotationStore'
import {
  cuboidCornerEdges,
  fitBox3dToImageRect,
  pointInRect,
  projectBoxToImage,
  type FusionBox2D,
  type ProjectedBox2D,
} from '../../../utils/fusionProjection'

type HandleName = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const HANDLES: HandleName[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

function handleAnchor(box: { x: number; y: number; w: number; h: number }, name: HandleName) {
  const right = box.x + box.w
  const bottom = box.y + box.h
  const cx = box.x + box.w / 2
  const cy = box.y + box.h / 2
  if (name === 'nw') return { x: box.x, y: box.y }
  if (name === 'n') return { x: cx, y: box.y }
  if (name === 'ne') return { x: right, y: box.y }
  if (name === 'e') return { x: right, y: cy }
  if (name === 'se') return { x: right, y: bottom }
  if (name === 's') return { x: cx, y: bottom }
  if (name === 'sw') return { x: box.x, y: bottom }
  return { x: box.x, y: cy }
}

function hitHandle(
  box: { x: number; y: number; w: number; h: number },
  point: { x: number; y: number },
  size: number,
): HandleName | null {
  for (const name of [...HANDLES].reverse()) {
    const anchor = handleAnchor(box, name)
    if (Math.abs(point.x - anchor.x) <= size && Math.abs(point.y - anchor.y) <= size) return name
  }
  return null
}

function resizedRect(
  origin: { x: number; y: number; w: number; h: number },
  mode: HandleName,
  point: { x: number; y: number },
) {
  let x1 = origin.x
  let y1 = origin.y
  let x2 = origin.x + origin.w
  let y2 = origin.y + origin.h
  if (mode.includes('w')) x1 = point.x
  if (mode.includes('e')) x2 = point.x
  if (mode.includes('n')) y1 = point.y
  if (mode.includes('s')) y2 = point.y
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.max(8, Math.abs(x2 - x1)),
    h: Math.max(8, Math.abs(y2 - y1)),
  }
}

function cloneBox3d(box: Box3D): Box3D {
  return {
    ...box,
    center: { ...box.center },
    size: { ...box.size },
    rotation: { ...box.rotation },
  }
}

export default function FusionCameraPanel() {
  const open = useFusionStore((s) => s.open)
  const tool = useFusionStore((s) => s.tool)
  const showProjection = useFusionStore((s) => s.showProjection)
  const activeCameraId = useFusionStore((s) => s.activeCameraId)
  const cameras = useFusionStore((s) => s.cameras)
  const manualBoxes = useFusionStore((s) => s.manualBoxes)
  const boxes3d = useAnnotationStore((s) => s.boxes3d)
  const selectedIds3d = useAnnotationStore((s) => s.selectedIds3d)
  const camera = cameras.find((item) => item.id === activeCameraId) ?? cameras[0]

  const svgRef = useRef<SVGSVGElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [activeManualId, setActiveManualId] = useState<string | null>(null)
  const dragRef = useRef<{ x: number; y: number } | null>(null)
  const editRef = useRef<{
    mode: HandleName | 'move'
    origin: FusionBox2D
    box3d: Box3D | null
    pointer: { x: number; y: number }
    pushed: boolean
  } | null>(null)
  const [grip, setGrip] = useState(18)

  useEffect(() => {
    if (!open) return
    const svg = svgRef.current
    if (!svg) return
    const update = () => {
      const ctm = svg.getScreenCTM()
      const scale = ctm ? Math.hypot(ctm.a, ctm.b) : 0.3
      setGrip(11 / Math.max(scale, 0.05))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(svg)
    return () => observer.disconnect()
  }, [open, camera?.id])

  const linkedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const box of manualBoxes) {
      if (box.cameraId === camera?.id && box.box3dId) ids.add(box.box3dId)
    }
    return ids
  }, [manualBoxes, camera?.id])

  const projections = useMemo(() => {
    if (!camera || !showProjection) return [] as ProjectedBox2D[]
    return boxes3d
      .filter((box) => !linkedIds.has(box.id))
      .map((box) => projectBoxToImage(camera, box))
      .filter((item): item is ProjectedBox2D => item !== null)
  }, [boxes3d, camera, showProjection, linkedIds])

  const manualOnCamera = manualBoxes.filter((box) => box.cameraId === camera?.id)

  useEffect(() => {
    const alive = new Set(boxes3d.map((box) => box.id))
    const stale = manualBoxes
      .filter((box) => box.box3dId && !alive.has(box.box3dId))
      .map((box) => box.box3dId as string)
    if (stale.length) useFusionStore.getState().removeManualBoxesFor3d(stale)
  }, [boxes3d, manualBoxes])

  if (!open || !camera) {
    return (
      <button
        type="button"
        onClick={() => useFusionStore.getState().setOpen(true)}
        className="h-8 shrink-0 border-t border-[#1e1e2e] bg-[#12121a] text-[11px] text-[#00d4ff]/80 hover:text-[#00d4ff]"
      >
        展开联合 2D 图像
      </button>
    )
  }

  function clientToImage(event: React.PointerEvent): { x: number; y: number } | null {
    const svg = svgRef.current
    if (!svg) return null
    const ctm = svg.getScreenCTM()
    if (!ctm) return null
    const point = svg.createSVGPoint()
    point.x = event.clientX
    point.y = event.clientY
    const local = point.matrixTransform(ctm.inverse())
    return { x: local.x, y: local.y }
  }

  function applyImageEdit(rect: { x: number; y: number; w: number; h: number }) {
    const edit = editRef.current
    if (!edit || !camera) return
    if (edit.box3d?.locked) return
    if (!edit.pushed) {
      useAnnotationStore.getState().pushHistory()
      edit.pushed = true
    }
    useFusionStore.getState().updateManualBox(edit.origin.id, rect)
    if (!edit.box3d) return
    const patch = fitBox3dToImageRect(camera, edit.box3d, rect)
    if (patch) useAnnotationStore.getState().updateBox3d(edit.box3d.id, patch)
  }

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    if (!camera) return
    const point = clientToImage(event)
    if (!point) return
    if (tool === 'bbox') {
      dragRef.current = point
      setDraft({ x: point.x, y: point.y, w: 0, h: 0 })
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    const manualHit = [...manualOnCamera].reverse().find((box) => (
      hitHandle(box, point, grip) !== null || pointInRect(point.x, point.y, box)
    ))
    if (manualHit) {
      const state = useAnnotationStore.getState()
      const linked = manualHit.box3dId
        ? state.boxes3d.find((box) => box.id === manualHit.box3dId) ?? null
        : null
      if (linked) state.selectBoxes3d([linked.id])
      setActiveManualId(manualHit.id)
      if (!linked?.locked) {
        editRef.current = {
          mode: hitHandle(manualHit, point, grip) ?? 'move',
          origin: { ...manualHit },
          box3d: linked ? cloneBox3d(linked) : null,
          pointer: point,
          pushed: false,
        }
        event.currentTarget.setPointerCapture(event.pointerId)
      }
      return
    }
    setActiveManualId(null)
    const projected = [...projections].reverse().find((item) => pointInRect(point.x, point.y, item))
    if (projected) useAnnotationStore.getState().selectBoxes3d([projected.box.id])
  }

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    const edit = editRef.current
    if (edit) {
      const point = clientToImage(event)
      if (!point) return
      const rect = edit.mode === 'move'
        ? {
            x: edit.origin.x + point.x - edit.pointer.x,
            y: edit.origin.y + point.y - edit.pointer.y,
            w: edit.origin.w,
            h: edit.origin.h,
          }
        : resizedRect(edit.origin, edit.mode, point)
      applyImageEdit(rect)
      return
    }
    const start = dragRef.current
    if (!start || tool !== 'bbox') return
    const point = clientToImage(event)
    if (!point) return
    setDraft({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      w: Math.abs(point.x - start.x),
      h: Math.abs(point.y - start.y),
    })
  }

  function onPointerUp() {
    editRef.current = null
    const start = dragRef.current
    const rect = draft
    dragRef.current = null
    setDraft(null)
    if (!start || !rect || !camera || rect.w < 4 || rect.h < 4) return
    const state = useAnnotationStore.getState()
    const selected = state.boxes3d.find((box) => box.id === state.selectedIds3d[0])
    const label = selected?.label ?? state.activeLabel
    const color =
      selected?.color ??
      state.labelClasses.find((item) => item.name === label)?.color ??
      '#00d4ff'
    const box: FusionBox2D = {
      id: uuid(),
      cameraId: camera.id,
      box3dId: selected?.id ?? null,
      label,
      color,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
    }
    const previous = useFusionStore
      .getState()
      .manualBoxes.find((item) => item.cameraId === camera.id && item.box3dId && item.box3dId === selected?.id)
    if (previous) useFusionStore.getState().removeManualBox(previous.id)
    useFusionStore.getState().addManualBox(box)
    setActiveManualId(box.id)
    if (selected) state.selectBoxes3d([selected.id])
  }

  function onUpload(file: File) {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result || '')
      const image = new Image()
      image.onload = () => {
        useFusionStore.getState().setCameraImage(camera.id, url, image.naturalWidth, image.naturalHeight)
      }
      image.src = url
    }
    reader.readAsDataURL(file)
  }

  const selectedManual = manualOnCamera.filter((box) => box.box3dId && selectedIds3d.includes(box.box3dId))
  const handleBox = manualOnCamera.find((box) => box.id === activeManualId)
    ?? manualOnCamera.find((box) => box.box3dId && selectedIds3d.length === 1 && box.box3dId === selectedIds3d[0])

  return (
    <div className="h-[232px] shrink-0 border-t border-[#1e1e2e] bg-[#0c0c12] flex flex-col">
      <div className="h-9 px-3 flex items-center gap-2 border-b border-[#1e1e2e]">
        <span className="text-[11px] text-white/70 shrink-0">联合 2D</span>
        <div className="flex items-center gap-1">
          {cameras.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => useFusionStore.getState().setActiveCameraId(item.id)}
              className={`px-2 py-0.5 rounded text-[11px] border ${
                item.id === camera.id
                  ? 'border-[#00d4ff]/40 text-[#00d4ff] bg-[#00d4ff]/10'
                  : 'border-transparent text-white/40 hover:text-white/70'
              }`}
            >
              {item.name}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => useFusionStore.getState().setShowProjection(!showProjection)}
            className={`px-2 py-0.5 rounded text-[11px] border ${
              showProjection
                ? 'border-[#a78bfa]/40 text-[#c4b5fd]'
                : 'border-[#1e1e2e] text-white/35'
            }`}
          >
            投影
          </button>
          <button
            type="button"
            onClick={() => useFusionStore.getState().setTool('select')}
            className={`px-2 py-0.5 rounded text-[11px] border ${
              tool === 'select' ? 'border-[#00d4ff]/40 text-[#00d4ff]' : 'border-[#1e1e2e] text-white/40'
            }`}
          >
            选择
          </button>
          <button
            type="button"
            onClick={() => useFusionStore.getState().setTool('bbox')}
            className={`px-2 py-0.5 rounded text-[11px] border ${
              tool === 'bbox' ? 'border-[#00d4ff]/40 text-[#00d4ff]' : 'border-[#1e1e2e] text-white/40'
            }`}
          >
            画框关联
          </button>
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="px-2 py-0.5 rounded text-[11px] border border-[#1e1e2e] text-white/50 hover:text-white/80"
          >
            上传图像
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) onUpload(file)
              event.target.value = ''
            }}
          />
          {selectedManual.length > 0 && (
            <button
              type="button"
              onClick={() => selectedManual.forEach((box) => useFusionStore.getState().removeManualBox(box.id))}
              className="px-2 py-0.5 rounded text-[11px] border border-red-400/30 text-red-300/80"
            >
              删除关联框
            </button>
          )}
          <button
            type="button"
            onClick={() => useFusionStore.getState().setOpen(false)}
            className="px-2 py-0.5 rounded text-[11px] text-white/30 hover:text-white/60"
          >
            收起
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 relative bg-black">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${camera.width} ${camera.height}`}
            className="absolute inset-0 w-full h-full"
            preserveAspectRatio="xMidYMid meet"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          >
            <image href={camera.imageUrl} width={camera.width} height={camera.height} />
            {projections.map((item) => (
              <ProjectionShape
                key={item.box.id}
                item={item}
                selected={selectedIds3d.includes(item.box.id)}
              />
            ))}
            {manualOnCamera.map((box) => (
              <g key={box.id}>
                <rect
                  x={box.x}
                  y={box.y}
                  width={box.w}
                  height={box.h}
                  fill={box.color}
                  fillOpacity={selectedIds3d.includes(box.box3dId ?? '') ? 0.18 : 0.08}
                  stroke={box.color}
                  strokeWidth={selectedIds3d.includes(box.box3dId ?? '') ? 3 : 2}
                />
                <text x={box.x + 4} y={box.y + 16} fill={box.color} fontSize={14}>
                  {box.label}
                  {box.box3dId ? '' : ' · 未关联'}
                </text>
              </g>
            ))}
            {tool === 'select' && handleBox && (
              <g>
                {HANDLES.map((name) => {
                  const anchor = handleAnchor(handleBox, name)
                  return (
                    <rect
                      key={name}
                      x={anchor.x - grip / 2}
                      y={anchor.y - grip / 2}
                      width={grip}
                      height={grip}
                      fill="#0c0c12"
                      stroke="#00d4ff"
                      strokeWidth={2}
                    />
                  )
                })}
              </g>
            )}
            {draft && draft.w > 0 && draft.h > 0 && (
              <rect
                x={draft.x}
                y={draft.y}
                width={draft.w}
                height={draft.h}
                fill="#00d4ff"
                fillOpacity={0.12}
                stroke="#00d4ff"
                strokeDasharray="6 4"
                strokeWidth={2}
              />
            )}
          </svg>
        </div>
        <div className="w-[210px] shrink-0 border-l border-[#1e1e2e] px-3 py-2 text-[10px] text-white/40 leading-relaxed">
          <div className="text-white/60 mb-1">当前相机 {camera.name}</div>
          <div>虚线框是 3D 框按相机标定投影的结果，点击可选中对应 3D 框。</div>
          <div className="mt-1">先在点云里选中 3D 框，再用「画框关联」在图像上画出 2D 框。拖动实线框或四边手柄时，关联的 3D 框会跟着改。</div>
          <div className="mt-1">点「仅点云」可回到纯点云画面，已画的关联框仍会保留。上传真实图像后，没有标定的投影只作参考。</div>
        </div>
      </div>
    </div>
  )
}

function ProjectionShape({ item, selected }: { item: ProjectedBox2D; selected: boolean }) {
  const color = item.box.color
  return (
    <g>
      {cuboidCornerEdges().map(([a, b]) => {
        const pa = item.corners[a]
        const pb = item.corners[b]
        if (!pa || !pb) return null
        return (
          <line
            key={`${a}-${b}`}
            x1={pa.u}
            y1={pa.v}
            x2={pb.u}
            y2={pb.v}
            stroke={color}
            strokeOpacity={selected ? 0.95 : 0.55}
            strokeWidth={selected ? 2 : 1.2}
          />
        )
      })}
      <rect
        x={item.x}
        y={item.y}
        width={item.w}
        height={item.h}
        fill={color}
        fillOpacity={selected ? 0.12 : 0.04}
        stroke={color}
        strokeOpacity={0.85}
        strokeDasharray="7 5"
        strokeWidth={selected ? 2.5 : 1.4}
      />
      <text x={item.x + 4} y={Math.max(16, item.y - 6)} fill={color} fontSize={14}>
        {item.box.label}
      </text>
    </g>
  )
}
