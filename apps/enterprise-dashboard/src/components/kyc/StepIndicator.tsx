interface StepIndicatorProps {
  steps: ReadonlyArray<{ number: number; title: string }>;
  current: number;
  /** Whether the current step is complete, which is what lets someone jump ahead. */
  canJumpAhead: boolean;
  onSelect: (step: number) => void;
}

export function StepIndicator({ steps, current, canJumpAhead, onSelect }: StepIndicatorProps): JSX.Element {
  return (
    <div style={{
      display: 'flex',
      justifyContent: 'space-between',
      marginBottom: '32px',
      gap: '8px',
    }}>
      {steps.map((step) => (
        <div
          key={step.number}
          style={{
            flex: 1,
            textAlign: 'center',
            // Jumping back is always fine; jumping ahead requires the
            // current step to already be complete (same gate as Next).
            cursor: step.number <= current || canJumpAhead ? 'pointer' : 'not-allowed',
            opacity: step.number <= current || canJumpAhead ? 1 : 0.5,
          }}
          onClick={() => {
            if (step.number <= current || canJumpAhead) onSelect(step.number);
          }}
        >
          <div style={{
            width: '40px',
            height: '40px',
            borderRadius: '50%',
            backgroundColor: current >= step.number ? 'var(--primary)' : 'var(--gray-200)',
            color: current >= step.number ? 'white' : 'var(--gray-600)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 8px',
            fontWeight: 600,
          }}>
            {step.number}
          </div>
          <p style={{ fontSize: '12px', margin: 0, color: '#4b5563' }}>
            {step.title}
          </p>
        </div>
      ))}
    </div>
  );
}
