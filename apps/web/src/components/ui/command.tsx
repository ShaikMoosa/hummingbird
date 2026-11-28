'use client'

import {
  Command as CommandRoot,
  CommandEmpty as CommandEmptyPrimitive,
  CommandGroup as CommandGroupPrimitive,
  CommandInput as CommandInputPrimitive,
  CommandItem as CommandItemPrimitive,
  CommandList as CommandListPrimitive,
} from 'cmdk'
import { cn } from '@/lib/utils'

export function Command({ className, ...props }: React.ComponentProps<typeof CommandRoot>) {
  return <CommandRoot className={cn('flex h-full w-full flex-col overflow-hidden rounded-md bg-transparent text-foreground', className)} {...props} />
}

export function CommandInput({ className, ...props }: React.ComponentProps<typeof CommandInputPrimitive>) {
  return <CommandInputPrimitive className={cn('flex h-11 w-full border-none bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground', className)} {...props} />
}

export function CommandList({ className, ...props }: React.ComponentProps<typeof CommandListPrimitive>) {
  return <CommandListPrimitive className={cn('max-h-72 overflow-y-auto p-1', className)} {...props} />
}

export function CommandEmpty(props: React.ComponentProps<typeof CommandEmptyPrimitive>) {
  return <CommandEmptyPrimitive className="py-6 text-center text-sm text-muted-foreground" {...props} />
}

export function CommandGroup({ className, ...props }: React.ComponentProps<typeof CommandGroupPrimitive>) {
  return <CommandGroupPrimitive className={cn('px-1 py-1 text-xs text-muted-foreground', className)} {...props} />
}

export function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandItemPrimitive>) {
  return <CommandItemPrimitive className={cn('relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-2 text-sm outline-none data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground', className)} {...props} />
}
