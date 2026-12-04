import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { EditorProvider, useEditor } from '../../apps/web/src/components/editor/editor-provider'
import { ModelStage } from '../../apps/web/src/components/editor/stages/model-stage'

// Keep the scene and controls real; replace only the unavailable WebGL renderer.
vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>()
  return {
    ...actual,
    WebGLRenderer: class {
      domElement = document.createElement('canvas')
      shadowMap = { enabled: false }
      setPixelRatio() {}
      setSize() {}
      render() {}
      dispose() {}
    },
  }
})

function ModelPreview({ mode }: { mode: '3d' | 'mech' }) {
  const { dispatch } = useEditor()
  return (
    <>
      <button onClick={() => dispatch({ type: 'REFRESH_PREVIEW' })}>Refresh preview</button>
      <button onClick={() => dispatch({ type: 'SET_ZOOM', zoom: 125 })}>Change zoom</button>
      <ModelStage mode={mode} />
    </>
  )
}

function renderModel(mode: '3d' | 'mech') {
  const urls: string[] = []
  vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((url) => { urls.push(url) })
  vi.stubGlobal('WebGLRenderingContext', vi.fn())
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    project: 'reference',
    engine: { available: true },
    kicad: { available: true, version: '10.0.8' },
    files: { plan: true, schematic: true, pcb: true },
  })))
  const user = userEvent.setup()
  const view = render(
    <EditorProvider projectId="reference">
      <ModelPreview mode={mode} />
    </EditorProvider>,
  )
  return { ...view, urls, user }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('model preview requests', () => {
  for (const mode of ['3d', 'mech'] as const) {
    it(`loads the ${mode} board through the project preview API`, () => {
      const { urls, unmount } = renderModel(mode)

      expect(urls).toEqual(['/api/previews/board.glb?project=reference&v=0'])
      unmount()
    })

    it(`reloads the open ${mode} board only when its preview revision changes`, async () => {
      const { urls, user, container, unmount } = renderModel(mode)
      expect(urls).toHaveLength(1)

      await user.click(screen.getByRole('button', { name: 'Change zoom' }))
      expect(urls).toHaveLength(1)

      await user.click(screen.getByRole('button', { name: 'Refresh preview' }))
      expect(urls).toHaveLength(2)
      expect(urls).toEqual([
        '/api/previews/board.glb?project=reference&v=0',
        '/api/previews/board.glb?project=reference&v=1',
      ])

      await user.click(screen.getByRole('button', { name: 'Refresh preview' }))
      expect(urls).toEqual([
        '/api/previews/board.glb?project=reference&v=0',
        '/api/previews/board.glb?project=reference&v=1',
        '/api/previews/board.glb?project=reference&v=2',
      ])
      expect(container.querySelectorAll('canvas')).toHaveLength(1)
      unmount()
      expect(container.querySelectorAll('canvas')).toHaveLength(0)
    })
  }
})
