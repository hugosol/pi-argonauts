import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'

import { NierButton } from '../app/NierButton'
import { useToast } from '../app/Toast'
import { isUrlMode, saveService, ServiceError, type Service, type ServiceConfig } from '../controllers/serviceController'

type Props = {
  service?: Service
  disabled: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}

export function ServiceEditor({ service, disabled, onClose, onSaved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [mode, setMode] = useState<ServiceConfig['urlMode']>(service?.urlMode ?? 'none')
  const [saving, setSaving] = useState(false)
  const { toast, setToast } = useToast(true)
  const setError = (text: string) => setToast({ kind: 'error', text })
  const title = service ? '编辑服务' : '新增服务'
  const locked = disabled || saving || service?.busy
  const dynamic = mode === 'command' || mode === 'output'

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked) return
    const data = new FormData(event.currentTarget)
    const field = (key: keyof ServiceConfig) => String(data.get(key) ?? '').trim()
    const managed = service?.managed ? service : null
    const config: ServiceConfig = {
      name: field('name'), description: field('description'),
      workingDirectory: managed?.workingDirectory ?? field('workingDirectory'),
      useProxy: managed?.useProxy ?? data.has('useProxy'),
      startCommand: managed?.startCommand ?? field('startCommand'),
      stopCommand: managed?.stopCommand ?? field('stopCommand'),
      urlMode: managed?.urlMode ?? mode,
      urls: managed?.urls ?? field('urls').split('\n').map(url => url.trim()).filter(Boolean),
      urlCommand: managed?.urlCommand ?? field('urlCommand'),
      urlPattern: managed?.urlPattern ?? field('urlPattern'),
    }
    if (!config.name || !config.startCommand) return setError('请填写服务名称和启动命令。')
    if (config.urlMode === 'fixed' && !config.urls.length) return setError('请填写至少一个固定地址。')
    if (config.urlMode === 'command' && !config.urlCommand) return setError('请填写获取链接命令。')
    setSaving(true)
    setToast(null)
    try {
      await saveService(service?.id, config)
      await onSaved()
      onClose()
    } catch (reason) {
      setError(reason instanceof ServiceError ? reason.message : '无法确认保存结果，请核对服务列表。')
      setSaving(false)
    }
  }

  return <dialog ref={dialog} className="dock-dialog nier-dialog service-editor" aria-label={title}
    onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
    <h2 className="dock-dialog__title">{title}</h2>
    <form className="nier-form" onSubmit={submit} autoComplete="off">
      <label>服务名称<input name="name" required defaultValue={service?.name} disabled={locked} /></label>
      <label>服务说明<textarea name="description" rows={2} defaultValue={service?.description} disabled={locked} /></label>
      {service?.managed && <p className="dock-dialog__hint">托管中只能修改名称和说明，停止后可修改其他配置。</p>}
      <fieldset disabled={locked || service?.managed}>
        <label>工作目录<input name="workingDirectory" defaultValue={service?.workingDirectory} placeholder="可选，填写绝对路径" /></label>
        {service?.managed
          ? <div className="service-editor-proxy">使用代理 <span className="service-proxy-value" data-enabled={service.useProxy}>{service.useProxy ? '已开启' : '已关闭'}</span></div>
          : <label className="dock-form__label">
              <input type="checkbox" name="useProxy" defaultChecked={service?.useProxy ?? false} /> 使用代理
            </label>}
        <label>启动命令<input name="startCommand" required defaultValue={service?.startCommand} placeholder="例如 start-all.bat" /></label>
        <label>停止命令<input name="stopCommand" defaultValue={service?.stopCommand} placeholder="可选" /></label>
        <p className="dock-dialog__hint">命令在服务器上通过 Windows CMD 执行，路径含空格时请用双引号包裹。未填停止命令时只能停止托管进程。</p>
        <label>地址来源<select value={mode} onChange={event => {
          const next = event.currentTarget.value
          if (isUrlMode(next)) setMode(next)
        }}>
          <option value="none">无网页</option>
          <option value="fixed">固定地址</option>
          <option value="output">从启动输出提取</option>
          <option value="command">执行命令获取</option>
        </select></label>
        {mode === 'fixed' && <label>固定地址<textarea name="urls" rows={3} required defaultValue={service?.urls.join('\n')}
          placeholder="每行一个 HTTP 或 HTTPS 地址" /></label>}
        {mode === 'command' && <label>获取链接命令<input name="urlCommand" required defaultValue={service?.urlCommand}
          placeholder="仅点击「打开」时执行" /></label>}
        {dynamic && <>
          <label>地址提取正则表达式<input name="urlPattern" defaultValue={service?.urlPattern} placeholder="可选，默认识别 HTTP 和 HTTPS 地址" /></label>
          <p className="dock-dialog__hint">从标准输出和错误输出提取地址。自定义规则取第一个捕获组，无捕获组时取完整匹配。</p>
        </>}
      </fieldset>
      {toast}
      <div className="dock-dialog__actions">
        <NierButton onClick={onClose} disabled={saving}>取消</NierButton>
        <NierButton type="submit" variant="primary" disabled={locked}>{saving ? '保存中…' : '保存'}</NierButton>
      </div>
    </form>
  </dialog>
}
