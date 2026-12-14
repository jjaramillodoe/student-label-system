import { describe, expect, it } from 'vitest';
import {
  STUDENT_NOTE_MAX_LENGTH,
  canDeleteNote,
  canEditNote,
  addDaysToDayKey,
  nextOpenDueDate,
  noteCategoryOf,
  noteDueState,
  notePriorityOf,
  noteStatusOf,
  suggestedDueDate,
  summarizeNotes,
  topNotePriority,
  validateDueDate,
  validateNoteCategory,
  validateResolution,
  validateNoteBody,
  validateNotePriority,
} from './studentNotes';

const author = { email: 'lead@schools.nyc.gov', name: 'Lead', role: 'Data Lead' };
const createdAt = '2026-10-28T12:00:00.000Z';

describe('validateNoteBody', () => {
  it('trims text and rejects empty or overlong notes', () => {
    expect(validateNoteBody('  Folder pulled for audit  ')).toEqual({ body: 'Folder pulled for audit' });
    expect(validateNoteBody('   ')).toHaveProperty('error');
    expect(validateNoteBody(undefined)).toHaveProperty('error');
    expect(validateNoteBody('x'.repeat(STUDENT_NOTE_MAX_LENGTH + 1))).toHaveProperty('error');
  });
});

describe('canEditNote', () => {
  it('lets the author edit within 24 hours', () => {
    const note = { createdBy: author, createdAt };
    expect(canEditNote(note, 'LEAD@schools.nyc.gov', new Date('2026-10-29T11:59:00.000Z'))).toBe(true);
    expect(canEditNote(note, author.email, new Date('2026-10-29T12:01:00.000Z'))).toBe(false);
  });

  it('blocks other users and deleted notes', () => {
    const now = new Date('2026-10-28T13:00:00.000Z');
    expect(canEditNote({ createdBy: author, createdAt }, 'other@schools.nyc.gov', now)).toBe(false);
    expect(canEditNote({ createdBy: author, createdAt, deletedAt: createdAt }, author.email, now)).toBe(false);
  });
});

describe('canDeleteNote', () => {
  it('allows the author or an Admin', () => {
    const note = { createdBy: author };
    expect(canDeleteNote(note, author.email, 'Data Lead')).toBe(true);
    expect(canDeleteNote(note, 'admin@schools.nyc.gov', 'Admin')).toBe(true);
    expect(canDeleteNote(note, 'member@schools.nyc.gov', 'Data Member')).toBe(false);
  });
});

describe('note priority', () => {
  it('defaults missing priority to low and rejects unknown values', () => {
    expect(validateNotePriority(undefined)).toEqual({ priority: 'low' });
    expect(validateNotePriority('')).toEqual({ priority: 'low' });
    expect(validateNotePriority('urgent')).toEqual({ priority: 'urgent' });
    expect(validateNotePriority('critical')).toHaveProperty('error');
    expect(validateNotePriority('URGENT')).toHaveProperty('error');
  });

  it('treats notes saved before priorities existed as low', () => {
    expect(notePriorityOf({})).toBe('low');
    expect(notePriorityOf({ priority: 'bogus' })).toBe('low');
    expect(notePriorityOf({ priority: 'medium' })).toBe('medium');
  });

  it('picks the most urgent priority, or null with no notes', () => {
    expect(topNotePriority([])).toBeNull();
    expect(topNotePriority([{}, { priority: 'low' }])).toBe('low');
    expect(topNotePriority([{ priority: 'low' }, { priority: 'medium' }])).toBe('medium');
    expect(topNotePriority([{ priority: 'medium' }, {}, { priority: 'urgent' }])).toBe('urgent');
  });

  it('ignores resolved notes when picking the top priority', () => {
    expect(topNotePriority([{ priority: 'urgent', status: 'resolved' }, { priority: 'low' }])).toBe('low');
    expect(topNotePriority([{ priority: 'urgent', status: 'resolved' }])).toBeNull();
  });
});

describe('note category and status', () => {
  it('defaults older notes to Other and open', () => {
    expect(noteCategoryOf({})).toBe('other');
    expect(noteCategoryOf({ category: 'audit' })).toBe('audit');
    expect(noteStatusOf({})).toBe('open');
    expect(noteStatusOf({ status: 'resolved' })).toBe('resolved');
  });

  it('validates categories and resolution text', () => {
    expect(validateNoteCategory(undefined)).toEqual({ category: 'other' });
    expect(validateNoteCategory('legal_hold')).toEqual({ category: 'legal_hold' });
    expect(validateNoteCategory('nope')).toHaveProperty('error');
    expect(validateResolution('  Returned to drawer 3 ')).toEqual({ resolution: 'Returned to drawer 3' });
    expect(validateResolution('   ')).toEqual({ resolution: null });
    expect(validateResolution('x'.repeat(301))).toHaveProperty('error');
    expect(validateResolution(5)).toHaveProperty('error');
  });
});

describe('note due dates', () => {
  const today = '2026-12-14';

  it('adds calendar days across month and year ends', () => {
    expect(addDaysToDayKey('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDaysToDayKey('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysToDayKey('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('accepts real days within a year and rejects the rest', () => {
    expect(validateDueDate('', today)).toEqual({ dueDate: null });
    expect(validateDueDate(null, today)).toEqual({ dueDate: null });
    expect(validateDueDate('2026-12-20', today)).toEqual({ dueDate: '2026-12-20' });
    expect(validateDueDate('2026-12-01', today)).toEqual({ dueDate: '2026-12-01' });
    expect(validateDueDate('2026-02-30', today)).toHaveProperty('error');
    expect(validateDueDate('12/20/2026', today)).toHaveProperty('error');
    expect(validateDueDate('2028-01-01', today)).toHaveProperty('error');
  });

  it('suggests a due date from the category', () => {
    expect(suggestedDueDate('audit', today)).toBe('2026-12-24');
    expect(suggestedDueDate('other', today)).toBeNull();
  });

  it('classifies open notes as overdue, due soon, or neither', () => {
    expect(noteDueState({ dueDate: '2026-12-13' }, today)).toBe('overdue');
    expect(noteDueState({ dueDate: '2026-12-14' }, today)).toBe('due_soon');
    expect(noteDueState({ dueDate: '2026-12-16' }, today)).toBe('due_soon');
    expect(noteDueState({ dueDate: '2026-12-17' }, today)).toBe('none');
    expect(noteDueState({ dueDate: null }, today)).toBe('none');
    expect(noteDueState({ dueDate: '2026-12-01', status: 'resolved' }, today)).toBe('none');
  });

  it('summarizes count, top open priority and next open due date', () => {
    const notes = [
      { priority: 'urgent', status: 'resolved', dueDate: '2026-12-01' },
      { priority: 'medium', dueDate: '2026-12-20' },
      { priority: 'low', dueDate: '2026-12-18' },
      { priority: 'low' },
    ];
    expect(nextOpenDueDate(notes)).toBe('2026-12-18');
    expect(summarizeNotes(notes)).toEqual({ noteCount: 4, topNotePriority: 'medium', nextNoteDueDate: '2026-12-18' });
    expect(summarizeNotes([])).toEqual({ noteCount: 0, topNotePriority: null, nextNoteDueDate: null });
  });
});
