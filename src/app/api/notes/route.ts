import { NextRequest, NextResponse } from 'next/server';
import { ObjectId } from 'mongodb';
import { requireRole } from '@/lib/requireSession';
import clientPromise from '@/lib/mongodb';
import {
  DEFAULT_NOTE_PRIORITY,
  NOTE_PRIORITIES,
  STUDENT_NOTES_COLLECTION,
  STUDENT_NOTES_PAGE_ROLES,
  addDaysToDayKey,
  isNoteCategory,
  isNotePriority,
  NOTE_DUE_SOON_DAYS,
  noteCategoryOf,
  notePriorityOf,
  noteStatusOf,
  type StudentNoteDoc,
} from '@/lib/studentNotes';
import { todayDayKey } from '@/lib/intakeCalendar';

const MAX_STUDENTS = 200;

/**
 * Students that have notes, newest activity first, with each student's latest note.
 * Optional `days` limits to students noted in the last N days; `mine=1` to notes I wrote;
 * `priority=urgent|medium|low` to notes of that priority; `category=<category>`;
 * `status=open|resolved` (notes saved before statuses existed count as open);
 * `due=overdue|soon` to open notes past due, or due within NOTE_DUE_SOON_DAYS;
 * `sort=priority` puts students with the most urgent open notes first, then the
 * earliest due date, then newest activity.
 *
 * Priority and due counts cover open notes only — a resolved note needs no follow-up.
 */
export async function GET(req: NextRequest) {
  const auth = await requireRole(STUDENT_NOTES_PAGE_ROLES);
  if (!auth.ok) return auth.response;

  const searchParams = req.nextUrl.searchParams;
  const days = parseInt(searchParams.get('days') || '', 10);
  const mine = searchParams.get('mine') === '1';
  const priority = searchParams.get('priority');
  const sortByPriority = searchParams.get('sort') === 'priority';
  const category = searchParams.get('category');
  const status = searchParams.get('status');
  const due = searchParams.get('due');
  const today = todayDayKey();

  const match: Record<string, unknown> = { deletedAt: null };
  if (auth.user.role !== 'Admin' && auth.user.school) match.school = auth.user.school;
  if (Number.isFinite(days) && days > 0) {
    match.createdAt = { $gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString() };
  }
  if (mine && auth.user.email) match['createdBy.email'] = auth.user.email;
  if (isNotePriority(priority)) {
    // Notes saved before priorities existed have no field and count as the default.
    match.priority = priority === DEFAULT_NOTE_PRIORITY ? { $in: [priority, null] } : priority;
  }
  if (isNoteCategory(category)) match.category = category === 'other' ? { $in: ['other', null] } : category;
  if (status === 'resolved') match.status = 'resolved';
  if (status === 'open' || due === 'overdue' || due === 'soon') match.status = { $ne: 'resolved' };
  if (due === 'overdue') match.dueDate = { $type: 'string', $lt: today };
  if (due === 'soon') match.dueDate = { $type: 'string', $gte: today, $lte: addDaysToDayKey(today, NOTE_DUE_SOON_DAYS) };

  const isOpen = { $ne: ['$status', 'resolved'] };
  const priorityField = { $ifNull: ['$priority', DEFAULT_NOTE_PRIORITY] };
  // 0 = urgent, 1 = medium, 2 = low, so $min picks the most urgent; resolved notes rank last.
  const priorityRank = {
    $cond: [isOpen, { $indexOfArray: [[...NOTE_PRIORITIES], priorityField] }, NOTE_PRIORITIES.length],
  };
  const hasDue = { $eq: [{ $type: '$dueDate' }, 'string'] };
  const openWithDue = { $and: [isOpen, hasDue] };
  const countIf = (cond: unknown) => ({ $sum: { $cond: [cond, 1, 0] } });

  const client = await clientPromise;
  const db = client.db('student-label');
  const groups = await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION).aggregate<{
    _id: string;
    noteCount: number;
    openCount: number;
    urgentCount: number;
    mediumCount: number;
    overdueCount: number;
    nextDueDate: string | null;
    topRank: number;
    latest: StudentNoteDoc & { _id: ObjectId };
  }>([
    { $match: match },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: '$studentRef',
        noteCount: { $sum: 1 },
        openCount: countIf(isOpen),
        urgentCount: countIf({ $and: [isOpen, { $eq: [priorityField, 'urgent'] }] }),
        mediumCount: countIf({ $and: [isOpen, { $eq: [priorityField, 'medium'] }] }),
        overdueCount: countIf({ $and: [openWithDue, { $lt: ['$dueDate', today] }] }),
        // $min skips nulls, so this is the earliest open due date or null.
        nextDueDate: { $min: { $cond: [openWithDue, '$dueDate', null] } },
        topRank: { $min: priorityRank },
        latest: { $first: '$$ROOT' },
      },
    },
    // Undated students sort after dated ones within a priority.
    { $addFields: { dueSortKey: { $ifNull: ['$nextDueDate', '9999-12-31'] } } },
    {
      $sort: sortByPriority
        ? { topRank: 1, dueSortKey: 1, 'latest.createdAt': -1 }
        : { 'latest.createdAt': -1 },
    },
    { $limit: MAX_STUDENTS },
  ]).toArray();

  const ids = groups.map((g) => g._id).filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const students = await db.collection('students')
    .find({ _id: { $in: ids } })
    .project({ firstName: 1, lastName: 1, dob: 1, labelId: 1, studentId: 1, school: 1, status: 1, archived: 1 })
    .toArray();
  const byId = new Map(students.map((s) => [String(s._id), s]));

  return NextResponse.json({
    students: groups
      .filter((g) => byId.has(g._id))
      .map((g) => ({
        student: { ...byId.get(g._id), _id: g._id },
        noteCount: g.noteCount,
        openCount: g.openCount,
        urgentCount: g.urgentCount,
        mediumCount: g.mediumCount,
        overdueCount: g.overdueCount,
        nextDueDate: g.nextDueDate,
        /** Null when every matching note is resolved. */
        topPriority: NOTE_PRIORITIES[g.topRank] ?? null,
        latest: {
          _id: String(g.latest._id),
          body: g.latest.body,
          priority: notePriorityOf(g.latest),
          category: noteCategoryOf(g.latest),
          status: noteStatusOf(g.latest),
          dueDate: g.latest.dueDate ?? null,
          createdAt: g.latest.createdAt,
          createdBy: g.latest.createdBy,
        },
      })),
    truncated: groups.length >= MAX_STUDENTS,
    today,
  });
}
