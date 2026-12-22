#!/usr/bin/env bash
# Genera los PNG de "Añadir a pantalla de inicio" (iOS) y del manifest (Android)
# en public/icons/. Corre en Docker (alpine + rsvg-convert): no hay node ni
# librsvg en el host. La salida se commitea tal cual.
#
#   tools/gen-icons.sh
#
# Por qué PNG y no el rose.svg: iOS NO acepta SVG como apple-touch-icon. Sin un
# PNG, la pantalla de inicio pone una captura en miniatura de la página.
#
# Los colores son los de styles/colors.css (--n-950 de fondo, --green-500 la
# rosa) y el dibujo es el RoseMark de components/ds/NavBar.js. A sangre, sin
# esquinas redondas: iOS y el recorte "maskable" de Android ponen las suyas, y
# la rosa cabe dentro de la zona segura (círculo del 80%) de los maskable.
set -euo pipefail
cd "$(dirname "$0")/.."

BG='#0D0A0B'
ROSE='#72B01D'

svg() { # $1 = radio de las esquinas (0 = a sangre)
  cat <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100" fill="none">
  <rect width="100" height="100" rx="$1" fill="$BG"/>
  <g stroke="$ROSE" stroke-width="6.5" stroke-linejoin="round" stroke-linecap="round"
     transform="translate(0 4) translate(50 50) scale(0.72) translate(-50 -50)">
    <path d="M50 50 Q30 14 50 8 Q70 14 50 50"/>
    <path d="M50 50 Q30 14 50 8 Q70 14 50 50" transform="rotate(120 50 50)"/>
    <path d="M50 50 Q30 14 50 8 Q70 14 50 50" transform="rotate(240 50 50)"/>
  </g>
</svg>
EOF
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
svg 0 > "$tmp/full.svg"
svg 22 > "$tmp/round.svg"   # el mismo redondeo que public/rose.svg

mkdir -p public/icons
docker run --rm -e OWNER="$(id -u):$(id -g)" -v "$tmp":/in:ro -v "$PWD/public/icons":/out alpine sh -c '
  apk add --no-cache rsvg-convert >/dev/null 2>&1 || apk add --no-cache librsvg >/dev/null
  rsvg-convert -w 180 -h 180 /in/full.svg  -o /out/apple-touch-icon.png
  rsvg-convert -w 512 -h 512 /in/full.svg  -o /out/icon-maskable-512.png
  rsvg-convert -w 192 -h 192 /in/round.svg -o /out/icon-192.png
  rsvg-convert -w 512 -h 512 /in/round.svg -o /out/icon-512.png
  chown "$OWNER" /out/*.png
'
ls -l public/icons
