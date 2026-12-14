/**
 * Student notes — a per-student timeline of staff notes (e.g. "folder pulled for audit").
 * Stored in their own collection so a student can have any number of notes and the
 * Student Notes page can query across students. Deleted notes are hidden, not erased.
 */
import type { Db, ObjectId } from 'mongodb';

export const STUDENT_NOTES_COLLECTION = 'student_notes';

/** Roles that can read and write notes on a student. */
export const STUDENT_NOTE_ROLES = ['Admin', 'Data Lead', 'Data Member'] as const;

/** Roles that can open the cross-student Student Notes page. */
export const STUDENT_NOTES_PAGE_ROLES = ['Admin', 'Data Lead'] as const;

export const STUDENT_NOTE_MAX_LENGTH = 1000;

/** Authors can edit their own note for this long after saving it. */
export const STUDENT_NOTE_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** How urgently a note needs follow-up. Highest first. */
export const NOTE_PRIORITIES = ['urgent', 'medium', 'low'] as const;
export type NotePriority = (typeof NOTE_PRIORITIES)[number];

/** Notes saved before priorities existed count as low. */
export const DEFAULT_NOTE_PRIORITY: NotePriority = 'low';

export const NOTE_PRIORITY_LABELS: Record<NotePriority, string> = {
  urgent: 'Urgent',
  medium: 'Medium',
  low: 'Low',
};

export function isNotePriority(value: unknown): value is NotePriority {
  return typeof value === 'string' && (NOTE_PRIORITIES as readonly string[]).includes(value);
}

/** A stored note's priority, treating a missing or unknown value as the default. */
export function notePriorityOf(note: { priority?: unknown }): NotePriority {
  return isNotePriority(note.priority) ? note.priority : DEFAULT_NOTE_PRIORITY;
}

/** Validate a priority from a request. Missing means the default. */
export function validateNotePriority(input: unknown): { priority: NotePriority } | { error: string } {
  if (input === undefined || input === null || input === '') return { priority: DEFAULT_NOTE_PRIORITY };
  if (isNotePriority(input)) return { priority: input };
  return { error: `Priority must be one of: ${NOTE_PRIORITIES.join(', ')}` };
}

/** The most urgent priority among the given open notes, or null when none are open. */
export function topNotePriority(
  notes: ReadonlyArray<{ priority?: unknown; status?: unknown }>,
): NotePriority | null {
  let best: number | null = null;
  for (const note of notes) {
    if (note.status === 'resolved') continue;
    const rank = NOTE_PRIORITIES.indexOf(notePriorityOf(note));
    if (best === null || rank < best) best = rank;
  }
  return best === null ? null : NOTE_PRIORITIES[best];
}

/**
 * Why a note was written — mostly why a folder was pulled. Each category suggests a
 * priority and a due date; staff can override both when adding the note.
 */
export const NOTE_CATEGORIES = [
  'legal_hold',
  'missing_folder',
  'incident',
  'audit',
  'records_request',
  'missing_documents',
  'data_conflict',
  'testing',
  'archive_retrieval',
  'reenrollment',
  'other',
] as const;
export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

/** Notes saved before categories existed, and notes with no clear reason. */
export const DEFAULT_NOTE_CATEGORY: NoteCategory = 'other';

export type NoteCategoryInfo = {
  label: string;
  /** Priority preselected when this category is picked. */
  priority: NotePriority;
  /** Days from today for the suggested due date; null means no due date by default. */
  dueInDays: number | null;
  /** Placeholder text for the note box. */
  example: string;
};

export const NOTE_CATEGORY_INFO: Record<NoteCategory, NoteCategoryInfo> = {
  legal_hold: { label: 'Legal hold / subpoena', priority: 'urgent', dueInDays: 1, example: 'Folder requested by counsel — do not archive or destroy' },
  missing_folder: { label: 'Missing / misfiled folder', priority: 'urgent', dueInDays: 2, example: 'Not in the drawer on the label — searching cabinet B' },
  incident: { label: 'Incident reference', priority: 'urgent', dueInDays: 1, example: 'See incident report #123 (no details here)' },
  audit: { label: 'Audit / compliance review', priority: 'medium', dueInDays: 10, example: 'Folder pulled for audit by district office' },
  records_request: { label: 'Records / transcript request', priority: 'medium', dueInDays: 5, example: 'Student requested records for transfer to another program' },
  missing_documents: { label: 'Missing required documents', priority: 'medium', dueInDays: 14, example: 'No proof of address on file — asked student to bring it' },
  data_conflict: { label: 'Identity / data conflict', priority: 'medium', dueInDays: 7, example: 'DOB on folder differs from system — checking ID' },
  testing: { label: 'Testing / reporting', priority: 'low', dueInDays: null, example: 'Pre/post test sheets pulled for state reporting' },
  archive_retrieval: { label: 'Archive retrieval', priority: 'low', dueInDays: 30, example: 'Pulled from archive box 2024-07 for review' },
  reenrollment: { label: 'Re-enrollment / returning', priority: 'low', dueInDays: null, example: 'Returning student — folder moved back to active cabinet' },
  other: { label: 'Other', priority: 'low', dueInDays: null, example: 'e.g. Folder pulled for audit by district office' },
};

