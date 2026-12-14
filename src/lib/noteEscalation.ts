/**
 * Escalation rules for open student notes. Pure functions only — the cron job in
 * noteEscalationRun.ts loads notes, applies these, sends email, and records what was sent.
 *
 * Each rule fires at most once per note (tracked in `escalatedAt`). Moving a note's due
 * date re-arms the overdue rules; changing its priority re-arms the urgent rules;
 * reopening a resolved note re-arms all of them.
 */
import {
  NOTE_CATEGORY_INFO,
  NOTE_PRIORITY_LABELS,
  addDaysToDayKey,
  noteCategoryOf,
  notePriorityOf,
  noteStatusOf,
  type NoteCategory,
  type NotePriority,
} from '@/lib/studentNotes';

export const ESCALATION_REASONS = ['urgent_open', 'overdue', 'urgent_stale', 'overdue_admin'] as const;
export type EscalationReason = (typeof ESCALATION_REASONS)[number];

/** Who hears about it: the note's school Data Leads, or Admins. */
export type EscalationAudience = 'lead' | 'admin';

/** Urgent notes still open this long go to the school's Data Leads. */
export const URGENT_LEAD_AFTER_HOURS = 24;
/** …and this long, to Admins. */
export const URGENT_ADMIN_AFTER_HOURS = 72;
/** Notes overdue by at least this many days go to Admins (any overdue note goes to Data Leads). */
export const OVERDUE_ADMIN_AFTER_DAYS = 3;

export const ESCALATION_RULES: Record<EscalationReason, { audience: EscalationAudience; label: string }> = {
  urgent_open: { audience: 'lead', label: `Urgent and open for ${URGENT_LEAD_AFTER_HOURS}+ hours` },
  overdue: { audience: 'lead', label: 'Past its due date' },
  urgent_stale: { audience: 'admin', label: `Urgent and open for ${URGENT_ADMIN_AFTER_HOURS / 24}+ days` },
  overdue_admin: { audience: 'admin', label: `Overdue by ${OVERDUE_ADMIN_AFTER_DAYS}+ days` },
};

export type EscalationMarks = Partial<Record<EscalationReason, string>>;

export type EscalatableNote = {
  status?: unknown;
  priority?: unknown;
  createdAt: string;
  dueDate?: string | null;
  escalatedAt?: EscalationMarks | null;
};

/** Every rule the note currently meets, whether or not it was already sent. */
export function escalationReasonsMet(note: EscalatableNote, today: string, now: Date): EscalationReason[] {
  if (noteStatusOf(note) === 'resolved') return [];
  const reasons: EscalationReason[] = [];
  const created = Date.parse(note.createdAt);
  const ageHours = Number.isNaN(created) ? 0 : (now.getTime() - created) / 3_600_000;

  if (notePriorityOf(note) === 'urgent') {
    if (ageHours >= URGENT_LEAD_AFTER_HOURS) reasons.push('urgent_open');
    if (ageHours >= URGENT_ADMIN_AFTER_HOURS) reasons.push('urgent_stale');
  }
  if (note.dueDate && note.dueDate < today) {
    reasons.push('overdue');
    if (note.dueDate <= addDaysToDayKey(today, -OVERDUE_ADMIN_AFTER_DAYS)) reasons.push('overdue_admin');
  }
  return reasons;
}

/** Rules the note meets that have not been sent yet. */
export function pendingEscalations(note: EscalatableNote, today: string, now: Date): EscalationReason[] {
  return escalationReasonsMet(note, today, now).filter((r) => !note.escalatedAt?.[r]);
}

/**
 * Which sent-markers to clear after a note changes, so the matching rules can fire again.
 * Returns `escalatedAt.<reason>` paths for a Mongo $unset.
 */
export function escalationMarksToClear(
  before: { priority?: unknown; dueDate?: string | null; status?: unknown },
  after: { priority?: unknown; dueDate?: string | null; status?: unknown },
): string[] {
  const clear = new Set<EscalationReason>();
  if (noteStatusOf(before) === 'resolved' && noteStatusOf(after) === 'open') {
    ESCALATION_REASONS.forEach((r) => clear.add(r));
  }
  if ((before.dueDate ?? null) !== (after.dueDate ?? null)) {
    clear.add('overdue');
    clear.add('overdue_admin');
  }
  if (notePriorityOf(before) !== notePriorityOf(after)) {
    clear.add('urgent_open');
    clear.add('urgent_stale');
  }
  return [...clear].map((r) => `escalatedAt.${r}`);
}

/** Whole days between two YYYY-MM-DD days (b − a). */
export function daysBetween(a: string, b: string): number {
  const toUtc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
}

/** One note as it appears in an email. Deliberately leaves out the note text. */
export type EscalationItem = {
  noteId: string;
  studentName: string;
  labelId?: string | null;
  school: string | null;
  priority: NotePriority;
  category: NoteCategory;
  dueDate: string | null;
  createdAt: string;
  authorName: string;
  reasons: EscalationReason[];
};

