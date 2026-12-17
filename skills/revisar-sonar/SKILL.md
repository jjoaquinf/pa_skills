---
name: revisar-sonar
description: Revisar los avisos de un análisis de SonarQube de un repositorio y decidir, regla por regla y leyendo el código, cuáles son defectos reales, cuáles falsos positivos y cuáles deuda, sin fiarse de la severidad que pone Sonar. Comprueba antes que el informe vale (lo analizado, pruebas, cobertura, dependencias, perfil de calidad), trae los avisos agrupados por regla con un script que solo necesita un token de análisis, y termina en un informe en HTML, con un panel de resumen arriba, con lo que hay que arreglar, lo que hay que marcar o configurar en Sonar y lo que queda sin revisar. Úsala cuando el usuario pida revisar, mirar, resumir o priorizar lo que dice Sonar o SonarQube de un proyecto (sus avisos, issues, code smells, bugs, vulnerabilidades, puntos calientes o la puerta de calidad), o pregunte si un aviso de Sonar es un falso positivo, aunque no nombre la skill. Úsala también al explicar o planear cómo se haría, aunque aún no se cambie nada.
---

# revisar-sonar

Sonar da decenas o cientos de avisos por proyecto, cada uno con una severidad que no dice si
es cierto. Revisarlos a ojo acaba en dos errores: dar por bueno lo que pone (un *blocker* que
resulta ser un falso positivo) o descartar por parecido lo que sí es un defecto. Esta skill
revisa **regla a regla, con el código delante**, y termina en un informe que separa lo que hay
que arreglar de lo que hay que marcar o configurar en Sonar.

No cambia nada, ni en Sonar ni en el código: propone, y decide el usuario (§7).

## 1. Servidor, token y proyecto

- **Servidor**: `SONAR_HOST_URL` (el script usa `http://localhost:9000` si no está).
- **Token**: `SONAR_TOKEN`, o `SONAR_TOKEN_FILE` con la ruta del fichero que lo guarda. Si no
  están en el entorno, búscalos en lo que el usuario ya te contó (su memoria, el README de su
  servidor) o pregúntale **dónde** están. Nunca le pidas que lo pegue en el chat, y no lo
  escribas en una orden: pásalo por el entorno, que es como lo lee el script.
- **Proyecto**: la clave del proyecto en Sonar. Suele estar en `sonar-project.properties`
  (`sonar.projectKey`) o en la orden con que se analiza; en Maven, por omisión,
  `grupo:artefacto`.

**Basta un token de análisis** para los avisos, las medidas, los perfiles, la puerta y la fecha
del último análisis. **No basta** para el detalle de los puntos calientes de seguridad, para la
revisión (commit) analizada ni para cambiar nada: esas llamadas dan 403. No lo tomes por un
fallo; dilo en el informe (§6 y §8).

## 2. Que el informe valga, antes de leerlo

Un análisis hecho sobre otra cosa que la que se va a revisar da avisos que no son, y faltan
otros. Antes de mirar ningún aviso:

1. **Qué se analizó.** El script da la fecha del último análisis de la rama principal.
   Compárala con el último commit de la rama que se revisa (`git log -1 --format=%cI`). Si hay
   commits después, los avisos pueden ser de código que ya no está: vuelve a analizar o dilo.
   Si quien analizó dejó registro (el escáner escribe la revisión en su salida), úsalo.
2. **Pruebas y cobertura.** Con pruebas en rojo, o sin el informe de cobertura, la cobertura
   no vale. Mira el registro de la ejecución de las pruebas que acompañó al análisis.
3. **Dependencias.** Si se pasaron las pruebas con dependencias que no son las del fichero de
   bloqueo (un `node_modules` de hace un mes, por ejemplo), las pruebas corren con otras
   versiones y el análisis de tipos cambia. En `npm`, `npm ls --depth=0` sale con error en ese
   caso. Pasó: con las dependencias de un mes antes fallaban cinco pruebas, y al ponerlas al
   día el análisis sacó trece avisos que antes no salían.
4. **Perfil de calidad.** El script dice el perfil de cada lenguaje. Dos análisis con perfiles
   distintos no se comparan: al pasar de un perfil a otro con casi el doble de reglas, los
   avisos se multiplicaron casi por nueve sin cambiar una línea. Si el equipo tiene un Sonar corporativo, lo
   que vale es lo que diga su perfil.
5. **La puerta.** Las puertas habituales solo miran el **código nuevo**: en el primer análisis
   no hay con qué comparar, y los avisos de reglas recién activadas sobre código que ya estaba
   tampoco cuentan como nuevos. Una puerta en verde no dice nada del código existente; mira
   «avisos nuevos» y el total.

