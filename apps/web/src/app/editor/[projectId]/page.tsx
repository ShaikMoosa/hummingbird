import { EditorShell } from '@/components/editor/editor-shell'

export default async function EditorPage({ params }: { params: Promise<{ projectId: string }> }) {
  await params
  return <EditorShell />
}
