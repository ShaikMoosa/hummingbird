export default function EditorLoading() {
  return (
    <div className="grid h-dvh grid-rows-[64px_1fr_28px] animate-pulse bg-background" aria-label="Loading editor">
      <div className="border-b border-border bg-panel" />
      <div className="grid grid-cols-[360px_1fr_280px]">
        <div className="border-r border-border bg-panel" />
        <div className="bg-stage-schematic" />
        <div className="border-l border-border bg-panel" />
      </div>
      <div className="border-t border-border bg-panel" />
    </div>
  )
}
