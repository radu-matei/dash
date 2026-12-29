import { Braces, ChevronRight, Lock } from 'lucide-react'
import type { AppInfo, OverviewVariable } from '../../api/client'
import OverviewList from './OverviewList'
import { variableValue, type Selection } from './model'

const sources: Record<Exclude<OverviewVariable['source'], 'spin.toml'>, string> = {
  '.env': '.env', SPIN_VARIABLE: 'Environment', '--variable': 'CLI',
}

export default function Variables({ app, onSelect }: { app: AppInfo; onSelect: (selection: Selection) => void }) {
  const values = new Map(app.overviewVariables?.map(v => [v.key, v]))
  return (
    <OverviewList title="Application variables" icon={Braces} items={app.variableKeys} name={key => key}>
      {key => {
        const entry = values.get(key)
        const value = entry ? variableValue(entry) : 'Inspect'
        return (
          <button type="button" className="overview-row variable-row" key={key}
            onClick={() => onSelect({ kind: 'variable', varName: key })}>
            <span className="min-w-0">
              <strong className="truncate font-mono" title={key}>{key}</strong>
              {entry && <small>{entry.value == null && !entry.secret ? 'No value set' : entry.source === 'spin.toml' ? app.manifest || 'spin.toml' : sources[entry.source]}</small>}
            </span>
            {entry?.secret
              ? <span className="inline-flex items-center gap-1 text-slate-500 text-xs"><Lock size={12} />Secret</span>
              : <code className="variable-value" title={value}>{value}</code>}
            <ChevronRight className="text-slate-400" size={15} />
          </button>
        )
      }}
    </OverviewList>
  )
}
