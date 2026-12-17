# Falsos positivos ya vistos

Cada uno salió de una revisión de verdad y se comprobó leyendo el código. **Sirven para saber
dónde mirar, no para descartar**: la misma regla en otro sitio puede ser cierta, así que cada
caso se comprueba otra vez. Si encuentras uno nuevo, añádelo aquí con la misma forma, escrito en
general (sin nombres de proyecto).

## Pruebas «sin comprobaciones» que sí comprueban

**Reglas**: `java:S2699`, `typescript:S2699` y `javascript:S2699` (*Tests should include
assertions*), con severidad *blocker*.

**Qué pasa**: la regla solo reconoce como comprobación las llamadas de los marcos que conoce
(`--explicar` los enumera). No reconoce:

- **Ayudantes propios** que comprueban dentro: `respuesta(r, 201)`, `status(r, 400)` o
  `regla(…)` heredados de una clase base de las pruebas, con `assertThat(…)` en su cuerpo.
- **`HttpTestingController` de Angular**: `expectOne(…)` falla si no sale exactamente una
  petición, `expectNone(…)` si sale alguna, y `verify()` si queda alguna sin atender.
- **Las consultas `getBy…` y `findBy…` de Testing Library**, que fallan si no encuentran el
  elemento.

**Cómo comprobarlo**: abre el ayudante o la llamada y mira que falla cuando lo comprobado no se
cumple (un `assertThat`, un `fail`, una excepción). En una prueba de «no envía nada», busca la
prueba hermana que sí envía con el mismo montaje: si no la hay, quizá la de «no envía» pasa por
otro motivo (un formulario inválido, por ejemplo), y eso sí es un defecto de la prueba. En
Angular, mira también si hay un `afterEach(() => http.verify())`.

**Qué hacer**:

- **En Java**, la regla tiene el parámetro `customAssertionMethods`: la lista de métodos que
  cuentan como comprobación, con su nombre completo (`paquete.Clase#metodo`; admite `*` al
  final del nombre). Es el arreglo que dura. Va en una copia del perfil, porque los que trae el
  servidor no se editan.
- **En TypeScript y JavaScript** la regla no tiene parámetros: o se marca como falso positivo,
  o se añade un `expect` explícito a la prueba si así queda más clara.

## `http://` en datos de prueba

**Regla**: `typescript:S5332` y las equivalentes de otros lenguajes (*Clear-text protocols
should not be used*).

**Qué pasa**: URLs de ejemplo en ficheros de datos de prueba (`*.test-data.ts`, `fixtures/`,
dobles de un servicio) que nunca se piden de verdad.

**Cómo comprobarlo**: que el fichero solo lo importan pruebas y que la URL no llega a una
petición real. Si el fichero lo usa también el código de la aplicación, ya no es un falso
positivo.

**Qué hacer**: marcarlo. Si esos ficheros no están en `sonar.test.inclusions`, el análisis los
trata como código de la aplicación, y puede convenir declararlos como pruebas; no está
comprobado que eso quite este aviso.

## CSRF desactivado en una API sin sesión

**Regla**: `java:S4502` (*CSRF protections should not be disabled*), en una configuración de
Spring Security.

**Qué pasa**: una API que se autentica con un token en la cabecera (`Authorization: Bearer`,
un servidor de recursos OAuth2 o JWT) y no usa cookies ni sesión no es atacable por CSRF:
el navegador no añade ese token solo.

**Cómo comprobarlo**: que la autenticación es por cabecera y no por cookie, que la sesión no
guarda el usuario (`SessionCreationPolicy.STATELESS` o equivalente) y que no hay otra cadena de
filtros con formularios. Si el CSRF solo se desactiva con una propiedad, mira **dónde** vale esa
propiedad: si solo la ponen las pruebas, el aviso es de una configuración que en producción no
se usa.

**Qué hacer**: marcarlo con ese porqué. Si la API acepta también cookies de sesión, es real.

## SQL o JPQL armado con literales

**Reglas**: `java:S2077` (*SQL queries should not be dynamically formatted*) y parecidas.

