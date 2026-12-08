import { LoaderCircle, Sparkles } from 'lucide-react';

export function LoadingScreen() {
  return (
    <div className="loading-screen">
      <div className="loading-screen__mark"><Sparkles size={24} /></div>
      <LoaderCircle className="loading-screen__spinner" size={23} />
      <p>正在鋪好圓桌…</p>
    </div>
  );
}
