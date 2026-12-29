import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronRight, Folder } from 'lucide-react'
import type { HurlTestFile } from '../../api/client'
import { useTestRuns } from '../../store/testRunContext'
import { SearchField } from '../Workspace'
import { TestStatus } from './TestDashboard'
import { selectTests, testLink } from './suite'
import { groupByDir } from './types'

export default function TestFileSidebar({ files, selectedPath }: { files: HurlTestFile[]; selectedPath: string }) {
  const { running } = useTestRuns()
  const [filter, setFilter] = useState('')
  const [closed, setClosed] = useState<string[]>([])
  const groups = groupByDir(selectTests(files, 'all', filter))
  return <aside className="test-rail">
    <SearchField label="Find a test" value={filter} onChange={setFilter} />
    <div className="overflow-y-auto flex-1">
      {Array.from(groups.entries()).map(([dir, items]) => {
        const expanded = !closed.includes(dir)
        return <section key={dir}>
          <button type="button" className="test-folder" aria-expanded={expanded}
            onClick={() => setClosed(expanded ? [...closed, dir] : closed.filter(d => d !== dir))}>
            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<Folder size={14} />
            <span className="truncate" title={dir}>{dir}</span>
          </button>
          {expanded && items.map(file => <Link key={file.path} to={testLink(file.path)} title={file.path}
            aria-current={file.path === selectedPath ? 'page' : undefined}>
            <TestStatus file={file} active={file.path === running} iconOnly />
            <span className="truncate">{file.name}</span>
          </Link>)}
        </section>
      })}
      {!groups.size && <p className="text-center text-slate-500 p-3 text-xs">No matching files</p>}
    </div>
  </aside>
}
