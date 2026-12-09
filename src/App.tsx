import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';
import { AbyssEngine } from './engine/AbyssEngine';
import { actions, setEngine, useAbyss } from './store/useAbyss';

export default function App() {
  const ref = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let engine: AbyssEngine | null = null;
    let cancelled = false;
    AbyssEngine.create(ref.current!)
      .then((e) => {
        if (cancelled) e.dispose();
        else {
          engine = e;
          setEngine(e);
          if (import.meta.env.DEV) {
            (window as unknown as Record<string, unknown>).__abyss = e;
            (window as unknown as Record<string, unknown>).__abyssStore = { useAbyss, actions };
            (window as unknown as Record<string, unknown>).__gsap = gsap;
          }
        }
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
      engine?.dispose();
      setEngine(null);
    };
  }, []);

  return (
    <div className="stage" ref={ref}>
      {err && <pre style={{ position: 'absolute', left: 20, top: 20, color: '#f88' }}>{err}</pre>}
    </div>
  );
}
