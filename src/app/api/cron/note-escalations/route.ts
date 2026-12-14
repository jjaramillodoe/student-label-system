import { NextRequest, NextResponse } from 'next/server';
import clientPromise from '@/lib/mongodb';
import { runNoteEscalations } from '@/lib/noteEscalationRun';
import { isAuthorizedBySharedSecret } from '@/lib/secretCompare';

/**
 * Weekday cron: email urgent / overdue student notes to Data Leads and Admins, plus a
 * Monday summary. Auth: Authorization: Bearer <CRON_SECRET> (Vercel Cron sends it).
 * Query: `dryRun=1` to report without sending; `weekly=1` to force the summary.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET || process.env.NOTIFICATION_CRON_SECRET;
  if (!isAuthorizedBySharedSecret(req.headers.get('authorization'), secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const params = req.nextUrl.searchParams;
  const client = await clientPromise;
  const db = client.db('student-label');
  const report = await runNoteEscalations(db, {
    dryRun: params.get('dryRun') === '1',
    weekly: params.get('weekly') === '1' ? true : 'auto',
  });

  // Counts only — the cron log should not carry student names.
  return NextResponse.json({
    ok: true,
    today: report.today,
    dryRun: report.dryRun,
    weekly: report.weekly,
    skipped: report.skipped,
    emails: report.emails.map((email) => ({ ...email, preview: undefined })),
  });
}
