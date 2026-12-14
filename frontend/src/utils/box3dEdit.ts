import * as THREE from 'three'
import type { Box3D } from '../store/annotationStore'
import type { PointCloudBounds } from './pointCloud3d'

export type BoxAxis = 'x' | 'y' | 'z'
export type BoxHandleId = `${BoxAxis}${'+' | '-'}`

const MIN_SIZE = 0.25

export function parseHandleId(id: string): { axis: BoxAxis; sign: 1 | -1 } | null {
  if (id === 'x+' || id === 'x-') return { axis: 'x', sign: id === 'x+' ? 1 : -1 }
  if (id === 'y+' || id === 'y-') return { axis: 'y', sign: id === 'y+' ? 1 : -1 }
  if (id === 'z+' || id === 'z-') return { axis: 'z', sign: id === 'z+' ? 1 : -1 }
  return null
}

export function boxEuler(box: Box3D): THREE.Euler {
  return new THREE.Euler(box.rotation.x, box.rotation.y, box.rotation.z, 'XYZ')
}

export type BoxOrthoView = 'top' | 'side' | 'rear'

const NUDGE_METERS = 0.1
const NUDGE_YAW = Math.PI / 180

export function wrapAngle(rad: number): number {
  const turn = Math.PI * 2
  let next = rad % turn
  if (next > Math.PI) next -= turn
  if (next < -Math.PI) next += turn
  return next
}

function boxAxes(box: Box3D) {
  const euler = boxEuler(box)
  return {
    x: new THREE.Vector3(1, 0, 0).applyEuler(euler),
    y: new THREE.Vector3(0, 1, 0).applyEuler(euler),
    z: new THREE.Vector3(0, 0, 1).applyEuler(euler),
  }
}

/**
 * 物体对齐的三视图。
 * 俯视：相机在上方，车头（局部 +Z）朝屏幕上方，屏幕向右是局部 -X。
 * 侧视：从局部 -X 看过去，屏幕向右是局部 +Z，向上是局部 +Y。
 * 后视：从车尾看过去，屏幕向右是局部 -X，向上是局部 +Y。
 */
export function boxOrthoFrame(box: Box3D, view: BoxOrthoView) {
  const { x, y, z } = boxAxes(box)
  if (view === 'top') {
    return {
      positionDir: y.clone(),
      up: z.clone(),
      right: x.clone().negate(),
      screenUp: z.clone(),
      spanRight: box.size.x,
      spanUp: box.size.z,
    }
  }
  if (view === 'side') {
    return {
      positionDir: x.clone().negate(),
      up: y.clone(),
      right: z.clone(),
      screenUp: y.clone(),
      spanRight: box.size.z,
      spanUp: box.size.y,
    }
  }
  return {
    positionDir: z.clone().negate(),
    up: y.clone(),
    right: x.clone().negate(),
    screenUp: y.clone(),
    spanRight: box.size.x,
    spanUp: box.size.y,
  }
}

function shiftCenter(box: Box3D, delta: THREE.Vector3): Pick<Box3D, 'center'> {
  return {
    center: {
      x: box.center.x + delta.x,
      y: box.center.y + delta.y,
      z: box.center.z + delta.z,
    },
  }
}

/** 选中框的精修快捷键。俯视 Z/X 旋转，侧视 WASD 平移，后视 Q/E 左右，C 翻转朝向。 */
export function nudgeBoxByKey(box: Box3D, key: string): Partial<Box3D> | null {
  const name = key.toLowerCase()
  if (name === 'z' || name === 'x') {
    const delta = name === 'z' ? -NUDGE_YAW : NUDGE_YAW
    return { rotation: { ...box.rotation, y: wrapAngle(box.rotation.y + delta) } }
  }
  if (name === 'c') {
    return { rotation: { ...box.rotation, y: wrapAngle(box.rotation.y + Math.PI) } }
  }
  const side = boxOrthoFrame(box, 'side')
  const rear = boxOrthoFrame(box, 'rear')
  if (name === 'd') return shiftCenter(box, side.right.clone().multiplyScalar(NUDGE_METERS))
  if (name === 'a') return shiftCenter(box, side.right.clone().multiplyScalar(-NUDGE_METERS))
  if (name === 'w') return shiftCenter(box, side.screenUp.clone().multiplyScalar(NUDGE_METERS))
  if (name === 's') return shiftCenter(box, side.screenUp.clone().multiplyScalar(-NUDGE_METERS))
  if (name === 'e') return shiftCenter(box, rear.right.clone().multiplyScalar(NUDGE_METERS))
  if (name === 'q') return shiftCenter(box, rear.right.clone().multiplyScalar(-NUDGE_METERS))
  return null
}

