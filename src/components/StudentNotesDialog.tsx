'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarClock, CheckCircle2, ChevronDown, Loader2, Pencil, RotateCcw, StickyNote, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  NOTE_PRIORITY_DOT,
  NoteCategorySelect,
  NoteDueBadge,
  NotePriorityBadge,
  NotePriorityPicker,
} from '@/components/NotePriority';
import { todayDayKey } from '@/lib/intakeCalendar';
import {
  DEFAULT_NOTE_CATEGORY,
  NOTE_CATEGORY_INFO,
  NOTE_RESOLUTION_MAX_LENGTH,
  STUDENT_NOTE_MAX_LENGTH,
  suggestedDueDate,
  type NoteCategory,
  type NotePriority,
  type StudentNoteSummary,
  type StudentNoteView,
} from '@/lib/studentNotes';
import { cn } from '@/lib/utils';

export type NotesStudent = {
  _id: string;
  name: string;
};

type Props = {
  student: NotesStudent | null;
  onClose: () => void;
  /** Called after any change with the student's new note summary (count, top open priority, next due). */
  onSummaryChange?: (studentId: string, summary: StudentNoteSummary) => void;
};

/** Inline panel open under a note: resolving it or moving its due date. */
type FollowUpPanel = { noteId: string; kind: 'resolve' | 'due' } | null;

function formatNoteTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}

