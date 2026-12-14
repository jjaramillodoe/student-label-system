import { NextRequest, NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { requireRole } from '@/lib/requireSession';
import { loadNote } from '@/lib/studentNoteRoute';
import { todayDayKey } from '@/lib/intakeCalendar';
import { escalationMarksToClear } from '@/lib/noteEscalation';
import {
  STUDENT_NOTES_COLLECTION,
  STUDENT_NOTE_ROLES,
  noteStatusOf,
  refreshStudentNoteSummary,
  toStudentNoteView,
  validateDueDate,
  validateResolution,
  type StudentNoteDoc,
} from '@/lib/studentNotes';

/**
 * Follow-up on a note: resolve it, reopen it, or move its due date.
 * Any staff member who can see the note may do this at any time — the person who
 * returns a folder is often not the one who pulled it. Every change is audit-logged.
 *
 * Body: { status?: 'open' | 'resolved', resolution?: string, dueDate?: 'YYYY-MM-DD' | null }
 */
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

  const payload = await req.json().catch(() => ({})) as {
    status?: unknown;
    resolution?: unknown;
    dueDate?: unknown;
  };

  if (payload.status !== undefined && payload.status !== 'open' && payload.status !== 'resolved') {
    return NextResponse.json({ error: "Status must be 'open' or 'resolved'" }, { status: 400 });
  }
  const resolutionCheck = validateResolution(payload.resolution);
  if ('error' in resolutionCheck) {
    return NextResponse.json({ error: resolutionCheck.error }, { status: 400 });
  }
  const dueCheck = payload.dueDate === undefined ? null : validateDueDate(payload.dueDate, todayDayKey());
  if (dueCheck && 'error' in dueCheck) {
    return NextResponse.json({ error: dueCheck.error }, { status: 400 });
  }
  if (payload.status === undefined && !dueCheck) {
    return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });
  }

  const now = new Date().toISOString();
  const actor = { email: auth.user.email || '', name: auth.user.name ?? null, role: auth.user.role };
  const previousStatus = noteStatusOf(note);
  const changes: Partial<StudentNoteDoc> = {};

  if (payload.status === 'resolved') {
    changes.status = 'resolved';
    changes.resolvedAt = now;
    changes.resolvedBy = actor;
    changes.resolution = resolutionCheck.resolution;
  } else if (payload.status === 'open') {
    changes.status = 'open';
    changes.resolvedAt = null;
    changes.resolvedBy = null;
    changes.resolution = null;
  }
  if (dueCheck) changes.dueDate = dueCheck.dueDate;

  // Moving the due date or reopening lets the matching escalation emails go out again.
  const clearMarks = escalationMarksToClear(note, { ...note, ...changes });
  await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION).updateOne(
    { _id: note._id },
    clearMarks.length
      ? { $set: changes, $unset: Object.fromEntries(clearMarks.map((k) => [k, ''])) }
      : { $set: changes },
  );

  const action = payload.status === 'resolved' && previousStatus !== 'resolved'
    ? 'Resolve Student Note'
    : payload.status === 'open' && previousStatus === 'resolved'
      ? 'Reopen Student Note'
      : 'Update Student Note Follow-up';

  const [summary] = await Promise.all([
    refreshStudentNoteSummary(db, new ObjectId(id)),
    db.collection('audit_logs').insertOne({
      action,
      student: [{ _id: id }],
      noteId,
      previousStatus,
      previousDueDate: note.dueDate ?? null,
      ...changes,
      time: now,
      user: { ...actor, school: auth.user.school },
    }),
  ]);

  return NextResponse.json({
    note: toStudentNoteView({ ...note, ...changes }, auth.user),
    summary,
  });
}
