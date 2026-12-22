'use client';

// Hoja desde abajo para el móvil (la VPN, el «＋» de la barra). Atrás (gesto o botón del sistema)
// la cierra, como el reproductor: al abrir mete una entrada en el historial y el popstate la cierra;
// cerrarla a mano es volver atrás, para no dejar entradas huérfanas.

import { useEffect, useRef } from 'react';

export default function BottomSheet({ name, onClose, children }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    window.history.pushState({ kageSheet: name }, '');
    const onPop = () => onCloseRef.current();
    const onKey = (e) => { if (e.key === 'Escape') window.history.back(); };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('popstate', onPop); window.removeEventListener('keydown', onKey); };
  }, [name]);
  const close = () => window.history.back();

  return (
    <div style={SCRIM} onMouseDown={close}>
      <div style={SHEET} onMouseDown={(e) => e.stopPropagation()}>
        <div style={GRAB} />
        {typeof children === 'function' ? children(close) : children}
      </div>
    </div>
  );
}

const SCRIM = {
  position: 'fixed', inset: 0, zIndex: 70, display: 'flex', alignItems: 'flex-end',
  background: 'color-mix(in srgb, var(--bg-app) 70%, transparent)', backdropFilter: 'blur(6px)',
  WebkitBackdropFilter: 'blur(6px)',
};
const SHEET = {
  width: '100%', maxHeight: '84dvh', overflowY: 'auto',
  padding: '10px var(--gutter-mobile) calc(var(--space-6) + env(safe-area-inset-bottom, 0px))',
  background: 'var(--surface-1)', borderTop: '1px solid var(--border-default)',
  borderRadius: 'var(--radius-2xl) var(--radius-2xl) 0 0', boxShadow: 'var(--shadow-xl)',
};
const GRAB = { width: 40, height: 4, borderRadius: 2, background: 'var(--border-strong)', margin: '0 auto 12px' };
