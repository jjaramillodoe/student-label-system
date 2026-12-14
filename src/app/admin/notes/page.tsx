'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Loader2, Search, StickyNote } from 'lucide-react';
import PageIntro from '@/components/PageIntro';
import StudentNotesDialog, { type NotesStudent } from '@/components/StudentNotesDialog';
import { NoteDueBadge, NotePriorityBadge } from '@/components/NotePriority';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { formatFullName } from '@/lib/personName';
import {
  NOTE_CATEGORIES,
  NOTE_CATEGORY_INFO,
  NOTE_PRIORITIES,
  NOTE_PRIORITY_LABELS,
  STUDENT_NOTES_PAGE_ROLES,
  type NoteCategory,
  type NotePriority,
  type NoteStatus,
} from '@/lib/studentNotes';
import { todayDayKey } from '@/lib/intakeCalendar';
import { formatShortDate } from '@/lib/utils';

type NotedStudent = {
  student: {
    _id: string;
    firstName?: string;
    lastName?: string;
    dob?: string;
    labelId?: string;
    studentId?: string;
    school?: string;
    status?: string;
    archived?: boolean;
  };
  noteCount: number;
  openCount: number;
  urgentCount: number;
  mediumCount: number;
  overdueCount: number;
  nextDueDate: string | null;
  topPriority: NotePriority | null;
  latest: {
    _id: string;
    body: string;
    priority: NotePriority;
    category: NoteCategory;
    status: NoteStatus;
    dueDate: string | null;
    createdAt: string;
    createdBy?: { email?: string; name?: string | null };
  };
};

const STATUS_OPTIONS = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: '', label: 'Open & resolved' },
];

const DUE_OPTIONS = [
  { value: '', label: 'Any due date' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'soon', label: 'Due in 2 days' },
];

/** Initial filter from the URL, e.g. /admin/notes?status=open&due=overdue from an escalation email. */
function urlParam(name: string, allowed: readonly string[], fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = new URLSearchParams(window.location.search).get(name);
  return value !== null && allowed.includes(value) ? value : fallback;
}

const selectClass = 'h-10 rounded-md border bg-background px-3 text-sm';

