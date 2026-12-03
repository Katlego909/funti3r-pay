import { api, apiErrorMessage, useAuthStore } from '@funti3r/web-core';
import { useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { HiOutlineBell, HiOutlineCheckCircle, HiOutlineGlobeAlt, HiOutlineShieldCheck, HiOutlineUser } from 'react-icons/hi2';
import { toast } from 'sonner';
import { TeamSection } from './settings/TeamSection.js';
import { ToggleRow } from './settings/ToggleRow.js';
import { YourData } from './settings/YourData.js';
import { card, divider, field, labelStyle, sectionDesc, sectionTitle } from './settings/styles.js';

export default function Settings(): JSX.Element {
  const user = useAuthStore((s) => s.user);
  const isEnterprise = user?.role !== 'worker';

  const [companyName, setCompanyName] = useState('');
  const [companyRegistration, setCompanyRegistration] = useState('');
  const [companyCountry, setCompanyCountry] = useState('');
  const [notifyCompleted, setNotifyCompleted] = useState(true);
  const [notifyFailed, setNotifyFailed] = useState(true);
  const [notifyWeekly, setNotifyWeekly] = useState(false);

  const [saving, setSaving] = useState(false);

  // Load existing company profile for enterprise users
  useEffect(() => {
    if (!isEnterprise || !user?.userId) return;
    api.get<{ company_name?: string; company_registration?: string; company_country?: string }>(`/users/${user.userId}`)
      .then((r) => {
        if (r.data.company_name) setCompanyName(r.data.company_name);
        if (r.data.company_registration) setCompanyRegistration(r.data.company_registration);
        if (r.data.company_country) setCompanyCountry(r.data.company_country);
      })
      .catch((err) => toast.error(apiErrorMessage(err, 'Failed to load your company profile')));
  }, [isEnterprise, user?.userId]);

  async function handleSave(): Promise<void> {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {};
      if (isEnterprise) {
        body.company_name = companyName;
        body.company_registration = companyRegistration;
        body.company_country = companyCountry;
      }
      await api.patch('/users/me', body);
      toast.success('Settings saved');
    } catch {
      toast.error('Failed to save. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div style={{ maxWidth: '720px', margin: '0 auto', padding: '40px 24px' }}>
      <Helmet>
        <title>Settings | Funti3rPay</title>
        <meta name="robots" content="noindex, nofollow" />
      </Helmet>
      <div style={{ marginBottom: '40px' }}>
        <h2 style={{ fontSize: '32px', fontWeight: 900, color: 'var(--gray-900)', fontFamily: "'Archivo Black', sans-serif", letterSpacing: '-1px', marginBottom: '6px' }}>
          Settings
        </h2>
        <p style={{ fontSize: '15px', color: 'var(--gray-600)' }}>Manage your account and preferences</p>
      </div>

      {/* Account */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
          <HiOutlineUser size={18} style={{ color: 'var(--primary)' }} />
          <div style={sectionTitle}>Account</div>
        </div>
        <p style={sectionDesc}>Your account details and organisation info</p>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          <div>
            <label style={labelStyle}>Email</label>
            <input style={field} value={user?.email ?? ''} readOnly />
          </div>
          <div>
            <label style={labelStyle}>Role</label>
            <input style={field} value={user?.role ?? 'enterprise'} readOnly />
          </div>
        </div>

        {isEnterprise && (
          <>
            <hr style={divider} />
            <div>
              <label style={labelStyle}>Company name</label>
              <input
                style={{ ...field, background: '#fff' }}
                placeholder="Your company name"
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginTop: '16px' }}>
              <div>
                <label style={labelStyle}>Registration number</label>
                <input
                  style={{ ...field, background: '#fff' }}
                  placeholder="Company registration number"
                  value={companyRegistration}
                  onChange={(e) => setCompanyRegistration(e.target.value)}
                />
              </div>
              <div>
                <label style={labelStyle}>Country of incorporation</label>
                <input
                  style={{ ...field, background: '#fff' }}
                  placeholder="e.g. ZA, NG, US"
                  maxLength={2}
                  value={companyCountry}
                  onChange={(e) => setCompanyCountry(e.target.value.toUpperCase())}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Team */}
      {isEnterprise && <TeamSection />}

      {/* Payment preferences — read-only until backend supports them */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
          <HiOutlineGlobeAlt size={18} style={{ color: 'var(--primary)' }} />
          <div style={sectionTitle}>Payment Preferences</div>
        </div>
        <p style={sectionDesc}>Default settings applied to new payouts</p>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px' }}>
          <div>
            <label style={labelStyle}>Default rail</label>
            <select style={{ ...field, background: '#f9fafb', color: 'var(--gray-500)' }} disabled>
              <option value="stellar">Stellar</option>
            </select>
          </div>
          <div>
            <label style={labelStyle}>Send currency</label>
            <select style={{ ...field, background: '#f9fafb', color: 'var(--gray-500)' }} disabled>
              <option value="USD">USD</option>
            </select>
          </div>
        </div>
      </div>

      {/* Notifications — read-only until backend supports persisting these */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
          <HiOutlineBell size={18} style={{ color: 'var(--primary)' }} />
          <div style={sectionTitle}>Notifications</div>
        </div>
        <p style={sectionDesc}>Coming soon — email alert preferences aren't saved yet</p>

        <ToggleRow label="Payment completed" description="Notify when a payout settles on-chain" checked={notifyCompleted} onChange={setNotifyCompleted} disabled />
        <hr style={divider} />
        <ToggleRow label="Payment failed" description="Notify when a payout fails" checked={notifyFailed} onChange={setNotifyFailed} disabled />
        <hr style={divider} />
        <ToggleRow label="Weekly summary" description="A digest of your payout volume every Monday" checked={notifyWeekly} onChange={setNotifyWeekly} disabled />
      </div>

      {/* Security */}
      <div style={card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
          <HiOutlineShieldCheck size={18} style={{ color: 'var(--primary)' }} />
          <div style={sectionTitle}>Security</div>
        </div>
        <p style={sectionDesc}>Passkey authentication is active on this account</p>
        <div style={{
          display: 'inline-flex', alignItems: 'center', gap: '8px',
          padding: '8px 14px', borderRadius: '8px',
          background: 'rgba(5,150,105,0.08)', color: 'var(--success)',
          fontSize: '13px', fontWeight: 700,
        }}>
          <HiOutlineCheckCircle size={15} /> Passkey active
        </div>
      </div>

      {/* Save */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '12px' }}>
        <button
          onClick={handleSave}
          disabled={saving}
          style={{
            padding: '12px 28px', background: saving ? 'var(--gray-300)' : 'var(--accent)', color: '#fff',
            border: 'none', borderRadius: '10px', fontSize: '15px', fontWeight: 700,
            cursor: saving ? 'not-allowed' : 'pointer', fontFamily: 'inherit',
          }}
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>

      <div style={{ marginTop: '24px' }}>
        <YourData />
      </div>
    </div>
  );
}
