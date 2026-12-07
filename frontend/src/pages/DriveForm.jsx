import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { emptyRound } from '../utils/driveForm';

const DriveForm = ({ initialData, assessmentsList, onSubmit, submitLabel, saving, error }) => {
  const [formData, setFormData] = useState(initialData);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: value });
  };

  const updateRound = (idx, field, value) => {
    const rounds = formData.rounds.map((r, i) => (i === idx ? { ...r, [field]: value } : r));
    setFormData({ ...formData, rounds });
  };

  const addRound = () => {
    setFormData({ ...formData, rounds: [...formData.rounds, emptyRound()] });
  };

  const removeRound = (idx) => {
    setFormData({ ...formData, rounds: formData.rounds.filter((_, i) => i !== idx) });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    onSubmit(formData);
  };

  return (
    <form onSubmit={handleSubmit}>
      {error && <div className="error-box">{error}</div>}

      <div className="problem-card" style={{ marginBottom: '20px' }}>
        <h3>Basic Information</h3>
        <div className="form-group">
          <label htmlFor="driveform-company-name">Company Name:</label>
          <input id="driveform-company-name" type="text" name="companyName" value={formData.companyName} onChange={handleChange} required />
        </div>
        <div className="form-group">
          <label htmlFor="driveform-description">Description:</label>
          <textarea id="driveform-description" name="description" value={formData.description} onChange={handleChange} />
        </div>
        <div className="form-group">
          <label htmlFor="driveform-status">Status:</label>
          <select id="driveform-status" name="status" value={formData.status} onChange={handleChange}>
            <option value="Draft">Draft</option>
            <option value="Active">Active</option>
            <option value="Closed">Closed</option>
          </select>
        </div>
      </div>

      <div className="problem-card" style={{ marginBottom: '20px' }}>
        <h3>Eligibility</h3>
        <div className="form-group">
          <label htmlFor="driveform-eligible-sections-comma-separated-leave-">Eligible Sections (comma-separated, leave blank for all):</label>
          <input id="driveform-eligible-sections-comma-separated-leave-"
            type="text"
            name="eligibilitySections"
            placeholder="CSE-A, CSE-B"
            value={formData.eligibilitySections}
            onChange={handleChange}
          />
        </div>
        <div className="form-group">
          <label htmlFor="driveform-other-eligibility-notes-not-auto-enforce">Other eligibility notes (not auto-enforced, for reference only):</label>
          <textarea id="driveform-other-eligibility-notes-not-auto-enforce"
            name="eligibilityNotes"
            placeholder="e.g. Min CGPA 7.0, no active backlogs"
            value={formData.eligibilityNotes}
            onChange={handleChange}
          />
        </div>
      </div>

      <div className="problem-card" style={{ marginBottom: '20px' }}>
        <div className="flex-between mb-2">
          <h3 style={{ margin: 0 }}>Rounds</h3>
          <button type="button" className="button button-outline" onClick={addRound}>
            <Plus size={16} /> Add Round
          </button>
        </div>

        {formData.rounds.map((round, idx) => (
          <div
            key={idx}
            style={{
              display: 'grid',
              gridTemplateColumns: '2fr 1fr 2fr 2fr auto',
              gap: '10px',
              alignItems: 'flex-end',
              marginBottom: '12px',
              paddingBottom: '12px',
              borderBottom: '1px dashed var(--border)'
            }}
          >
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor={`driveform-round-${idx}-name`}>Round {idx + 1} Name:</label>
              <input id={`driveform-round-${idx}-name`} type="text" value={round.name} onChange={(e) => updateRound(idx, 'name', e.target.value)} required />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor={`driveform-round-${idx}-type`}>Type:</label>
              <select id={`driveform-round-${idx}-type`} value={round.type} onChange={(e) => updateRound(idx, 'type', e.target.value)}>
                <option value="interview">Interview</option>
                <option value="assessment">Assessment</option>
              </select>
            </div>
            {round.type === 'assessment' ? (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label htmlFor={`driveform-round-${idx}-assessment`}>Linked Assessment:</label>
                <select id={`driveform-round-${idx}-assessment`} value={round.assessmentId} onChange={(e) => updateRound(idx, 'assessmentId', e.target.value)}>
                  <option value="">Choose an assessment...</option>
                  {assessmentsList.map((a) => (
                    <option key={a._id} value={a._id}>{a.title}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div />
            )}
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label htmlFor={`driveform-round-${idx}-criteria`}>Pass Criteria (free text):</label>
              <input
                id={`driveform-round-${idx}-criteria`}
                type="text"
                placeholder="e.g. Score >= 40%"
                value={round.passCriteria}
                onChange={(e) => updateRound(idx, 'passCriteria', e.target.value)}
              />
            </div>
            <button
              type="button"
              className="button button-outline"
              style={{ color: 'var(--error)', borderColor: 'rgba(239, 68, 68, 0.2)' }}
              onClick={() => removeRound(idx)}
              disabled={formData.rounds.length === 1}
              aria-label="Remove round"
              title="Remove round"
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>

      <div className="mt-20">
        <button type="submit" className="button button-primary" style={{ padding: '12px 36px' }} disabled={saving}>
          {saving ? 'Saving...' : submitLabel}
        </button>
      </div>
    </form>
  );
};

export default DriveForm;
