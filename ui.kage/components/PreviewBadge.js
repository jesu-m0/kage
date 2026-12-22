// Etiqueta «PREVIEW» fija en una esquina, solo en los despliegues de vista previa de Vercel
// (la rama `preview`). Es para no confundir la copia de pruebas con la
// app de verdad: son la misma web, con los mismos canales y la misma sesión. En producción y en
// local no se pinta nada. La decide app/layout.js con VERCEL_ENV; ver README, «Vista previa».
export default function PreviewBadge({ commit }) {
  return (
    <div
      aria-hidden="true"
      style={{
        position: 'fixed', zIndex: 9999, pointerEvents: 'none',
        top: 'calc(env(safe-area-inset-top, 0px) + 6px)', left: '50%', transform: 'translateX(-50%)',
        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 9px',
        borderRadius: 999, background: '#E0A93B', color: '#0D0A0B',
        fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 600, letterSpacing: '.06em', whiteSpace: 'nowrap',
      }}
    >
      PREVIEW{commit ? ` · ${commit}` : ''}
    </div>
  );
}