Si algo de esto falla, dilo arriba del informe y decide con el usuario si se vuelve a analizar
antes de seguir.

## 3. Traer los avisos

El script está en esta carpeta, `scripts/avisos.mjs` (Node 18.17 o posterior, sin
dependencias). Llámalo con la ruta de la skill delante:

```bash
node <carpeta de la skill>/scripts/avisos.mjs <proyecto>
```

Da la cabecera (fecha, puerta, avisos nuevos, líneas, cobertura, duplicación, avisos por
calidad, puntos calientes y perfiles) y, por cada regla, de la que más avisos tiene a la que
menos: su número, sus impactos, su nombre y los primeros sitios con su mensaje.

| Opción | Para qué |
| --- | --- |
| `--regla java:S2699,typescript:S3358` | solo esas reglas |
| `--severidad blocker,high` | por severidad de impacto (`blocker`, `high`, `medium`, `low`, `info`) |
| `--calidad seguridad,fiabilidad` | por calidad (`seguridad`, `fiabilidad`, `mantenibilidad`) |
| `--fichero ruta/parcial` | solo los ficheros cuya ruta contiene el texto |
| `--nuevos` | solo los del código nuevo |
| `--reglas N`, `--sitios N` | cuántas reglas y cuántos sitios de cada una (30 y 5; 0, todos) |
| `--json` | todo en JSON, con todos los sitios |
| `--explicar <regla>` | qué pide la regla, en qué se basa y qué **parámetros** tiene |

Empieza por el resumen entero, sigue con `--calidad seguridad` y `--calidad fiabilidad`, y
después ve regla a regla con `--regla <regla> --sitios 0`. Los sitios llevan la ruta desde la
raíz del proyecto en Sonar: en un repositorio multimódulo empieza por el módulo.

Algunas reglas marcan una sola línea (la de la clase, por ejemplo) y ponen los sitios concretos
(cada miembro afectado) como **ubicaciones secundarias**: salen debajo de su sitio, con `↳`, las
tres primeras, y todas con `--sitios 0` o en el JSON. Léelas antes de decidir: el sitio
principal solo dice dónde empieza el problema.

## 4. Una regla, una decisión

Los avisos de una misma regla en un mismo proyecto suelen tener la misma causa. Revisarlos uno
a uno no se puede con cientos; decidir una regla por su nombre da veredictos equivocados. Así:

1. **Por orden**: primero seguridad y fiabilidad, aunque tengan pocos avisos; después
   mantenibilidad, de la regla con más avisos a la de menos.
2. **Si no sabes qué pide la regla**, `--explicar <regla>`: dice qué teme y qué marcos o
   métodos reconoce (por ejemplo, qué cuenta como una comprobación en una prueba).
3. **Lee dos o tres sitios en el código** del commit analizado, no en el mensaje de Sonar.
   Lee también lo que el sitio usa: el ayudante al que llama, la clase de la que hereda, la
   configuración que lo activa.
4. **Si los sitios se parecen**, la decisión vale para la regla. **Si no**, léelos todos o
   parte la regla en grupos, cada uno con su veredicto.

## 5. Tres veredictos, cada uno con su prueba

- **Real**: un defecto que cambia el comportamiento, la seguridad, la accesibilidad o los
  datos. La prueba es el sitio (`fichero:línea`) y qué sale mal, con un caso si se puede.
- **Falso positivo**: el código ya hace bien lo que la regla teme. La prueba es **dónde** está
  garantizado: el ayudante que comprueba, el perfil de configuración que lo limita, el
  parámetro enlazado, la petición que nunca sale.
- **Deuda**: es cierto, pero no rompe nada (estilo, mantenibilidad). Separa lo barato y
  mecánico (imports sin usar, un `readonly`) de lo que pide rediseñar (complejidad cognitiva,
  métodos con muchos parámetros).

**La severidad que pone Sonar no es el veredicto.** En una revisión, los veinte avisos
*blocker* de pruebas sin comprobaciones eran falsos positivos: las pruebas comprobaban con
ayudantes que la regla no reconoce. Y un aviso *low* puede ser un fallo de verdad.

Los falsos positivos que ya se han visto, con cómo comprobarlos y qué hacer con cada uno, están
en `references/falsos-positivos.md`. Léelo cuando una regla de esa lista aparezca. **Sirve para
saber dónde mirar, no para descartar**: cada caso se comprueba en el código, porque la misma
regla en otro sitio puede ser cierta.