export function isBoxNudgeKey(key: string): boolean {
  return nudgeBoxByKey(
    {
      id: '_',
      label: '',
      color: '#fff',
      center: { x: 0, y: 0, z: 0 },
      size: { x: 1, y: 1, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      visible: true,
      locked: false,
    },
    key,
  ) !== null
}

/** 局部轴端点 → 世界坐标 */
export function handleWorldPosition(box: Box3D, axis: BoxAxis, sign: 1 | -1): THREE.Vector3 {
  const local = new THREE.Vector3()
  local[axis] = sign * box.size[axis] * 0.5
  local.applyEuler(boxEuler(box))
  return local.add(new THREE.Vector3(box.center.x, box.center.y, box.center.z))
}

export const BOX_HANDLE_IDS: BoxHandleId[] = ['x+', 'x-', 'y+', 'y-', 'z+', 'z-']

/** 沿局部轴拉伸一面，更新 size 与 center */
export function resizeBoxOnAxis(
  box: Box3D,
  axis: BoxAxis,
  sign: 1 | -1,
  deltaLocal: number,
): Pick<Box3D, 'size' | 'center'> {
  const nextSize = { ...box.size }
  nextSize[axis] = Math.max(MIN_SIZE, box.size[axis] + deltaLocal)
  const applied = nextSize[axis] - box.size[axis]
  if (applied === 0) return { size: box.size, center: box.center }

  const shift = new THREE.Vector3()
  shift[axis] = sign * applied * 0.5
  shift.applyEuler(boxEuler(box))

  return {
    size: nextSize,
    center: {
      x: box.center.x + shift.x,
      y: box.center.y + shift.y,
      z: box.center.z + shift.z,
    },
  }
}

/** 世界空间平移 */
export function moveBox(box: Box3D, delta: THREE.Vector3): Pick<Box3D, 'center'> {
  return {
    center: {
      x: box.center.x + delta.x,
      y: box.center.y + delta.y,
      z: box.center.z + delta.z,
    },
  }
}

/** 射线与垂直于局部轴的平面求交，用于拖拽 */
export function rayPlaneIntersect(
  ray: THREE.Ray,
  planePoint: THREE.Vector3,
  planeNormal: THREE.Vector3,
): THREE.Vector3 | null {
  const denom = planeNormal.dot(ray.direction)
  if (Math.abs(denom) < 1e-8) return null
  const t = planePoint.clone().sub(ray.origin).dot(planeNormal) / denom
  if (t < 0) return null
  return ray.origin.clone().add(ray.direction.clone().multiplyScalar(t))
}

/** 局部轴在世界空间的方向 */
export function axisWorldDirection(box: Box3D, axis: BoxAxis): THREE.Vector3 {
  const dir = new THREE.Vector3()
  dir[axis] = 1
  dir.applyEuler(boxEuler(box))
  return dir.normalize()
}

/** 将世界位移投影到局部轴，得到标量 delta */
export function projectDeltaOnAxis(
  worldDelta: THREE.Vector3,
  axisDir: THREE.Vector3,
): number {
  return worldDelta.dot(axisDir)
}

export function defaultBoxHeight(bounds: { min: { y: number }; size: { y: number } }): number {
  return Math.max(1.0, Math.min(3.5, bounds.size.y * 0.12))
}

/** 绘制 3D 框时射线与地面的交平面高度 */
export function drawGroundY(bounds: PointCloudBounds): number {
  return bounds.min.y + Math.max(0.05, bounds.size.y * 0.02)
}

const MIN_DRAW_SIZE = 0.08

/** 由地面矩形对角点计算 3D 框（绘制预览与最终提交共用） */
export function boxFromGroundDrag(
  start: { x: number; z: number },
  end: { x: number; z: number },
  bounds: PointCloudBounds,
  label: string,
  color: string,
  id?: string,
): Box3D {
  const sx = Math.max(Math.abs(end.x - start.x), MIN_DRAW_SIZE)
  const sz = Math.max(Math.abs(end.z - start.z), MIN_DRAW_SIZE)
  const cx = (start.x + end.x) / 2
  const cz = (start.z + end.z) / 2
  const hy = defaultBoxHeight(bounds)
  return {
    id: id ?? '__preview__',
    label,
    color,
    center: { x: cx, y: bounds.min.y + hy / 2, z: cz },
    size: { x: sx, y: hy, z: sz },
    rotation: { x: 0, y: 0, z: 0 },
    visible: true,
    locked: false,
  }
}
