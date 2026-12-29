import InspectorHeader from './InspectorHeader'
import { useState } from 'react'
import { ClipboardList } from 'lucide-react'
import CopyButton from '../CopyButton'
import { formatBrief, type AgentSnapshot } from './context'

export default function AgentContext({ data, close }: { data: AgentSnapshot; close: () => void }) {
  const [json, setJson] = useState(false)
  const content = json ? JSON.stringify(data, null, 2) : formatBrief(data)
  return <>
    <InspectorHeader title="Agent context" icon={<ClipboardList size={20} />} close={close} closeLabel="Close preview">
      Spin app snapshot and dashboard API guide
    </InspectorHeader>
    <div className="p-5 max-sm:p-3 flex flex-col gap-4 min-h-0 flex-1 overflow-y-auto">
      <p className="text-sm text-slate-600">
        Both formats include read-only API queries{data.guide.dashboard
          ? <> for <code className="text-teal-800">{data.guide.dashboard}</code></>
          : <> for the agent to run on the dashboard host</>}.
        {' '}JSON adds navigation links and detailed call data. Variable values, request URLs, payloads and logs are omitted.
      </p>
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="tab-group" role="group" aria-label="Context format">
          {['Brief', 'JSON'].map(label => {
            const active = json === (label === 'JSON')
            return <button key={label} aria-pressed={active} onClick={() => setJson(label === 'JSON')}
              className={'tab' + (active ? ' tab-active' : '')}>{label}</button>
          })}
        </div>
        <CopyButton key={String(json)} text={content} label="Copy context" showLabel />
      </div>
      <pre key={String(json)} tabIndex={0} aria-label="Context preview"
        className="min-h-40 flex-1 text-xs leading-relaxed p-4 bg-slate-50 border border-slate-200 rounded-xl whitespace-pre-wrap break-words overflow-auto">{content}</pre>
    </div>
  </>
}
