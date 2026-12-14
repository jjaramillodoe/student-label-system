/** Shared server-side loading for the single-note API routes. */
import { NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import clientPromise from '@/lib/mongodb';
import type { SessionUser } from '@/lib/requireSession';
import { STUDENT_NOTES_COLLECTION, type StudentNoteDoc } from '@/lib/studentNotes';

/** Load a visible note on a student, checking that the user's school may see it. */
export async function loadNote(id: string, noteId: string, user: SessionUser) {
  if (!ObjectId.isValid(id) || !ObjectId.isValid(noteId)) {
    return { error: NextResponse.json({ error: 'Invalid ID' }, { status: 400 }) } as const;
  }
  const client = await clientPromise;
  const db = client.db('student-label');
  const note = await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION).findOne({
    _id: new ObjectId(noteId),
    studentRef: id,
    deletedAt: null,
  });
  if (!note) {
    return { error: NextResponse.json({ error: 'Note not found' }, { status: 404 }) } as const;
  }
  if (user.role !== 'Admin' && user.school && note.school !== user.school) {
    return { error: NextResponse.json({ error: 'Forbidden — note is outside your school' }, { status: 403 }) } as const;
  }
  return { db, note } as const;
}
