/** 当前帧已经载入的场景坐标点，供预标注读取。不放进 store，避免大数组触发重渲染。 */
let positions: Float32Array | null = null

export function setLoadedPointCloud(next: Float32Array | null) {
  positions = next
}

export function getLoadedPointCloud(): Float32Array | null {
  return positions
}
