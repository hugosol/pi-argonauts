import katex from 'katex'
import 'katex/dist/katex.min.css'
import { useLayoutEffect, useRef } from 'react'

export default function ReaderFormula({ formula, display, source }: { formula: string; display: boolean; source: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const target = ref.current!
    try {
      katex.render(formula, target, { displayMode: display, trust: false, maxSize: 20, throwOnError: true })
    } catch (error) {
      if (!(error instanceof katex.ParseError)) throw error
      target.textContent = source
    }
  }, [formula, display, source])
  return <span ref={ref} className={display ? 'reader-equation' : 'reader-formula'} />
}
