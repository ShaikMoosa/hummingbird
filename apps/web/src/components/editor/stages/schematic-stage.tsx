'use client'

import { useEditor } from '../editor-provider'

export function SchematicStage() {
  const { state } = useEditor()
  return (
    <div className="relative h-full overflow-hidden bg-stage-schematic">
      <div className="absolute inset-0 grid place-items-center p-10">
        <img
          src={`/api/previews/schematic.svg?project=reference&v=${state.previewRevision}`}
          alt="ATtiny85 USB-C RGB LED Bar schematic"
          className="max-h-full max-w-full select-none object-contain shadow-sm transition-transform duration-150 ease-out-soft"
          style={{ transform: `scale(${state.zoom / 100})` }}
        />
      </div>
    </div>
  )
}
