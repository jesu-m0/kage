// ¿Es esta ventana una tele? Lo decide el script inline de app/layout.js, que marca
// html[data-tv] al ver "KageTV" (el APK de tv.kage) o un navegador de TV conocido en el
// User-Agent, antes del primer pintado. Es la única fuente de verdad: quien necesite
// bifurcar por "tele o no" (a dónde va tras el login, a dónde manda el mando) pregunta aquí.
export function isTvShell() {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-tv') === '1';
}

// La portada de esta ventana: la lista de la tele o el Inicio de la web.
export function homePath() {
  return isTvShell() ? '/tv' : '/';
}
