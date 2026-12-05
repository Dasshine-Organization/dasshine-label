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

/** 场景点 → 图像像素。在相机后方时返回 null。 */
export function projectScenePoint(
  camera: FusionCamera,
  point: { x: number; y: number; z: number },
): { u: number; v: number; z: number } | null {
  const extrinsic = camera.lidarToCamera
  if (extrinsic && extrinsic.length === 16) {
    const x = point.x
    const y = point.y
    const z = point.z
    const xCam = extrinsic[0] * x + extrinsic[1] * y + extrinsic[2] * z + extrinsic[3]
    const yCam = extrinsic[4] * x + extrinsic[5] * y + extrinsic[6] * z + extrinsic[7]
    const zCam = extrinsic[8] * x + extrinsic[9] * y + extrinsic[10] * z + extrinsic[11]
    if (zCam <= 0.2) return null
    return {
      u: (camera.fx * xCam) / zCam + camera.cx,
      v: (camera.fy * yCam) / zCam + camera.cy,
      z: zCam,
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
  const xCam = dx * rightX + dz * rightZ
  const yCam = -dy
  const zCam = dx * forwardX + dz * forwardZ
  if (zCam <= 0.2) return null
  return {
    u: (camera.fx * xCam) / zCam + camera.cx,
    v: (camera.fy * yCam) / zCam + camera.cy,
    z: zCam,
  }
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
