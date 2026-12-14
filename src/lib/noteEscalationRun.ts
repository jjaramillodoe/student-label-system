/**
 * Server side of note escalation: find open notes that meet a rule not yet sent, email
 * the school's Data Leads (or Admins), and record the send on each note. On Mondays it
 * also sends a weekly summary of everything still open. Called by the weekday cron and
 * by the "Run now" button in Settings.
 */
import type { Db, ObjectId } from 'mongodb';
import { ObjectId as MongoObjectId } from 'mongodb';
import { sendEmail, isEmailConfigured } from '@/lib/email';
import { getNotificationSettings } from '@/lib/notifications';
import { SCHOOL_INTAKE_TZ, todayDayKey } from '@/lib/intakeCalendar';
import { formatFullName } from '@/lib/personName';
import {
  ESCALATION_RULES,
  URGENT_LEAD_AFTER_HOURS,
  buildEscalationItem,
  formatEscalationEmail,
  formatWeeklySummaryEmail,
  pendingEscalations,
  type EscalationAudience,
  type EscalationItem,
  type EscalationMarks,
  type EscalationReason,
  type WeeklySchoolSummary,
} from '@/lib/noteEscalation';
import {
  STUDENT_NOTES_COLLECTION,
  addDaysToDayKey,
  noteDueState,
  notePriorityOf,
  type StudentNoteDoc,
} from '@/lib/studentNotes';

type NoteRow = StudentNoteDoc & { _id: ObjectId; escalatedAt?: EscalationMarks | null };

/** Safety cap on notes read per run. */
const MAX_NOTES = 3000;

const APP_URL = () =>
  (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/$/, '');

export type EscalationEmailReport = {
  kind: 'escalation' | 'weekly';
  audience: EscalationAudience;
  school: string | null;
  itemCount: number;
  recipientCount: number;
  /** True when a school has no Data Lead, so its alerts went to Admins instead. */
  fellBackToAdmins?: boolean;
  sent: boolean;
  error?: string;
  subject: string;
  /** Only on a dry run: the email text that would be sent. */
  preview?: string;
};

export type EscalationRunReport = {
  today: string;
  dryRun: boolean;
  weekly: boolean;
  skipped?: string;
  emails: EscalationEmailReport[];
};

function isMondayInSchoolTz(now: Date): boolean {
  return new Intl.DateTimeFormat('en-US', { timeZone: SCHOOL_INTAKE_TZ, weekday: 'short' }).format(now) === 'Mon';
}

type Recipients = {
  admins: string[];
  leadsBySchool: Map<string, string[]>;
};

/**
 * Admins (plus any addresses in Settings → Recipients) and each school's Data Leads.
 * Data Leads only ever get their own school's students.
 */
async function loadRecipients(db: Db, explicit: string): Promise<Recipients> {
  const users = await db.collection('users')
    .find({ role: { $in: ['Admin', 'Data Lead'] } })
    .project({ email: 1, role: 1, school: 1 })
    .toArray();
  const extra = explicit.split(/[,;\s]+/).map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'));
  const admins = new Set(extra);
  const leadsBySchool = new Map<string, string[]>();
  for (const u of users) {
    const email = typeof u.email === 'string' ? u.email.trim().toLowerCase() : '';
    if (!email) continue;
    if (u.role === 'Admin') admins.add(email);
    else if (typeof u.school === 'string' && u.school) {
      const list = leadsBySchool.get(u.school) ?? [];
      if (!list.includes(email)) list.push(email);
      leadsBySchool.set(u.school, list);
    }
  }
  return { admins: [...admins], leadsBySchool };
}

async function loadStudentNames(db: Db, refs: string[]) {
  const ids = [...new Set(refs)].filter((id) => MongoObjectId.isValid(id)).map((id) => new MongoObjectId(id));
  const students = ids.length
    ? await db.collection('students')
      .find({ _id: { $in: ids } })
      .project({ firstName: 1, lastName: 1, labelId: 1 })
      .toArray()
    : [];
  return new Map(students.map((s) => [String(s._id), { name: formatFullName(s), labelId: s.labelId ?? null }]));
}

