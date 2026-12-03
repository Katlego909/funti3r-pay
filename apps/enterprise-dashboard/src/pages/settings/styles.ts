/** The look shared by the settings cards. */

export const card: React.CSSProperties = {
  background: '#fff',
  border: '1px solid var(--gray-200)',
  borderRadius: '16px',
  padding: '32px',
  marginBottom: '24px',
};

export const sectionTitle: React.CSSProperties = {
  fontSize: '18px',
  fontWeight: 900,
  color: 'var(--gray-900)',
  fontFamily: "'Archivo Black', sans-serif",
  letterSpacing: '-0.3px',
  marginBottom: '6px',
};

export const sectionDesc: React.CSSProperties = {
  fontSize: '14px',
  color: 'var(--gray-600)',
  marginBottom: '28px',
};

export const divider: React.CSSProperties = {
  border: 'none',
  borderTop: '1px solid var(--gray-100)',
  margin: '20px 0',
};

export const labelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: '13px',
  fontWeight: 700,
  color: 'var(--gray-700)',
  marginBottom: '6px',
  textTransform: 'uppercase' as const,
  letterSpacing: '0.5px',
};

export const field: React.CSSProperties = {
  width: '100%',
  padding: '10px 14px',
  borderRadius: '8px',
  border: '1px solid var(--gray-200)',
  fontSize: '14px',
  color: 'var(--gray-900)',
  background: 'var(--gray-50)',
  fontFamily: 'inherit',
  boxSizing: 'border-box' as const,
};
