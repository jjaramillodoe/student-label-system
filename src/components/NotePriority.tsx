'use client';

import { CalendarClock } from 'lucide-react';
import { cn, formatShortDate } from '@/lib/utils';
import {
  NOTE_CATEGORIES,
  NOTE_CATEGORY_INFO,
  NOTE_PRIORITIES,
  NOTE_PRIORITY_LABELS,
  noteDueState,
  type NoteCategory,
  type NotePriority,
} from '@/lib/studentNotes';

/** Chip style per priority. Kept in one place so the dialog, table and Notes page match. */
export const NOTE_PRIORITY_BADGE: Record<NotePriority, string> = {
  urgent: 'ui-badge-danger',
  medium: 'ui-badge-warning',
  low: 'ui-badge-muted',
};

/** Timeline dot color per priority. */
export const NOTE_PRIORITY_DOT: Record<NotePriority, string> = {
  urgent: 'bg-red-500',
  medium: 'bg-amber-400',
  low: 'bg-slate-300 dark:bg-slate-600',
};

export function NotePriorityBadge({ priority, className }: { priority: NotePriority; className?: string }) {
  return (
    <span className={cn(NOTE_PRIORITY_BADGE[priority], className)}>
      {NOTE_PRIORITY_LABELS[priority]}
    </span>
  );
}

type PickerProps = {
  value: NotePriority;
  onChange: (value: NotePriority) => void;
  disabled?: boolean;
  /** Accessible name for the group. */
  label?: string;
};

/** Three-way toggle: Urgent / Medium / Low. */
export function NotePriorityPicker({ value, onChange, disabled, label = 'Note priority' }: PickerProps) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-md border border-border p-0.5">
      {NOTE_PRIORITIES.map((p) => {
        const selected = p === value;
        return (
          <button
            key={p}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(p)}
            className={cn(
              'flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors',
              'disabled:opacity-50',
              selected ? 'bg-muted text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <span className={cn('h-2 w-2 rounded-full', NOTE_PRIORITY_DOT[p])} aria-hidden />
            {NOTE_PRIORITY_LABELS[p]}
          </button>
        );
      })}
    </div>
  );
}

/** "Due Dec 20" / "Due soon · Dec 15" / "Overdue · Dec 10". Nothing when resolved or undated. */
export function NoteDueBadge({
  dueDate,
  status,
  today,
  className,
}: {
  dueDate: string | null | undefined;
  status?: string;
  today: string;
  className?: string;
}) {
  if (!dueDate || status === 'resolved') return null;
  const state = noteDueState({ status, dueDate }, today);
  const date = formatShortDate(dueDate) || dueDate;
  const style = state === 'overdue' ? 'ui-badge-danger' : state === 'due_soon' ? 'ui-badge-warning' : 'ui-badge-muted';
  const text = state === 'overdue' ? `Overdue · ${date}` : state === 'due_soon' ? `Due soon · ${date}` : `Due ${date}`;
  return (
    <span className={cn(style, className)}>
      <CalendarClock className="h-3 w-3" aria-hidden />
      {text}
    </span>
  );
}

export function NoteCategorySelect({
  value,
  onChange,
  disabled,
  className,
  label = 'Note category',
}: {
  value: NoteCategory;
  onChange: (value: NoteCategory) => void;
  disabled?: boolean;
  className?: string;
  label?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as NoteCategory)}
      disabled={disabled}
      aria-label={label}
      className={cn('h-9 rounded-md border bg-background px-2 text-sm', className)}
    >
      {NOTE_CATEGORIES.map((c) => (
        <option key={c} value={c}>{NOTE_CATEGORY_INFO[c].label}</option>
      ))}
    </select>
  );
}