function groupBySchool<T extends { school: string | null }>(items: T[]): Map<string | null, T[]> {
  const map = new Map<string | null, T[]>();
  for (const item of items) {
    const list = map.get(item.school) ?? [];
    list.push(item);
    map.set(item.school, list);
  }
  return map;
}

export async function runNoteEscalations(
  db: Db,
  opts: { dryRun?: boolean; weekly?: boolean | 'auto'; now?: Date } = {},
): Promise<EscalationRunReport> {
  const now = opts.now ?? new Date();
  const today = todayDayKey(now);
  const dryRun = Boolean(opts.dryRun);
  const weekly = opts.weekly === true || ((opts.weekly ?? 'auto') === 'auto' && isMondayInSchoolTz(now));
  const report: EscalationRunReport = { today, dryRun, weekly, emails: [] };

  const settings = await getNotificationSettings(db);
  if (!dryRun && !settings.notifyNoteEscalationEmail) {
    return { ...report, skipped: 'Note escalation emails are turned off in Settings.' };
  }
  if (!dryRun && !isEmailConfigured()) {
    return { ...report, skipped: 'Email is not configured.' };
  }

  const recipients = await loadRecipients(db, settings.notificationRecipients);
  const notesUrl = `${APP_URL()}/admin/notes?status=open`;
  const nowIso = now.toISOString();

  async function deliver(
    entry: Omit<EscalationEmailReport, 'sent' | 'recipientCount' | 'subject' | 'preview'>,
    to: string[],
    email: { subject: string; text: string },
    logKey: string,
  ): Promise<boolean> {
    const base = { ...entry, recipientCount: to.length, subject: email.subject };
    if (to.length === 0) {
      report.emails.push({ ...base, sent: false, error: 'No recipients (no Data Lead or Admin with an email)' });
      return false;
    }
    if (dryRun) {
      report.emails.push({ ...base, sent: false, preview: email.text });
      return false;
    }
    const result = await sendEmail({ to, subject: email.subject, text: email.text });
    report.emails.push({ ...base, sent: result.ok, error: result.ok ? undefined : result.error || 'Send failed' });
    if (result.ok) {
      await db.collection('notification_log').insertOne({
        key: logKey,
        sentAt: nowIso,
        school: entry.school,
        audience: entry.audience,
        itemCount: entry.itemCount,
        recipients: to,
      });
    }
    return result.ok;
  }

  // ── Escalations ────────────────────────────────────────────────────────────
  const urgentCutoff = new Date(now.getTime() - URGENT_LEAD_AFTER_HOURS * 3_600_000).toISOString();
  const candidates = await db.collection<NoteRow>(STUDENT_NOTES_COLLECTION)
    .find({
      deletedAt: null,
      status: { $ne: 'resolved' },
      $or: [
        { priority: 'urgent', createdAt: { $lte: urgentCutoff } },
        { dueDate: { $type: 'string', $lt: today } },
      ],
    })
    .sort({ createdAt: 1 })
    .limit(MAX_NOTES)
    .toArray();

  const pending = candidates
    .map((note) => ({ note, reasons: pendingEscalations(note, today, now) }))
    .filter((p) => p.reasons.length > 0);

  if (pending.length > 0) {
    const names = await loadStudentNames(db, pending.map((p) => p.note.studentRef));
    const toItem = (p: (typeof pending)[number], reasons: EscalationReason[]) =>
      buildEscalationItem(p.note, names.get(p.note.studentRef), reasons);

    const marks: Array<{ noteId: ObjectId; reasons: EscalationReason[] }> = [];
    const leadItems: Array<{ item: EscalationItem; noteId: ObjectId }> = [];
    const adminItems: Array<{ item: EscalationItem; noteId: ObjectId }> = [];
    for (const p of pending) {
      const lead = p.reasons.filter((r) => ESCALATION_RULES[r].audience === 'lead');
      const admin = p.reasons.filter((r) => ESCALATION_RULES[r].audience === 'admin');
      if (lead.length) leadItems.push({ item: toItem(p, lead), noteId: p.note._id });
      if (admin.length) adminItems.push({ item: toItem(p, admin), noteId: p.note._id });
    }

    for (const [school, group] of groupBySchool(leadItems.map((x) => ({ ...x, school: x.item.school })))) {
      const leads = school ? recipients.leadsBySchool.get(school) ?? [] : [];
      const fellBack = leads.length === 0;
      const to = fellBack ? recipients.admins : leads;
      const items = group.map((g) => g.item);
      const email = formatEscalationEmail({
        audience: fellBack ? 'admin' : 'lead',
        school,
        items,
        today,
        notesUrl,
      });
      if (fellBack) email.text = `No Data Lead is set up for ${school || 'this school'}, so this went to Admins.\n\n${email.text}`;
      const ok = await deliver(
        { kind: 'escalation', audience: 'lead', school, itemCount: items.length, fellBackToAdmins: fellBack || undefined },
        to,
        email,
        `note-escalation:lead:${school ?? 'none'}:${today}`,
      );
      if (ok) group.forEach((g) => marks.push({ noteId: g.noteId, reasons: g.item.reasons }));
    }

    if (adminItems.length) {
      const items = adminItems.map((x) => x.item);
      const ok = await deliver(
        { kind: 'escalation', audience: 'admin', school: null, itemCount: items.length },
        recipients.admins,
        formatEscalationEmail({ audience: 'admin', school: null, items, today, notesUrl }),
        `note-escalation:admin:${today}`,
      );
      if (ok) adminItems.forEach((x) => marks.push({ noteId: x.noteId, reasons: x.item.reasons }));
    }

    if (marks.length) {
      await db.collection(STUDENT_NOTES_COLLECTION).bulkWrite(
        marks.map((m) => ({
          updateOne: {
            filter: { _id: m.noteId },
            update: { $set: Object.fromEntries(m.reasons.map((r) => [`escalatedAt.${r}`, nowIso])) },
          },
        })),
        { ordered: false },
      );
    }
  }

  // ── Monday summary ─────────────────────────────────────────────────────────
  if (weekly) {
    const weeklyKey = `note-weekly:${today}`;
    const alreadySent = !dryRun && await db.collection('notification_log').findOne({ key: { $regex: `^${weeklyKey}` } });
    if (alreadySent) {
      report.skipped = 'Weekly summary already sent today.';
    } else {
      const open = await db.collection<NoteRow>(STUDENT_NOTES_COLLECTION)
        .find({ deletedAt: null, status: { $ne: 'resolved' } })
        .limit(MAX_NOTES)
        .toArray();
      const weekEnd = addDaysToDayKey(today, 7);
      const names = await loadStudentNames(db, open.map((n) => n.studentRef));
      const bySchool = groupBySchool(open);
      const summaries: WeeklySchoolSummary[] = [...bySchool].map(([school, notes]) => {
        const attention = notes
          .filter((n) => notePriorityOf(n) === 'urgent' || (n.dueDate && n.dueDate <= weekEnd))
          .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
          .map((n) => buildEscalationItem(n, names.get(n.studentRef), []));
        return {
          school,
          open: notes.length,
          urgent: notes.filter((n) => notePriorityOf(n) === 'urgent').length,
          medium: notes.filter((n) => notePriorityOf(n) === 'medium').length,
          overdue: notes.filter((n) => noteDueState(n, today) === 'overdue').length,
          dueThisWeek: notes.filter((n) => n.dueDate && n.dueDate >= today && n.dueDate <= weekEnd).length,
          attention,
        };
      }).sort((a, b) => (a.school ?? '').localeCompare(b.school ?? ''));

      for (const summary of summaries) {
        const leads = summary.school ? recipients.leadsBySchool.get(summary.school) ?? [] : [];
        if (!leads.length) continue; // Admins see these schools in their own summary below.
        await deliver(
          { kind: 'weekly', audience: 'lead', school: summary.school, itemCount: summary.open },
          leads,
          formatWeeklySummaryEmail({ audience: 'lead', summaries: [summary], today, notesUrl }),
          `${weeklyKey}:lead:${summary.school}`,
        );
      }
      if (summaries.length) {
        await deliver(
          { kind: 'weekly', audience: 'admin', school: null, itemCount: open.length },
          recipients.admins,
          formatWeeklySummaryEmail({ audience: 'admin', summaries, today, notesUrl }),
          `${weeklyKey}:admin`,
        );
      }
    }
  }

  return report;
}
