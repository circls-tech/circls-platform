'use client';

import { type DragEvent, useRef, useState } from 'react';
import { nearestDrop, type DropPoint } from '@/lib/tier_order';
import { Button } from '@/lib/ui';

/** Our own type, so a row dropped on a text box doesn't paste anything into it. */
const DRAG_TYPE = 'application/x-circls-order';

/** Goes on the box that moves, so the whole of it is what's seen dragging. */
export const DRAG_ROW = { 'data-drag-row': '' } as const;

/**
 * Drag-to-reorder for one list: a {@link ReorderControls} grip starts a drag,
 * each row (or heading) that can take the drop spreads `target(id)`, and the
 * box around them spreads `list`, which lands a drop beside the nearest row —
 * the gaps between rows included. Only rows of the same list react, so a sub-event can't be dropped among tiers.
 * Native dragging needs a mouse; the arrows beside the grip do the same job on
 * a phone and from the keyboard.
 */
export function useDragOrder(onDrop: (dragged: string, target: string, after: boolean) => void) {
  const dragged = useRef<string | null>(null);
  const [over, setOver] = useState<DropPoint | null>(null);

  function end() {
    dragged.current = null;
    setOver(null);
  }

  /** Where the pointer would drop: beside the nearest row of this list. */
  function at(e: DragEvent<HTMLElement>): DropPoint | null {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-drop-id]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.dropId!, top: r.top, bottom: r.bottom };
    });
    return nearestDrop(rows, e.clientY);
  }

  return {
    grip: (id: string) => ({
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        dragged.current = id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(DRAG_TYPE, id);
        const row = e.currentTarget.closest('[data-drag-row]');
        if (row) e.dataTransfer.setDragImage(row, 16, 16);
      },
      onDragEnd: end,
    }),
    target: (id: string) => ({ 'data-drop-id': id }),
    list: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (dragged.current === null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const to = at(e);
        if (to?.id !== over?.id || to?.after !== over?.after) setOver(to);
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        const from = dragged.current;
        if (from === null) return;
        e.preventDefault();
        const to = at(e);
        end();
        if (to && to.id !== from) onDrop(from, to.id, to.after);
      },
    },
    /** The line showing where a row would land; '' when it isn't here. */
    line: (id: string): string =>
      over?.id !== id || dragged.current === id
        ? ''
        : over.after
          ? 'shadow-[0_4px_0_#7C5CE0]'
          : 'shadow-[0_-4px_0_#7C5CE0]',
    isOver: (id: string): boolean => over?.id === id,
  };
}

export type DragOrder = ReturnType<typeof useDragOrder>;

/** Arrows that move one place at a time, and a grip to drag by where rows are small enough to drag. */
export function ReorderControls({
  label,
  grip,
  onUp,
  onDown,
}: {
  /** What is being moved, for screen readers: "Doubles". */
  label: string;
  grip?: ReturnType<DragOrder['grip']>;
  /** Absent at that end of the list. */
  onUp?: (() => void) | undefined;
  onDown?: (() => void) | undefined;
}) {
  return (
    <span className="flex items-center gap-1">
      {grip && (
        <span
          {...grip}
          aria-hidden
          title="Drag to reorder"
          className="cursor-grab select-none rounded px-1.5 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 active:cursor-grabbing [@media(pointer:coarse)]:hidden"
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className="h-4 w-4">
            {[3, 8, 13].map((y) => (
              <g key={y}>
                <circle cx="5.5" cy={y} r="1.4" />
                <circle cx="10.5" cy={y} r="1.4" />
              </g>
            ))}
          </svg>
        </span>
      )}
      <Button type="button" variant="ghost" size="sm" aria-label={`Move ${label} up`} disabled={!onUp} onClick={onUp}>
        ↑
      </Button>
      <Button type="button" variant="ghost" size="sm" aria-label={`Move ${label} down`} disabled={!onDown} onClick={onDown}>
        ↓
      </Button>
    </span>
  );
}

/** The heading over one sub-event's tiers; dropping a tier on it puts it first there. */
export function SectionHeading({
  name,
  note,
  drag,
  id,
}: {
  name: string;
  note?: string | undefined;
  /** Absent where the order can't be changed. */
  drag?: DragOrder | undefined;
  id: string;
}) {
  return (
    <div
      {...(drag ? drag.target(id) : {})}
      className={`flex flex-wrap items-baseline gap-x-2 rounded-[var(--radius)] px-2 py-1.5 ${
        drag?.isOver(id) ? 'bg-[#EDE7FD]' : ''
      }`}
    >
      <span className="text-sm font-semibold text-slate-700">{name}</span>
      {note && <span className="text-xs text-slate-500">{note}</span>}
    </div>
  );
}
