import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'

interface Props {
  position: number
  ended: boolean
  playing: boolean
  playFrom?: number
  show: (index: number, play?: boolean) => void
}

export default function CallControls({ position, ended, playing, playFrom, show }: Props) {
  return <>
    <button type="button" className="btn-ghost btn-icon" title="Previous call" aria-label="Previous call"
      disabled={position <= 0} onClick={() => show(position - 1)}><ChevronLeft size={16} /></button>
    {playFrom !== undefined && <button type="button" className="btn-secondary btn-sm"
      title={playing ? 'Pause on this call' : 'Highlight recorded calls in start order without sending requests'}
      onClick={() => show(playing ? position : playFrom, !playing)}>
      {playing ? <><Pause size={13} />Pause</> : <><Play size={13} />Play</>}
    </button>}
    <button type="button" className="btn-ghost btn-icon" title="Next call" aria-label="Next call"
      disabled={ended} onClick={() => show(position + 1)}><ChevronRight size={16} /></button>
  </>
}
