import { NextRequest, NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { requireRole } from '@/lib/requireSession';
import { loadNote } from '@/lib/studentNoteRoute';
import { todayDayKey } from '@/lib/intakeCalendar';
import { escalationMarksToClear } from '@/lib/noteEscalation';
import {
  STUDENT_NOTES_COLLECTION,
  STUDENT_NOTE_ROLES,
  canDeleteNote,
  canEditNote,
  noteCategoryOf,
  notePriorityOf,
  refreshStudentNoteSummary,
  toStudentNoteView,
  validateDueDate,
  validateNoteBody,
  validateNoteCategory,
  validateNotePriority,
  type StudentNoteDoc,
} from '@/lib/studentNotes';

/** Author edit, within 24 hours: text, priority, category and due date. Omitted fields keep their value. */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> },
) {
  const auth = await requireRole(STUDENT_NOTE_ROLES);
  if (!auth.ok) return auth.response;

  const { id, noteId } = await params;
  const loaded = await loadNote(id, noteId, auth.user);
  if ('error' in loaded) return loaded.error;
  const { db, note } = loaded;

  if (!canEditNote(note, auth.user.email)) {
    return NextResponse.json(
      { error: 'Only the author can edit a note, within 24 hours of saving it' },
      { status: 403 },
    );
  }

  const payload = await req.json().catch(() => ({})) as {
    body?: unknown;
    priority?: unknown;
    category?: unknown;
    dueDate?: unknown;
  };
  const validated = validateNoteBody(payload.body);
  if ('error' in validated) {
    return NextResponse.json({ error: validated.error }, { status: 400 });
  }
  const previousPriority = notePriorityOf(note);
  const priorityCheck = payload.priority === undefined
    ? { priority: previousPriority }
    : validateNotePriority(payload.priority);
  if ('error' in priorityCheck) {
    return NextResponse.json({ error: priorityCheck.error }, { status: 400 });
  }
  const previousCategory = noteCategoryOf(note);
  const categoryCheck = payload.category === undefined
    ? { category: previousCategory }
    : validateNoteCategory(payload.category);
  if ('error' in categoryCheck) {
    return NextResponse.json({ error: categoryCheck.error }, { status: 400 });
  }
  const previousDueDate = note.dueDate ?? null;
  const dueCheck = payload.dueDate === undefined
    ? { dueDate: previousDueDate }
    : validateDueDate(payload.dueDate, todayDayKey());
  if ('error' in dueCheck) {
    return NextResponse.json({ error: dueCheck.error }, { status: 400 });
  }

  const now = new Date().toISOString();
  const changes = {
    body: validated.body,
    priority: priorityCheck.priority,
    category: categoryCheck.category,
    dueDate: dueCheck.dueDate,
    editedAt: now,
  };
  // A new priority or due date re-arms the matching escalation emails.
  const clearMarks = escalationMarksToClear(note, changes);
  await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION).updateOne(
    { _id: note._id },
    clearMarks.length
      ? { $set: changes, $unset: Object.fromEntries(clearMarks.map((k) => [k, ''])) }
      : { $set: changes },
  );

  const [summary] = await Promise.all([
    refreshStudentNoteSummary(db, new ObjectId(id)),
    db.collection('audit_logs').insertOne({
      action: 'Edit Student Note',
      student: [{ _id: id }],
      noteId,
      previousBody: note.body,
      previousPriority,
      previousCategory,
      previousDueDate,
      priority: changes.priority,
      category: changes.category,
      dueDate: changes.dueDate,
      time: now,
      user: { name: auth.user.name, email: auth.user.email, role: auth.user.role, school: auth.user.school },
    }),
  ]);

  return NextResponse.json({
    note: toStudentNoteView({ ...note, ...changes }, auth.user),
    summary,
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; noteId: string }> },
) {
  const auth = await requireRole(STUDENT_NOTE_ROLES);
  if (!auth.ok) return auth.response;

  const { id, noteId } = await params;
  const loaded = await loadNote(id, noteId, auth.user);
  if ('error' in loaded) return loaded.error;
  const { db, note } = loaded;

  if (!canDeleteNote(note, auth.user.email, auth.user.role)) {
    return NextResponse.json(
      { error: 'Only the author or an Admin can delete a note' },
      { status: 403 },
    );
  }

  const now = new Date().toISOString();
  const actor = { email: auth.user.email || '', name: auth.user.name ?? null, role: auth.user.role };
  // Hide rather than erase, so the audit trail keeps the original text.
  await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION).updateOne(
    { _id: note._id },
    { $set: { deletedAt: now, deletedBy: actor } },
  );

  const [summary] = await Promise.all([
    refreshStudentNoteSummary(db, new ObjectId(id)),
    db.collection('audit_logs').insertOne({
      action: 'Delete Student Note',
      student: [{ _id: id }],
      noteId,
      time: now,
      user: { ...actor, school: auth.user.school },
    }),
  ]);

  return NextResponse.json({ ok: true, summary });
}
