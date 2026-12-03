import { CountrySelect } from '../CountrySelect.js';
import type { KycStepProps } from './kycData.js';

/** Residential address. */
export function AddressStep({ data, onChange }: KycStepProps): JSX.Element {
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <h3>Residential Address</h3>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Street Address *
        </label>
        <input
          type="text"
          value={data.address.streetAddress}
          onChange={(e) =>
            onChange('address', 'streetAddress', e.target.value)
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
            City *
          </label>
          <input
            type="text"
            value={data.address.city}
            onChange={(e) =>
              onChange('address', 'city', e.target.value)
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
            State / Province *
          </label>
          <input
            type="text"
            value={data.address.stateProvince}
            onChange={(e) =>
              onChange('address', 'stateProvince', e.target.value)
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

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
        <div>
          <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
            Postal Code *
          </label>
          <input
            type="text"
            value={data.address.postalCode}
            onChange={(e) =>
              onChange('address', 'postalCode', e.target.value)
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
            Country *
          </label>
          <CountrySelect
          value={data.address.country}
          onChange={(code) => onChange('address', 'country', code)}
          placeholder="Select Country"
        />
        </div>
      </div>
    </div>
  );
}
