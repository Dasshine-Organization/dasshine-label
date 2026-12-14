import { useRef, useEffect, useState, useCallback } from 'react'
import * as THREE from 'three'
import { v4 as uuid } from 'uuid'
import useAnnotationStore, { Box3D } from '../../../store/annotationStore'
import { usePointCloudSceneStore } from '../../../store/pointCloudSceneStore'
import { assignTrackId } from '../../../utils/pointCloudScene'
import { setLoadedPointCloud } from '../../../utils/loadedPointCloud'
import type { View3DType } from '../../../types/annotation3d'
import {
  applyAnnotationColors,
  type PointCloudBounds,
  type PointCloudPayload,
} from '../../../utils/pointCloud3d'
import {
  axisWorldDirection,
  boxFromGroundDrag,
  drawGroundY,
  handleWorldPosition,
  nudgeBoxByKey,
  parseHandleId,
  rayPlaneIntersect,
} from '../../../utils/box3dEdit'
import {
  applyBoxToPreviewGroup,
  applyEditDrag,
  createDrawPreviewGroup,
  disposeDrawPreviewGroup,
  groundHitFromRay,
  makeRay,
  raycastScene,
  syncHandleGroup,
  type EditDrag,
  type PickHit,
} from './scene3dInteraction'
import { loadPointCloudAsset } from '../../../utils/pointCloudLoader'
import { getTaskPointCloudUrl } from '../../../utils/annotationRoutes'
import {
  createDefaultOrbit,
  updatePerspectiveFromOrbit,
  setViewPreset,
  fitOrthographicCamera,
  fitBoxOrthographicCamera,
  panOrbitTarget,
  zoomOrbit,
  rotateOrbit,
  groundPlaneIntersect,
  type OrbitState,
} from './orbitCamera'
import View3DControls from './View3DControls'

function hexToThreeColor(hex: string) {
  return parseInt(hex.replace('#', ''), 16)
}

type OrthoView = 'top' | 'front' | 'side'

const ORTHO_VIEWS: OrthoView[] = ['top', 'front', 'side']

interface OrthoViewportSlot {
  id: string
  label: string
  kind: OrthoView
}

const SIDE_VIEWPORTS: OrthoViewportSlot[] = [
  { id: 'top', label: '俯视', kind: 'top' },
  { id: 'side', label: '侧视', kind: 'side' },
  { id: 'front', label: '正视', kind: 'front' },
]

interface Scene3DWorkspaceProps {
  taskId?: string
  pointCloudUrl?: string
  /** 审核只读：禁止绘制/编辑，仅 orbit */
  readOnly?: boolean
  /** 外部注入的 3D 框（审核预览，不写回标注 store） */
  boxesOverride?: Box3D[]
}

