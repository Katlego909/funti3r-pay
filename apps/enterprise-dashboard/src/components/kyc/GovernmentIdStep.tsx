import { CountrySelect } from '../CountrySelect.js';
import type { KycStepProps } from './kycData.js';

/** The government-issued ID. */
export function GovernmentIdStep({ data, onChange }: KycStepProps): JSX.Element {
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <h3>Government Identification</h3>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          ID Type *
        </label>
        <select
          value={data.governmentId.idType}
          onChange={(e) =>
            onChange(
              'governmentId',
              'idType',
              e.target.value,
            )
          }
          style={{
            width: '100%',
            padding: '8px',
            border: '1px solid #d1d5db',
            borderRadius: '6px',
            boxSizing: 'border-box',
          }}
        >
          <option value="passport">Passport</option>
          <option value="national_id">National ID</option>
          <option value="driver_license">Driver's License</option>
        </select>
      </div>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          ID Number *
        </label>
        <input
          type="text"
          value={data.governmentId.idNumber}
          onChange={(e) =>
            onChange('governmentId', 'idNumber', e.target.value)
          }
          style={{
            width: '100%',
            padding: '8px',
            border: '1px solid #d1d5db',
            borderRadius: '6px',
            boxSizing: 'border-box',
          }}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <div>
          <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
            Issue Date *
          </label>
          <input
            type="date"
            value={data.governmentId.issueDate}
            onChange={(e) =>
              onChange('governmentId', 'issueDate', e.target.value)
            }
            style={{
              width: '100%',
              padding: '8px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              boxSizing: 'border-box',
            }}
          />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
            Expiry Date *
          </label>
          <input
            type="date"
            value={data.governmentId.expiryDate}
            onChange={(e) =>
              onChange('governmentId', 'expiryDate', e.target.value)
            }
            style={{
              width: '100%',
              padding: '8px',
              border: '1px solid #d1d5db',
              borderRadius: '6px',
              boxSizing: 'border-box',
            }}
          />
        </div>
      </div>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Issuing Country *
        </label>
        <CountrySelect
          value={data.governmentId.country}
          onChange={(code) => onChange('governmentId', 'country', code)}
          placeholder="Select Country"
        />
      </div>
    </div>
  );
}
