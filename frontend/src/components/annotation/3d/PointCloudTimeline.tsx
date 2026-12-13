/**
 * 点云序列时间轴。单帧任务不显示。
 * ← → 切帧，Shift+→ 把当前帧的框复制到下一帧。
 */
import useAnnotationStore from '../../../store/annotationStore'
import { usePointCloudSceneStore } from '../../../store/pointCloudSceneStore'

export default function PointCloudTimeline({ onCopy }: { onCopy: () => void }) {
  const sources = usePointCloudSceneStore((s) => s.sources)
  const labels = usePointCloudSceneStore((s) => s.labels)
  const frameIndex = usePointCloudSceneStore((s) => s.frameIndex)
  const boxes3d = useAnnotationStore((s) => s.boxes3d)

  if (sources.length < 2) return null

  const canCopy = frameIndex < sources.length - 1 && boxes3d.some((box) => box.visible !== false)

  return (
    <div className="h-12 shrink-0 border-t border-[#1e1e2e] bg-[#12121a] flex items-center gap-3 px-3">
      <span className="text-[10px] text-white/40 shrink-0">序列</span>
      <div className="flex-1 flex items-center gap-1 overflow-x-auto min-w-0">
        {sources.map((source, index) => {
          const count = index === frameIndex ? boxes3d.length : (labels[index]?.boxes3d.length ?? 0)
          const active = index === frameIndex
          return (
            <button
              key={`${source.key}-${index}`}
              type="button"
              title={source.name}
              onClick={() => usePointCloudSceneStore.getState().goTo(index)}
              className={`relative h-7 min-w-7 px-1.5 rounded-md text-[11px] font-mono transition-all
                ${active
                  ? 'bg-[#00d4ff]/20 text-[#00d4ff] ring-1 ring-[#00d4ff]/40'
                  : 'text-white/45 hover:text-white/80 hover:bg-white/5'}`}
            >
              {index + 1}
              {count > 0 && (
                <span className={`absolute top-0.5 right-0.5 w-1 h-1 rounded-full ${active ? 'bg-[#00d4ff]' : 'bg-white/40'}`} />
              )}
            </button>
          )
        })}
      </div>
      <button
        type="button"
        disabled={!canCopy}
        onClick={onCopy}
        title="把选中的框复制到下一帧；没选中则复制当前帧全部框。相同 track 会更新位姿。Shift+→"
        className={`shrink-0 h-7 px-2.5 rounded-md text-[11px] border transition-all
          ${canCopy
            ? 'border-[#00d4ff]/40 text-[#00d4ff] hover:bg-[#00d4ff]/10'
            : 'border-white/10 text-white/25 cursor-not-allowed'}`}
      >
        复制到下一帧
      </button>
      <span className="text-[10px] text-white/30 font-mono shrink-0">
        {frameIndex + 1}/{sources.length}
      </span>
    </div>
  )
}
