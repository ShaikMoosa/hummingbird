'use client'

import { useState } from 'react'
import { FlipHorizontal2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useEditor } from '../editor-provider'

export function PcbStage() {
  const { state } = useEditor()
  const [back, setBack] = useState(false)
  return (
    <div className="relative h-full overflow-hidden bg-stage-pcb">
      <div className="absolute left-3 top-3 z-10">
        <Button variant="outline" size="sm" onClick={() => setBack((value) => !value)}><FlipHorizontal2 className="size-3.5" />{back ? 'Front' : 'Back'}</Button>
      </div>
      <div className="absolute inset-0 grid place-items-center p-10">
        <img
          src={`${back ? '/api/previews/pcb-back.svg' : '/api/previews/pcb-front.svg'}?project=reference&v=${state.previewRevision}`}
          alt={back ? 'PCB back' : 'PCB front'}
          className="max-h-full max-w-full select-none object-contain transition-transform duration-150 ease-out-soft"
          style={{ transform: `scale(${state.zoom / 100})` }}
        />
      </div>
    </div>
  )
}
