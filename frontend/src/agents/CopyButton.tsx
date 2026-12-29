import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { copy } from '../app/copy'
import { NierButton } from '../app/NierButton'

type Props = { label: string; read: () => string; className?: string }

export function CopyButton({ label, read, className = 'console-block-copy' }: Props) {
  const [result, setResult] = useState('')
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function onCopy() {
    try {
      await copy(read())
      setResult('已复制')
    } catch {
      setResult('复制失败')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setResult(''), 1800)
  }
  const Icon = result === '已复制' ? Check : Copy
  return <NierButton variant="quiet" className={className} onClick={onCopy} aria-label={label} title={label}>
    <Icon size={14} aria-hidden="true" /><span role="status">{result || label}</span>
  </NierButton>
}
