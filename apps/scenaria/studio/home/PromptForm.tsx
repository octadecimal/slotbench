import { useId, useRef, useState } from 'react';
import { Button, FieldError, panelClassName, TextAreaField } from '../../../../libs/scenaria/ui/index.tsx';
import { tour } from '../tours/controls.ts';

/**
 * Asks for a scene. `create` starts it and opens it, and fails when that can't be confirmed. The same prompt tried
 * again then keeps its request ID, so it finds what the first try started.
 */
export function PromptForm({ busy, create }: { busy: boolean; create: (prompt: string, requestId: string) => Promise<void> }) {
  const field = useId();
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const id = useRef('');
  return <section>
    <h1>What scene should we build?</h1>
    <p className="home-description">Describe the setting, mood and elements of your scene.</p>
    <form className={panelClassName({ className: 'prompt-card' })} onSubmit={event => {
      void (async () => {
        event.preventDefault();
        if (busy || !prompt.trim()) return;
        setError('');
        id.current ||= crypto.randomUUID();
        try {
          await create(prompt, id.current);
        } catch {
          setError('Could not confirm creation. Try the same prompt again to retrieve your project.');
        }
      })();
    }}>
      <label htmlFor={field}>Scene prompt</label>
      <TextAreaField {...tour('scene-prompt')} id={field} rows={4} value={prompt} required maxLength={8192} disabled={busy}
        placeholder="A moonlit garden with a gilded frame and lanterns on each side…"
        onChange={event => { id.current = ''; setPrompt(event.target.value); }} />
      <div className="prompt-actions"><span>Landscape · One direction</span>
        <Button {...tour('generate-concept')} type="submit" tone="primary" disabled={busy || !prompt.trim()}>
          {busy ? 'Creating project…' : 'Generate concept'}
        </Button>
      </div>
      {error && <FieldError id={field + '-error'}>{error}</FieldError>}
    </form>
  </section>;
}
