# Changelog

## [0.2.0](https://github.com/santtisosa/jig/compare/jig-v0.1.0...jig-v0.2.0) (2026-12-14)


### Features

* **agentes:** estado 'esperando tu respuesta' leyendo los diálogos de Claude; 'con actividad' cuando no hay hooks ([050bf52](https://github.com/santtisosa/jig/commit/050bf52301bf7be0bd97097b92cd38bf91773549))
* **bots:** bots v2 con página propia, plantillas y arranque automático ([3b90e6e](https://github.com/santtisosa/jig/commit/3b90e6e8687717aec68140cd3b2db101d9467a94))
* **bots:** pedidos entre agentes con jig-send ([cb75435](https://github.com/santtisosa/jig/commit/cb754359cb4c0779c8a73e96a0d65b54325bf6e9))
* **bots:** sección Bots con rol, plugins propios y logo por bot ([2a68734](https://github.com/santtisosa/jig/commit/2a68734aba06a128e7000f42b11b94329ff4597d))
* **cuentas:** cambiar entre cuentas de Claude desde el menú del avatar ([474fbc6](https://github.com/santtisosa/jig/commit/474fbc656640bc96337394f5999d8de7b3028114))
* **sidebar:** la sección Otros se pliega como los grupos ([7aabe4a](https://github.com/santtisosa/jig/commit/7aabe4a3dce87e2733623fbbe73a1b9deef08b53))
* **terminal:** agentes persistentes con herdr y selección con arrastre ([3fe14b5](https://github.com/santtisosa/jig/commit/3fe14b56528eb576e27d483d1ccb072906147f08))
* **terminal:** atajos de edición de macOS (⌘← ⌘→ ⌘⌫ ⌥← ⌥→ ⌥⌫) como en iTerm/Warp ([b79554c](https://github.com/santtisosa/jig/commit/b79554cf63f405f8d816ae7cd7d9a8c06e439f4e))
* **terminal:** barra bajo Claude para adjuntar archivos o carpetas (escribe la ruta en el chat) y abrir el compositor ([4729e5d](https://github.com/santtisosa/jig/commit/4729e5deb142b245af7e3c1310583cfa938bbf8e))
* **terminal:** pegar archivos copiados en Finder pega su ruta absoluta ([9d2529b](https://github.com/santtisosa/jig/commit/9d2529b62d587e25e28dce220e51cd8b2c317476))
* **terminal:** splits de terminal (⌘D) que se mueven arrastrando y se redimensionan ([e683036](https://github.com/santtisosa/jig/commit/e68303655d0f4105740bc9ebf3b45adb9ebe49c4))


### Bug Fixes

* **bridge:** hooks y jig-send funcionan en paneles que herdr restauró ([823a153](https://github.com/santtisosa/jig/commit/823a153c8b7b31a739e18a1d76e776953757b22c))
* **git:** rama sin publicar cuenta commits sobre la rama por defecto; worktrees anidados no son cambios ([81add9b](https://github.com/santtisosa/jig/commit/81add9b717482497eb133ee689fc715d5b9b6788))
* **terminal:** copiado de Claude Code (OSC 52) y selección con ⌥ en Mac ([3ee8a0e](https://github.com/santtisosa/jig/commit/3ee8a0e9fd9d5eb5d0a68585d64f582fab8843f1))
* **terminal:** copiado de Claude Code (OSC 52) y selección con ⌥ en Mac ([c9f4ae5](https://github.com/santtisosa/jig/commit/c9f4ae5839a779425770ff7403fcae185d5aa955))
* **terminal:** links abren en el navegador elegido (sin confirm), Shift+Enter = salto de línea en Claude ([49a32df](https://github.com/santtisosa/jig/commit/49a32df8594f014bd10264ea89e44073f8146068))
* **terminal:** volver a pegar imágenes del portapapeles en Claude ([2010160](https://github.com/santtisosa/jig/commit/2010160e130e37606daf3b9adef588404430da62))


### Performance Improvements

* salida de terminal en lotes, resize con pausa y limpieza de código muerto ([4849b1e](https://github.com/santtisosa/jig/commit/4849b1e5ec700cf0b99d867069fabed29193a370))
