import { describe, expect, it } from 'vitest';
import {
  buildEscalationItem,
  daysBetween,
  escalationMarksToClear,
  escalationReasonsMet,
  formatEscalationEmail,
  formatWeeklySummaryEmail,
  pendingEscalations,
} from './noteEscalation';

const today = '2026-12-14';
const now = new Date('2026-12-14T15:00:00.000Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

describe('escalationReasonsMet', () => {
  it('escalates urgent notes to leads after 24h and admins after 72h', () => {
    expect(escalationReasonsMet({ priority: 'urgent', createdAt: hoursAgo(23) }, today, now)).toEqual([]);
    expect(escalationReasonsMet({ priority: 'urgent', createdAt: hoursAgo(25) }, today, now)).toEqual(['urgent_open']);
    expect(escalationReasonsMet({ priority: 'urgent', createdAt: hoursAgo(73) }, today, now))
      .toEqual(['urgent_open', 'urgent_stale']);
  });

  it('escalates overdue notes to leads, and to admins after 3 days', () => {
    expect(escalationReasonsMet({ priority: 'low', createdAt: hoursAgo(1), dueDate: '2026-12-14' }, today, now)).toEqual([]);
    expect(escalationReasonsMet({ priority: 'low', createdAt: hoursAgo(1), dueDate: '2026-12-13' }, today, now)).toEqual(['overdue']);
    expect(escalationReasonsMet({ priority: 'low', createdAt: hoursAgo(1), dueDate: '2026-12-12' }, today, now)).toEqual(['overdue']);
    expect(escalationReasonsMet({ priority: 'low', createdAt: hoursAgo(1), dueDate: '2026-12-11' }, today, now))
      .toEqual(['overdue', 'overdue_admin']);
  });

  it('never escalates resolved notes or older low notes without a due date', () => {
    expect(escalationReasonsMet({ status: 'resolved', priority: 'urgent', createdAt: hoursAgo(100), dueDate: '2026-12-01' }, today, now))
      .toEqual([]);
    expect(escalationReasonsMet({ createdAt: hoursAgo(1000) }, today, now)).toEqual([]);
  });
});

describe('pendingEscalations', () => {
  it('skips rules already sent for the note', () => {
    const note = {
      priority: 'urgent',
      createdAt: hoursAgo(80),
      dueDate: '2026-12-01',
      escalatedAt: { urgent_open: hoursAgo(50), overdue: hoursAgo(50) },
    };
    expect(pendingEscalations(note, today, now)).toEqual(['urgent_stale', 'overdue_admin']);
  });
});

describe('escalationMarksToClear', () => {
  it('re-arms overdue rules when the due date moves', () => {
    expect(escalationMarksToClear({ dueDate: '2026-12-10' }, { dueDate: '2026-12-20' }))
      .toEqual(['escalatedAt.overdue', 'escalatedAt.overdue_admin']);
  });

  it('re-arms urgent rules when priority changes', () => {
    expect(escalationMarksToClear({ priority: 'medium' }, { priority: 'urgent' }))
      .toEqual(['escalatedAt.urgent_open', 'escalatedAt.urgent_stale']);
  });

  it('re-arms everything on reopen and nothing on a no-op', () => {
    expect(escalationMarksToClear({ status: 'resolved' }, { status: 'open' })).toHaveLength(4);
    expect(escalationMarksToClear({ priority: 'low', dueDate: null }, { priority: 'low', dueDate: null })).toEqual([]);
    // Older notes without a priority count as low.
    expect(escalationMarksToClear({}, { priority: 'low' })).toEqual([]);
  });
});

describe('escalation emails', () => {
  const note = {
    _id: 'n1',
    school: 'Adult Ed Center',
    priority: 'urgent',
    category: 'missing_folder',
    createdAt: '2026-12-08T14:00:00.000Z',
    dueDate: '2026-12-10',
    body: 'SECRET NOTE TEXT',
    createdBy: { name: 'John Doe', email: 'jd@schools.nyc.gov' },
  };

  it('lists student, category, priority and lateness but never the note text', () => {
    const item = buildEscalationItem(note, { name: 'Jane Doe', labelId: '2026-JD-0012' }, ['urgent_open', 'overdue']);
    const email = formatEscalationEmail({
      audience: 'lead',
      school: 'Adult Ed Center',
      items: [item],
      today,
      notesUrl: 'https://app/admin/notes?status=open',
    });
    expect(email.subject).toBe('[Student Label System] 1 student note needs follow-up');
    expect(email.text).toContain('Jane Doe (2026-JD-0012)');
    expect(email.text).toContain('Missing / misfiled folder');
    expect(email.text).toContain('overdue 4 days (due Dec 10)');
    expect(email.text).toContain('noted by John Doe on Dec 8');
    expect(email.text).toContain('Urgent and open for 24+ hours (1):');
    expect(email.text).toContain('Past its due date (1):');
    expect(email.text).not.toContain('SECRET NOTE TEXT');
  });

  it('still lists lead-level items when a school with no Data Lead falls back to Admins', () => {
    const item = buildEscalationItem(note, { name: 'Jane Doe' }, ['overdue']);
    const email = formatEscalationEmail({ audience: 'admin', school: null, items: [item], today, notesUrl: 'u' });
    expect(email.text).toContain('Past its due date (1):');
    expect(email.text).toContain('Jane Doe — Adult Ed Center');
  });

  it('weekly summary shows counts per school, and lists notes only for leads', () => {
    const item = buildEscalationItem(note, { name: 'Jane Doe' }, []);
    const summary = { school: 'Adult Ed Center', open: 3, urgent: 1, medium: 1, overdue: 1, dueThisWeek: 0, attention: [item] };
    const lead = formatWeeklySummaryEmail({ audience: 'lead', summaries: [summary], today, notesUrl: 'u' });
    expect(lead.subject).toBe('[Student Label System] Weekly notes summary: 3 open');
    expect(lead.text).toContain('Adult Ed Center: 3 open · 1 urgent · 1 medium · 1 overdue · 0 due this week');
    expect(lead.text).toContain('Jane Doe');
    const admin = formatWeeklySummaryEmail({ audience: 'admin', summaries: [summary], today, notesUrl: 'u' });
    expect(admin.text).not.toContain('Jane Doe');
  });

  it('counts calendar days between day keys', () => {
    expect(daysBetween('2026-12-10', '2026-12-14')).toBe(4);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
  });
});
