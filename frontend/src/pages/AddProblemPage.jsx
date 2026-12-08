import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Save, Trash2, AlertTriangle, CheckCircle2, ChevronLeft, Info, Settings } from 'lucide-react';
import api from '../api';
import { buildProblemPayload, buildMcqPayload, buildSubjectivePayload, buildStdinPayload, collectErrorMessages, isCodingType } from '../utils/problemForm';
import TestCasesEditor from '../components/TestCasesEditor';
import AlternateSolutionFields from '../components/AlternateSolutionFields';
import { PROBLEM_TEMPLATES } from '../utils/problemTemplates';
import { confirmAction } from '../utils/confirmAction';

const AddProblemPage = ({ user }) => {
  const navigate = useNavigate();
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
    // mcq-only
    options: [{ text: '', isCorrect: false }, { text: '', isCorrect: false }],
    allowMultipleAnswers: false,
    // subjective-only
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
    // Coding problems must be Validated first (deep judge-based check); mcq/subjective
    // have no judge step at all, so there's nothing to gate on.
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
      const res = await api.post('/api/v1/problems', payload);
      const newProblemId = res.data.problem?._id || res.data._id;
      navigate(`/problems/${newProblemId}`, { state: { successMessage: 'Problem created successfully!' } });
    } catch (err) {
      const data = err.response?.data;
      setApiError(data?.error || 'Failed to create problem');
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
    e.target.value = "";
  };

  return (
    <div className="container fade-in">
      <div className="flex-between mb-8">
        <button onClick={() => navigate(-1)} className="button button-outline" style={{ padding: '8px 12px' }}>
          <ChevronLeft size={18} /> Back
        </button>
        <h1 style={{ fontSize: '1.75rem' }}>Create New Problem</h1>
        <div style={{ width: '80px' }}></div>
      </div>

      {collectErrorMessages(formErrors).length > 0 && (
        <div className="error-box mb-8">
          <div className="flex-center gap-2 mb-2" style={{ justifyContent: 'flex-start' }}>
            <AlertTriangle size={18} />
            <strong>Fix the following before submitting:</strong>
          </div>
          <ul style={{ paddingLeft: '24px' }}>
            {collectErrorMessages(formErrors).map((error, index) => <li key={index}>{error}</li>)}
          </ul>
        </div>
      )}

      {apiError && (
        <div className="error-box mb-8">
          <div className="flex-center gap-2 mb-2" style={{ justifyContent: 'flex-start' }}>
            <AlertTriangle size={18} />
            <strong>Error:</strong>
          </div>
          <div>{apiError}</div>
          {apiErrors.length > 0 && (
            <ul style={{ paddingLeft: '24px', marginTop: '8px' }}>
              {apiErrors.map((error, index) => <li key={index}>{error}</li>)}
            </ul>
          )}
        </div>
      )}

      {validationReport && (
        <div className={`report-box ${validationReport.schemaValid && validationReport.typeValidation && validationReport.wrapperGeneration && validationReport.referenceSolutionPassed ? 'success' : 'failure'}`}>
          <div className="flex-center gap-2 mb-4" style={{ justifyContent: 'flex-start' }}>
            <Info size={20} />
            <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Validation Report</h3>
          </div>
          <ul className="report-list">
            <li>{validationReport.schemaValid ? <CheckCircle2 size={16} color="var(--success)" /> : <AlertTriangle size={16} color="var(--error)" />} Schema Validation</li>
            <li>{validationReport.typeValidation ? <CheckCircle2 size={16} color="var(--success)" /> : <AlertTriangle size={16} color="var(--error)" />} Type Conversion Validation</li>
            <li>{validationReport.wrapperGeneration ? <CheckCircle2 size={16} color="var(--success)" /> : <AlertTriangle size={16} color="var(--error)" />} Wrapper Generation (JS, TS, PY, Java, Go, C#, C++, C)</li>
            <li>{validationReport.referenceSolutionPassed ? <CheckCircle2 size={16} color="var(--success)" /> : <AlertTriangle size={16} color="var(--error)" />} Reference Solution Verification</li>
          </ul>
          {validationReport.errors.length > 0 && (
            <div className="mt-4 p-4" style={{ background: 'rgba(0,0,0,0.2)', borderRadius: '8px' }}>
              <strong>Details:</strong>
              <ul style={{ paddingLeft: '20px', marginTop: '8px', fontSize: '0.85rem' }}>
                {validationReport.errors.map((err, i) => <li key={i}>{err}</li>)}
              </ul>
            </div>
          )}
          {validationReport.schemaValid && validationReport.typeValidation && validationReport.wrapperGeneration && validationReport.referenceSolutionPassed && (
            <div className="mt-4 success-text flex-center gap-2" style={{ justifyContent: 'flex-start' }}>
              <CheckCircle2 size={18} />
              <span>This problem is valid and ready to be published.</span>
            </div>
          )}
        </div>
      )}

      <div className="problem-card mb-8">
        <div className="flex-center gap-2 mb-4" style={{ justifyContent: 'flex-start' }}>
          <Settings size={20} color="var(--primary)" />
          <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Problem Type</h3>
        </div>
        <div className="form-group">
          <select
            name="problemType"
            value={formData.problemType}
            onChange={(e) => { handleChange(e); setValidationReport(null); }}
            style={{ marginTop: '8px' }}
          >
            <option value="function">Coding: function (LeetCode style)</option>
            <option value="stdin">Coding: full program (stdin / stdout)</option>
            <option value="mcq">Multiple Choice</option>
            <option value="subjective">Subjective (free-text, manually graded)</option>
          </select>
          <p className="form-hint">
            {formData.problemType === 'mcq' && 'Auto-graded: correct iff the student picks exactly the marked option(s).'}
            {formData.problemType === 'subjective' && 'Ungraded on submit — a faculty/admin manually scores each answer afterward.'}
            {formData.problemType === 'function' && 'Students write one function; the judge calls it with the arguments of each test and compares the return value.'}
            {formData.problemType === 'stdin' && 'Students write a whole program that reads the input and prints the answer; the printed text is compared with the expected output.'}
          </p>
        </div>
      </div>

      {formData.problemType === 'function' && (
        <div className="problem-card mb-8">
          <div className="flex-center gap-2 mb-4" style={{ justifyContent: 'flex-start' }}>
            <Settings size={20} color="var(--primary)" />
            <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Templates</h3>
          </div>
          <div className="form-group">
            <label htmlFor="addproblem-start-from-a-template">Start from a template:</label>
            <select id="addproblem-start-from-a-template" onChange={handleTemplateSelect} defaultValue="" style={{ marginTop: '8px' }}>
              <option value="" disabled>Select a template...</option>
              {PROBLEM_TEMPLATES.map(t => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
            <p className="form-hint">Selecting a template auto-fills the function name, parameters, and return type.</p>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mb-12">
        <h3 className="mb-4">Basic Information</h3>
        <div className="form-group mb-4">
          <label htmlFor="addproblem-title">Title</label>
          <input id="addproblem-title" type="text" name="title" value={formData.title} onChange={handleChange} className={fieldClassName('title')} placeholder="e.g. Two Sum" required />
          {fieldError('title') && <div className="error-text">{fieldError('title')}</div>}
        </div>
        <div className="form-group mb-4">
          <label htmlFor="addproblem-description">Description</label>
          <textarea id="addproblem-description" name="description" value={formData.description} onChange={handleChange} className={fieldClassName('description')} placeholder="Markdown supported..." style={{ height: '150px' }} required />
          {fieldError('description') && <div className="error-text">{fieldError('description')}</div>}
        </div>
        <div className="grid grid-cols-2 gap-6" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div className="form-group">
            <label htmlFor="addproblem-difficulty">Difficulty</label>
            <select id="addproblem-difficulty" name="difficulty" value={formData.difficulty} onChange={handleChange}>
              <option value="Easy">Easy</option>
              <option value="Medium">Medium</option>
              <option value="Hard">Hard</option>
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="addproblem-tags-comma-separated">Tags (comma-separated)</label>
            <input id="addproblem-tags-comma-separated" type="text" name="tags" value={formData.tags} onChange={handleChange} placeholder="array, string, dp" />
          </div>
        </div>
        <div className="form-group mt-4 mb-4">
          <label className="flex-center gap-2" style={{ justifyContent: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" name="isPremium" checked={formData.isPremium} onChange={handleChange} style={{ width: 'auto' }} />
            <span style={{ fontSize: '0.9rem' }}>Premium Problem</span>
          </label>
        </div>
        <div className="form-group mb-8">
          <label htmlFor="addproblem-who-can-use-this-problem">Who can use this problem</label>
          <select id="addproblem-who-can-use-this-problem" name="visibility" value={formData.visibility || 'public'} onChange={handleChange}>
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
            <label htmlFor="addproblem-function-name">Function Name</label>
            <input id="addproblem-function-name" type="text" name="functionName" value={formData.functionName} onChange={handleChange} className={fieldClassName('functionName')} placeholder="e.g. solve" required />
            {fieldError('functionName') && <div className="error-text">{fieldError('functionName')}</div>}
          </div>
          <div className="form-group">
            <label htmlFor="addproblem-return-type">Return Type</label>
            <input id="addproblem-return-type" type="text" name="returnType" value={formData.returnType} onChange={handleChange} className={fieldClassName('returnType')} placeholder="e.g. number or array<number>" required />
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
            <label htmlFor="addproblem-comparison-mode">Comparison Mode</label>
            <select id="addproblem-comparison-mode" name="mode" value={formData.compareConfig.mode} onChange={handleCompareConfigChange}>
              <option value="EXACT">EXACT</option>
              <option value="STRUCTURAL">STRUCTURAL</option>
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="addproblem-float-tolerance">Float Tolerance</label>
            <input id="addproblem-float-tolerance" type="number" step="0.000001" name="floatTolerance" value={formData.compareConfig.floatTolerance} onChange={handleCompareConfigChange} />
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
            <label htmlFor="addproblem-input-format-shown-to-students">Input Format (shown to students)</label>
            <textarea id="addproblem-input-format-shown-to-students" name="inputFormat" value={formData.inputFormat || ''} onChange={handleChange} placeholder="e.g. The first line has n. The second line has n integers." style={{ height: '90px' }} />
          </div>
          <div className="form-group">
            <label htmlFor="addproblem-output-format-shown-to-students">Output Format (shown to students)</label>
            <textarea id="addproblem-output-format-shown-to-students" name="outputFormat" value={formData.outputFormat || ''} onChange={handleChange} placeholder="e.g. Print their sum." style={{ height: '90px' }} />
          </div>
        </div>
        </>)}

        {isCodingType(formData.problemType) && (<>
        <h3 className="mb-4">Reference Solution</h3>
        <p className="form-hint mb-4">A correct solution. It is the source of truth: expected outputs are generated from it, and the problem cannot be saved while any expected output disagrees with it. Students never see it.</p>
        <div className="form-group mb-4">
          <label htmlFor="addproblem-solution-language">Solution Language</label>
          <select id="addproblem-solution-language" name="solutionLanguage" value={formData.solutionLanguage} onChange={handleChange}>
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
          <label htmlFor="addproblem-reference-code">Reference Code</label>
          <textarea id="addproblem-reference-code"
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
              <label htmlFor="addproblem-max-words-optional">Max Words (optional)</label>
              <input id="addproblem-max-words-optional" type="number" min="1" value={formData.maxWords} onChange={(e) => setFormData({ ...formData, maxWords: e.target.value })} className={fieldClassName('maxWords')} placeholder="e.g. 200" />
              {fieldError('maxWords') && <div className="error-text">{fieldError('maxWords')}</div>}
            </div>
            <div className="form-group mb-4">
              <label htmlFor="addproblem-rubric-notes-faculty-only-never-shown-to">Rubric Notes (faculty-only, never shown to students)</label>
              <textarea id="addproblem-rubric-notes-faculty-only-never-shown-to" value={formData.rubricNotes} onChange={(e) => setFormData({ ...formData, rubricNotes: e.target.value })} placeholder="What should a full-score answer cover?" style={{ height: '120px' }} />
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
            <Save size={20} /> Create Problem
          </button>
        </div>
      </form>
    </div>
  );
};

export default AddProblemPage;
