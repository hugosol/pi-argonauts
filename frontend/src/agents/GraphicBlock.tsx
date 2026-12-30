import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CodeXml, Download, Eye, Maximize2 } from 'lucide-react'
import { NierButton } from '../app/NierButton'
import { type Preview, PreviewFrame, previewDocument, renderMermaid } from './ConsolePreview'
import { CopyButton } from './CopyButton'
import { ReaderCode } from './ReaderCode'
import { ZoomDialog } from './ZoomDialog'
import './graphic-block.css'

const names = { svg: 'SVG', mermaid: 'Mermaid', html: 'HTML' }
type Props = { language: keyof typeof names; content: string; unclosed?: boolean }

function saveGraphic(graphic: string, filename: string) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([graphic], { type: 'image/svg+xml;charset=utf-8' }))
  link.href = url
  link.download = filename
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

function EnlargedGraphic({ language, preview, onClose }: Pick<Props, 'language'> & {
  preview: Preview; onClose: () => void
}) {
  // 隔离文档内的滚动不会冒泡到舞台；长 HTML 可暂时把指针交给 iframe。
  const [scroll, setScroll] = useState(false)
  const action = language === 'html' && <NierButton variant="quiet" aria-pressed={scroll}
    onClick={() => setScroll(!scroll)}>{scroll ? '拖动图形' : '滚动页面'}</NierButton>
  return <ZoomDialog label={`${names[language]} 放大预览`} onClose={onClose} actions={action}>
    {transform => <PreviewFrame language={language} preview={preview} transform={transform} interactive={scroll} />}
  </ZoomDialog>
}

export function GraphicBlock(props: Props) {
  return <Graphic key={`${props.language}:${props.content}`} {...props} />
}

function Graphic({ language, content, unclosed }: Props) {
  const name = names[language]
  const id = useId()
  const [preview, setPreview] = useState<Preview | null | undefined>(() =>
    language === 'svg' ? previewDocument(language, content) : undefined)
  const [source, setSource] = useState(language === 'html')
  const [enlarged, setEnlarged] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (language !== 'mermaid') return
    let active = true
    renderMermaid(`diagram-${id.replace(/[^a-z0-9_-]/gi, '')}`, content).then(
      svg => { if (active) setPreview(previewDocument('mermaid', svg)) },
      () => { if (active) setPreview(null) },
    )
    return () => { active = false }
  }, [language, content, id])

  useLayoutEffect(() => {
    if (restoreFocus.current) toggle.current?.focus({ preventScroll: true })
    restoreFocus.current = false
  }, [source])

  function switchView() {
    if (!preview && language === 'html') setPreview(previewDocument('html', content))
    restoreFocus.current = true
    setSource(!source)
  }

  if (preview === null) return <>
    <p className="graphic-error" role="status">{unclosed && '代码块未闭合，'}无法渲染 {name}{language === 'mermaid' ? ' 图' : ''}，已显示源码。</p>
    <ReaderCode language={language} content={content} expandedByDefault />
  </>
  if (source) return <ReaderCode language={language} content={content} action={
    <NierButton ref={toggle} variant="quiet" className="graphic-toggle" onClick={switchView}
      aria-label={language === 'html' ? '预览' : `${name} 预览`}>
      <Eye size={15} aria-hidden /><span>预览</span>
    </NierButton>
  } />
  if (!preview) return <p role="status">正在绘制 Mermaid 图…</p>
  const { graphic } = preview
  return <div className="graphic-block">
    <div className="graphic-toolbar">
      <span>{name}</span>
      <NierButton ref={toggle} variant="quiet" onClick={switchView}
        aria-label={language === 'html' ? '查看源码' : `${name} 源码`}>
        <CodeXml size={15} aria-hidden /><span>源码</span>
      </NierButton>
      <CopyButton label="复制源码" read={() => content} />
      {graphic && <NierButton variant="quiet" onClick={() => saveGraphic(graphic, `${language}.svg`)}
        aria-label={`保存 ${name} 图形`}>
        <Download size={15} aria-hidden /><span>保存</span>
      </NierButton>}
      <NierButton variant="quiet" aria-haspopup="dialog" onClick={() => setEnlarged(true)} aria-label={`放大 ${name}`}>
        <Maximize2 size={15} aria-hidden /><span>放大</span>
      </NierButton>
    </div>
    <PreviewFrame language={language} preview={preview} />
    {enlarged && <EnlargedGraphic language={language} preview={preview} onClose={() => setEnlarged(false)} />}
  </div>
}
