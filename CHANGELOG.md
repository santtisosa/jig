# Changelog

## [0.3.0](https://github.com/santtisosa/jig/compare/jig-v0.2.0...jig-v0.3.0) (2026-12-22)


### Features

* **agentes:** estado con forma propia en la barra y página Agentes en filas ([787758a](https://github.com/santtisosa/jig/commit/787758a662d453198382e93c07b05c2476080f4b))
* **agentes:** orbe animado al trabajar y aro de metal en Lanzar y Crear bot ([9203973](https://github.com/santtisosa/jig/commit/92039739566840a0ddc289ec5aac516628c43054))
* **ajustes:** «Usar herdr» para elegir terminales directas ([566e578](https://github.com/santtisosa/jig/commit/566e57853aaa8b0198f7815dc0a024833b8e87e6))
* **archivos:** comandos para crear, renombrar y mandar a la Papelera ([de7fc8b](https://github.com/santtisosa/jig/commit/de7fc8bbd69e8f86285c6f77c4c6029509e91d44))
* **archivos:** menú del árbol para crear, renombrar y borrar; guardar todo y ver borradores desde ⌘K ([c61747b](https://github.com/santtisosa/jig/commit/c61747bf4ae754fe43fd3048c4ca4eb5d0e89cec))
* **avisos:** avisos de progreso, con acciones y notificación si Jig no está al frente ([2734e53](https://github.com/santtisosa/jig/commit/2734e5358ee22de97015aa4c917e7935bc32e690))
* **barra:** ↑↓ recorre las filas de la barra lateral con el foco en ella ([a389641](https://github.com/santtisosa/jig/commit/a3896412fddffee5b2467a09f32785395719921c))
* **bots:** caras de agent-avatars, elegibles en Ajustes → Bots ([0cebc53](https://github.com/santtisosa/jig/commit/0cebc535be7962f10f8b1b3a0eb9f2ea0277aebe))
* **bots:** el personaje de cada bot en la barra lateral, animado solo mientras trabaja ([cc94ae3](https://github.com/santtisosa/jig/commit/cc94ae3c703f48765562e74883cf00a3e034e5da))
* **bots:** íconos en vez de imágenes (martillo, pincel, telescopio…) ([d6d9579](https://github.com/santtisosa/jig/commit/d6d9579a44190279f9674824b8108bc6b6b259c4))
* **bots:** un personaje animado distinto para cada bot ([47025f8](https://github.com/santtisosa/jig/commit/47025f826349dc221ac274d79f6b4bdffb3409ac))
* **cabecera:** indicadores en texto, el fondo aparece al pasar el mouse ([a3d8fc7](https://github.com/santtisosa/jig/commit/a3d8fc72f0544e221f2613d2a459e951b0a56883))
* **ci:** el CI se consulta solo mientras se ve, y un error dice de cuándo son los datos ([c6e10a8](https://github.com/santtisosa/jig/commit/c6e10a85afe9d3d97dba1cab855b15edba94c8a4))
* **código:** panel más limpio, diff de una sola columna y lista plegable ([aa81386](https://github.com/santtisosa/jig/commit/aa8138603b4cbb78b1e4680bf8e994e6c8182596))
* **docker:** los contenedores se refrescan solos mientras se ven ([0c84666](https://github.com/santtisosa/jig/commit/0c84666b5cdb49661e6f2bd189a65776b9c337fd))
* estados reales, diffs y rediseño para el lanzamiento ([8cad85e](https://github.com/santtisosa/jig/commit/8cad85e4678badd4c957aa51b34343c330ad5de6))
* **estados:** un solo estado por agente; el Dock cuenta solo lo que te frena ([92c405c](https://github.com/santtisosa/jig/commit/92c405c987bf938a1d0c4ff96f7846d060ddd58b))
* **harness:** automatizaciones programadas ([5c3194d](https://github.com/santtisosa/jig/commit/5c3194dc1d94cc3682939c10fa47c144520127b9))
* **harness:** cerrar una tarea desde «Para revisar»: mergear, abrir PR o commitear ([bb683f3](https://github.com/santtisosa/jig/commit/bb683f3764d5c2d7ee9f3cbc90031b16d248fae6))
* **harness:** chips de contexto en la tarea: rama, worktree, modelo, modo y gasto ([479c965](https://github.com/santtisosa/jig/commit/479c96522b944c64d152081c103ee2cca0708a2a))
* **harness:** estado del PR y una sola acción de cierre por tarea ([c78d668](https://github.com/santtisosa/jig/commit/c78d66878f2a7360adb21bf47f09b020964d71db))
* **harness:** las tareas primero; el pedido es una línea que se despliega ([7fb1d03](https://github.com/santtisosa/jig/commit/7fb1d03e8ae7fc16c3b498dd384bc9b0df4292d4))
* **harness:** revisor con agente y «Arreglar seleccionados» (Auto-Fix) ([6ba66e3](https://github.com/santtisosa/jig/commit/6ba66e36f7b65ceb46927de44fdbaddde7ccd099))
* **harness:** teclado y barra de teclas al pie, como Raycast ([f197802](https://github.com/santtisosa/jig/commit/f1978025d83e70fc22e32dc86503d0832bf8661b))
* **macos:** mantener una tecla apretada la repite, sin menú de acentos ([08f8324](https://github.com/santtisosa/jig/commit/08f8324749d88b02ecf8f9411ccc038dcbbaa3d0))
* **paleta:** barra fina de carga bajo la búsqueda, sin vacíos falsos ([472c039](https://github.com/santtisosa/jig/commit/472c0395f800b6dfe5a69a7399908999bd4bb6de))
* **paleta:** lo que usás seguido y hace poco aparece primero (frecency) ([a3e0b96](https://github.com/santtisosa/jig/commit/a3e0b96d5813ee0a6fd6ee4300b15f198ab5ed1e))
* **paleta:** panel de acciones con ⌘K sobre el ítem elegido, como Raycast ([6368889](https://github.com/santtisosa/jig/commit/63688899818999fd4ab3df17a94f0fcec2cf4d11))
* **sidebar:** «Agentes» desplegable con el estado real de cada agente ([6425566](https://github.com/santtisosa/jig/commit/6425566f6bf5c688681c159ed985c298e5a25196))
* **sidebar:** «Agentes» se despliega con los agentes activos y qué hace cada uno ([06d6c5f](https://github.com/santtisosa/jig/commit/06d6c5f45abf841229629932b42400564c680f68))
* **terminal:** ⌘V sin nada enfocado pega en la última terminal ([e6ac9de](https://github.com/santtisosa/jig/commit/e6ac9de93ffde6d698d632bc9a3d5c1523b0e548))
* **terminal:** ⌘W cierra el split, zoom de letra, ⌘⇧K limpia y soltar archivos de Finder ([2e24b11](https://github.com/santtisosa/jig/commit/2e24b11c7d3aa4b7394b46b9df7f39264d900262))
* **terminal:** control de flujo entre la PTY y xterm ([c913136](https://github.com/santtisosa/jig/commit/c913136d587690eefd3b989e73c03bfe17f91d3a))
* **ui:** bienvenida, estado de los agentes en ⌘K y foco visible en los splits ([a9f8836](https://github.com/santtisosa/jig/commit/a9f883674fc0cf9cb80c4b3a02aebf3a40f7933d))
* **ui:** rediseño con carácter de terminal ([640b8ec](https://github.com/santtisosa/jig/commit/640b8ec25b00faf6a248b4cac5ba0f54c02fd66c))
* **vistas:** encabezados compactos y métricas en una tira ([8781ad1](https://github.com/santtisosa/jig/commit/8781ad12f680c305f9ad4e230d1fb86185be4206))


### Bug Fixes

* **agentes:** el estado de Claude sale de lo que pasa de verdad ([ff66511](https://github.com/santtisosa/jig/commit/ff665112fbee4695f243175245594ce57c8f073a))
* **agentes:** el límite vencido se borra solo, sin esperar a otro redibujo ([1646260](https://github.com/santtisosa/jig/commit/1646260a35554eadd86b968de8686ceba6ad2a1e))
* **agentes:** los límites de la cuenta no muestran un porcentaje ya vencido ([71fadd3](https://github.com/santtisosa/jig/commit/71fadd39ccbebbf613578fdbf2b8a62d4f21bb79))
* **ajustes:** apagar «Usar herdr» no cierra lo que ya corre en herdr ([5291896](https://github.com/santtisosa/jig/commit/5291896d80edd87857999f3f767d4a535d3ecc66))
* avisar con la configuración de un bot abierta, ⌘⇧F con la lista plegada y estado en Bots ([e06c064](https://github.com/santtisosa/jig/commit/e06c064b7ce86d9535323e942da181cebac636e1))
* **backend:** tope de tiempo para herdr y los shells de login; config y cuentas se guardan con escritura atómica ([ae6e939](https://github.com/santtisosa/jig/commit/ae6e9396a9e53027a1e97124842b2525412c4adc))
* **barra:** el nombre manda y ningún dato de la fila se corta por la mitad ([374920f](https://github.com/santtisosa/jig/commit/374920f8cd51082cbb7dcad489e64bc154d2a9e4))
* **claude:** hooks globales para los Claude que restaura herdr ([92bf980](https://github.com/santtisosa/jig/commit/92bf9807db47825dc15d127a9d0f0048e71150b8))
* **código:** el árbol filtrado se actualiza cuando cambian los archivos ([350485e](https://github.com/santtisosa/jig/commit/350485e9d029c6a4d6bdd515b4c11d08158c91f6))
* **código:** el diff se recarga cuando cambia HEAD ([c659054](https://github.com/santtisosa/jig/commit/c659054e236e8941a11825b6ceac5b6cc940d40a))
* **código:** no se pierde un lote del watcher si llegan dos seguidos ([fb3246b](https://github.com/santtisosa/jig/commit/fb3246b103edb9745677b1392326ba4c150e13e7))
* **config:** primer arranque sin proyectos.toml ([58a1e44](https://github.com/santtisosa/jig/commit/58a1e4401bad5e3f139cb4bcf74ff50156d8caf2))
* **deps:** motion 15.0.3, sin el error al mover una fila entre grupos ([918743a](https://github.com/santtisosa/jig/commit/918743a869b735323c766eb1dab6c2c94ac70e35))
* **diff:** diffs reales, sin perder trabajo, y revisión archivo por archivo ([d891519](https://github.com/santtisosa/jig/commit/d89151974c56a93b8ae5784f3edefad46347d943))
* **docker:** sin contenedores del proyecto a la vista no se sondea ([dfdeb9c](https://github.com/santtisosa/jig/commit/dfdeb9c0a7109751762d0a5fa5536f80894f2653))
* **estados:** el estado de cada agente dice lo que pasa de verdad ([f9ae51b](https://github.com/santtisosa/jig/commit/f9ae51b8dfa4c306b2bca68ce61dab52772689f6))
* **git:** al volver a la ventana se vuelve a leer el estado de git ([863f44d](https://github.com/santtisosa/jig/commit/863f44dcc86f4b6dc847424db5bcd43d17072dbf))
* **git:** el watcher ve push, fetch y commits hechos fuera del working tree ([116e1f1](https://github.com/santtisosa/jig/commit/116e1f174e698d2775ccac9215095cec6c3e9746))
* **github:** el PR se actualiza en todas las pestañas que comparten repo y rama ([d33272c](https://github.com/santtisosa/jig/commit/d33272cfbcf512f70549dfa088271edf35883233))
* **github:** las pestañas hermanas reciben el PR aunque la primera ya esté al día ([30b191d](https://github.com/santtisosa/jig/commit/30b191d471e69084dadc6efffe4e004e944ee100))
* **github:** si gh falla, el PR se muestra como dato viejo y dice por qué ([7c5502d](https://github.com/santtisosa/jig/commit/7c5502d7a9a9037cc081664c8a86b8a6d06b96e0))
* harness, CI, puertos y precios; confirmar antes de cortar un turno ([e3d1876](https://github.com/santtisosa/jig/commit/e3d18761ba5d1a27d1df735a0e364c3c3b812a77))
* **harness:** al cerrar Jig también se cortan las corridas heredadas ([fe3c45e](https://github.com/santtisosa/jig/commit/fe3c45eb2fb8f70cf514700b62fb32814c21ce6c))
* **harness:** arreglos de la revisión de seguridad de las acciones de cierre ([36be3d2](https://github.com/santtisosa/jig/commit/36be3d29f6c2185054794aab48f0376d76ee2d24))
* **harness:** Detener corta de verdad y una corrida viva no se da por caída ([fb7ec40](https://github.com/santtisosa/jig/commit/fb7ec408de1f2b4b1ecbcd285939aeab101aaccd))
* **harness:** el tablero dice cuándo no pudo leer las tareas y no pisa avisos con la foto inicial ([2f03636](https://github.com/santtisosa/jig/commit/2f03636200f38e4f9c1a17825f7ecb7666f86a68))
* **harness:** hallazgos preseleccionados al terminar la revisión y arranque seguro de automatizaciones ([81220be](https://github.com/santtisosa/jig/commit/81220be4d39f5f01bdbaca060d71bf27af85d4f4))
* **herdr:** el proceso en primer plano es el líder del grupo, no un hijo ([929d70a](https://github.com/santtisosa/jig/commit/929d70a9eac691cf8fd74163a7167be9cc9c39d9))
* métricas sin cortar, menú del árbol sin teclas que WebKit no entrega, hover parejo en la cabecera ([199fe2e](https://github.com/santtisosa/jig/commit/199fe2ee7f5f8683e6e181740310de88a95f9af1))
* **puertos:** un link público que murió deja de figurar ([ca0832c](https://github.com/santtisosa/jig/commit/ca0832c6277ce0323629f6e4cedc1b7e6d5f2068))
* si el watcher no arranca, Jig lo avisa ([17618dd](https://github.com/santtisosa/jig/commit/17618dd8c09117583806811f8caf7aeb05580239))
* **sidebar:** la lista de Agentes scrollea en vez de empujar el sidebar ([cc44b3b](https://github.com/santtisosa/jig/commit/cc44b3b56fd0af2700c8b1c7adaebcf1d885c936))
* **sidebar:** un bot sin Claude dice 'Claude no corre', no 'Arrancando…' ([500afcc](https://github.com/santtisosa/jig/commit/500afcc228e323713a647bf6b7d4c41bb55af113))
* **sidebar:** un bot sin señal de Claude dice eso, no 'Claude no corre' ([3318a92](https://github.com/santtisosa/jig/commit/3318a9241a8dad607f672014b1581556a816b497))
* **terminal:** con un panel de bot encima, las teclas sin dueño no van a la terminal tapada ([709b2ce](https://github.com/santtisosa/jig/commit/709b2ce702bfb0c3bb6351a8e42b72532b0471dd))
* **terminal:** copiar une los renglones cortados por el ancho del panel ([2a7a221](https://github.com/santtisosa/jig/commit/2a7a2211cb3ef490e9c016b9645d073622521055))
* **terminal:** Ctrl+B llega al instante en terminales de herdr ([0bb476d](https://github.com/santtisosa/jig/commit/0bb476d2e5c8639997c9444eaf5f312fc0a598b1))
* **terminal:** Esc sin dueño ya no se reenvía a la terminal ([639a9ee](https://github.com/santtisosa/jig/commit/639a9eeedfa0ef11e003061c14cc13a7ff44c223))
* **terminal:** las flechas andan en htop, nano y menús de ncurses dentro de herdr ([8962df6](https://github.com/santtisosa/jig/commit/8962df61d407cf18f42303ced4156f04c114cd7b))
* **terminal:** las teclas sin dueño van a la terminal ([0a4c6a3](https://github.com/santtisosa/jig/commit/0a4c6a3443364771e2f828444ac142760198697f))
* **terminal:** los clics simples llegan a la app (botones de Claude Code y herdr) ([4843269](https://github.com/santtisosa/jig/commit/48432697fbc618ba92d3ed6cfd0847b9019ca2c5))
* **terminal:** mismo grosor en todas las letras; el archivo elegido conserva sus +/− ([b09b7bc](https://github.com/santtisosa/jig/commit/b09b7bc451f6e2d808425143cc783dbf48820a19))
* **terminal:** si la terminal no pudo abrir, Enter vuelve a intentar ([3f97d21](https://github.com/santtisosa/jig/commit/3f97d21d7ae95c14b209db7249c431400a56adef))
* **terminal:** solo abrir o cerrar un split se guarda al momento ([6e9a63d](https://github.com/santtisosa/jig/commit/6e9a63d9c45389e20a20327bd6ec5fe0fde23342))
* **terminal:** un split recién abierto se guarda al momento ([90ac00d](https://github.com/santtisosa/jig/commit/90ac00dea5517efc08f9a806bf8252ef583561d7))
* **ui:** arrastrar un divisor no se lleva el foco de la terminal ([1d14180](https://github.com/santtisosa/jig/commit/1d14180f289ba79157f84bcc1459d31952351e64))
* un error pasajero de git no borra el estado, la paleta no mezcla proyectos y un borrador gigante no deja sin respaldo a los demás ([cbf9e78](https://github.com/santtisosa/jig/commit/cbf9e783e887a66e11bc6803797bff2af0b40c60))
* **vistas:** los números de las tarjetas quedan a la misma altura ([70cc42e](https://github.com/santtisosa/jig/commit/70cc42ec8ceee707f5b82f31886f73965e48820c))


### Performance Improvements

* **git:** al volver a la ventana se relee solo el proyecto activo ([aed7e52](https://github.com/santtisosa/jig/commit/aed7e52643bbf714a70124ca8547a4f240d7d8d7))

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
