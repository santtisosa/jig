<!-- coderabbit-ai-generated:v1 -->

# Contribuir a Jig

## Requisitos

Para ejecutar la aplicación, necesitás macOS, Node.js 20 o superior, Rust estable y Claude Code instalado con una sesión iniciada. Para ejecutar Clippy, instalá su componente con `rustup component add clippy` si todavía no lo tenés.

## Preparar el proyecto

Desde la raíz del repositorio, instalá las dependencias:

```sh
npm ci
```

Para iniciar la aplicación en desarrollo, ejecutá `npm run tauri dev`. Si solo querés probar la interfaz con datos de prueba, usá `npm run dev`.

## Comprobar los cambios

Desde la raíz del repositorio, compilá el frontend y ejecutá sus tests:

```sh
npm run build
npx vitest run
```

Después, desde `src-tauri`, ejecutá Clippy y los tests de Rust:

```sh
cd src-tauri
cargo clippy --all-targets
cargo test
```

Los tests de Rust cuyo nombre empieza con `real_` están ignorados porque usan servicios o herramientas externas.

## Enviar cambios

Enviá los cambios mediante un pull request dirigido a `main`. Los commits siguen [Conventional Commits](https://www.conventionalcommits.org/): usá un tipo seguido de dos puntos y una descripción, por ejemplo:

```text
feat: agregar una función
fix: corregir un error
chore: actualizar dependencias
ci: ajustar la integración continua
docs: mejorar la documentación
```