export function buildEscalationItem(
  note: EscalatableNote & {
    _id: unknown;
    category?: unknown;
    school: string | null;
    createdBy?: { name?: string | null; email?: string | null };
  },
  student: { name: string; labelId?: string | null } | undefined,
  reasons: EscalationReason[],
): EscalationItem {
  return {
    noteId: String(note._id),
    studentName: student?.name || 'Unknown student',
    labelId: student?.labelId ?? null,
    school: note.school,
    priority: notePriorityOf(note),
    category: noteCategoryOf(note),
    dueDate: note.dueDate ?? null,
    createdAt: note.createdAt,
    authorName: note.createdBy?.name || note.createdBy?.email || 'staff',
    reasons,
  };
}

function shortDay(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** e.g. "Jane Doe (2026-JD-0012) — Urgent · Missing / misfiled folder · overdue 4 days (due Dec 10) · noted by John Doe" */
export function formatEscalationLine(item: EscalationItem, today: string, opts: { withSchool?: boolean } = {}): string {
  const parts: string[] = [NOTE_PRIORITY_LABELS[item.priority], NOTE_CATEGORY_INFO[item.category].label];
  if (item.dueDate) {
    const late = daysBetween(item.dueDate, today);
    parts.push(late > 0
      ? `overdue ${late} day${late === 1 ? '' : 's'} (due ${shortDay(item.dueDate)})`
      : `due ${shortDay(item.dueDate)}`);
  }
  const createdDay = item.createdAt.slice(0, 10);
  parts.push(`noted by ${item.authorName}${/^\d{4}-\d{2}-\d{2}$/.test(createdDay) ? ` on ${shortDay(createdDay)}` : ''}`);
  const who = `${item.studentName}${item.labelId ? ` (${item.labelId})` : ''}${opts.withSchool && item.school ? ` — ${item.school}` : ''}`;
  return `${who} — ${parts.join(' · ')}`;
}

/** Plain-text body for one escalation email, grouped by rule. */
export function formatEscalationEmail(input: {
  audience: EscalationAudience;
  school: string | null;
  items: EscalationItem[];
  today: string;
  notesUrl: string;
}): { subject: string; text: string } {
  const { audience, school, items, today, notesUrl } = input;
  // Group by whichever rules the items carry (a school with no Data Lead sends lead-level items to Admins).
  const sections: string[] = [];
  for (const reason of ESCALATION_REASONS) {
    const matching = items.filter((i) => i.reasons.includes(reason));
    if (!matching.length) continue;
    sections.push(
      `${ESCALATION_RULES[reason].label} (${matching.length}):`,
      ...matching.map((i, n) => `  ${n + 1}. ${formatEscalationLine(i, today, { withSchool: audience === 'admin' })}`),
      '',
    );
  }
  const where = audience === 'admin' ? 'across schools' : school ? `at ${school}` : '';
  const one = items.length === 1;
  const subject = `[Student Label System] ${items.length} student note${one ? ' needs' : 's need'} follow-up${audience === 'admin' ? ' (escalated)' : ''}`;
  const text = [
    `${items.length} open student note${one ? '' : 's'} ${where} need${one ? 's' : ''} follow-up.`.replace(/\s+/g, ' '),
    '',
    ...sections,
    `Review and resolve: ${notesUrl}`,
    '',
    'You get each alert once per note. Resolve the note once the folder is back or the issue is closed,',
    'or move its due date if more time is needed.',
  ].join('\n');
  return { subject, text };
}

/** Counts for the Monday summary. */
export type WeeklySchoolSummary = {
  school: string | null;
  open: number;
  urgent: number;
  medium: number;
  overdue: number;
  dueThisWeek: number;
  /** Urgent, overdue or due this week — the ones worth listing. */
  attention: EscalationItem[];
};

export function formatWeeklySummaryEmail(input: {
  audience: EscalationAudience;
  summaries: WeeklySchoolSummary[];
  today: string;
  notesUrl: string;
}): { subject: string; text: string } {
  const { audience, summaries, today, notesUrl } = input;
  const total = summaries.reduce((n, s) => n + s.open, 0);
  const lines: string[] = [];
  for (const s of summaries) {
    lines.push(
      `${s.school || 'No school'}: ${s.open} open · ${s.urgent} urgent · ${s.medium} medium · ${s.overdue} overdue · ${s.dueThisWeek} due this week`,
    );
    if (audience === 'lead') {
      const shown = s.attention.slice(0, 25);
      lines.push(...shown.map((i, n) => `  ${n + 1}. ${formatEscalationLine(i, today)}`));
      if (s.attention.length > shown.length) lines.push(`  …and ${s.attention.length - shown.length} more.`);
    }
    lines.push('');
  }
  return {
    subject: `[Student Label System] Weekly notes summary: ${total} open`,
    text: [
      `Open student notes as of ${shortDay(today)}.`,
      '',
      ...lines,
      `Review: ${notesUrl}`,
    ].join('\n'),
  };
}
