import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Plus, Save, Trash2, AlertTriangle, CheckCircle2, ChevronLeft, Info, Settings } from 'lucide-react';
import api from '../api';
import { buildProblemPayload, buildMcqPayload, buildSubjectivePayload, buildStdinPayload, collectErrorMessages, isCodingType, toFormTestCase } from '../utils/problemForm';
import TestCasesEditor from '../components/TestCasesEditor';
import AlternateSolutionFields from '../components/AlternateSolutionFields';
import { PROBLEM_TEMPLATES } from '../utils/problemTemplates';
import { confirmAction } from '../utils/confirmAction';

const EditProblemPage = ({ user }) => {
  const { _id } = useParams();
  const navigate = useNavigate();

  // The form shows nothing until the problem has arrived, so a blank default form is never editable.
  const [loaded, setLoaded] = useState(false);
  const [formData, setFormData] = useState({
    problemType: 'function',
    title: '',
    description: '',
    difficulty: 'Easy',
    tags: '',
    isPremium: false,
    visibility: 'public',
    functionName: '',
    parameters: [{ name: '', type: '' }],
    returnType: '',
    compareConfig: {
      mode: 'EXACT',
      floatTolerance: 0,
      orderInsensitive: false
    },
    testCases: [{ inputs: '[]', expected: '', isSample: true }],
    referenceSolution: '',
    solutionLanguage: 'javascript',
    options: [{ text: '', isCorrect: false }, { text: '', isCorrect: false }],
    allowMultipleAnswers: false,
    maxWords: '',
    rubricNotes: '',
    // stdin-only, shown to students
    inputFormat: '',
    outputFormat: ''
  });

  const [apiError, setApiError] = useState('');
  const [apiErrors, setApiErrors] = useState([]);
  const [formErrors, setFormErrors] = useState({});
  const [validationReport, setValidationReport] = useState(null);
  const [isValidating, setIsValidating] = useState(false);
  const [isValidated, setIsValidated] = useState(false);

  const fieldError = (key) => formErrors[key];
  const fieldClassName = (key) => fieldError(key) ? 'input-error' : '';

  useEffect(() => {
    const fetchProblem = async () => {
      try {
        const res = await api.get(`/api/v1/problems/${_id}`);
        const problem = res.data;

        const transformedData = {
          ...problem,
          problemType: problem.problemType || 'function',
          tags: problem.tags ? problem.tags.join(', ') : '',
          parameters: Array.isArray(problem.parameters) && problem.parameters.length > 0
            ? problem.parameters
            : [{ name: '', type: '' }],
          compareConfig: {
            mode: problem.compareConfig?.mode || 'EXACT',
            floatTolerance: problem.compareConfig?.floatTolerance ?? 0,
            orderInsensitive: !!problem.compareConfig?.orderInsensitive
          },
          testCases: (problem.testCases || []).map((tc) => toFormTestCase(problem.problemType || 'function', tc)),
          referenceSolution: problem.referenceSolution || '',
          solutionLanguage: problem.solutionLanguage || 'javascript',
          alternateSolution: problem.alternateSolution || '',
          alternateSolutionLanguage: problem.alternateSolutionLanguage || '',
          options: Array.isArray(problem.options) && problem.options.length > 0
            ? problem.options
            : [{ text: '', isCorrect: false }, { text: '', isCorrect: false }],
          allowMultipleAnswers: !!problem.allowMultipleAnswers,
          maxWords: problem.maxWords ?? '',
          rubricNotes: problem.rubricNotes || '',
          inputFormat: problem.inputFormat || '',
          outputFormat: problem.outputFormat || ''
        };

        setFormData(transformedData);
        setIsValidated(true); // Initially valid since it's already in the DB
        setLoaded(true);
      } catch {
        setApiError('Error fetching problem for edit.');
      }
    };
    fetchProblem();
  }, [_id]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData({ ...formData, [name]: type === 'checkbox' ? checked : value });
    setIsValidated(false);
  };


  const handleParamChange = (index, e) => {
    const { name, value } = e.target;
    const next = [...formData.parameters];
    next[index][name] = value;
    setFormData({ ...formData, parameters: next });
    setIsValidated(false);
  };

  const removeParameter = (index) => {
    if (formData.parameters.length <= 1) return;
    setFormData({ ...formData, parameters: formData.parameters.filter((_, i) => i !== index) });
    setIsValidated(false);
  };

  const addParameter = () => {
    setFormData({ ...formData, parameters: [...formData.parameters, { name: '', type: '' }] });
    setIsValidated(false);
  };



  const handleOptionChange = (index, e) => {
    const { name, value, type, checked } = e.target;
    const next = [...formData.options];
    next[index] = { ...next[index], [name]: type === 'checkbox' ? checked : value };
    if (name === 'isCorrect' && checked && !formData.allowMultipleAnswers) {
      next.forEach((o, i) => { if (i !== index) o.isCorrect = false; });
    }
    setFormData({ ...formData, options: next });
    setIsValidated(false);
  };

  const addOption = () => {
    setFormData({ ...formData, options: [...formData.options, { text: '', isCorrect: false }] });
    setIsValidated(false);
  };

  const removeOption = (index) => {
    if (formData.options.length <= 2) return;
    setFormData({ ...formData, options: formData.options.filter((_, i) => i !== index) });
    setIsValidated(false);
  };

  const handleCompareConfigChange = (e) => {
    const { name, value, type, checked } = e.target;
    setFormData({
      ...formData,
      compareConfig: {
        ...formData.compareConfig,
        [name]: type === 'checkbox' ? checked : value
      }
    });
    setIsValidated(false);
  };

  const payloadBuilderFor = (problemType) => {
    if (problemType === 'mcq') return buildMcqPayload;
    if (problemType === 'subjective') return buildSubjectivePayload;
    if (problemType === 'stdin') return buildStdinPayload;
    return buildProblemPayload;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (formData.problemType === 'function' && !isValidated) return;
    setApiError('');
    setApiErrors([]);

    const { errors, payload } = payloadBuilderFor(formData.problemType)(formData);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setFormErrors({});

    try {
      await api.put(`/api/v1/problems/${_id}`, payload);
      navigate(`/problems/${_id}`, { state: { successMessage: 'Problem updated successfully!' } });
    } catch (err) {
      const data = err.response?.data;
      setApiError(data?.error || 'Failed to update problem');
      setApiErrors(Array.isArray(data?.errors) ? data.errors : []);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleValidate = async () => {
    if (formData.problemType !== 'function') return;
    setApiError('');
    setApiErrors([]);
    setValidationReport(null);
    setIsValidating(true);
    setIsValidated(false);

    const { errors, payload } = buildProblemPayload(formData);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      setIsValidating(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setFormErrors({});

    try {
      const resp = await api.post('/api/v1/preview/validate', payload);
      setValidationReport(resp.data);
      if (resp.data.schemaValid && resp.data.typeValidation && resp.data.wrapperGeneration && resp.data.referenceSolutionPassed) {
        setIsValidated(true);
      }
    } catch (err) {
      const data = err.response?.data;
      setApiError(data?.error || 'Validation request failed');
      setApiErrors(Array.isArray(data?.errors) ? data.errors : []);
    } finally {
      setIsValidating(false);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleTemplateSelect = async (e) => {
    const templateId = e.target.value;
    if (!templateId) return;

    const template = PROBLEM_TEMPLATES.find(t => t.id === templateId);
    if (!template) return;

    if (await confirmAction(`Applying template "${template.label}" will overwrite current function, parameters, and test cases. Continue?`, { confirmLabel: 'Apply template' })) {
      setFormData({
        ...formData,
        ...template.data
      });
      setIsValidated(false);
    }
    // reset selector
    e.target.value = "";
  };

  if (!loaded) {
    return apiError
      ? <div className="container" role="alert" style={{ padding: '80px', textAlign: 'center' }}>{apiError} <Link to="/problems">Back to problems</Link></div>
      : <div className="container" role="status" style={{ padding: '80px', textAlign: 'center', color: 'var(--text-muted)' }}>Loading problem...</div>;
  }

  return (
    <div className="container">
      <div className="flex-between mb-8">
        <Link to={`/problems/${_id}`} className="button button-outline" style={{ padding: '8px 12px' }}>
          <ChevronLeft size={18} /> Back
        </Link>
        <h1 style={{ fontSize: '1.75rem', margin: 0 }}>Edit Problem</h1>
        <div style={{ width: '80px' }}></div>
      </div>

      {collectErrorMessages(formErrors).length > 0 && (
        <div className="error-box">
          <strong>Fix the following:</strong>
          <ul>{collectErrorMessages(formErrors).map((error, index) => <li key={index}>{error}</li>)}</ul>
        </div>
      )}
      {apiError && (
        <div className="error-box">
          <strong>Error:</strong>
          <div>{apiError}</div>
          {apiErrors.length > 0 && (
            <ul>{apiErrors.map((error, index) => <li key={index}>{error}</li>)}</ul>
          )}
        </div>
      )}

      {validationReport && (
        <div className={`report-box ${validationReport.schemaValid && validationReport.typeValidation && validationReport.wrapperGeneration && validationReport.referenceSolutionPassed ? 'success' : 'failure'}`}>
          <h3>Validation Report</h3>
          <ul className="report-list">
            <li>{validationReport.schemaValid ? '✅' : '✗'} Schema Validation</li>
            <li>{validationReport.typeValidation ? '✅' : '✗'} Type Conversion Validation</li>
            <li>{validationReport.wrapperGeneration ? '✅' : '✗'} Wrapper Generation (JS, TS, PY, Java, Go, C#, C++, C)</li>
            <li>{validationReport.referenceSolutionPassed ? '✅' : '✗'} Reference Solution Verification</li>
          </ul>
          {validationReport.errors.length > 0 && (
            <div className="mt-10">
              <strong>Details:</strong>
              <ul>{validationReport.errors.map((err, i) => <li key={i}>{err}</li>)}</ul>
            </div>
          )}
          {validationReport.schemaValid && validationReport.typeValidation && validationReport.wrapperGeneration && validationReport.referenceSolutionPassed && (
            <div className="mt-10 success-text">✓ This problem is valid and ready to be updated.</div>
          )}
        </div>
      )}

      <div className="form-group problem-card">
        <label htmlFor="editproblem-problem-type">Problem Type</label>
        <select id="editproblem-problem-type" name="problemType" value={formData.problemType} onChange={handleChange}>
          <option value="function">Coding: function (LeetCode style)</option>
          <option value="stdin">Coding: full program (stdin / stdout)</option>
          <option value="mcq">Multiple Choice</option>
          <option value="subjective">Subjective (free-text, manually graded)</option>
        </select>
      </div>

      {formData.problemType === 'function' && (
        <div className="form-group problem-card">
          <label htmlFor="editproblem-start-from-a-template">Start from a template:</label>
          <select id="editproblem-start-from-a-template" onChange={handleTemplateSelect} defaultValue="">
            <option value="" disabled>Select a template...</option>
            {PROBLEM_TEMPLATES.map(t => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          <p className="form-hint">Selecting a template auto-fills the function name, parameters, and return type.</p>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mb-12">
        <h3 className="mb-4">Basic Information</h3>
        <div className="form-group mb-4">
          <label htmlFor="editproblem-title">Title</label>
          <input id="editproblem-title" type="text" name="title" value={formData.title} onChange={handleChange} className={fieldClassName('title')} placeholder="e.g. Two Sum" required />
          {fieldError('title') && <div className="error-text">{fieldError('title')}</div>}
        </div>
        <div className="form-group mb-4">
          <label htmlFor="editproblem-description">Description</label>
          <textarea id="editproblem-description" name="description" value={formData.description} onChange={handleChange} className={fieldClassName('description')} placeholder="Markdown supported..." style={{ height: '150px' }} required />
          {fieldError('description') && <div className="error-text">{fieldError('description')}</div>}
        </div>
        <div className="grid grid-cols-2 gap-6" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div className="form-group">
            <label htmlFor="editproblem-difficulty">Difficulty</label>
            <select id="editproblem-difficulty" name="difficulty" value={formData.difficulty} onChange={handleChange}>
              <option value="Easy">Easy</option>
              <option value="Medium">Medium</option>
              <option value="Hard">Hard</option>
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="editproblem-tags-comma-separated">Tags (comma-separated)</label>
            <input id="editproblem-tags-comma-separated" type="text" name="tags" value={formData.tags} onChange={handleChange} placeholder="array, string, dp" />
          </div>
        </div>
        <div className="form-group mt-4 mb-4">
          <label className="flex-center gap-2" style={{ justifyContent: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" name="isPremium" checked={formData.isPremium} onChange={handleChange} style={{ width: 'auto' }} />
            <span style={{ fontSize: '0.9rem' }}>Premium Problem</span>
          </label>
        </div>
        <div className="form-group mb-8">
          <label htmlFor="editproblem-who-can-use-this-problem">Who can use this problem</label>
          <select id="editproblem-who-can-use-this-problem" name="visibility" value={formData.visibility || 'public'} onChange={handleChange}>
            <option value="public">Public: every college can use and edit it</option>
            <option value="private" disabled={!user?.collegeId}>Private: only your college can see and edit it</option>
          </select>
          <small style={{ color: 'var(--text-secondary)' }}>
            Only the college that added a problem can delete it or change this setting.
          </small>
        </div>

        {formData.problemType === 'function' && (<>
        <h3 className="mb-4">Signature & Types</h3>
        <div className="grid grid-cols-2 gap-6 mb-6" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div className="form-group">
            <label htmlFor="editproblem-function-name">Function Name</label>
            <input id="editproblem-function-name" type="text" name="functionName" value={formData.functionName} onChange={handleChange} className={fieldClassName('functionName')} placeholder="e.g. solve" required />
            {fieldError('functionName') && <div className="error-text">{fieldError('functionName')}</div>}
          </div>
          <div className="form-group">
            <label htmlFor="editproblem-return-type">Return Type</label>
            <input id="editproblem-return-type" type="text" name="returnType" value={formData.returnType} onChange={handleChange} className={fieldClassName('returnType')} placeholder="e.g. number or array<number>" required />
            {fieldError('returnType') && <div className="error-text">{fieldError('returnType')}</div>}
          </div>
        </div>

        <h4 className="mb-4" style={{ fontSize: '1rem' }}>Parameters</h4>
        {formData.parameters.map((p, i) => (
          <div key={i} className="flex-center gap-4 mb-4">
            <div style={{ flex: 1 }}>
              <input
                type="text"
                name="name"
                placeholder="Name"
                value={p.name}
                onChange={(e) => handleParamChange(i, e)}
                className={fieldClassName(`parameters.${i}.name`)}
              />
            </div>
            <div style={{ flex: 1 }}>
              <input
                type="text"
                name="type"
                placeholder="Type (e.g. array<number>)"
                value={p.type}
                onChange={(e) => handleParamChange(i, e)}
                className={fieldClassName(`parameters.${i}.type`)}
              />
            </div>
            <button type="button" aria-label="Remove parameter" title="Remove parameter" onClick={() => removeParameter(i)} className="button button-outline" style={{ color: 'var(--error)', padding: '10px' }}>
              <Trash2 size={18} />
            </button>
          </div>
        ))}
        <button type="button" onClick={addParameter} className="button button-outline mb-8" style={{ width: '100%' }}>
          <Plus size={16} /> Add Parameter
        </button>

        <h3 className="mb-4">Compare Configuration</h3>
        <div className="grid grid-cols-2 gap-6 mb-4" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div className="form-group">
            <label htmlFor="editproblem-comparison-mode">Comparison Mode</label>
            <select id="editproblem-comparison-mode" name="mode" value={formData.compareConfig.mode} onChange={handleCompareConfigChange}>
              <option value="EXACT">EXACT</option>
              <option value="STRUCTURAL">STRUCTURAL</option>
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="editproblem-float-tolerance">Float Tolerance</label>
            <input id="editproblem-float-tolerance" type="number" step="0.000001" name="floatTolerance" value={formData.compareConfig.floatTolerance} onChange={handleCompareConfigChange} />
          </div>
        </div>
        <div className="form-group mb-8">
          <label className="flex-center gap-2" style={{ justifyContent: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" name="orderInsensitive" checked={!!formData.compareConfig.orderInsensitive} onChange={handleCompareConfigChange} style={{ width: 'auto' }} />
            <span style={{ fontSize: '0.9rem' }}>Order Insensitive Arrays (Useful for "any order" results)</span>
          </label>
        </div>

        </>)}

        {formData.problemType === 'stdin' && (<>
        <h3 className="mb-4">Input & Output Format</h3>
        <div className="grid grid-cols-2 gap-6 mb-8" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div className="form-group">
            <label htmlFor="editproblem-input-format-shown-to-students">Input Format (shown to students)</label>
            <textarea id="editproblem-input-format-shown-to-students" name="inputFormat" value={formData.inputFormat || ''} onChange={handleChange} placeholder="e.g. The first line has n. The second line has n integers." style={{ height: '90px' }} />
          </div>
          <div className="form-group">
            <label htmlFor="editproblem-output-format-shown-to-students">Output Format (shown to students)</label>
            <textarea id="editproblem-output-format-shown-to-students" name="outputFormat" value={formData.outputFormat || ''} onChange={handleChange} placeholder="e.g. Print their sum." style={{ height: '90px' }} />
          </div>
        </div>
        </>)}

        {isCodingType(formData.problemType) && (<>
        <h3 className="mb-4">Reference Solution</h3>
        <p className="form-hint mb-4">A correct solution. It is the source of truth: expected outputs are generated from it, and the problem cannot be saved while any expected output disagrees with it. Students never see it.</p>
        <div className="form-group mb-4">
          <label htmlFor="editproblem-solution-language">Solution Language</label>
          <select id="editproblem-solution-language" name="solutionLanguage" value={formData.solutionLanguage} onChange={handleChange}>
            <option value="javascript">JavaScript</option>
                          <option value="typescript">TypeScript</option>
                          <option value="python">Python</option>

            <option value="java">Java</option>
            <option value="go">Go</option>
            <option value="cpp">C++</option>
            <option value="c">C</option>
            <option value="csharp">C#</option>
          </select>
        </div>
        <div className="form-group mb-8">
          <label htmlFor="editproblem-reference-code">Reference Code</label>
          <textarea id="editproblem-reference-code"
            name="referenceSolution"
            value={formData.referenceSolution}
            onChange={handleChange}
            placeholder="Write a correct solution here..."
            style={{ height: '200px', fontFamily: "'JetBrains Mono', monospace" }}
            className={fieldClassName('referenceSolution')}
            required
          />
          {fieldError('referenceSolution') && <div className="error-text">{fieldError('referenceSolution')}</div>}
        </div>

        <AlternateSolutionFields formData={formData} onChange={handleChange} />

        <TestCasesEditor
          formData={formData}
          onChange={(testCases) => { setFormData((prev) => ({ ...prev, testCases })); setIsValidated(false); }}
          fieldError={fieldError}
          fieldClassName={fieldClassName}
        />
        </>)}

        {formData.problemType === 'mcq' && (
          <div className="mb-8">
            <h3 className="mb-2">Options</h3>
            {fieldError('options') && <div className="error-text mb-4">{fieldError('options')}</div>}
            <div className="form-group mb-4">
              <label className="flex-center gap-2" style={{ justifyContent: 'flex-start', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={formData.allowMultipleAnswers}
                  onChange={(e) => setFormData({ ...formData, allowMultipleAnswers: e.target.checked })}
                  style={{ width: 'auto' }}
                />
                <span style={{ fontSize: '0.9rem' }}>Allow multiple correct answers</span>
              </label>
            </div>
            {formData.options.map((o, i) => (
              <div key={i} className="flex-center gap-4 mb-4">
                <label className="flex-center gap-2" style={{ cursor: 'pointer' }}>
                  <input
                    type={formData.allowMultipleAnswers ? 'checkbox' : 'radio'}
                    name="isCorrect"
                    checked={!!o.isCorrect}
                    onChange={(e) => handleOptionChange(i, e)}
                    style={{ width: 'auto' }}
                  />
                </label>
                <div style={{ flex: 1 }}>
                  <input type="text" name="text" placeholder={`Option ${i + 1}`} value={o.text} onChange={(e) => handleOptionChange(i, e)} />
                </div>
                <button type="button" aria-label="Remove option" title="Remove option" onClick={() => removeOption(i)} className="button button-outline" style={{ color: 'var(--error)', padding: '10px' }} disabled={formData.options.length <= 2}>
                  <Trash2 size={18} />
                </button>
              </div>
            ))}
            <button type="button" onClick={addOption} className="button button-outline" style={{ width: '100%' }}>
              <Plus size={16} /> Add Option
            </button>
          </div>
        )}

        {formData.problemType === 'subjective' && (
          <div className="mb-8">
            <h3 className="mb-4">Grading Guidance</h3>
            <div className="form-group mb-4">
              <label htmlFor="editproblem-max-words-optional">Max Words (optional)</label>
              <input id="editproblem-max-words-optional" type="number" min="1" value={formData.maxWords} onChange={(e) => setFormData({ ...formData, maxWords: e.target.value })} className={fieldClassName('maxWords')} placeholder="e.g. 200" />
              {fieldError('maxWords') && <div className="error-text">{fieldError('maxWords')}</div>}
            </div>
            <div className="form-group mb-4">
              <label htmlFor="editproblem-rubric-notes-faculty-only-never-shown-to">Rubric Notes (faculty-only, never shown to students)</label>
              <textarea id="editproblem-rubric-notes-faculty-only-never-shown-to" value={formData.rubricNotes} onChange={(e) => setFormData({ ...formData, rubricNotes: e.target.value })} placeholder="What should a full-score answer cover?" style={{ height: '120px' }} />
            </div>
          </div>
        )}

        <div className="flex-between gap-4 mt-8">
          {formData.problemType === 'function' && (
            <button type="button" onClick={handleValidate} className="button button-outline" style={{ flex: 1, padding: '14px' }} disabled={isValidating}>
              {isValidating ? 'Validating...' : 'Validate Problem'}
            </button>
          )}
          <button type="submit" className="button" style={{ flex: 1, padding: '14px' }} disabled={(formData.problemType === 'function' && (!isValidated || isValidating))}>
            <Save size={20} /> Update Problem
          </button>
        </div>
      </form>
    </div>
  );
};

export default EditProblemPage;
