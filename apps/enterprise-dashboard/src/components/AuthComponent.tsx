import { useState } from 'react';
import { registerPasskey } from '@funti3r/web-core';

export function AuthComponent(): JSX.Element {
  const [status, setStatus] = useState<string>('Ready');
  const [email, setEmail] = useState<string>('');

  const handleRegister = async (): Promise<void> => {
    if (!email) {
      setStatus('Please enter an email');
      return;
    }
    setStatus('Registering...');
    try {
      await registerPasskey(email);
      setStatus('Registered successfully!');
    } catch (e) {
      console.error(e);
      setStatus('Registration failed: ' + String(e));
    }
  };

  return (
    <div className="auth-box">
      <h3>Passkey Auth</h3>
      <p>Status: {status}</p>
      <input
        type="email"
        placeholder="Enter your email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <button onClick={handleRegister}>Register Passkey</button>
    </div>
  );
}
