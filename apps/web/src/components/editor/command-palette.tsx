'use client'

import { useEffect } from 'react'
import { Command } from '@/components/ui/command'
import { CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useEditor } from './editor-provider'
import type { EditorTab } from '@/types/editor'

export function CommandPalette() {
  const { state, dispatch, runErc, runDrc, regenerateSchematic, startBuild } = useEditor()

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        dispatch({ type: 'OPEN_DIALOG', dialog: 'commands' })
      }
      if (event.key === 'Escape') dispatch({ type: 'CLOSE_DIALOG' })
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [dispatch])

  const run = (action: () => void) => {
    action()
    dispatch({ type: 'CLOSE_DIALOG' })
  }

  const go = (tab: EditorTab) => run(() => dispatch({ type: 'SET_TAB', tab }))

  return (
    <Dialog open={state.dialog === 'commands'} onOpenChange={(open) => !open && dispatch({ type: 'CLOSE_DIALOG' })}>
      <DialogContent className="max-w-xl p-0">
        <DialogTitle className="sr-only">Commands</DialogTitle>
        <DialogDescription className="sr-only">Search every editor command.</DialogDescription>
        <Command>
          <CommandInput placeholder="Type a command or search…" />
          <CommandList>
            <CommandEmpty>No commands found.</CommandEmpty>
            <CommandGroup heading="Views">
              <CommandItem onSelect={() => go('schematic')}>Go to schematic</CommandItem>
              <CommandItem onSelect={() => go('pcb')}>Go to PCB</CommandItem>
              <CommandItem onSelect={() => go('3d')}>Go to 3D</CommandItem>
              <CommandItem onSelect={() => go('mech')}>Go to product view</CommandItem>
              <CommandItem onSelect={() => go('code')}>Go to code</CommandItem>
            </CommandGroup>
            <CommandGroup heading="Workspace">
              <CommandItem onSelect={() => run(() => dispatch({ type: 'SET_ZOOM', zoom: state.zoom + 25 }))}>Zoom in</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'SET_ZOOM', zoom: state.zoom - 25 }))}>Zoom out</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'SET_ZOOM', zoom: 100 }))}>Zoom to fit</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'TOGGLE_GRID' }))}>Toggle grid</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'TOGGLE_MARKERS' }))}>Toggle markers</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'TOGGLE_IMAAN' }))}>Toggle Imaan panel</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'TOGGLE_INSPECTOR' }))}>Toggle inspector</CommandItem>
            </CommandGroup>
            <CommandGroup heading="Project">
              <CommandItem onSelect={() => run(() => dispatch({ type: 'OPEN_DIALOG', dialog: 'share' }))}>Share project</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'OPEN_DIALOG', dialog: 'download' }))}>Download files</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'OPEN_DIALOG', dialog: 'history' }))}>History</CommandItem>
              <CommandItem onSelect={() => run(() => dispatch({ type: 'OPEN_DIALOG', dialog: 'shortcuts' }))}>Keyboard shortcuts</CommandItem>
            </CommandGroup>
            <CommandGroup heading="Engine">
              <CommandItem disabled={state.operation !== null} onSelect={() => run(() => void runErc())}>Run ERC</CommandItem>
              <CommandItem disabled={state.operation !== null} onSelect={() => run(() => void runDrc())}>Run DRC</CommandItem>
              <CommandItem disabled={state.operation !== null} onSelect={() => run(() => void regenerateSchematic())}>Regenerate schematic</CommandItem>
              <CommandItem disabled={state.operation !== null} onSelect={() => run(() => void startBuild())}>Build and route board</CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
