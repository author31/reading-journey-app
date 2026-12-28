import { useEffect, useState } from 'react';
import { Home } from './components/Home';
import { SessionView } from './components/SessionView';

function route() {
  const m = location.hash.match(/^#\/s\/([a-z0-9-]+)/i);
  return m ? m[1] : null;
}

export function App() {
  const [sid, setSid] = useState<string | null>(route);
  useEffect(() => {
    const on = () => setSid(route());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  if (sid) return <SessionView key={sid} id={sid} onHome={() => (location.hash = '#/')} />;
  return <Home onOpen={(id) => (location.hash = `#/s/${id}`)} />;
}
