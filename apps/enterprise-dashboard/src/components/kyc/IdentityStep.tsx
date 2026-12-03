import { CountrySelect } from '../CountrySelect.js';
import type { KycStepProps } from './kycData.js';

/** Personal details: name, date of birth, nationality and residence. */
export function IdentityStep({ data, onChange }: KycStepProps): JSX.Element {
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <h3>Personal Information</h3>
      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Full Name *
        </label>
        <input
          type="text"
          value={data.identity.fullName}
          onChange={(e) =>
            onChange('identity', 'fullName', e.target.value)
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
          Legal Name (as on government ID) *
        </label>
        <input
          type="text"
          value={data.identity.legalName}
          onChange={(e) =>
            onChange('identity', 'legalName', e.target.value)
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
          Date of Birth *
        </label>
        <input
          type="date"
          value={data.identity.dateOfBirth}
          onChange={(e) =>
            onChange('identity', 'dateOfBirth', e.target.value)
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
            Nationality *
          </label>
          <CountrySelect
          value={data.identity.nationality}
          onChange={(code) => onChange('identity', 'nationality', code)}
          placeholder="Select Nationality"
        />
        </div>
        <div>
          <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
            Country of Residence *
          </label>
          <CountrySelect
          value={data.identity.countryOfResidence}
          onChange={(code) => onChange('identity', 'countryOfResidence', code)}
          placeholder="Select Country"
        />
        </div>
      </div>
    </div>
  );
}
