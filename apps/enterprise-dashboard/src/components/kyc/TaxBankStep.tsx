import { CountrySelect } from '../CountrySelect.js';
import type { KycStepProps } from './kycData.js';

/** Tax information and the bank account. */
export function TaxBankStep({ data, onChange }: KycStepProps): JSX.Element {
  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <h3>Tax Information & Bank Account</h3>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Tax ID (TIN) *
        </label>
        <input
          type="text"
          value={data.taxInfo.taxId}
          onChange={(e) =>
            onChange('taxInfo', 'taxId', e.target.value)
          }
          placeholder="e.g., 12-3456789"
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
          Tax Residency Country *
        </label>
        <CountrySelect
          value={data.taxInfo.taxResidencyCountry}
          onChange={(code) => onChange('taxInfo', 'taxResidencyCountry', code)}
          placeholder="Select Country"
        />
      </div>

      <hr style={{ margin: '16px 0' }} />

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Bank Name *
        </label>
        <input
          type="text"
          value={data.bankAccount.bankName}
          onChange={(e) =>
            onChange('bankAccount', 'bankName', e.target.value)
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
          Account Holder Name *
        </label>
        <input
          type="text"
          value={data.bankAccount.accountHolderName}
          onChange={(e) =>
            onChange(
              'bankAccount',
              'accountHolderName',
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
        />
      </div>

      <div>
        <label style={{ display: 'block', marginBottom: '4px', fontWeight: 500 }}>
          Account Number *
        </label>
        <input
          type="text"
          value={data.bankAccount.accountNumber}
          onChange={(e) =>
            onChange('bankAccount', 'accountNumber', e.target.value)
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
            IBAN
          </label>
          <input
            type="text"
            value={data.bankAccount.iban}
            onChange={(e) =>
              onChange('bankAccount', 'iban', e.target.value)
            }
            placeholder="Optional"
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
            SWIFT Code
          </label>
          <input
            type="text"
            value={data.bankAccount.swiftCode}
            onChange={(e) =>
              onChange('bankAccount', 'swiftCode', e.target.value)
            }
            placeholder="Optional"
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
          Currency *
        </label>
        <select
          value={data.bankAccount.currency}
          onChange={(e) =>
            onChange('bankAccount', 'currency', e.target.value)
          }
          style={{
            width: '100%',
            padding: '8px',
            border: '1px solid #d1d5db',
            borderRadius: '6px',
            boxSizing: 'border-box',
          }}
        >
          <option value="ZAR">ZAR (South Africa)</option>
          <option value="NGN">NGN (Nigeria)</option>
          <option value="KES">KES (Kenya)</option>
          <option value="GHS">GHS (Ghana)</option>
          <option value="UGX">UGX (Uganda)</option>
          <option value="USD">USD</option>
          <option value="EUR">EUR</option>
          <option value="GBP">GBP</option>
        </select>
      </div>
    </div>
  );
}
