import { useState } from 'react';
import { useAuthStore, api, apiErrorMessage } from '@funti3r/web-core';
import { AddressStep } from './kyc/AddressStep.js';
import { GovernmentIdStep } from './kyc/GovernmentIdStep.js';
import { IdentityStep } from './kyc/IdentityStep.js';
import { INITIAL_KYC_DATA, KYC_STEPS, isStepValid, type KYCFormData } from './kyc/kycData.js';
import { StepIndicator } from './kyc/StepIndicator.js';
import { TaxBankStep } from './kyc/TaxBankStep.js';

interface KYCFormProps {
  onSubmitSuccess?: () => void;
}

/** The four-step KYC wizard: collects the form, gates each step on its required fields, and submits it. */
export function KYCForm({ onSubmitSuccess }: KYCFormProps): JSX.Element {
  const { user } = useAuthStore();
  const [currentStep, setCurrentStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const [formData, setFormData] = useState<KYCFormData>(INITIAL_KYC_DATA);

  const handleChange = (
    section: keyof KYCFormData,
    field: string,
    value: string,
  ): void => {
    setFormData((prev) => ({
      ...prev,
      [section]: {
        ...prev[section],
        [field]: value,
      },
    }));
  };

  const stepValid = isStepValid(currentStep, formData);

  const handleSubmit = async (): Promise<void> => {
    if (!user?.userId) {
      setError('You must be logged in to submit KYC');
      return;
    }
    if (![1, 2, 3, 4].every((s) => isStepValid(s, formData))) {
      setError('Please complete all required fields before submitting.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      await api.post('/compliance/submit', {
        userId: user.userId,
        ...formData,
      });

      setSuccess(true);
      if (onSubmitSuccess) onSubmitSuccess();
    } catch (err) {
      setError(apiErrorMessage(err, 'Failed to submit KYC'));
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div>
        <p style={{ color: 'var(--gray-600)', fontSize: '0.9rem', marginTop: 0 }}>
          Your KYC information has been submitted. Your verification status will
          update shortly.
        </p>
        <button
          className="btn-primary"
          onClick={() => {
            setSuccess(false);
            setCurrentStep(1);
          }}
        >
          Close
        </button>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '600px', margin: '0 auto' }}>
      <StepIndicator steps={KYC_STEPS} current={currentStep} canJumpAhead={stepValid} onSelect={setCurrentStep} />

      {error && (
        <div className="error-banner" style={{ margin: '0 0 16px' }}>{error}</div>
      )}

      {/* Step 1: Identity */}
      {currentStep === 1 && <IdentityStep data={formData} onChange={handleChange} />}

      {/* Step 2: Government ID */}
      {currentStep === 2 && <GovernmentIdStep data={formData} onChange={handleChange} />}

      {/* Step 3: Address */}
      {currentStep === 3 && <AddressStep data={formData} onChange={handleChange} />}

      {/* Step 4: Tax & Bank */}
      {currentStep === 4 && <TaxBankStep data={formData} onChange={handleChange} />}

      {/* Navigation Buttons */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        gap: '12px',
        marginTop: '32px',
      }}>
        <button
          className="btn-secondary"
          onClick={() => setCurrentStep(Math.max(1, currentStep - 1))}
          disabled={currentStep === 1}
        >
          Previous
        </button>

        {currentStep < 4 ? (
          <button
            className="btn-primary"
            onClick={() => setCurrentStep(currentStep + 1)}
            disabled={!stepValid}
          >
            Next
          </button>
        ) : (
          <button
            className="btn-primary"
            onClick={handleSubmit}
            disabled={loading || !stepValid}
          >
            {loading ? 'Submitting...' : 'Submit KYC'}
          </button>
        )}
      </div>
      {!stepValid && (
        <p style={{ textAlign: 'right', fontSize: '12px', color: '#dc2626', marginTop: '6px' }}>
          Please complete all required fields on this step.
        </p>
      )}
    </div>
  );
}