export default function StudentNotesDialog({ student, onClose, onSummaryChange }: Props) {
  const today = useMemo(() => todayDayKey(), []);
  const [notes, setNotes] = useState<StudentNoteView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // New note form
  const [draft, setDraft] = useState('');
  const [category, setCategory] = useState<NoteCategory>(DEFAULT_NOTE_CATEGORY);
  const [priority, setPriority] = useState<NotePriority>(NOTE_CATEGORY_INFO[DEFAULT_NOTE_CATEGORY].priority);
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);

  // Author edit
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editPriority, setEditPriority] = useState<NotePriority>('low');
  const [editCategory, setEditCategory] = useState<NoteCategory>(DEFAULT_NOTE_CATEGORY);
  const [editDue, setEditDue] = useState('');

  // Resolve / change due date
  const [panel, setPanel] = useState<FollowUpPanel>(null);
  const [resolution, setResolution] = useState('');
  const [panelDue, setPanelDue] = useState('');

  const [busyId, setBusyId] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  const studentId = student?._id;
  const openNotes = notes.filter((n) => n.status !== 'resolved');
  const resolvedNotes = notes.filter((n) => n.status === 'resolved');

  const resetForm = useCallback(() => {
    setDraft('');
    setCategory(DEFAULT_NOTE_CATEGORY);
    setPriority(NOTE_CATEGORY_INFO[DEFAULT_NOTE_CATEGORY].priority);
    setDueDate('');
  }, []);

  const load = useCallback(async (id: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/students/${id}/notes`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load notes');
      setNotes(data.notes || []);
    } catch (err) {
      setNotes([]);
      setError(err instanceof Error ? err.message : 'Could not load notes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    resetForm();
    setEditingId(null);
    setPanel(null);
    setShowResolved(false);
    if (studentId) void load(studentId);
  }, [studentId, load, resetForm]);

  /** Picking a category pre-fills its usual priority and due date; both can still be changed. */
  function pickCategory(next: NoteCategory) {
    setCategory(next);
    setPriority(NOTE_CATEGORY_INFO[next].priority);
    setDueDate(suggestedDueDate(next, today) ?? '');
  }

  /** Send a request that returns { note?, summary } and apply it. */
  async function send(
    url: string,
    init: RequestInit,
    fallbackError: string,
    apply: (note: StudentNoteView | undefined) => void,
  ): Promise<boolean> {
    if (!studentId) return false;
    setError('');
    try {
      const res = await fetch(url, init);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || fallbackError);
      apply(data.note as StudentNoteView | undefined);
      if (data.summary) onSummaryChange?.(studentId, data.summary as StudentNoteSummary);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
      return false;
    }
  }

  const json = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!studentId || !draft.trim()) return;
    setSaving(true);
    const ok = await send(
      `/api/students/${studentId}/notes`,
      json('POST', { body: draft, category, priority, dueDate: dueDate || null }),
      'Could not save note',
      (note) => { if (note) setNotes((prev) => [note, ...prev]); },
    );
    if (ok) resetForm();
    setSaving(false);
  }

  async function saveEdit(noteId: string) {
    if (!studentId || !editDraft.trim()) return;
    setBusyId(noteId);
    const ok = await send(
      `/api/students/${studentId}/notes/${noteId}`,
      json('PATCH', { body: editDraft, priority: editPriority, category: editCategory, dueDate: editDue || null }),
      'Could not update note',
      (note) => { if (note) setNotes((prev) => prev.map((n) => (n._id === noteId ? note : n))); },
    );
    if (ok) setEditingId(null);
    setBusyId(null);
  }

  async function followUp(noteId: string, body: Record<string, unknown>, fallbackError: string) {
    if (!studentId) return;
    setBusyId(noteId);
    const ok = await send(
      `/api/students/${studentId}/notes/${noteId}/follow-up`,
      json('PATCH', body),
      fallbackError,
      (note) => { if (note) setNotes((prev) => prev.map((n) => (n._id === noteId ? note : n))); },
    );
    if (ok) setPanel(null);
    setBusyId(null);
  }

  async function deleteNote(noteId: string) {
    if (!studentId) return;
    if (!window.confirm('Delete this note? It will be hidden from the timeline but kept in the audit log.')) return;
    setBusyId(noteId);
    await send(
      `/api/students/${studentId}/notes/${noteId}`,
      { method: 'DELETE' },
      'Could not delete note',
      () => setNotes((prev) => prev.filter((n) => n._id !== noteId)),
    );
    setBusyId(null);
  }

  function openPanel(note: StudentNoteView, kind: 'resolve' | 'due') {
    setEditingId(null);
    setPanel({ noteId: note._id, kind });
    setResolution('');
    setPanelDue(note.dueDate ?? '');
  }

  function renderNote(note: StudentNoteView) {
    const resolved = note.status === 'resolved';
    const busy = busyId === note._id;
    const editing = editingId === note._id;
    const activePanel = panel?.noteId === note._id ? panel.kind : null;

    return (
      <li key={note._id} className={cn('ml-4', resolved && 'opacity-70')}>
        <span
          className={cn(
            'absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full border-2 border-background',
            resolved ? 'bg-emerald-500' : NOTE_PRIORITY_DOT[note.priority],
          )}
        />
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1">
              {resolved
                ? <span className="ui-badge-success"><CheckCircle2 className="h-3 w-3" />Resolved</span>
                : <NotePriorityBadge priority={note.priority} />}
              <span className="ui-badge-muted">{NOTE_CATEGORY_INFO[note.category].label}</span>
              <NoteDueBadge dueDate={note.dueDate} status={note.status} today={today} />
            </div>
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {note.createdBy?.name || note.createdBy?.email}
              </span>
              {note.createdBy?.role ? ` · ${note.createdBy.role}` : ''}
              {' · '}
              {formatNoteTime(note.createdAt)}
              {note.editedAt ? ' · edited' : ''}
            </p>
          </div>
          {!editing && !activePanel && (
            <div className="flex shrink-0 gap-1">
              {note.canResolve && !resolved && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0 text-emerald-600"
                    aria-label="Resolve note"
                    title="Resolve"
                    onClick={() => openPanel(note, 'resolve')}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 w-7 p-0"
                    aria-label="Change due date"
                    title="Change due date"
                    onClick={() => openPanel(note, 'due')}
                  >
                    <CalendarClock className="h-3.5 w-3.5" />
                  </Button>
                </>
              )}
              {note.canResolve && resolved && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0"
                  aria-label="Reopen note"
                  title="Reopen"
                  disabled={busy}
                  onClick={() => void followUp(note._id, { status: 'open' }, 'Could not reopen note')}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              )}
              {note.canEdit && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0"
                  aria-label="Edit note"
                  title="Edit"
                  onClick={() => {
                    setPanel(null);
                    setEditingId(note._id);
                    setEditDraft(note.body);
                    setEditPriority(note.priority);
                    setEditCategory(note.category);
                    setEditDue(note.dueDate ?? '');
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              )}
              {note.canDelete && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-7 p-0 text-destructive"
                  aria-label="Delete note"
                  title="Delete"
                  disabled={busy}
                  onClick={() => void deleteNote(note._id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )}
        </div>

        {editing ? (
          <div className="mt-2 space-y-2">
            <Textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              maxLength={STUDENT_NOTE_MAX_LENGTH}
              rows={3}
              aria-label="Edit note"
            />
            <div className="flex flex-wrap items-center gap-2">
              <NoteCategorySelect value={editCategory} onChange={setEditCategory} disabled={busy} label="Edit note category" />
              <NotePriorityPicker value={editPriority} onChange={setEditPriority} disabled={busy} label="Edit note priority" />
              <Input
                type="date"
                value={editDue}
                onChange={(e) => setEditDue(e.target.value)}
                className="h-9 w-40"
                aria-label="Edit due date"
                disabled={busy}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" onClick={() => setEditingId(null)}>Cancel</Button>
              <Button size="sm" disabled={busy || !editDraft.trim()} onClick={() => void saveEdit(note._id)}>
                Save
              </Button>
            </div>
          </div>
        ) : (
          <p className="mt-1 text-sm whitespace-pre-wrap break-words">{note.body}</p>
        )}

        {resolved && (
          <p className="mt-1 text-xs text-muted-foreground">
            Resolved by {note.resolvedBy?.name || note.resolvedBy?.email || 'staff'}
            {note.resolvedAt ? ` · ${formatNoteTime(note.resolvedAt)}` : ''}
            {note.resolution ? ` — ${note.resolution}` : ''}
          </p>
        )}

        {activePanel === 'resolve' && (
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void followUp(note._id, { status: 'resolved', resolution }, 'Could not resolve note');
            }}
          >
            <Input
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
              maxLength={NOTE_RESOLUTION_MAX_LENGTH}
              placeholder="How was it resolved? (optional) e.g. Returned to drawer 3"
              className="h-9 flex-1 min-w-[14rem]"
              aria-label="Resolution"
              autoFocus
            />
            <Button type="button" size="sm" variant="outline" onClick={() => setPanel(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy} className="gap-1.5">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Resolve
            </Button>
          </form>
        )}

        {activePanel === 'due' && (
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void followUp(note._id, { dueDate: panelDue || null }, 'Could not change due date');
            }}
          >
            <Input
              type="date"
              value={panelDue}
              onChange={(e) => setPanelDue(e.target.value)}
              className="h-9 w-40"
              aria-label="New due date"
              autoFocus
            />
            <span className="text-xs text-muted-foreground flex-1">Leave empty to remove the due date.</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setPanel(null)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy}>Save</Button>
          </form>
        )}
      </li>
    );
  }

  return (
    <Dialog open={Boolean(student)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <StickyNote className="h-5 w-5 text-amber-500" />
            Notes · {student?.name}
          </DialogTitle>
          <DialogDescription>
            A timeline of staff notes on this student. No SSN or medical details.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={addNote} className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <NoteCategorySelect value={category} onChange={pickCategory} disabled={saving} className="flex-1 min-w-[12rem]" />
            <Input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="h-9 w-40"
              aria-label="Due date (optional)"
              title="Due date (optional)"
              disabled={saving}
            />
          </div>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={NOTE_CATEGORY_INFO[category].example}
            maxLength={STUDENT_NOTE_MAX_LENGTH}
            rows={3}
            aria-label="New note"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <NotePriorityPicker value={priority} onChange={setPriority} disabled={saving} />
            <Button type="submit" size="sm" disabled={saving || !draft.trim()} className="gap-2">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Add note
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {draft.length}/{STUDENT_NOTE_MAX_LENGTH} · Say why the folder was pulled and who has it.
            You can edit your note for 24 hours; anyone can resolve it.
          </p>
        </form>

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {loading ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading notes…
          </p>
        ) : notes.length === 0 ? (
          <p className="text-sm text-muted-foreground">No notes yet.</p>
        ) : (
          <div className="space-y-4">
            {openNotes.length > 0 ? (
              <ol className="relative border-l border-border ml-2 space-y-4">
                {openNotes.map(renderNote)}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">No open notes — everything is resolved.</p>
            )}

            {resolvedNotes.length > 0 && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => setShowResolved((v) => !v)}
                  className="flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                  aria-expanded={showResolved}
                >
                  <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', !showResolved && '-rotate-90')} />
                  Resolved ({resolvedNotes.length})
                </button>
                {showResolved && (
                  <ol className="relative border-l border-border ml-2 space-y-4">
                    {resolvedNotes.map(renderNote)}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