**Qué pasa**: la consulta se compone concatenando fragmentos, pero todos son literales del
código (las ramas de un `switch`, constantes) y los valores van como parámetros enlazados.

**Cómo comprobarlo**: sigue cada fragmento concatenado hasta su origen. Nada que venga de la
petición, del usuario o de la base de datos puede entrar como texto, **tampoco un nombre de
columna para ordenar** (`ORDER BY`), que es lo que más se escapa. Si algo entra, es real.

**Qué hacer**: marcarlo con el origen de los fragmentos.

## Contraseñas en los datos de desarrollo

**Regla**: `java:S6437` (*Credentials should not be hard-coded*), con el mensaje de que la
contraseña está comprometida. Severidad *blocker*.

**Qué pasa**: la contraseña de los usuarios de prueba que se cargan solo en desarrollo, en una
clase que se activa con un perfil (`@Profile("dev")` o el que use el proyecto).

**Cómo comprobarlo**: que la clase solo se carga con ese perfil y que el perfil no se activa en
ningún despliegue (mira la configuración de cada entorno). Si se puede activar en producción, es
real.

**Qué hacer**: aunque en producción no haga daño, **un Sonar corporativo la marcará igual**, y
con severidad máxima. Propón sacarla del código (una variable de entorno o la configuración del
perfil de desarrollo) antes que marcarla.

## `sort()` sin comparador solo para comparar

**Regla**: `typescript:S2871` y `javascript:S2871` (*sort() should use a compare function*).

**Qué pasa**: se ordenan dos listas con el mismo `sort()` solo para ver si tienen los mismos
elementos. El orden alfabético da igual, porque las dos se ordenan igual.

**Cómo comprobarlo**: que el resultado ordenado no se enseña ni se usa por su orden, solo se
compara. **Con números es real** si el orden importa: `[10, 9, 1].sort()` da `[1, 10, 9]`.

**Qué hacer**: marcarlo, o pasarle un comparador si así se lee mejor.

## «TODO» que es una palabra, no una tarea

**Regla**: `java:S1135` y las equivalentes de otros lenguajes (*Track uses of "TODO" tags*).

**Qué pasa**: la regla busca la palabra «todo» en cualquier comentario, sin mirar mayúsculas.
En un código comentado en castellano salta con «todo», «Todo el montaje…» o con un valor de
enumerado que se llama así (un ámbito `TODO`, por ejemplo), y ninguno es una tarea pendiente.

**Cómo comprobarlo**: lee la línea de cada aviso, no el mensaje. Busca además las etiquetas de
verdad (`TODO:`, `// TODO `, `FIXME`) en todo el código: si no hay ninguna, todos los avisos de la
regla son de la palabra.

**Qué hacer**: la regla no tiene parámetros. Desactivarla en la copia del perfil si el equipo no
usa esas etiquetas, o marcar cada aviso. Si sí las usa, una regla de plantilla que busque un
patrón en los comentarios (en Java, *Track comments matching a regular expression*) con `TODO:`
podría sustituirla; no está comprobado.

## Método transaccional llamado por `this` desde otro igual de transaccional

**Regla**: `java:S6809` (*Methods with Spring proxy should not be called via "this"*).

**Qué pasa**: la regla teme, con razón, que la anotación del método llamado (`@Transactional`,
`@Async`, `@Cacheable`) no se aplique porque la llamada no pasa por el proxy. Pero si quien llama
ya tiene una transacción de escritura y el llamado solo pide la propagación por omisión
(`REQUIRED`), con o sin `readOnly`, el resultado es el mismo: la llamada corre dentro de la
transacción que ya hay.

**Cómo comprobarlo**: abre las dos anotaciones. **Es real** si el llamado pide algo que el que
llama no da: `REQUIRES_NEW`, `NOT_SUPPORTED`, otro `rollbackFor` o `noRollbackFor`, otro
aislamiento, `@Async` o `@Cacheable`, o si quien llama no tiene ninguna transacción (una tarea
`@Scheduled` sin la suya, por ejemplo).

**Qué hacer**: marcarlo con ese porqué. Si el llamado lleva la anotación solo por si se llama
desde fuera, también vale dejarlo y decirlo en un comentario.
