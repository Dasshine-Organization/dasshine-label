/**
 * 点云–图像联合标注的投影。
 *
 * 场景坐标与 3D 工作台一致：X 右、Y 上、Z 前后（点云加载后已平移到原点附近）。
 * 相机为 OpenCV 针孔：X 右、Y 下、Z 朝前。yaw=0 时相机朝向世界 -Z。
 * 3D 框八个角点变换到相机系后做透视投影，取可见角点的外接矩形作为 2D 投影框。
 */
import * as THREE from 'three'
import type { Box3D } from '../store/annotationStore'

export interface FusionCamera {
  id: string
  name: string
  imageUrl: string
  width: number
  height: number
  fx: number
  fy: number
  cx: number
  cy: number
  /** 相机光心在场景中的位置（Y 朝上） */
  position: { x: number; y: number; z: number }
  /** 绕竖直轴的偏航角（度）。0 = 朝向 -Z。有 lidarToCamera 时忽略 */
  yawDeg: number
  /**
   * 场景点 → 相机坐标系的 4×4 行主序矩阵（OpenCV：X 右、Y 下、Z 朝前）。
   * 任务自带标定时使用；没有则用 position + yawDeg。
   */
  lidarToCamera?: number[]
  /** 用户替换过图像；草稿里只保存这类相机，避免把默认示意图写进本地存储 */
  customImage?: boolean
  /** 来自任务数据，每次打开任务时重新读取，不写入草稿 */
  fromTask?: boolean
}

export interface FusionBox2D {
  id: string
  cameraId: string
  /** 关联的 3D 框；为空表示仅图像上的框 */
  box3dId: string | null
  label: string
  color: string
  x: number
  y: number
  w: number
  h: number
}

export interface ProjectedBox2D {
  box: Box3D
  x: number
  y: number
  w: number
  h: number
  /** 图像像素坐标；相机后方的角点为 null */
  corners: ({ u: number; v: number } | null)[]
}

const CORNER_EDGES: [number, number][] = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
]

export function cuboidCornerEdges(): [number, number][] {
  return CORNER_EDGES
}

export function cuboidCorners(box: Box3D): { x: number; y: number; z: number }[] {
  const euler = new THREE.Euler(box.rotation.x, box.rotation.y, box.rotation.z, 'XYZ')
  const center = new THREE.Vector3(box.center.x, box.center.y, box.center.z)
  const corners: { x: number; y: number; z: number }[] = []
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const p = new THREE.Vector3(
          sx * box.size.x * 0.5,
          sy * box.size.y * 0.5,
          sz * box.size.z * 0.5,
        )
        p.applyEuler(euler).add(center)
        corners.push({ x: p.x, y: p.y, z: p.z })
      }
    }
  }
  return corners
}

interface CameraPoint {
  x: number
  y: number
  z: number
}

interface CameraBasis {
  right: THREE.Vector3
  up: THREE.Vector3
  forward: THREE.Vector3
}

function sceneToCamera(camera: FusionCamera, point: { x: number; y: number; z: number }): CameraPoint {
  const extrinsic = camera.lidarToCamera
  if (extrinsic && extrinsic.length === 16) {
    const x = point.x
    const y = point.y
    const z = point.z
    return {
      x: extrinsic[0] * x + extrinsic[1] * y + extrinsic[2] * z + extrinsic[3],
      y: extrinsic[4] * x + extrinsic[5] * y + extrinsic[6] * z + extrinsic[7],
      z: extrinsic[8] * x + extrinsic[9] * y + extrinsic[10] * z + extrinsic[11],
    }
  }
  const dx = point.x - camera.position.x
  const dy = point.y - camera.position.y
  const dz = point.z - camera.position.z
  const yaw = (camera.yawDeg * Math.PI) / 180
  const rightX = Math.cos(yaw)
  const rightZ = Math.sin(yaw)
  const forwardX = Math.sin(yaw)
  const forwardZ = -Math.cos(yaw)
  return {
    x: dx * rightX + dz * rightZ,
    y: -dy,
    z: dx * forwardX + dz * forwardZ,
  }
}

