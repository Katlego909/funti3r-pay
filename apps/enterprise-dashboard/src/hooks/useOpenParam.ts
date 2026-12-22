import { useSearchParams } from 'react-router-dom';

/**
 * Which item a page has open, kept in the address as `?open=<id>` so a notification (or any link) can open it, also
 * when the page is already on screen. Used like useState.
 */
export function useOpenParam(): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams();
  function setOpen(id: string | null): void {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (id) next.set('open', id);
      else next.delete('open');
      return next;
    }, { replace: true });
  }
  return [params.get('open'), setOpen];
}