export function isNoteCategory(value: unknown): value is NoteCategory {
  return typeof value === 'string' && (NOTE_CATEGORIES as readonly string[]).includes(value);
}

export function noteCategoryOf(note: { category?: unknown }): NoteCategory {
  return isNoteCategory(note.category) ? note.category : DEFAULT_NOTE_CATEGORY;
}

export function validateNoteCategory(input: unknown): { category: NoteCategory } | { error: string } {
  if (input === undefined || input === null || input === '') return { category: DEFAULT_NOTE_CATEGORY };
  if (isNoteCategory(input)) return { category: input };
  return { error: 'Unknown note category' };
}

/** Open notes need follow-up; resolved ones are kept for the record. */
export const NOTE_STATUSES = ['open', 'resolved'] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

/** Notes saved before statuses existed count as open. */
export function noteStatusOf(note: { status?: unknown }): NoteStatus {
  return note.status === 'resolved' ? 'resolved' : 'open';
}

export const NOTE_RESOLUTION_MAX_LENGTH = 300;

/** Optional "how it was resolved" text, e.g. "Returned to drawer 3". */
export function validateResolution(input: unknown): { resolution: string | null } | { error: string } {
  if (input === undefined || input === null) return { resolution: null };
  if (typeof input !== 'string') return { error: 'Resolution must be text' };
  const resolution = input.trim();
  if (resolution.length > NOTE_RESOLUTION_MAX_LENGTH) {
    return { error: `Resolution must be ${NOTE_RESOLUTION_MAX_LENGTH} characters or fewer` };
  }
  return { resolution: resolution || null };
}