function cameraToScene(camera: FusionCamera, point: CameraPoint): { x: number; y: number; z: number } | null {
  const extrinsic = camera.lidarToCamera
  if (extrinsic && extrinsic.length === 16) {
    const matrix = new THREE.Matrix4().set(
      extrinsic[0], extrinsic[1], extrinsic[2], extrinsic[3],
      extrinsic[4], extrinsic[5], extrinsic[6], extrinsic[7],
      extrinsic[8], extrinsic[9], extrinsic[10], extrinsic[11],
      extrinsic[12] ?? 0, extrinsic[13] ?? 0, extrinsic[14] ?? 0, extrinsic[15] ?? 1,
    )
    if (Math.abs(matrix.determinant()) < 1e-8) return null
    const scene = new THREE.Vector3(point.x, point.y, point.z).applyMatrix4(matrix.invert())
    return { x: scene.x, y: scene.y, z: scene.z }
  }
  const yaw = (camera.yawDeg * Math.PI) / 180
  const rightX = Math.cos(yaw)
  const rightZ = Math.sin(yaw)
  const forwardX = Math.sin(yaw)
  const forwardZ = -Math.cos(yaw)
  return {
    x: camera.position.x + point.x * rightX + point.z * forwardX,
    y: camera.position.y - point.y,
    z: camera.position.z + point.x * rightZ + point.z * forwardZ,
  }
}

function cameraBasis(camera: FusionCamera): CameraBasis {
  const extrinsic = camera.lidarToCamera
  if (extrinsic && extrinsic.length === 16) {
    const right = new THREE.Vector3(extrinsic[0], extrinsic[1], extrinsic[2])
    const down = new THREE.Vector3(extrinsic[4], extrinsic[5], extrinsic[6])
    const forward = new THREE.Vector3(extrinsic[8], extrinsic[9], extrinsic[10])
    return { right, up: down.negate(), forward }
  }
  const yaw = (camera.yawDeg * Math.PI) / 180
  return {
    right: new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)),
    up: new THREE.Vector3(0, 1, 0),
    forward: new THREE.Vector3(Math.sin(yaw), 0, -Math.cos(yaw)),
  }
}

function boxAxes(box: Box3D) {
  const euler = new THREE.Euler(box.rotation.x, box.rotation.y, box.rotation.z, 'XYZ')
  return {
    x: new THREE.Vector3(1, 0, 0).applyEuler(euler),
    y: new THREE.Vector3(0, 1, 0).applyEuler(euler),
    z: new THREE.Vector3(0, 0, 1).applyEuler(euler),
  }
}

/** 场景点 → 图像像素。在相机后方时返回 null。 */
export function projectScenePoint(
  camera: FusionCamera,
  point: { x: number; y: number; z: number },
): { u: number; v: number; z: number } | null {
  const cam = sceneToCamera(camera, point)
  if (cam.z <= 0.2) return null
  return {
    u: (camera.fx * cam.x) / cam.z + camera.cx,
    v: (camera.fy * cam.y) / cam.z + camera.cy,
    z: cam.z,
  }
}

/**
 * 把图像上改过的关联框写回 3D 框。
 * 中心保持原来的相机深度，平移到让投影外接矩形对准新框；
 * 朝向不变，图像宽高分别缩放正对相机的那条水平边和高度。
 */
function placeCenterOnRect(
  camera: FusionCamera,
  box: Box3D,
  rect: { x: number; y: number; w: number; h: number },
): { x: number; y: number; z: number } | null {
  const centerCam = sceneToCamera(camera, box.center)
  const depth = Math.max(centerCam.z, 0.5)
  return cameraToScene(camera, {
    x: ((rect.x + rect.w / 2 - camera.cx) * depth) / camera.fx,
    y: ((rect.y + rect.h / 2 - camera.cy) * depth) / camera.fy,
    z: depth,
  })
}