export default function Scene3DWorkspace({
  taskId,
  pointCloudUrl,
  readOnly = false,
  boxesOverride,
}: Scene3DWorkspaceProps) {
  const mainRef = useRef<HTMLDivElement>(null)
  const orthoRefs = useRef<Record<OrthoView, HTMLDivElement | null>>({ top: null, front: null, side: null })

  const sceneRef = useRef<THREE.Scene | null>(null)
  const pointsRef = useRef<THREE.Points | null>(null)
  const boundsBoxRef = useRef<THREE.LineSegments | null>(null)
  const boxMeshesRef = useRef<Map<string, THREE.Group>>(new Map())
  const handlesRootRef = useRef<THREE.Group | null>(null)
  const handleMeshesRef = useRef<Map<string, THREE.Mesh>>(new Map())
  const editDragRef = useRef<EditDrag | null>(null)
  const pointerDidDragRef = useRef(false)
  const drawPreviewRef = useRef<THREE.Group | null>(null)
  const mainRendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const orthoRenderersRef = useRef<Partial<Record<OrthoView, THREE.WebGLRenderer>>>({})
  const mainCameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const orthoCamerasRef = useRef<Partial<Record<OrthoView, THREE.OrthographicCamera>>>({})
  const orbitRef = useRef<OrbitState | null>(null)
  const defaultOrbitRRef = useRef(0)
  const rafRef = useRef(0)

  const [cloud, setCloud] = useState<PointCloudPayload | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadingCloud, setLoadingCloud] = useState(true)
  const [loadProgress, setLoadProgress] = useState(0)
  const [activeView, setActiveView] = useState<View3DType>('perspective')
  const [isDrawing3D, setIsDrawing3D] = useState(false)
  const [drawStart, setDrawStart] = useState<{ x: number; z: number } | null>(null)
  const [drawPreviewSize, setDrawPreviewSize] = useState<{ x: number; z: number } | null>(null)
  const [pointSize, setPointSize] = useState(0.12)
  const isDrawing3DRef = useRef(false)
  const drawStartRef = useRef<{ x: number; z: number } | null>(null)

  const store = useAnnotationStore()
  const { boxes3d: storeBoxes, activeTool3d: storeTool, selectedIds3d, pointLabels, labelClasses } = store
  const boxes3d = boxesOverride ?? storeBoxes
  const activeTool3d = readOnly ? 'orbit' : storeTool

  const bounds = cloud?.bounds ?? null
  const baseColorsRef = useRef<Float32Array | null>(null)
  const frameOrthosRef = useRef<() => void>(() => {})
  const focusedBox = !readOnly && selectedIds3d.length === 1
    ? boxes3d.find((box) => box.id === selectedIds3d[0] && box.visible) ?? null
    : null

  frameOrthosRef.current = () => {
    if (!bounds || !orbitRef.current) return
    ORTHO_VIEWS.forEach((kind) => {
      const cam = orthoCamerasRef.current[kind]
      const el = orthoRefs.current[kind]
      if (!cam || !el || el.clientWidth < 2 || el.clientHeight < 2) return
      const aspect = el.clientWidth / el.clientHeight
      if (focusedBox) {
        fitBoxOrthographicCamera(cam, kind === 'front' ? 'rear' : kind, focusedBox, aspect)
      } else {
        fitOrthographicCamera(
          cam,
          kind,
          bounds,
          aspect,
          orbitRef.current ?? undefined,
          defaultOrbitRRef.current,
        )
      }
    })
  }

  const interactionRef = useRef({
    isDragging: false,
    isPanning: false,
    lastPos: { x: 0, y: 0 },
  })

  const syncAllCameras = useCallback(() => {
    if (!bounds || !orbitRef.current) return
    if (mainCameraRef.current) {
      updatePerspectiveFromOrbit(mainCameraRef.current, orbitRef.current)
    }
    frameOrthosRef.current()
  }, [bounds])

  // ── load point cloud ──
  useEffect(() => {
    let cancelled = false
    const assetUrl = pointCloudUrl ?? (taskId ? getTaskPointCloudUrl(taskId) : undefined)

    async function load() {
      setLoadingCloud(true)
      setLoadError(null)
      setLoadProgress(0)
      if (!assetUrl) {
        if (!cancelled) {
          setCloud(null)
          setLoadError('未提供点云地址')
          setLoadingCloud(false)
        }
        return
      }
      try {
        const data = await loadPointCloudAsset(assetUrl, {
          onProgress: ratio => {
            if (!cancelled) setLoadProgress(ratio)
          },
        })
        if (cancelled) return
        baseColorsRef.current = data.colors
        setCloud(data)
        orbitRef.current = createDefaultOrbit(data.bounds)
        defaultOrbitRRef.current = orbitRef.current.spherical.r
        const maxDim = Math.max(data.bounds.size.x, data.bounds.size.y, data.bounds.size.z)
        setPointSize(Math.max(0.05, Math.min(0.18, maxDim / 140)))
      } catch (e) {
        if (cancelled) return
        console.error(e)
        setCloud(null)
        setLoadError(e instanceof Error ? e.message : '点云加载失败')
      } finally {
        if (!cancelled) setLoadingCloud(false)
      }
    }

    load()
    return () => {
      cancelled = true
      setLoadedPointCloud(null)
    }
  }, [taskId, pointCloudUrl])

  useEffect(() => {
    setLoadedPointCloud(cloud?.positions ?? null)
  }, [cloud])

  // ── build shared scene ──
  useEffect(() => {
    if (!cloud) return

    const scene = new THREE.Scene()
    sceneRef.current = scene

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(cloud.colors.slice(), 3))
    const mat = new THREE.PointsMaterial({
      size: pointSize,
      vertexColors: true,
      sizeAttenuation: true,
    })
    const points = new THREE.Points(geo, mat)
    pointsRef.current = points
    scene.add(points)

    const { bounds: b } = cloud
    const boxGeo = new THREE.BoxGeometry(b.size.x, b.size.y, b.size.z)
    const edges = new THREE.EdgesGeometry(boxGeo)
    const boundsLine = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.35 }),
    )
    boundsLine.position.set(b.center.x, b.center.y, b.center.z)
    boundsBoxRef.current = boundsLine
    scene.add(boundsLine)

    const gridSize = Math.max(b.size.x, b.size.z) * 1.4
    const divisions = Math.min(80, Math.max(20, Math.round(gridSize / 2)))
    scene.add(new THREE.GridHelper(gridSize, divisions, 0x1e3a5f, 0x0d1f33))
    scene.add(new THREE.AxesHelper(Math.max(b.radius * 0.15, 1.5)))

    scene.add(new THREE.AmbientLight(0xffffff, 0.45))
    const dir = new THREE.DirectionalLight(0x00d4ff, 0.5)
    dir.position.set(b.center.x + 10, b.center.y + 20, b.center.z + 10)
    scene.add(dir)

    return () => {
      geo.dispose()
      mat.dispose()
      boxGeo.dispose()
      edges.dispose()
      scene.clear()
      sceneRef.current = null
      pointsRef.current = null
    }
  }, [cloud])

  useEffect(() => {
    if (pointsRef.current?.material) {
      ;(pointsRef.current.material as THREE.PointsMaterial).size = pointSize
    }
  }, [pointSize])

  // ── main + ortho renderers ──
  useEffect(() => {
    if (!cloud || !sceneRef.current || !mainRef.current) return
    const scene = sceneRef.current
    const b = cloud.bounds

    const mainEl = mainRef.current
    const w = mainEl.clientWidth
    const h = mainEl.clientHeight

    const mainRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    mainRenderer.setSize(w, h)
    mainRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    mainRenderer.setClearColor(0x0a0a0f, 1)
    mainEl.appendChild(mainRenderer.domElement)
    mainRendererRef.current = mainRenderer

    const mainCam = new THREE.PerspectiveCamera(55, w / h, 0.05, 2000)
    if (!orbitRef.current) orbitRef.current = createDefaultOrbit(b)
    updatePerspectiveFromOrbit(mainCam, orbitRef.current)
    mainCameraRef.current = mainCam

    ORTHO_VIEWS.forEach((kind) => {
      const el = orthoRefs.current[kind]
      if (!el) return
      const ow = el.clientWidth
      const oh = el.clientHeight
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
      renderer.setSize(ow, oh)
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
      renderer.setClearColor(0x0a0a0f, 1)
      el.appendChild(renderer.domElement)
      orthoRenderersRef.current[kind] = renderer

      const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000)
      orthoCamerasRef.current[kind] = cam
    })
    frameOrthosRef.current()

    const renderAll = () => {
      rafRef.current = requestAnimationFrame(renderAll)
      if (mainRendererRef.current && mainCameraRef.current) {
        mainRendererRef.current.render(scene, mainCameraRef.current)
      }
      ORTHO_VIEWS.forEach((kind) => {
        const r = orthoRenderersRef.current[kind]
        const c = orthoCamerasRef.current[kind]
        if (r && c) r.render(scene, c)
      })
    }
    renderAll()

    const roMain = new ResizeObserver(() => {
      const mw = mainEl.clientWidth
      const mh = mainEl.clientHeight
      mainRenderer.setSize(mw, mh)
      mainCam.aspect = mw / mh
      mainCam.updateProjectionMatrix()
    })
    roMain.observe(mainEl)

    const roOrthos: ResizeObserver[] = []
    ORTHO_VIEWS.forEach((kind) => {
      const el = orthoRefs.current[kind]
      if (!el) return
      const ro = new ResizeObserver(() => {
        const ow = el.clientWidth
        const oh = el.clientHeight
        const r = orthoRenderersRef.current[kind]
        const c = orthoCamerasRef.current[kind]
        if (r && c) {
          r.setSize(ow, oh)
          frameOrthosRef.current()
        }
      })
      ro.observe(el)
      roOrthos.push(ro)
    })

    return () => {
      cancelAnimationFrame(rafRef.current)
      roMain.disconnect()
      roOrthos.forEach((ro) => ro.disconnect())
      mainRenderer.dispose()
      if (mainEl.contains(mainRenderer.domElement)) mainEl.removeChild(mainRenderer.domElement)
      ORTHO_VIEWS.forEach((kind) => {
        const r = orthoRenderersRef.current[kind]
        const el = orthoRefs.current[kind]
        if (r && el?.contains(r.domElement)) el.removeChild(r.domElement)
        r?.dispose()
      })
      mainRendererRef.current = null
      orthoRenderersRef.current = {}
      orthoCamerasRef.current = {}
    }
  }, [cloud])

  useEffect(() => {
    frameOrthosRef.current()
  }, [focusedBox, bounds, cloud])

  useEffect(() => {
    if (readOnly) return
    function onKey(event: KeyboardEvent) {
      const tag = (event.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const state = useAnnotationStore.getState()
      if (state.selectedIds3d.length !== 1) return
      const box = state.boxes3d.find((item) => item.id === state.selectedIds3d[0])
      if (!box || box.locked) return
      const patch = nudgeBoxByKey(box, event.key)
      if (!patch) return
      event.preventDefault()
      if (!event.repeat) state.pushHistory()
      state.updateBox3d(box.id, patch)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [readOnly])

  // ── recolor points by annotations ──
  useEffect(() => {
    if (!pointsRef.current || !cloud || !baseColorsRef.current) return
    const colorMap: Record<string, string> = {}
    for (const lc of labelClasses) colorMap[lc.name] = lc.color
    const colored = applyAnnotationColors(
      cloud.positions,
      baseColorsRef.current,
      boxes3d,
      pointLabels,
      colorMap,
    )
    const attr = pointsRef.current.geometry.getAttribute('color') as THREE.BufferAttribute
    attr.array = colored
    attr.needsUpdate = true
  }, [boxes3d, cloud, pointLabels, labelClasses])

  // ── sync 3D boxes ──
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene) return

    boxMeshesRef.current.forEach((mesh, id) => {
      if (!boxes3d.find((box) => box.id === id)) {
        scene.remove(mesh)
        boxMeshesRef.current.delete(id)
      }
    })

    boxes3d.forEach((box) => {
      if (!box.visible) return
      const isSelected = selectedIds3d.includes(box.id)
      const color = hexToThreeColor(box.color)

      if (boxMeshesRef.current.has(box.id)) {
        const group = boxMeshesRef.current.get(box.id)!
        group.position.set(box.center.x, box.center.y, box.center.z)
        group.scale.set(box.size.x, box.size.y, box.size.z)
        group.rotation.set(box.rotation.x, box.rotation.y, box.rotation.z)
        group.children.forEach((child) => {
          if (child instanceof THREE.LineSegments && child.material instanceof THREE.LineBasicMaterial) {
            child.material.color.setHex(color)
            child.material.opacity = isSelected ? 1 : 0.85
          }
        })
      } else {
        const group = new THREE.Group()
        const geo = new THREE.BoxGeometry(1, 1, 1)
        const wire = new THREE.LineSegments(
          new THREE.EdgesGeometry(geo),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: isSelected ? 1 : 0.85 }),
        )
        group.add(wire)
        const fill = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: isSelected ? 0.22 : 0.12,
            side: THREE.DoubleSide,
          }),
        )
        group.add(fill)
        const headingGeom = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0.5),
          new THREE.Vector3(0, 0, 0.92),
        ])
        const heading = new THREE.Line(
          headingGeom,
          new THREE.LineBasicMaterial({ color: 0xffd166 }),
        )
        heading.raycast = () => {}
        group.add(heading)
        group.position.set(box.center.x, box.center.y, box.center.z)
        group.scale.set(box.size.x, box.size.y, box.size.z)
        group.rotation.set(box.rotation.x, box.rotation.y, box.rotation.z)
        group.userData = { type: 'box', boxId: box.id }
        scene.add(group)
        boxMeshesRef.current.set(box.id, group)
      }
    })
  }, [boxes3d, selectedIds3d])

  // ── 选中框的缩放/移动手柄 ──
  useEffect(() => {
    const scene = sceneRef.current
    if (!scene || !bounds) return

    if (handlesRootRef.current) {
      scene.remove(handlesRootRef.current)
      handlesRootRef.current.traverse((c) => {
        if (c instanceof THREE.Mesh) {
          c.geometry?.dispose()
          ;(c.material as THREE.Material)?.dispose()
        }
      })
      handlesRootRef.current = null
      handleMeshesRef.current.clear()
    }

    const tool = useAnnotationStore.getState().activeTool3d
    if (tool !== 'select' || selectedIds3d.length !== 1) return

    const box = boxes3d.find((b) => b.id === selectedIds3d[0])
    if (!box || !box.visible || box.locked) return

    const root = new THREE.Group()
    root.userData = { boxId: box.id }
    const radius = Math.max(0.12, bounds.radius * 0.018)
    syncHandleGroup(root, box, radius, handleMeshesRef.current)
    scene.add(root)
    handlesRootRef.current = root
  }, [boxes3d, selectedIds3d, bounds, activeTool3d])

  const pickAt = useCallback(
    (clientX: number, clientY: number): PickHit => {
      const cam = mainCameraRef.current
      const el = mainRef.current
      if (!cam || !el) return null
      const handleList = handlesRootRef.current ? [...handlesRootRef.current.children] : []
      const boxList = [...boxMeshesRef.current.values()]
      return raycastScene(cam, clientX, clientY, el.getBoundingClientRect(), handleList, boxList)
    },
    [],
  )

  const getGroundPoint = useCallback(
    (clientX: number, clientY: number) => {
      const cam = mainCameraRef.current
      const el = mainRef.current
      if (!cam || !el || !bounds) return null
      return groundPlaneIntersect(cam, clientX, clientY, el.getBoundingClientRect(), drawGroundY(bounds))
    },
    [bounds],
  )

  const syncDrawPreview = useCallback(
    (start: { x: number; z: number }, end: { x: number; z: number }) => {
      if (!bounds || !sceneRef.current) return
      const state = useAnnotationStore.getState()
      const color = state.labelClasses.find((l) => l.name === state.activeLabel)?.color ?? '#00d4ff'
      const previewBox = boxFromGroundDrag(start, end, bounds, state.activeLabel, color)

      if (!drawPreviewRef.current) {
        const group = createDrawPreviewGroup(color)
        sceneRef.current.add(group)
        drawPreviewRef.current = group
      }

      applyBoxToPreviewGroup(drawPreviewRef.current, previewBox, start)
      setDrawPreviewSize({ x: previewBox.size.x, z: previewBox.size.z })
    },
    [bounds],
  )

  const removeDrawPreview = useCallback(() => {
    if (drawPreviewRef.current && sceneRef.current) {
      sceneRef.current.remove(drawPreviewRef.current)
      disposeDrawPreviewGroup(drawPreviewRef.current)
      drawPreviewRef.current = null
    }
    setDrawPreviewSize(null)
  }, [])

  useEffect(() => () => removeDrawPreview(), [removeDrawPreview])

  const applyView = useCallback((view: View3DType | 'fit') => {
    if (!bounds || !orbitRef.current) return
    if (view === 'fit') {
      orbitRef.current = createDefaultOrbit(bounds)
      defaultOrbitRRef.current = orbitRef.current.spherical.r
      setActiveView('perspective')
    } else {
      orbitRef.current = setViewPreset(orbitRef.current, view, bounds)
      setActiveView(view)
    }
    syncAllCameras()
  }, [bounds, syncAllCameras])

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const tool = readOnly ? 'orbit' : useAnnotationStore.getState().activeTool3d
    ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
    interactionRef.current.lastPos = { x: e.clientX, y: e.clientY }
    pointerDidDragRef.current = false
    editDragRef.current = null

    if (readOnly) {
      if (e.button === 0) interactionRef.current.isDragging = true
      else if (e.button === 1 || e.button === 2) interactionRef.current.isPanning = true
      return
    }

    if (tool === 'select' && e.button === 0) {
      const hit = pickAt(e.clientX, e.clientY)
      const state = useAnnotationStore.getState()
      if (hit?.kind === 'handle') {
        const box = state.boxes3d.find((b) => b.id === hit.boxId)
        const parsed = parseHandleId(hit.handleId)
        const cam = mainCameraRef.current
        const el = mainRef.current
        if (box && !box.locked && parsed && cam && el) {
          state.pushHistory()
          const ray = makeRay(cam, e.clientX, e.clientY, el.getBoundingClientRect())
          const axisDir = axisWorldDirection(box, parsed.axis)
          const planePoint = handleWorldPosition(box, parsed.axis, parsed.sign)
          const startHit = rayPlaneIntersect(ray, planePoint, axisDir) ?? planePoint.clone()
          editDragRef.current = {
            kind: 'resize',
            boxId: box.id,
            handleId: hit.handleId,
            axis: parsed.axis,
            sign: parsed.sign,
            startBox: JSON.parse(JSON.stringify(box)) as Box3D,
            startHit,
            axisDir,
            planePoint,
          }
          return
        }
      }
      if (hit?.kind === 'box') {
        const box = state.boxes3d.find((b) => b.id === hit.boxId)
        const cam = mainCameraRef.current
        const el = mainRef.current
        if (box && !box.locked && cam && el) {
          state.selectBoxes3d([box.id])
          state.pushHistory()
          const ray = makeRay(cam, e.clientX, e.clientY, el.getBoundingClientRect())
          const ground = groundHitFromRay(ray, box.center.y) ?? new THREE.Vector3(box.center.x, box.center.y, box.center.z)
          editDragRef.current = {
            kind: 'move',
            boxId: box.id,
            startBox: JSON.parse(JSON.stringify(box)) as Box3D,
            startHit: ground,
          }
          return
        }
        if (box) {
          state.selectBoxes3d([box.id])
          return
        }
      }
      state.clearSelection3d()
      interactionRef.current.isDragging = true
      return
    }

    if (tool === 'orbit' || (tool === 'select' && e.button === 1) || e.button === 1) {
      interactionRef.current.isDragging = true
    } else if (tool === 'pan' || e.altKey) {
      interactionRef.current.isPanning = true
    } else if (tool === 'box3d') {
      const pt = getGroundPoint(e.clientX, e.clientY)
      if (pt) {
        isDrawing3DRef.current = true
        drawStartRef.current = pt
        setIsDrawing3D(true)
        setDrawStart(pt)
        syncDrawPreview(pt, pt)
      }
    } else if (tool === 'point' && e.button === 0) {
      const cam = mainCameraRef.current
      const el = mainRef.current
      const positions = cloud?.positions
      if (cam && el && positions) {
        const ray = makeRay(cam, e.clientX, e.clientY, el.getBoundingClientRect())
        let best = -1
        let bestD = 0.35
        const p = new THREE.Vector3()
        for (let i = 0; i < positions.length / 3; i++) {
          p.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
          const d = ray.distanceToPoint(p)
          if (d < bestD) {
            bestD = d
            best = i
          }
        }
        if (best >= 0) {
          const st = useAnnotationStore.getState()
          st.setPointLabel(best, e.altKey ? null : st.activeLabel)
        }
      }
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!orbitRef.current || !bounds) return
    const dx = e.clientX - interactionRef.current.lastPos.x
    const dy = e.clientY - interactionRef.current.lastPos.y
    if (Math.abs(dx) + Math.abs(dy) > 2) pointerDidDragRef.current = true
    interactionRef.current.lastPos = { x: e.clientX, y: e.clientY }

    if (isDrawing3DRef.current && drawStartRef.current) {
      const pt = getGroundPoint(e.clientX, e.clientY)
      if (pt) {
        syncDrawPreview(drawStartRef.current, pt)
      }
      return
    }

    const drag = editDragRef.current
    if (drag) {
      const cam = mainCameraRef.current
      const el = mainRef.current
      if (!cam || !el) return
      const state = useAnnotationStore.getState()
      const box = state.boxes3d.find((b) => b.id === drag.boxId)
      if (!box) return
      const ray = makeRay(cam, e.clientX, e.clientY, el.getBoundingClientRect())
      let hit: THREE.Vector3
      if (drag.kind === 'move') {
        hit = groundHitFromRay(ray, drag.startBox.center.y) ?? drag.startHit
      } else {
        hit =
          rayPlaneIntersect(ray, drag.planePoint, drag.axisDir) ??
          drag.startHit
      }
      const patch = applyEditDrag(drag, drag.startBox, ray, hit)
      if (patch) state.updateBox3d(drag.boxId, patch)
      return
    }

    if (interactionRef.current.isDragging) {
      rotateOrbit(orbitRef.current, dx, dy)
      if (mainCameraRef.current) updatePerspectiveFromOrbit(mainCameraRef.current, orbitRef.current)
      setActiveView('perspective')
    }
    if (interactionRef.current.isPanning && mainCameraRef.current) {
      panOrbitTarget(orbitRef.current, mainCameraRef.current, dx, dy)
      syncAllCameras()
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    interactionRef.current.isDragging = false
    interactionRef.current.isPanning = false
    editDragRef.current = null

    if (isDrawing3DRef.current && drawStartRef.current) {
      const start = drawStartRef.current
      const pt = getGroundPoint(e.clientX, e.clientY)
      if (pt && bounds) {
        const sx = Math.abs(pt.x - start.x)
        const sz = Math.abs(pt.z - start.z)
        if (sx > 0.3 && sz > 0.3) {
          const state = useAnnotationStore.getState()
          const color = state.labelClasses.find((l) => l.name === state.activeLabel)?.color ?? '#00d4ff'
          const box = boxFromGroundDrag(start, pt, bounds, state.activeLabel, color, uuid())
          const scene = usePointCloudSceneStore.getState()
          store.addBox3d(assignTrackId(
            box,
            scene.labels.map((frame) => frame.boxes3d),
            state.boxes3d,
          ))
        }
      }
      isDrawing3DRef.current = false
      drawStartRef.current = null
      removeDrawPreview()
      setIsDrawing3D(false)
      setDrawStart(null)
    }
  }

  function onWheel(e: React.WheelEvent<HTMLDivElement>) {
    e.preventDefault()
    if (!orbitRef.current || !bounds) return
    zoomOrbit(orbitRef.current, e.deltaY, bounds)
    syncAllCameras()
  }

  const cursorMap: Record<string, string> = {
    select: editDragRef.current ? 'grabbing' : 'default',
    box3d: 'crosshair',
    point: 'cell',
    orbit: interactionRef.current.isDragging ? 'grabbing' : 'grab',
    pan: interactionRef.current.isPanning ? 'grabbing' : 'all-scroll',
  }

  if (!cloud || loadingCloud) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-[#0a0a0f] gap-2">
        <div className="text-[#00d4ff] text-sm animate-pulse">
          正在加载点云{loadProgress > 0 ? ` ${Math.round(loadProgress * 100)}%` : '…'}
        </div>
        {taskId === '1002' && <div className="text-[10px] text-white/30">urban_intersection_mini.pcd</div>}
        {loadError && <div className="text-[10px] text-amber-400/80 max-w-xs text-center">{loadError}</div>}
      </div>
    )
  }

  return (
    <div className="w-full h-full flex bg-[#0a0a0f] overflow-hidden">
      {/* 主透视视口 */}
      <div
        className="flex-1 relative min-w-0"
        style={{ cursor: cursorMap[activeTool3d] }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <div ref={mainRef} className="absolute inset-0" />

        <View3DControls activeView={activeView} onSelect={applyView} />

        {isDrawing3D && !readOnly && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1 pointer-events-none">
            <div className="bg-[#00d4ff]/10 border border-[#00d4ff]/30 text-[#00d4ff] text-xs px-3 py-1 rounded">
              拖拽绘制 3D 框 · 松开确认
            </div>
            {drawPreviewSize && (
              <div className="bg-black/50 border border-white/10 text-[10px] text-white/70 font-mono px-2 py-0.5 rounded">
                宽 {drawPreviewSize.x.toFixed(2)} × 深 {drawPreviewSize.z.toFixed(2)}
              </div>
            )}
          </div>
        )}

        <BoundsOverlay
          bounds={cloud.bounds}
          pointCount={cloud.count}
          boxCount={boxes3d.filter((b) => b.visible).length}
          sceneName={cloud.sourceLabel?.includes('intersection') ? '城市路口' : undefined}
        />

        {!readOnly && (
        <div className="absolute bottom-3 left-3 text-[10px] text-white/25 space-y-0.5 pointer-events-none">
          <div>选择工具：点击选中框 · 拖拽彩色手柄调尺寸 · 拖拽框体移动</div>
          <div>左键拖拽空白：旋转 · 滚轮：缩放 · Pan / Alt+拖拽：平移</div>
          {focusedBox ? (
            <div>Z/X 旋转 · WASD 按侧视平移 · Q/E 按后视左右 · C 翻转朝向</div>
          ) : (
            <div>框内点云按标签颜色高亮，框外压暗</div>
          )}
        </div>
        )}
        {readOnly && (
          <div className="absolute bottom-3 left-3 text-[10px] text-white/35 pointer-events-none">
            审核预览 · 左键旋转 · 滚轮缩放 · {boxes3d.length} 个 3D 框
          </div>
        )}

        <div className="absolute bottom-3 right-3 flex items-center gap-2 pointer-events-auto">
          <label className="text-[10px] text-white/40">点大小</label>
          <input
            type="range"
            min={0.04}
            max={0.35}
            step={0.01}
            value={pointSize}
            onChange={(e) => setPointSize(Number(e.target.value))}
            className="w-20 accent-[#00d4ff]"
          />
        </div>
      </div>

      {/* 正交副视图 */}
      <div className="w-[260px] shrink-0 flex flex-col border-l border-[#1e1e2e]">
        {SIDE_VIEWPORTS.map((vp) => (
          <div key={vp.id} className="flex-1 relative min-h-0 border-b border-[#1e1e2e] last:border-b-0">
            <div
              ref={(el) => { orthoRefs.current[vp.kind] = el }}
              className="absolute inset-0"
            />
            <div className="absolute top-1.5 left-2 text-[10px] font-medium text-[#00d4ff]/70 bg-black/40 px-1.5 py-0.5 rounded pointer-events-none">
              {vp.kind === 'front' && focusedBox ? '后视' : vp.label}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function BoundsOverlay({
  bounds,
  pointCount,
  boxCount,
  sceneName,
}: {
  bounds: PointCloudBounds
  pointCount: number
  boxCount: number
  sceneName?: string
}) {
  return (
    <div className="absolute top-3 right-3 text-[10px] text-white/35 font-mono space-y-0.5 text-right pointer-events-none">
      {sceneName && <div className="text-[#a78bfa]/80">{sceneName}</div>}
      <div>{boxCount} 个 3D 框</div>
      <div>{(pointCount / 1000).toFixed(1)}k 点</div>
      <div className="text-[#00d4ff]/50">
        边界 [{bounds.min.x.toFixed(1)}, {bounds.min.y.toFixed(1)}, {bounds.min.z.toFixed(1)}]
        → [{bounds.max.x.toFixed(1)}, {bounds.max.y.toFixed(1)}, {bounds.max.z.toFixed(1)}]
      </div>
    </div>
  )
}