const RANGE_OPTIONS = [
  { value: '', label: 'All time' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
];

export default function StudentNotesPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const role = session?.user?.role;
  const allowed = Boolean(role && (STUDENT_NOTES_PAGE_ROLES as readonly string[]).includes(role));

  const [rows, setRows] = useState<NotedStudent[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [days, setDays] = useState('');
  const [mine, setMine] = useState(false);
  const [priority, setPriority] = useState<NotePriority | ''>(
    () => urlParam('priority', ['', ...NOTE_PRIORITIES], '') as NotePriority | '',
  );
  const [urgentFirst, setUrgentFirst] = useState(true);
  const [statusFilter, setStatusFilter] = useState(() => urlParam('status', STATUS_OPTIONS.map((o) => o.value), 'open'));
  const [due, setDue] = useState(() => urlParam('due', DUE_OPTIONS.map((o) => o.value), ''));
  const [category, setCategory] = useState<NoteCategory | ''>(
    () => urlParam('category', ['', ...NOTE_CATEGORIES], '') as NoteCategory | '',
  );
  const [today, setToday] = useState(() => todayDayKey());
  const [filter, setFilter] = useState('');
  const [openStudent, setOpenStudent] = useState<NotesStudent | null>(null);

  useEffect(() => {
    if (status === 'loading') return;
    if (!session) {
      router.push('/auth/signin');
      return;
    }
    if (!allowed) router.push('/');
  }, [status, session, allowed, router]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (days) params.set('days', days);
      if (mine) params.set('mine', '1');
      if (priority) params.set('priority', priority);
      if (urgentFirst) params.set('sort', 'priority');
      if (statusFilter) params.set('status', statusFilter);
      if (due) params.set('due', due);
      if (category) params.set('category', category);
      const res = await fetch(`/api/notes?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load notes');
      setRows(data.students || []);
      setTruncated(Boolean(data.truncated));
      if (typeof data.today === 'string') setToday(data.today);
    } catch (err) {
      setRows([]);
      setError(err instanceof Error ? err.message : 'Could not load notes');
    } finally {
      setLoading(false);
    }
  }, [days, mine, priority, urgentFirst, statusFilter, due, category]);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(({ student, latest }) =>
      [formatFullName(student), student.labelId, student.studentId, latest.body]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)));
  }, [rows, filter]);

  if (status === 'loading' || !allowed) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground gap-2">
        <Loader2 className="h-5 w-5 animate-spin" />
        Loading…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow="Students"
        title="Student Notes"
        description="Students with staff notes. Urgent and overdue follow-ups come first; resolve a note once the folder is back or the issue is closed."
        icon={<StickyNote className="h-5 w-5 text-primary" />}
      />

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Students with notes</CardTitle>
          <CardDescription>
            {loading
              ? 'Loading…'
              : `${visible.length} student${visible.length === 1 ? '' : 's'}${truncated ? ' (showing the 200 most recent)' : ''}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-80">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter by name, ID, or note text…"
                className="pl-9"
                aria-label="Filter students with notes"
              />
            </div>
            <select
              value={days}
              onChange={(e) => setDays(e.target.value)}
              className="h-10 rounded-md border bg-background px-3 text-sm"
              aria-label="Date range"
            >
              {RANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={selectClass}
              aria-label="Status"
            >
              {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select value={due} onChange={(e) => setDue(e.target.value)} className={selectClass} aria-label="Due date">
              {DUE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as NoteCategory | '')}
              className={selectClass}
              aria-label="Category"
            >
              <option value="">Any category</option>
              {NOTE_CATEGORIES.map((c) => <option key={c} value={c}>{NOTE_CATEGORY_INFO[c].label}</option>)}
            </select>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as NotePriority | '')}
              className={selectClass}
              aria-label="Priority"
            >
              <option value="">Any priority</option>
              {NOTE_PRIORITIES.map((p) => <option key={p} value={p}>{NOTE_PRIORITY_LABELS[p]} only</option>)}
            </select>
            <Button variant={urgentFirst ? 'default' : 'outline'} onClick={() => setUrgentFirst((v) => !v)}>
              Urgent first
            </Button>
            <Button variant={mine ? 'default' : 'outline'} onClick={() => setMine((v) => !v)}>
              Written by me
            </Button>
          </div>

          {loading ? (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading notes…
            </p>
          ) : visible.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {statusFilter || due || category || priority || mine || days
                ? 'No students match these filters.'
                : <>No students with notes yet. Add one from the dashboard: open a student&apos;s ⋮ menu and choose Notes.</>}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Student</TableHead>
                  <TableHead>DOB</TableHead>
                  <TableHead>Notes</TableHead>
                  <TableHead>Next due</TableHead>
                  <TableHead>Latest note</TableHead>
                  <TableHead className="text-right"> </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map(({ student, noteCount, openCount, urgentCount, mediumCount, overdueCount, nextDueDate, latest }) => (
                  <TableRow key={student._id}>
                    <TableCell>
                      <div className="font-medium">{formatFullName(student) || '—'}</div>
                      <div className="text-xs text-muted-foreground">
                        {[student.labelId, student.school].filter(Boolean).join(' · ')}
                      </div>
                    </TableCell>
                    <TableCell>{formatShortDate(student.dob) || student.dob || '—'}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="secondary">{noteCount}</Badge>
                        {urgentCount > 0 && <span className="ui-badge-danger">{urgentCount} urgent</span>}
                        {mediumCount > 0 && <span className="ui-badge-warning">{mediumCount} medium</span>}
                        {overdueCount > 0 && <span className="ui-badge-danger">{overdueCount} overdue</span>}
                        {openCount === 0 && <span className="ui-badge-success">All resolved</span>}
                        {student.archived && <Badge variant="outline">Archived</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      {nextDueDate
                        ? <NoteDueBadge dueDate={nextDueDate} status="open" today={today} />
                        : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <div className="flex flex-wrap items-center gap-1 mb-1">
                        {latest.status === 'resolved'
                          ? <span className="ui-badge-success">Resolved</span>
                          : <NotePriorityBadge priority={latest.priority} />}
                        <span className="ui-badge-muted">{NOTE_CATEGORY_INFO[latest.category].label}</span>
                      </div>
                      <p className="text-sm line-clamp-2 break-words">{latest.body}</p>
                      <p className="text-xs text-muted-foreground">
                        {latest.createdBy?.name || latest.createdBy?.email}
                        {' · '}
                        {formatShortDate(latest.createdAt) || latest.createdAt}
                      </p>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setOpenStudent({ _id: student._id, name: formatFullName(student) })}
                      >
                        Open timeline
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <StudentNotesDialog
        student={openStudent}
        onClose={() => {
          setOpenStudent(null);
          void load();
        }}
      />
    </div>
  );
}
