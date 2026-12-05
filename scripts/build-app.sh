#!/usr/bin/env bash
# Compila Jig.app firmado con tu certificado "Apple Development" si existe.
# Con firma estable, macOS recuerda el permiso de Documentos entre builds
# (con firma ad-hoc lo vuelve a pedir cada vez).
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"

identity=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Apple Development: .*\)"/\1/p' | head -1)
if [[ -n "$identity" ]]; then
  export APPLE_SIGNING_IDENTITY="$identity"
  echo "Firmando con: $identity"
else
  echo "Sin certificado Apple Development: firma ad-hoc (macOS va a volver a pedir permisos)."
fi

npm run tauri build -- --bundles app
echo "Listo: src-tauri/target/release/bundle/macos/Jig.app"
