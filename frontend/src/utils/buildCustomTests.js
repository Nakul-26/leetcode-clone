import { checkValueAgainstType } from './typeValidator';

// The editable test cases under the IDE, for Run (JUDGE_FIX_PLAN Phase 6).
//
// Function problems: each case is a JSON array of arguments, e.g. [[2,7,11,15], 9].
// Stdin problems: each case is the raw text the program reads, typed as-is.
//
// Only inputs are sent. The server works out each expected output itself (the matching sample's
// answer, or the reference solution's output), so a student's own case is never compared with
// an answer that belongs to a different input.

// Must match MAX_CUSTOM_TESTS in assessment-api problems.service.js.
export const MAX_CUSTOM_TESTS = 8;

export const isStdinProblem = (problem) => (problem?.problemType || 'function') === 'stdin';

export function emptyTestCase(problem) {
  return isStdinProblem(problem) ? '' : '[]';
}

// The sample tests, as editable strings, to start the editor with.
export function initialTestCases(problem) {
  const samples = (problem?.testCases || []).filter((tc) => tc.isSample).slice(0, MAX_CUSTOM_TESTS);
  if (samples.length === 0) return [emptyTestCase(problem)];
  return samples.map((tc) => {
    if (isStdinProblem(problem)) {
      return String(Array.isArray(tc.inputs) ? (tc.inputs[0] ?? '') : (tc.inputs ?? ''));
    }
    return typeof tc.inputs === 'string' ? tc.inputs : JSON.stringify(tc.inputs);
  });
}

// A case nobody has typed into yet: the new-case placeholder, or only whitespace.
export function isBlankTestCase(str, problem) {
  const text = String(str ?? '');
  if (isStdinProblem(problem)) return text.trim() === '';
  const compact = text.replace(/\s/g, '');
  return compact === '' || compact === '[]';
}

// Throws (JSON.parse) on a function-problem case that is not valid JSON.
// Cases left blank are skipped when others are filled in, so an "Add Case" that was never
// used does not fail the whole run. If every case is blank, one is still sent: a problem that
// takes no input is legitimate.
export function buildCustomTests(testCaseStrings, problem) {
  const filled = testCaseStrings.filter((str) => !isBlankTestCase(str, problem));
  const used = filled.length > 0 ? filled : testCaseStrings.slice(0, 1);
  return used.slice(0, MAX_CUSTOM_TESTS).map((str) => {
    if (isStdinProblem(problem)) return { inputs: [str ?? ''] };
    const parsed = JSON.parse(str || '[]');
    return { inputs: Array.isArray(parsed) ? parsed : [parsed] };
  });
}

// What is wrong with one function-problem case, or null when it is fine (or blank). Stdin text is
// free-form, so it is never rejected. The message names the parameter, so a student can fix it.
export function testCaseIssue(str, problem) {
  if (isStdinProblem(problem) || isBlankTestCase(str, problem)) return null;
  let parsed;
  try {
    parsed = JSON.parse(str);
  } catch (err) {
    return `not valid JSON (${String(err.message).replace(/^JSON\.parse: /, '')}). Write the arguments as a JSON array, like [[2,7,11,15], 9].`;
  }
  const args = Array.isArray(parsed) ? parsed : [parsed];
  const params = (problem?.parameters || []).filter((p) => p?.name);
  if (params.length === 0) return null;

  if (args.length !== params.length) {
    const names = params.map((p) => p.name).join(', ');
    const wrapHint = params.length === 1 && Array.isArray(parsed) && !checkValueAgainstType(parsed, params[0].type)
      ? ` If the whole list is the one argument, wrap it again: [${str.trim()}].`
      : '';
    return `expected ${params.length} argument${params.length === 1 ? '' : 's'} (${names}) but found ${args.length}.${wrapHint}`;
  }
  for (let i = 0; i < params.length; i += 1) {
    const problemText = checkValueAgainstType(args[i], params[i].type);
    if (problemText) return `${params[i].name}: ${problemText}.`;
  }
  return null;
}

// One entry per case: the problem text, or null.
export function testCaseIssues(testCaseStrings, problem) {
  return testCaseStrings.map((str) => testCaseIssue(str, problem));
}