const DAY_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Shift a YYYY-MM-DD calendar day by whole days (no time zone involved). */
export function addDaysToDayKey(dayKey: string, days: number): string {
  const m = DAY_KEY_RE.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

function isRealDayKey(value: string): boolean {
  const m = DAY_KEY_RE.exec(value);
  if (!m) return false;
  return addDaysToDayKey(value, 0) === value;
}

/** Furthest a due date may be set, from today. */
export const NOTE_DUE_MAX_DAYS = 366;

/**
 * Validate a due date (YYYY-MM-DD). Empty clears it. Must be a real calendar day no
 * more than a year out; past dates are allowed so a late note can be logged as overdue.
 */
export function validateDueDate(
  input: unknown,
  today: string,
): { dueDate: string | null } | { error: string } {
  if (input === undefined || input === null || input === '') return { dueDate: null };
  if (typeof input !== 'string' || !isRealDayKey(input)) {
    return { error: 'Due date must be a valid date (YYYY-MM-DD)' };
  }
  if (input > addDaysToDayKey(today, NOTE_DUE_MAX_DAYS)) {
    return { error: 'Due date must be within a year' };
  }
  return { dueDate: input };
}

/** The due date suggested for a category, counted from today; null when it has none. */
export function suggestedDueDate(category: NoteCategory, today: string): string | null {
  const days = NOTE_CATEGORY_INFO[category].dueInDays;
  return days === null ? null : addDaysToDayKey(today, days);
}

/** Open notes due within this many days count as "due soon". */
export const NOTE_DUE_SOON_DAYS = 2;

export type NoteDueState = 'none' | 'due_soon' | 'overdue';

/** Where an open note stands against its due date. Resolved or undated notes are 'none'. */
export function noteDueState(
  note: { status?: unknown; dueDate?: string | null },
  today: string,
): NoteDueState {
  if (noteStatusOf(note) === 'resolved' || !note.dueDate) return 'none';
  if (note.dueDate < today) return 'overdue';
  if (note.dueDate <= addDaysToDayKey(today, NOTE_DUE_SOON_DAYS)) return 'due_soon';
  return 'none';
}

/** The earliest due date among open notes, or null. */
export function nextOpenDueDate(
  notes: ReadonlyArray<{ status?: unknown; dueDate?: string | null }>,
): string | null {
  let next: string | null = null;
  for (const note of notes) {
    if (noteStatusOf(note) === 'resolved' || !note.dueDate) continue;
    if (next === null || note.dueDate < next) next = note.dueDate;
  }
  return next;
}

export type NoteAuthor = {
  email: string;
  name?: string | null;
  role?: string | null;
};

export type StudentNoteDoc = {
  /** The student document _id (not the demographic studentId). */
  studentRef: string;
  school: string | null;
  body: string;
  /** Missing on notes saved before priorities existed; read it with notePriorityOf. */
  priority?: NotePriority;
  /** Missing on older notes; read it with noteCategoryOf. */
  category?: NoteCategory;
  /** Missing on older notes (they count as open); read it with noteStatusOf. */
  status?: NoteStatus;
  /** Follow-up deadline as a school-local calendar day, YYYY-MM-DD. */
  dueDate?: string | null;
  resolvedAt?: string | null;
  resolvedBy?: NoteAuthor | null;
  resolution?: string | null;
  createdBy: NoteAuthor;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  deletedBy?: NoteAuthor | null;
};

/** Trim and validate note text. Returns the clean body or an error message. */
export function validateNoteBody(input: unknown): { body: string } | { error: string } {
  const body = typeof input === 'string' ? input.trim() : '';
  if (!body) return { error: 'Note cannot be empty' };
  if (body.length > STUDENT_NOTE_MAX_LENGTH) {
    return { error: `Note must be ${STUDENT_NOTE_MAX_LENGTH} characters or fewer` };
  }
  return { body };
}

function sameEmail(a?: string | null, b?: string | null): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/** Only the author can edit, and only within 24 hours of creating the note. */
export function canEditNote(
  note: Pick<StudentNoteDoc, 'createdBy' | 'createdAt' | 'deletedAt'>,
  userEmail: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (note.deletedAt) return false;
  if (!sameEmail(note.createdBy?.email, userEmail)) return false;
  const created = Date.parse(note.createdAt);
  if (Number.isNaN(created)) return false;
  return now.getTime() - created <= STUDENT_NOTE_EDIT_WINDOW_MS;
}

/** The author or an Admin can delete (hide) a note at any time. */
export function canDeleteNote(
  note: Pick<StudentNoteDoc, 'createdBy' | 'deletedAt'>,
  userEmail: string | null | undefined,
  userRole: string | null | undefined,
): boolean {
  if (note.deletedAt) return false;
  return userRole === 'Admin' || sameEmail(note.createdBy?.email, userEmail);
}

let indexesReady: Promise<void> | null = null;

export async function ensureStudentNoteIndexes(db: Db): Promise<void> {
  if (!indexesReady) {
    indexesReady = (async () => {
      const col = db.collection(STUDENT_NOTES_COLLECTION);
      await Promise.all([
        col.createIndex({ studentRef: 1, createdAt: -1 }),
        col.createIndex({ school: 1, createdAt: -1 }),
        col.createIndex({ school: 1, priority: 1, createdAt: -1 }),
        col.createIndex({ status: 1, dueDate: 1 }),
      ]);
    })().catch((err) => {
      indexesReady = null;
      console.error('[studentNotes] index create failed', err);
    });
  }
  await indexesReady;
}

export type StudentNoteSummary = {
  noteCount: number;
  /** Most urgent priority among open notes; null when none are open. */
  topNotePriority: NotePriority | null;
  /** Earliest due date among open notes; null when none has one. */
  nextNoteDueDate: string | null;
};

export function summarizeNotes(
  notes: ReadonlyArray<{ priority?: unknown; status?: unknown; dueDate?: string | null }>,
): StudentNoteSummary {
  return {
    noteCount: notes.length,
    topNotePriority: topNotePriority(notes),
    nextNoteDueDate: nextOpenDueDate(notes),
  };
}

/**
 * Recompute the note summary from the visible notes and store it on the student, so the
 * dashboard badge and escalation queries need no join.
 */
export async function refreshStudentNoteSummary(db: Db, studentId: ObjectId): Promise<StudentNoteSummary> {
  const notes = await db.collection<StudentNoteDoc>(STUDENT_NOTES_COLLECTION)
    .find(
      { studentRef: String(studentId), deletedAt: null },
      { projection: { priority: 1, status: 1, dueDate: 1, createdAt: 1 } },
    )
    .sort({ createdAt: -1 })
    .toArray();
  const summary = summarizeNotes(notes);
  await db.collection('students').updateOne(
    { _id: studentId },
    { $set: { ...summary, lastNoteAt: notes[0]?.createdAt ?? null } },
  );
  return summary;
}

export type StudentNoteView = StudentNoteDoc & {
  _id: string;
  priority: NotePriority;
  category: NoteCategory;
  status: NoteStatus;
  dueDate: string | null;
  /** Anyone who can see the note can resolve or reopen it (the file may be returned by someone else). */
  canResolve: boolean;
  canEdit: boolean;
  canDelete: boolean;
};

/** Shape a stored note for the API, with what the current user may do with it. */
export function toStudentNoteView(
  doc: StudentNoteDoc & { _id: unknown },
  user: { email?: string | null; role?: string | null },
  now: Date = new Date(),
): StudentNoteView {
  return {
    _id: String(doc._id),
    studentRef: doc.studentRef,
    school: doc.school,
    body: doc.body,
    priority: notePriorityOf(doc),
    category: noteCategoryOf(doc),
    status: noteStatusOf(doc),
    dueDate: doc.dueDate ?? null,
    resolvedAt: doc.resolvedAt ?? null,
    resolvedBy: doc.resolvedBy ?? null,
    resolution: doc.resolution ?? null,
    canResolve: !doc.deletedAt,
    createdBy: doc.createdBy,
    createdAt: doc.createdAt,
    editedAt: doc.editedAt ?? null,
    canEdit: canEditNote(doc, user.email, now),
    canDelete: canDeleteNote(doc, user.email, user.role),
  };
}