## 6. Seguridad y puntos calientes

- **Los avisos de seguridad se leen siempre con su contexto**: la configuración que los activa,
  el perfil o entorno en que corre ese código, de dónde viene cada valor. Una contraseña de
  datos de prueba que solo se carga en desarrollo no es una vulnerabilidad en producción, pero
  un Sonar corporativo la marcará igual: dilo, y propón sacarla del código.
- **Los puntos calientes** (*security hotspots*) piden que una persona decida si el código es
  seguro. Con un token de análisis solo se sabe cuántos hay; su detalle está en la interfaz
  (`<servidor>/security_hotspots?id=<proyecto>`) o con un token de usuario. Si no los has
  podido leer, van en el informe como **sin revisar**, con ese enlace. No los des por revisados.

## 7. Lo que haces y lo que no

- **No cambias nada en Sonar**: marcar como falso positivo o aceptado, cambiar un perfil,
  ajustar una regla. Lo propones con el valor exacto, y lo hace el usuario o lo autoriza (con un
  token de análisis, además, no se puede).
- **No tocas el código** sin que el usuario lo pida. Si el proyecto tiene su propio proceso
  para los cambios (un change de OpenSpec, un loop, una rama por cambio), los arreglos van por
  él.
- **Para un falso positivo, propón el arreglo más barato que dure**, por este orden:
  1. **Un parámetro de la regla**, si lo tiene y el patrón se repite (`--explicar` lo dice).
     Un perfil de los que trae el servidor no se puede editar: hay que copiarlo, ajustar la
     copia y ponerla como predeterminada o asignarla al proyecto.
  2. **Cambiar el código**, si así queda también más claro para quien lo lea (una comprobación
     explícita en vez de una implícita).
  3. **Marcarlo en Sonar** como falso positivo, con el porqué en el comentario.
  4. **Excluir ficheros** en la configuración del análisis, solo si de verdad no deben
     analizarse (generados, de terceros).

## 8. El informe

**El informe es un HTML** que escribe `scripts/informe.mjs`, con un panel de resumen arriba: si
el análisis vale, el reparto de los avisos entre reales, deuda, falsos positivos y sin revisar, y
las cifras de Sonar. No lo escribas a mano: el script lo deja siempre igual, comprueba que tus
veredictos cuadran con los avisos y **calcula él lo que queda sin revisar**, así que no se puede
olvidar una regla.

1. Saca los avisos sin filtros: `avisos.mjs <proyecto> --json > avisos.json`.
2. Escribe tus veredictos en `revision.json`: un hallazgo por regla, o por cada grupo de sitios
   que se parecen, con su veredicto, sus `fichero:línea`, el porqué y la propuesta. El formato,
   con un ejemplo, está en `references/informe.md`: léelo antes de escribirlo.
3. `informe.mjs --avisos avisos.json --revision revision.json --salida informe.html`. Si sale
   con 2, dice todo lo que no cuadra: corrígelo en la revisión, no en el HTML.
4. Los tres ficheros, juntos y **fuera del repositorio revisado**, salvo que el usuario diga
   otra cosa. Dale la ruta del HTML y ábreselo si la herramienta lo permite.
5. **En el chat, solo el resumen**: tres o cuatro líneas con los defectos reales y lo más
   urgente, y la ruta del informe. El detalle está en el HTML; repetirlo en el chat es leerlo dos
   veces.

Si la revisión es larga, ve completando `revision.json` regla a regla y genera el informe cuando
quieras: lo que falta sale en «Sin revisar», y otra sesión puede seguir desde ahí.

## Al terminar

1. El informe dice qué se analizó y si vale (commit o fecha, perfil, pruebas, cobertura,
   dependencias), y lo que no valía se dijo antes de revisar (§2).
2. Cada regla revisada tiene un veredicto con al menos un `fichero:línea` leído en el código,
   y una regla cuyos sitios no se parecían se partió (§4 y §5).
3. Ningún veredicto sale solo de la severidad ni del parecido con un falso positivo conocido
   (§5).
4. Los avisos de seguridad se leyeron con su contexto, y los puntos calientes están revisados o
   en «sin revisar» con su enlace (§6).
5. No se ha cambiado nada en Sonar ni en el código sin el visto bueno del usuario, y cada
   propuesta para Sonar lleva su valor exacto (§7).
6. El token no ha salido en ninguna orden, fichero ni mensaje (§1).
7. El informe es el HTML de `informe.mjs`, generado sin errores con los avisos sin filtrar, y en
   el chat va solo el resumen con su ruta (§8).
