import { describe, expect, it } from 'vitest';
import { getApiErrorMessage, validateAssessmentForm } from './assessmentForm';

const validForm = {
  title: 'Assessment',
  durationMinutes: 60,
  startTime: '2026-06-09T10:00',
  endTime: '2026-06-09T12:00',
  allowedLanguages: ['javascript'],
  problems: [{ problemId: '1', maxScore: 100 }]
};

describe('assessment form validation', () => {
  it('accepts a valid assessment', () => {
    expect(validateAssessmentForm(validForm)).toEqual([]);
  });

  it('reports invalid schedule, languages, and scores', () => {
    const errors = validateAssessmentForm({
      ...validForm,
      durationMinutes: 0,
      startTime: '2026-06-09T12:00',
      endTime: '2026-06-09T10:00',
      allowedLanguages: [],
      problems: [{ problemId: '1', maxScore: 0 }]
    });

    expect(errors).toContain('Duration must be greater than zero');
    expect(errors).toContain('End time must be after start time');
    expect(errors).toContain('Select at least one allowed language');
    expect(errors).toContain('Every problem score must be greater than zero');
  });

  it('shows structured API validation errors', () => {
    const error = { response: { data: { errors: ['First issue', 'Second issue'] } } };
    expect(getApiErrorMessage(error, 'Fallback')).toBe('First issue. Second issue');
  });
});

describe('getApiErrorMessage (error wording)', () => {
  it('reads msg, message and a string error from the response', () => {
    expect(getApiErrorMessage({ response: { data: { msg: 'a' } } }, 'x')).toBe('a');
    expect(getApiErrorMessage({ response: { data: { message: 'b' } } }, 'x')).toBe('b');
    expect(getApiErrorMessage({ response: { data: { error: 'c' } } }, 'x')).toBe('c');
    expect(getApiErrorMessage({ response: { data: { errors: ['one', 'two'] } } }, 'x')).toBe('one. two');
  });

  it('names a rate limit and an unreachable server, and otherwise uses the fallback', () => {
    expect(getApiErrorMessage({ response: { status: 429, data: {} } }, 'x')).toMatch(/too many requests/i);
    expect(getApiErrorMessage({ request: {}, code: 'ERR_NETWORK' }, 'x')).toMatch(/cannot reach the server/i);
    expect(getApiErrorMessage({ response: { status: 500, data: {} } }, 'Failed to load')).toBe('Failed to load');
    expect(getApiErrorMessage(undefined, 'Failed to load')).toBe('Failed to load');
  });
});
