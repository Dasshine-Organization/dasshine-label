/**
 * 撤销栈上的附加快照。联合 2D 框不在标注 store 里，
 * 通过这里和 3D 框一起撤销，避免改完图像后只退回一半。
 */
type Extra = unknown

let captureExtra: () => Extra = () => undefined
let restoreExtra: (value: Extra) => void = () => {}

export function registerHistoryExtra(handlers: {
  capture: () => Extra
  restore: (value: Extra) => void
}) {
  captureExtra = handlers.capture
  restoreExtra = handlers.restore
}

export function captureHistoryExtra(): Extra {
  return captureExtra()
}

export function restoreHistoryExtra(value: Extra) {
  restoreExtra(value)
}
