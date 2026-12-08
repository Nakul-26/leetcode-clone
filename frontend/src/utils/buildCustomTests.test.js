import { describe, it, expect } from 'vitest';
import { buildCustomTests, initialTestCases, emptyTestCase, testCaseIssue, testCaseIssues, MAX_CUSTOM_TESTS } from './buildCustomTests';

const fnProblem = {
  problemType: 'function',
  testCases: [{ inputs: [[2, 7], 9], expected: [0, 1], isSample: true }]
};
const stdinProblem = {
  problemType: 'stdin',
  testCases: [{ inputs: ['3\n1 2 3\n'], expected: '6\n', isSample: true }]
};

describe('buildCustomTests (JUDGE_FIX_PLAN Phase 6)', () => {
  it('never sends an expected value: the server works it out (P1)', () => {
    // Editing sample 1's input used to keep sample 1's answer, so correct code failed.
    const [t] = buildCustomTests(['[[1, 1], 2]'], fnProblem);
    expect(t).toEqual({ inputs: [[1, 1], 2] });
  });

  it('stdin cases are plain text, not JSON (P9)', () => {
    expect(initialTestCases(stdinProblem)).toEqual(['3\n1 2 3\n']);
    expect(buildCustomTests(['5\n'], stdinProblem)).toEqual([{ inputs: ['5\n'] }]);
    expect(emptyTestCase(stdinProblem)).toBe('');
  });

  it('skips cases that were added but never filled in', () => {
    expect(buildCustomTests(['[[1, 1], 2]', '[]', '  '], fnProblem)).toEqual([{ inputs: [[1, 1], 2] }]);
    expect(buildCustomTests(['5\n', '', '\n'], stdinProblem)).toEqual([{ inputs: ['5\n'] }]);
  });

  it('still sends one case when every case is blank', () => {
    expect(buildCustomTests(['[]', '[]'], fnProblem)).toEqual([{ inputs: [] }]);
    expect(buildCustomTests(['', ''], stdinProblem)).toEqual([{ inputs: [''] }]);
  });

  it('function cases start as the samples in JSON', () => {
    expect(initialTestCases(fnProblem)).toEqual(['[[2,7],9]']);
    expect(emptyTestCase(fnProblem)).toBe('[]');
  });

  it(`sends at most ${MAX_CUSTOM_TESTS} cases (P2)`, () => {
    expect(buildCustomTests(Array(12).fill('[1]'), fnProblem)).toHaveLength(MAX_CUSTOM_TESTS);
  });

  it('throws on invalid JSON for function problems', () => {
    expect(() => buildCustomTests(['[1,'], fnProblem)).toThrow();
  });

  describe('testCaseIssue: tells the student what is wrong with a case', () => {
    const typed = {
      problemType: 'function',
      parameters: [{ name: 'nums', type: 'array<number>' }, { name: 'target', type: 'number' }]
    };
    it('accepts a good case and ignores blank ones', () => {
      expect(testCaseIssue('[[2,7,11,15], 9]', typed)).toBeNull();
      expect(testCaseIssue('[]', typed)).toBeNull();
      expect(testCaseIssue('', typed)).toBeNull();
    });
    it('reports invalid JSON', () => {
      expect(testCaseIssue('[[2,7', typed)).toMatch(/not valid JSON/);
      expect(testCaseIssue('[nums, 9]', typed)).toMatch(/not valid JSON/);
    });
    it('reports the wrong number of arguments by name', () => {
      expect(testCaseIssue('[[2,7]]', typed)).toMatch(/expected 2 arguments \(nums, target\) but found 1/);
    });
    it('reports a value of the wrong type', () => {
      expect(testCaseIssue('[[2,7], "9"]', typed)).toBe('target: expected a number, got a string.');
      expect(testCaseIssue('[[2,"x"], 9]', typed)).toBe('nums: item 2: expected a number, got a string.');
    });
    it('hints to wrap a single list argument', () => {
      const one = { problemType: 'function', parameters: [{ name: 'nums', type: 'array<number>' }] };
      expect(testCaseIssue('[1,2,3]', one)).toMatch(/wrap it again: \[\[1,2,3\]\]/);
      expect(testCaseIssue('[[1,2,3]]', one)).toBeNull();
    });
    it('never rejects stdin text and returns one entry per case', () => {
      expect(testCaseIssue('anything { at all', { problemType: 'stdin' })).toBeNull();
      expect(testCaseIssues(['[[1],2]', '[1'], typed)).toHaveLength(2);
    });
  });
});
