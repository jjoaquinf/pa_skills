# El informe en HTML

El informe lo escribe `scripts/informe.mjs` a partir de dos ficheros JSON: los avisos, tal como
los da `avisos.mjs`, y la revisión, que escribes tú con los veredictos. Así sale siempre igual, y
el script comprueba que los dos ficheros cuadran y calcula lo que queda sin revisar: no se puede
olvidar una regla.

```bash
node <carpeta de la skill>/scripts/avisos.mjs <proyecto> --json > avisos.json
node <carpeta de la skill>/scripts/informe.mjs --avisos avisos.json --revision revision.json --salida informe.html
```

- **Los avisos, sin filtros.** Con `--regla`, `--calidad` u otro filtro, lo que no saliera no
  constaría como sin revisar, y el script se niega.
- **Los tres ficheros juntos, fuera del repositorio revisado** salvo que el usuario diga otra
  cosa: así no se ensucia, y quien siga la revisión tiene la revisión y los avisos con los que
  se hizo.
- **Si sale con 2**, lista todos los problemas que ha encontrado: corrígelos en la revisión y
  vuelve a lanzarlo. No toques el HTML a mano: la siguiente vez se pierde.

## Qué pinta

- **Arriba, el panel**: si el análisis vale, el reparto de los avisos entre defectos reales,
  deuda, falsos positivos y sin revisar (una barra y una ficha por veredicto), y las cifras de
  Sonar: la puerta, los avisos abiertos por calidad, los puntos calientes, la cobertura y las
  líneas.
- **Debajo, las secciones de §8**: los defectos reales, los falsos positivos, la deuda (lo barato
  primero), lo que queda sin revisar (lo más grave primero) y qué se analizó. Cada regla enlaza a
  sus avisos en Sonar.

Un HTML autocontenido, sin nada de fuera: se abre sin conexión, se adjunta a un correo y se
imprime. Sigue el modo claro u oscuro del sistema.

## La revisión

Un objeto JSON. Los textos admiten `código`, **negrita** y *cursiva*; nada más, y el resto se
escapa. Donde dice «texto o lista», una lista se pinta con viñetas.

| Campo | Obligatorio | Qué es |
| --- | --- | --- |
| `proyecto` | no | la clave del proyecto; si está, tiene que ser la de los avisos |
| `fecha` | no | cuándo se revisó, como se quiera leer («17 de diciembre de 2026») |
| `commit` | no | el commit analizado, si se sabe (§2) |
| `valido` | sí | `true` si el análisis vale para revisarlo, `false` si no del todo (§2) |
| `validez` | sí | lista de frases: lo que se comprobó del análisis, y lo que no cuadra |
| `resumen` | no | dos o tres frases para quien solo lea la cabecera |
| `hallazgos` | sí | la lista de veredictos (abajo); vacía si aún no hay ninguno |
| `sinRevisar` | no | lista de frases: lo que no se revisó y no es una regla (los puntos calientes, commits sin analizar, por dónde seguir) |

Las reglas que no tienen hallazgo, o lo que les falta, las añade el script a «Sin revisar»: no
hace falta listarlas.

### Un hallazgo

Un veredicto sobre los avisos de una regla. Si una regla tiene sitios que no se parecen (§4), van
en varios hallazgos de la misma regla, cada uno con los suyos.

| Campo | Obligatorio | Qué es |
| --- | --- | --- |
| `regla` | sí | la clave de la regla, como en los avisos (`java:S2699`) |
| `veredicto` | sí | `real`, `falso-positivo` o `deuda` (§5) |
| `avisos` | si hay varios hallazgos de la regla | cuántos avisos de la regla cubre; si es el único y no lo dice, todos |
| `titulo` | sí | qué pasa, en una línea |
| `sitios` | sí | lista de `fichero:línea` leídos en el código; al menos uno |
| `porque` | sí | texto o lista: la prueba, dónde se ve en el código |
| `propuesta` | sí, salvo en la deuda | texto o lista: el arreglo, o qué hacer en Sonar con su valor exacto (§7) |
| `barato` | no | `true` en la deuda mecánica y barata; va primero |

Los hallazgos de una regla no pueden sumar más avisos de los que tiene la regla.

### Ejemplo

```json
{
  "proyecto": "mi-frontal",
  "fecha": "17 de diciembre de 2026",
  "commit": "c29d916",
  "valido": true,
  "validez": [
    "El escáner analizó el commit `c29d916`, el último de `main`.",
    "Pruebas en verde y cobertura del 92 %; `npm ls` sale limpio.",
    "Es el primer análisis: la puerta en verde no dice nada del código que ya había."
  ],
  "resumen": "Ningún aviso de seguridad. Hay que arreglar **un defecto de accesibilidad**.",
  "hallazgos": [
    {
      "regla": "Web:S6825",
      "veredicto": "real",
      "titulo": "Los botones de la página 404 llevan `aria-hidden`",
      "sitios": ["src/app/no-encontrada.component.html:18", "src/app/no-encontrada.component.html:29"],
      "porque": "Se llega a ellos con el tabulador, pero un lector de pantalla no los anuncia.",
      "propuesta": "Quitar `aria-hidden`."
    },
    {
      "regla": "Web:InputWithoutLabelCheck",
      "veredicto": "falso-positivo",
      "avisos": 2,
      "titulo": "Campos de fichero ocultos que abre un botón con nombre",
      "sitios": ["src/app/carga.component.html:90"],
      "porque": "Son `<input type=\"file\" hidden>` y los abre un botón con nombre accesible.",
      "propuesta": "Marcar como falso positivo: «input de fichero oculto; lo abre un botón con nombre»."
    },
    {
      "regla": "typescript:S2933",
      "veredicto": "deuda",
      "barato": true,
      "titulo": "Consultas `@ViewChild` que podrían ser `readonly`",
      "sitios": ["src/app/listado.component.ts:28"],
      "porque": "Las asigna Angular una vez y no cambian.",
      "propuesta": "`readonly` en las consultas `static: true`."
    }
  ],
  "sinRevisar": ["Los puntos calientes: no se ven con un token de análisis."]
}
```
