const exportTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
})
const maxCanvasEdge = 16_384
const maxCanvasPixels = 24_000_000
const trendPaintElements = 'svg.recharts-surface [fill], svg.recharts-surface [stroke]'

export async function exportBusinessOverview(source: HTMLElement) {
  const width = Math.ceil(source.getBoundingClientRect().width)
  if (!width) throw new Error('页面内容尚未准备好')

  const snapshot = source.cloneNode(true) as HTMLElement
  // 序列化的 SVG 子节点没有页面样式表，保留坐标轴、网格和数据点的实际颜色。
  const clonedPaint = snapshot.querySelectorAll<SVGElement>(trendPaintElements)
  source.querySelectorAll<SVGElement>(trendPaintElements).forEach((node, index) => {
    const resolved = getComputedStyle(node)
    clonedPaint[index].style.fill = resolved.fill
    clonedPaint[index].style.stroke = resolved.stroke
  })
  snapshot.querySelectorAll('[data-overview-export-ignore], .recharts-tooltip-wrapper').forEach((node) => node.remove())
  snapshot.querySelectorAll<HTMLElement>('[data-overview-export-expand]').forEach((node) => {
    node.style.maxHeight = 'none'
    node.style.overflow = 'visible'
  })
  if (!window.matchMedia('(min-width: 640px)').matches) {
    const metrics = snapshot.querySelector<HTMLElement>('[data-overview-export-metrics]')
    if (metrics) {
      metrics.style.gridAutoFlow = 'row'
      metrics.style.gridTemplateRows = 'none'
      metrics.style.gridTemplateColumns = 'minmax(0, 1fr)'
    }
  }
  const trend = snapshot.querySelector<HTMLElement>('[data-overview-export-trend]')
  const plot = trend?.querySelector<HTMLElement>('[data-overview-export-plot]')
  const livePlot = source.querySelector<HTMLElement>('[data-overview-export-plot]')
  if (trend && plot && livePlot) {
    trend.style.alignSelf = 'start'
    plot.style.flex = 'none'
    plot.style.height = `${livePlot.getBoundingClientRect().height}px`
  }

  const { toBlob } = await import('html-to-image')
  await document.fonts?.ready
  const stage = document.createElement('div')
  stage.setAttribute('aria-hidden', 'true')
  stage.inert = true
  const padding = 14
  const backgroundColor = source.closest('.dark') ? '#1e293b' : '#f5f7fa'
  Object.assign(stage.style, {
    position: 'fixed', left: '-100000px', top: '0', boxSizing: 'border-box',
    width: `${width + padding * 2}px`, padding: `${padding}px`, backgroundColor,
  })
  stage.append(snapshot)
  document.body.append(stage)
  try {
    const { width: pageWidth, height: pageHeight } = stage.getBoundingClientRect()
    const scale = Math.min(
      Math.max(1.5, Math.min(2, window.devicePixelRatio || 1)),
      maxCanvasEdge / Math.max(pageWidth, pageHeight),
      Math.sqrt(maxCanvasPixels / (pageWidth * pageHeight)),
    )
    const blob = await toBlob(stage, {
      backgroundColor, pixelRatio: scale, width: Math.ceil(pageWidth), height: Math.ceil(pageHeight),
      style: { position: 'static', left: 'auto', top: 'auto' },
    })
    if (!blob) throw new Error('无法生成 PNG 图片')

    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `经营总览-${exportTime.format(new Date()).replace(/:/g, '').replace(' ', '-')}.png`
    document.body.append(link)
    try {
      link.click()
    } finally {
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }
  } finally {
    stage.remove()
  }
}
