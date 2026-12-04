'use client'

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Box, Layers3, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useEditor } from '../editor-provider'

export function ModelStage({ mode }: { mode: '3d' | 'mech' }) {
  const { state } = useEditor()
  const mountRef = useRef<HTMLDivElement>(null)
  const [exploded, setExploded] = useState(false)
  const [shading, setShading] = useState<'engineering' | 'assembly' | 'render'>('assembly')

  useEffect(() => {
    if (!('WebGLRenderingContext' in window) || !mountRef.current) return
    const mount = mountRef.current
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#111317')
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000)
    camera.position.set(60, 45, 60)

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.shadowMap.enabled = true
    mount.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.target.set(0, 0, 0)

    scene.add(new THREE.HemisphereLight(0xffffff, 0x222222, 2.5))
    const key = new THREE.DirectionalLight(0xffffff, 3)
    key.position.set(30, 60, 20)
    key.castShadow = true
    scene.add(key)

    const grid = new THREE.GridHelper(100, 20, 0x3b3b42, 0x222228)
    scene.add(grid)

    let model: THREE.Group | null = null
    const loader = new GLTFLoader()
    loader.load(`/api/previews/board.glb?project=reference&v=${state.previewRevision}`, (gltf) => {
      model = gltf.scene
      const box = new THREE.Box3().setFromObject(model)
      const size = box.getSize(new THREE.Vector3())
      const center = box.getCenter(new THREE.Vector3())
      model.position.sub(center)
      const scale = 45 / Math.max(size.x, size.y, size.z)
      model.scale.setScalar(scale)
      model.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true
          child.receiveShadow = true
        }
      })
      scene.add(model)
    }, undefined, () => {})

    const resize = () => {
      const width = mount.clientWidth
      const height = mount.clientHeight
      renderer.setSize(width, height)
      camera.aspect = width / Math.max(height, 1)
      camera.updateProjectionMatrix()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(mount)

    let frame = 0
    const animate = () => {
      frame = requestAnimationFrame(animate)
      controls.update()
      renderer.render(scene, camera)
    }
    animate()

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      controls.dispose()
      renderer.dispose()
      mount.removeChild(renderer.domElement)
    }
  }, [exploded, shading, state.previewRevision])

  return (
    <section className="relative h-full bg-stage-3d-rim" aria-label={mode === '3d' ? '3D board' : 'Product assembly'}>
      <div className="absolute left-4 top-4 z-10">
        <h2 className="font-serif text-xl text-foreground">{mode === '3d' ? '3D board' : 'Product assembly'}</h2>
        <p className="text-xs text-muted-foreground">Drag to orbit · scroll to zoom</p>
      </div>
      <div ref={mountRef} className="h-full w-full" />
      <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-panel/95 p-1 shadow-md">
        <Button variant="ghost" size="sm" className={cn(shading === 'engineering' && 'bg-imaan/15 text-imaan')} onClick={() => setShading('engineering')}><Layers3 className="size-3.5" />Engineering</Button>
        <Button variant="ghost" size="sm" className={cn(shading === 'assembly' && 'bg-imaan/15 text-imaan')} onClick={() => setShading('assembly')}><Box className="size-3.5" />Assembly</Button>
        <Button variant="ghost" size="sm" className={cn(shading === 'render' && 'bg-imaan/15 text-imaan')} onClick={() => setShading('render')}><Sun className="size-3.5" />Render</Button>
        {mode === 'mech' && <Button variant="ghost" size="sm" className={cn(exploded && 'bg-imaan/15 text-imaan')} onClick={() => setExploded((value) => !value)}>Explode</Button>}
      </div>
    </section>
  )
}