export function fitBox3dToImageRect(
  camera: FusionCamera,
  box: Box3D,
  rect: { x: number; y: number; w: number; h: number },
): Partial<Box3D> | null {
  if (rect.w < 2 || rect.h < 2) return null
  if (!projectBoxToImage(camera, box)) {
    const center = placeCenterOnRect(camera, box, rect)
    return center ? { center } : null
  }
  let current: Box3D = box
  for (let step = 0; step < 4; step++) {
    const projected = projectBoxToImage(camera, current)
    if (!projected) return null
    const centerCam = sceneToCamera(camera, current.center)
    const centerPx = projectScenePoint(camera, current.center)
    if (centerCam.z <= 0.2 || !centerPx) return null

    const bboxU = projected.x + projected.w / 2
    const bboxV = projected.y + projected.h / 2
    const targetU = rect.x + rect.w / 2
    const targetV = rect.y + rect.h / 2
    const aimU = centerPx.u + (targetU - bboxU)
    const aimV = centerPx.v + (targetV - bboxV)
    const nextCenter = cameraToScene(camera, {
      x: ((aimU - camera.cx) * centerCam.z) / camera.fx,
      y: ((aimV - camera.cy) * centerCam.z) / camera.fy,
      z: centerCam.z,
    })
    if (!nextCenter) return null

    const widthScale = clampScale(rect.w / projected.w)
    const heightScale = clampScale(rect.h / projected.h)
    const basis = cameraBasis(camera)
    const axes = boxAxes(current)
    const size = { ...current.size }
    const horizontal = Math.abs(axes.x.dot(basis.right)) * current.size.x
      >= Math.abs(axes.z.dot(basis.right)) * current.size.z
      ? 'x'
      : 'z'
    const upWeights = {
      x: Math.abs(axes.x.dot(basis.up)) * current.size.x,
      y: Math.abs(axes.y.dot(basis.up)) * current.size.y,
      z: Math.abs(axes.z.dot(basis.up)) * current.size.z,
    }
    const vertical = (Object.keys(upWeights) as Array<keyof typeof upWeights>)
      .reduce((best, key) => (upWeights[key] > upWeights[best] ? key : best), 'y' as keyof typeof upWeights)
    if (vertical === horizontal) {
      size[horizontal] = Math.max(0.25, current.size[horizontal] * widthScale * heightScale)
    } else {
      size[horizontal] = Math.max(0.25, current.size[horizontal] * widthScale)
      size[vertical] = Math.max(0.25, current.size[vertical] * heightScale)
    }
    current = { ...current, center: nextCenter, size }
    if (
      Math.abs(targetU - bboxU) < 1.5 &&
      Math.abs(targetV - bboxV) < 1.5 &&
      Math.abs(widthScale - 1) < 0.02 &&
      Math.abs(heightScale - 1) < 0.02
    ) break
  }
  return { center: current.center, size: current.size }
}

function clampScale(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  return Math.min(4, Math.max(0.25, value))
}

export function projectBoxToImage(camera: FusionCamera, box: Box3D): ProjectedBox2D | null {
  if (!box.visible) return null
  const projected = cuboidCorners(box).map((corner) => {
    const p = projectScenePoint(camera, corner)
    return p ? { u: p.u, v: p.v } : null
  })
  const visible = projected.filter((p): p is { u: number; v: number } => p !== null)
  if (visible.length < 2) return null
  let minU = Infinity
  let minV = Infinity
  let maxU = -Infinity
  let maxV = -Infinity
  for (const p of visible) {
    minU = Math.min(minU, p.u)
    minV = Math.min(minV, p.v)
    maxU = Math.max(maxU, p.u)
    maxV = Math.max(maxV, p.v)
  }
  const x = minU
  const y = minV
  const w = maxU - minU
  const h = maxV - minV
  if (w < 2 || h < 2) return null
  if (maxU < 0 || maxV < 0 || minU > camera.width || minV > camera.height) return null
  return { box, x, y, w, h, corners: projected }
}

export function pointInRect(
  px: number,
  py: number,
  rect: { x: number; y: number; w: number; h: number },
): boolean {
  return px >= rect.x && py >= rect.y && px <= rect.x + rect.w && py <= rect.y + rect.h
}
