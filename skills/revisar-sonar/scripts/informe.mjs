#!/usr/bin/env node
/**
 * El informe de una revisión de Sonar en un HTML autocontenido, con un panel de resumen arriba.
 * Lee lo que da «avisos.mjs <proyecto> --json» y los veredictos de quien revisa, comprueba que
 * cuadran y calcula lo que queda sin revisar. No habla con el servidor.
 *
 * Node 18.17 o posterior, sin dependencias. La ayuda, con --ayuda.
 */
import fs from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';

const AYUDA = `Uso: node informe.mjs --avisos <avisos.json> --revision <revision.json> --salida <informe.html>

  --avisos     lo que da «node avisos.mjs <proyecto> --json», sin filtros
  --revision   los veredictos, con el formato de references/informe.md
  --salida     el HTML que escribe (si existe, lo sobrescribe)

Sale con 0 si lo ha escrito, y con 2 si falta algo o los dos ficheros no cuadran:
entonces dice todos los problemas, no solo el primero.`;

class Fallo extends Error {
  constructor(mensaje, codigo = 2) {
    super(mensaje);
    this.codigo = codigo;
  }
}

const VEREDICTOS = ['real', 'falso-positivo', 'deuda'];
// En el orden de la barra: rojo y verde nunca juntos.
const CLASES = {
  real: { nombre: 'Defectos reales', icono: '✕', color: 'var(--real)' },
  deuda: { nombre: 'Deuda', icono: '!', color: 'var(--deuda)' },
  'falso-positivo': { nombre: 'Falsos positivos', icono: '✓', color: 'var(--falso)' },
  'sin-revisar': { nombre: 'Sin revisar', icono: '?', color: 'var(--sin)' },
};
const ORDEN = ['real', 'deuda', 'falso-positivo', 'sin-revisar'];
const CALIDAD = { segu: 'seguridad', fiab: 'fiabilidad', mant: 'mantenibilidad' };
const SEVERIDAD = { blocker: 'bloqueante', high: 'alta', medium: 'media', low: 'baja', info: 'informativa' };

// ---------------------------------------------------------------- lectura y comprobación

function leerOpciones(argv) {
  let r;
  try {
    r = parseArgs({
      args: argv,
      options: {
        avisos: { type: 'string' },
        revision: { type: 'string' },
        salida: { type: 'string' },
        ayuda: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw new Fallo(`${e.message}\n\n${AYUDA}`);
  }
  const v = r.values;
  if (v.ayuda) return { ayuda: true };
  const faltan = ['avisos', 'revision', 'salida'].filter((k) => !v[k]);
  if (faltan.length) throw new Fallo(`Falta ${faltan.map((k) => `--${k}`).join(', ')}\n\n${AYUDA}`);
  return v;
}

function leerJson(ruta, que) {
  let t;
  try {
    t = fs.readFileSync(ruta, 'utf8');
  } catch (e) {
    throw new Fallo(`No puedo leer ${que} (${ruta}): ${e.code ?? e.message}`);
  }
  try {
    return JSON.parse(t);
  } catch (e) {
    throw new Fallo(`${que} no es JSON válido (${ruta}): ${e.message}`);
  }
}

const ORDEN_SEVERIDAD = ['blocker', 'high', 'medium', 'low', 'info'];
const ORDEN_CALIDAD = ['segu', 'fiab', 'mant'];
/** Un número menor cuanto más grave: primero la severidad y, a igualdad, seguridad antes que fiabilidad. */
function gravedad(impactos) {
  const notas = (impactos ?? []).map((i) => {
    const [c, s] = i.split(':');
    const sev = ORDEN_SEVERIDAD.indexOf(s);
    const cal = ORDEN_CALIDAD.indexOf(c);
    return (sev < 0 ? 9 : sev) * 10 + (cal < 0 ? 9 : cal);
  });
  return notas.length ? Math.min(...notas) : 99;
}

const esTexto = (x) => typeof x === 'string' && x.trim() !== '';
const esTextoOLista = (x) => esTexto(x) || (Array.isArray(x) && x.length > 0 && x.every(esTexto));

/** Comprueba que la revisión cuadra con los avisos y arma lo que pinta el informe. */
function preparar(av, rev) {
  if (!av || typeof av.proyecto !== 'string' || !Array.isArray(av.reglas)) {
    throw new Fallo('El fichero de avisos no es la salida de «avisos.mjs <proyecto> --json»');
  }
  if (!rev || typeof rev !== 'object' || Array.isArray(rev)) throw new Fallo('La revisión tiene que ser un objeto JSON');
  const problemas = [];
  const f = av.filtro ?? {};
  if (f.reglas?.length || f.severidades?.length || f.calidades?.length || f.fichero || f.nuevos) {
    problemas.push('los avisos se sacaron con filtros: sácalos sin ninguno, o lo que no salga no constará como sin revisar');
  }
  if (rev.proyecto !== undefined && rev.proyecto !== av.proyecto) {
    problemas.push(`la revisión es de «${rev.proyecto}» y los avisos, de «${av.proyecto}»`);
  }
  if (typeof rev.valido !== 'boolean') problemas.push('falta «valido»: true o false, según si el informe vale (§2)');
  if (!Array.isArray(rev.validez) || !rev.validez.every(esTexto)) {
    problemas.push('falta «validez»: una lista de frases con lo que se comprobó del análisis (§2)');
  }
  if (rev.sinRevisar !== undefined && !(Array.isArray(rev.sinRevisar) && rev.sinRevisar.every(esTexto))) {
    problemas.push('«sinRevisar» tiene que ser una lista de frases');
  }
  if (rev.resumen !== undefined && !esTexto(rev.resumen)) problemas.push('«resumen» tiene que ser un texto');
  if (!Array.isArray(rev.hallazgos)) problemas.push('falta «hallazgos»: la lista de veredictos, aunque esté vacía');

  const reglas = new Map(av.reglas.map((g) => [g.regla, g]));
  const porRegla = new Map();
  for (const [i, h] of (Array.isArray(rev.hallazgos) ? rev.hallazgos : []).entries()) {
    const d = `hallazgo ${i + 1}${h?.regla ? ` (${h.regla})` : ''}`;
    if (!h || typeof h !== 'object') {
      problemas.push(`${d}: tiene que ser un objeto`);
      continue;
    }
    if (!esTexto(h.regla)) problemas.push(`${d}: falta «regla»`);
    else if (!reglas.has(h.regla)) problemas.push(`${d}: la regla no tiene avisos abiertos en ${av.proyecto}`);
    if (!VEREDICTOS.includes(h.veredicto)) problemas.push(`${d}: veredicto «${h.veredicto}»; vale real, falso-positivo o deuda`);
    if (!esTexto(h.titulo)) problemas.push(`${d}: falta «titulo»`);
    if (!Array.isArray(h.sitios) || !h.sitios.length || !h.sitios.every(esTexto)) {
      problemas.push(`${d}: «sitios» tiene que ser una lista con al menos un fichero:línea leído en el código`);
    }
    if (!esTextoOLista(h.porque)) problemas.push(`${d}: falta «porque», la prueba en el código`);
    if (h.veredicto !== 'deuda' && !esTextoOLista(h.propuesta)) {
      problemas.push(`${d}: falta «propuesta», el arreglo o lo que hay que hacer en Sonar`);
    }
    if (h.propuesta !== undefined && !esTextoOLista(h.propuesta)) problemas.push(`${d}: «propuesta» tiene que ser un texto o una lista`);
    if (h.avisos !== undefined && !(Number.isInteger(h.avisos) && h.avisos > 0)) {
      problemas.push(`${d}: «avisos» tiene que ser un número entero mayor que 0`);
    }
    if (h.barato !== undefined && typeof h.barato !== 'boolean') problemas.push(`${d}: «barato» es true o false`);
    if (!porRegla.has(h.regla)) porRegla.set(h.regla, []);
    porRegla.get(h.regla).push(h);
  }

  // Cuántos avisos cubre cada hallazgo: si es el único de su regla y no lo dice, todos.
  const cubre = new Map();
  for (const [regla, hs] of porRegla) {
    const g = reglas.get(regla);
    if (!g) continue;
    if (hs.length > 1 && hs.some((h) => h.avisos === undefined)) {
      problemas.push(`${regla}: tiene ${hs.length} hallazgos, y cada uno tiene que decir cuántos «avisos» cubre`);
      continue;
    }
    for (const h of hs) cubre.set(h, h.avisos ?? g.avisos);
    const suma = hs.reduce((n, h) => n + (cubre.get(h) ?? 0), 0);
    if (suma > g.avisos) problemas.push(`${regla}: los hallazgos suman ${suma} avisos y la regla tiene ${g.avisos}`);
  }
  if (problemas.length) throw new Fallo(`La revisión no cuadra con los avisos:\n- ${problemas.join('\n- ')}`);

  const hallazgos = rev.hallazgos.map((h) => {
    const g = reglas.get(h.regla);
    return { ...h, avisos: cubre.get(h), nombreRegla: g.nombre ?? '', impactos: g.impactos ?? [], totalRegla: g.avisos };
  });
  const sinRevisar = av.reglas
    .map((g) => {
      const hechos = (porRegla.get(g.regla) ?? []).reduce((n, h) => n + cubre.get(h), 0);
      return { regla: g.regla, nombreRegla: g.nombre ?? '', impactos: g.impactos ?? [], avisos: g.avisos - hechos, totalRegla: g.avisos };
    })
    .filter((g) => g.avisos > 0)
    // Lo más grave primero, para saber por dónde seguir.
    .sort((a, b) => gravedad(a.impactos) - gravedad(b.impactos) || b.avisos - a.avisos || a.regla.localeCompare(b.regla));
  const reparto = {};
  for (const v of VEREDICTOS) {
    const hs = hallazgos.filter((h) => h.veredicto === v);
    reparto[v] = { avisos: hs.reduce((n, h) => n + h.avisos, 0), reglas: new Set(hs.map((h) => h.regla)).size };
  }
  reparto['sin-revisar'] = { avisos: sinRevisar.reduce((n, g) => n + g.avisos, 0), reglas: sinRevisar.length };
  return { av, rev, hallazgos, sinRevisar, reparto, total: av.reglas.reduce((n, g) => n + g.avisos, 0) };
}

// ---------------------------------------------------------------- HTML

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Escapa un texto y solo deja `código`, **negrita** y *cursiva*. */
function enLinea(s) {
  return String(s)
    .split(/(`[^`]+`)/)
    .map((parte, i) => (i % 2 ? `<code>${esc(parte.slice(1, -1))}</code>` : esc(parte).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*([^*\s][^*]*?)\*/g, '<em>$1</em>')))
    .join('');
}

const bloque = (x) => (Array.isArray(x) ? `<ul>${x.map((t) => `<li>${enLinea(t)}</li>`).join('')}</ul>` : `<p>${enLinea(x)}</p>`);
const num = (n, decimales = 0) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: decimales }).format(n);
const plural = (n, uno, varios) => `${num(n)} ${n === 1 ? uno : varios}`;
const parte = (n, total) => (total ? `${num((100 * n) / total, 1)} %` : '0 %');

function fecha(iso) {
  if (!iso) return 'sin fecha';
  const d = new Date(String(iso).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${new Intl.DateTimeFormat('es-ES', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(d)} UTC`;
}

function chip(clase, icono) {
  return `<span class="chip" style="--c:${CLASES[clase]?.color ?? `var(--${clase})`}" aria-hidden="true">${icono}</span>`;
}

function enlaceRegla(m, regla) {
  const srv = m.av.servidor;
  const texto = `<code>${esc(regla)}</code>`;
  if (!/^https?:\/\//.test(srv ?? '')) return texto;
  const url = `${srv}/project/issues?id=${encodeURIComponent(m.av.proyecto)}&rules=${encodeURIComponent(regla)}&issueStatuses=OPEN%2CCONFIRMED`;
  return `<a href="${esc(url)}">${texto}</a>`;
}

function impactos(lista) {
  return lista
    .map((i) => {
      const [c, s] = i.split(':');
      return `<span class="imp">${esc(CALIDAD[c] ?? c)} ${esc(SEVERIDAD[s] ?? s ?? '')}</span>`;
    })
    .join(' ');
}

function panelVeredicto(m) {
  const { reparto, total } = m;
  const segmentos = ORDEN.filter((v) => reparto[v].avisos > 0)
    .map((v, i, todos) => {
      const r = reparto[v];
      const donde = i === 0 ? 'izq' : i === todos.length - 1 ? 'der' : '';
      const tip = `${CLASES[v].nombre}: ${plural(r.avisos, 'aviso', 'avisos')} (${parte(r.avisos, total)}) en ${plural(r.reglas, 'regla', 'reglas')}`;
      return `<span class="seg ${donde}" style="flex:${r.avisos} 1 0;--c:${CLASES[v].color}" tabindex="0" role="img" aria-label="${esc(tip)}" data-tip="${esc(tip)}"><i></i></span>`;
    })
    .join('');
  const fichas = ORDEN.map((v) => {
    const r = reparto[v];
    return `<div class="ficha">
      <div class="etiqueta">${chip(v, CLASES[v].icono)}${CLASES[v].nombre}</div>
      <div class="valor">${num(r.avisos)}</div>
      <div class="sub">${r.avisos ? `${parte(r.avisos, total)} · ${plural(r.reglas, 'regla', 'reglas')}` : 'ninguno'}</div>
    </div>`;
  }).join('');
  return `<section class="tarjeta" aria-labelledby="t-veredicto">
    <h2 id="t-veredicto">Veredicto de los ${plural(total, 'aviso abierto', 'avisos abiertos')}</h2>
    ${total ? `<div class="barra">${segmentos}</div>` : '<p class="sub">No hay avisos abiertos.</p>'}
    <div class="fichas cuatro">${fichas}</div>
  </section>`;
}

function panelAnalisis(m) {
  const a = m.av;
  const c = a.avisosPorCalidad ?? {};
  const puerta = { OK: ['falso-positivo', '✓', 'Pasa'], ERROR: ['real', '✕', 'No pasa'] }[a.puerta] ?? ['sin-revisar', '?', 'Sin puerta'];
  const fichas = [
    [
      'Puerta de calidad',
      `${chip(puerta[0], puerta[1])}${puerta[2]}`,
      a.avisosNuevos === null || a.avisosNuevos === undefined ? 'sin datos del código nuevo' : `${plural(a.avisosNuevos, 'aviso nuevo', 'avisos nuevos')}; solo mira el código nuevo`,
    ],
    ['Avisos abiertos', num(m.total), `seguridad ${num(c.seguridad ?? 0)} · fiabilidad ${num(c.fiabilidad ?? 0)} · mantenibilidad ${num(c.mantenibilidad ?? 0)}`],
    ['Puntos calientes', num(a.puntosCalientes ?? 0), a.puntosCalientes ? 'se revisan en Sonar' : 'ninguno'],
    ['Cobertura', a.cobertura === null || a.cobertura === undefined ? '—' : `${num(a.cobertura, 1)} %`, `duplicación ${a.duplicacion === null || a.duplicacion === undefined ? '—' : `${num(a.duplicacion, 1)} %`}`],
    ['Líneas de código', a.lineas === null || a.lineas === undefined ? '—' : num(a.lineas), Object.keys(a.perfiles ?? {}).join(' · ') || ' '],
  ]
    .map(([etiqueta, valor, sub]) => `<div class="ficha"><div class="etiqueta">${etiqueta}</div><div class="valor">${valor}</div><div class="sub">${esc(sub)}</div></div>`)
    .join('');
  return `<section class="tarjeta" aria-labelledby="t-analisis">
    <h2 id="t-analisis">El análisis de Sonar</h2>
    <div class="fichas">${fichas}</div>
  </section>`;
}

function avisoValidez(m) {
  const { valido, validez } = m.rev;
  const titulo = valido ? 'El análisis vale para revisarlo' : 'El análisis no vale del todo: léelo con cuidado';
  const corte = m.av.truncado ? '<li>La API solo da los 10.000 primeros avisos: el resto no consta en este informe.</li>' : '';
  return `<section class="validez ${valido ? 'si' : 'no'}" aria-label="Validez del análisis">
    <div class="etiqueta">${chip(valido ? 'falso-positivo' : 'deuda', valido ? '✓' : '!')}<strong>${titulo}</strong></div>
    ${validez.length || corte ? `<ul>${validez.map((t) => `<li>${enLinea(t)}</li>`).join('')}${corte}</ul>` : ''}
  </section>`;
}

function hallazgo(m, h, etiquetaPropuesta) {
  const parcial = h.avisos < h.totalRegla ? ` de ${num(h.totalRegla)}` : '';
  return `<article class="hallazgo" style="--c:${CLASES[h.veredicto].color}">
    <h3>${chip(h.veredicto, CLASES[h.veredicto].icono)}<span>${enLinea(h.titulo)}</span></h3>
    <p class="meta">${h.barato ? '<span class="barato">barato</span> ' : ''}${enlaceRegla(m, h.regla)} · ${plural(h.avisos, 'aviso', 'avisos')}${parcial} · ${esc(h.nombreRegla)} ${impactos(h.impactos)}</p>
    <ul class="sitios">${h.sitios.map((s) => `<li><code>${esc(s)}</code></li>`).join('')}</ul>
    <div class="campo"><span class="rotulo">Por qué</span>${bloque(h.porque)}</div>
    ${h.propuesta ? `<div class="campo"><span class="rotulo">${etiquetaPropuesta}</span>${bloque(h.propuesta)}</div>` : ''}
  </article>`;
}

function seccion(id, titulo, r, cuerpo) {
  const cifra = r ? `<span class="cifra">${plural(r.avisos, 'aviso', 'avisos')} en ${plural(r.reglas, 'regla', 'reglas')}</span>` : '';
  return `<section class="seccion" id="${id}"><h2>${titulo}${cifra}</h2>${cuerpo}</section>`;
}

function html(m) {
  const { av, rev } = m;
  const reales = m.hallazgos.filter((h) => h.veredicto === 'real');
  const falsos = m.hallazgos.filter((h) => h.veredicto === 'falso-positivo');
  const deuda = m.hallazgos
    .filter((h) => h.veredicto === 'deuda')
    .sort((a, b) => Number(Boolean(b.barato)) - Number(Boolean(a.barato)) || b.avisos - a.avisos);
  const perfiles = Object.entries(av.perfiles ?? {})
    .map(([l, p]) => `<code>${esc(l)}</code> ${esc(p ?? '?')}`)
    .join(' · ');
  const datos = [
    ['Proyecto', `<code>${esc(av.proyecto)}</code>`],
    ['Rama', esc(av.rama ?? '?')],
    ['Commit analizado', rev.commit ? `<code>${esc(rev.commit)}</code>` : 'no consta'],
    ['Analizado', esc(fecha(av.analizado))],
    ['Perfiles de calidad', perfiles || '?'],
    ['Servidor', av.servidor ? `<a href="${esc(av.servidor)}">${esc(av.servidor)}</a>` : '?'],
  ]
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join('');
  const tablaSin = m.sinRevisar.length
    ? `<div class="tabla"><table><thead><tr><th>Regla</th><th>Qué pide</th><th>Impacto</th><th class="n">Avisos</th></tr></thead><tbody>${m.sinRevisar
        .map(
          (g) => `<tr><td>${enlaceRegla(m, g.regla)}</td><td>${esc(g.nombreRegla)}</td><td>${impactos(g.impactos)}</td>
          <td class="n">${num(g.avisos)}${g.avisos < g.totalRegla ? ` de ${num(g.totalRegla)}` : ''}</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '<p class="vacio">Todas las reglas con avisos están revisadas.</p>';
  const notas = (rev.sinRevisar ?? []).length ? `<ul>${rev.sinRevisar.map((t) => `<li>${enLinea(t)}</li>`).join('')}</ul>` : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Revisión de Sonar · ${esc(av.proyecto)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header class="cabecera">
  <p class="antetitulo">Revisión de los avisos de Sonar${rev.fecha ? ` · ${esc(rev.fecha)}` : ''}</p>
  <h1>${esc(av.proyecto)}</h1>
  <p class="sub">rama ${esc(av.rama ?? '?')}${rev.commit ? ` · commit <code>${esc(rev.commit)}</code>` : ''} · analizado el ${esc(fecha(av.analizado))}</p>
  ${rev.resumen ? `<p class="resumen">${enLinea(rev.resumen)}</p>` : ''}
</header>
${avisoValidez(m)}
<div class="panel">
${panelVeredicto(m)}
${panelAnalisis(m)}
</div>
${seccion('reales', 'Defectos reales', m.reparto.real, reales.length ? reales.map((h) => hallazgo(m, h, 'Arreglo')).join('') : '<p class="vacio">Ninguno.</p>')}
${seccion('falsos', 'Falsos positivos', m.reparto['falso-positivo'], falsos.length ? falsos.map((h) => hallazgo(m, h, 'Qué hacer')).join('') : '<p class="vacio">Ninguno.</p>')}
${seccion('deuda', 'Deuda', m.reparto.deuda, deuda.length ? deuda.map((h) => hallazgo(m, h, 'Propuesta')).join('') : '<p class="vacio">Ninguna.</p>')}
${seccion('sin-revisar', 'Sin revisar', m.reparto['sin-revisar'], notas + tablaSin)}
${seccion('analisis', 'Qué se analizó', null, `<dl class="datos">${datos}</dl>`)}
<footer>Hecho con la skill revisar-sonar. Los veredictos son de quien revisó, leyendo el código; las cifras, de Sonar.</footer>
</main>
</body>
</html>
`;
}

// Colores de estado fijos en los dos modos; el gris de «sin revisar» cambia de paso con el fondo.
const CSS = `
:root{color-scheme:light;--fondo:#f9f9f9;--superficie:#fff;--tinta:#191919;--tinta-2:#666;--linea:#e7e7e7;--borde:rgba(11,11,11,.10);
--real:#dc3c3d;--deuda:#fbb315;--falso:#0aac23;--sin:#c2c2c2;--sobre-sin:#0b0b0b;--enlace:#1b64be}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--fondo:#0b0b0b;--superficie:#191919;--tinta:#efefef;--tinta-2:#9c9c9c;--linea:#303030;
--borde:rgba(255,255,255,.10);--sin:#5e5e5e;--sobre-sin:#fff;--enlace:#6aabf1}}
*{box-sizing:border-box}
body{margin:0;background:var(--fondo);color:var(--tinta);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 20px 48px}
a{color:var(--enlace)}
code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
h1{font-size:28px;line-height:1.2;margin:4px 0}
h2{font-size:17px;margin:0 0 12px}
.antetitulo,.sub,.cifra,.meta,footer,.vacio{color:var(--tinta-2)}
.antetitulo{margin:0;font-size:13px;text-transform:uppercase;letter-spacing:.04em}
.cabecera .sub{margin:0}
.resumen{font-size:16px;max-width:75ch;margin:12px 0 0}
.tarjeta,.validez,.hallazgo{background:var(--superficie);border:1px solid var(--borde);border-radius:12px}
.validez{margin:20px 0 16px;padding:12px 16px}
.validez ul{margin:6px 0 0;padding-left:22px;color:var(--tinta-2)}
.panel{display:grid;gap:16px}
.tarjeta{padding:16px}
.chip{display:inline-grid;place-items:center;width:18px;height:18px;border-radius:5px;background:var(--c);color:#fff;font-size:11px;font-weight:700;margin-right:8px;flex:none}
.chip[style*="--deuda"]{color:#0b0b0b}
.chip[style*="--sin"]{color:var(--sobre-sin)}
.etiqueta{display:flex;align-items:center;font-size:13px;color:var(--tinta-2)}
.validez .etiqueta{font-size:15px;color:var(--tinta)}
.fichas{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
.fichas.cuatro{margin-top:8px;grid-template-columns:repeat(4,1fr)}
@media (max-width:820px){.fichas.cuatro{grid-template-columns:repeat(2,1fr)}}
.ficha{padding:10px 12px;border:1px solid var(--linea);border-radius:10px}
.valor{display:flex;align-items:center;font-size:26px;font-weight:600;line-height:1.2;margin:4px 0 2px}
.valor .chip{width:22px;height:22px;font-size:13px}
.ficha .sub{font-size:13px}
.barra{display:flex;gap:2px;margin:4px 0 8px}
.seg{position:relative;display:flex;align-items:center;height:24px;min-width:6px;cursor:default;outline:none}
.seg i{display:block;width:100%;height:8px;border-radius:4px;background:var(--c)}
.seg:hover i,.seg:focus-visible i{height:12px}
.seg:focus-visible{box-shadow:0 0 0 2px var(--enlace);border-radius:4px}
.seg:hover::after,.seg:focus-visible::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);
white-space:nowrap;background:var(--tinta);color:var(--superficie);padding:4px 8px;border-radius:6px;font-size:12px;z-index:2;pointer-events:none}
.seg.izq:hover::after,.seg.izq:focus-visible::after{left:0;transform:none}
.seg.der:hover::after,.seg.der:focus-visible::after{left:auto;right:0;transform:none}
.seccion{margin-top:36px}
.seccion>h2{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px;font-size:20px;border-bottom:1px solid var(--linea);padding-bottom:8px}
.cifra{font-size:14px;font-weight:400}
.hallazgo{padding:14px 16px;margin-top:12px;border-left:4px solid var(--c)}
.hallazgo h3{display:flex;align-items:flex-start;font-size:16px;margin:0 0 4px}
.hallazgo h3 .chip{margin-top:2px}
.meta{margin:0 0 8px;font-size:13px}
.imp{display:inline-block;font-size:12px;padding:0 6px;border:1px solid var(--linea);border-radius:999px;color:var(--tinta-2);white-space:nowrap}
.sitios{margin:6px 0;padding-left:20px}
.campo{margin-top:8px}
.campo p,.campo ul{margin:2px 0}
.campo ul{padding-left:20px}
td:first-child code{white-space:nowrap}
.rotulo{display:block;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--tinta-2)}
.tabla{overflow-x:auto;background:var(--superficie);border:1px solid var(--borde);border-radius:12px;margin-top:12px}
table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;vertical-align:top;padding:8px 12px;border-bottom:1px solid var(--linea)}
tr:last-child td{border-bottom:0}
th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--tinta-2);font-weight:600}
td p,td ul{margin:4px 0}
.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.barato{font-size:12px;font-weight:600;padding:0 6px;border-radius:999px;border:1px solid var(--tinta-2);color:var(--tinta);white-space:nowrap}
.datos{display:grid;grid-template-columns:max-content 1fr;gap:6px 16px;margin:12px 0}
.datos dt{color:var(--tinta-2)}
.datos dd{margin:0}
footer{margin-top:40px;font-size:13px}
@media (max-width:560px){main{padding:20px 14px 40px}.datos{grid-template-columns:1fr}.datos dd{margin-bottom:6px}}
@media print{body{background:#fff}.tarjeta,.validez,.hallazgo,.tabla{break-inside:avoid}}
`;

async function main(argv = process.argv.slice(2)) {
  const o = leerOpciones(argv);
  if (o.ayuda) {
    console.log(AYUDA);
    return 0;
  }
  const m = preparar(leerJson(o.avisos, 'el fichero de avisos'), leerJson(o.revision, 'la revisión'));
  try {
    fs.writeFileSync(o.salida, html(m));
  } catch (e) {
    throw new Fallo(`No puedo escribir ${o.salida}: ${e.code ?? e.message}`, 1);
  }
  const r = m.reparto;
  console.log(
    `${o.salida}: ${plural(m.total, 'aviso', 'avisos')}; reales ${num(r.real.avisos)}, falsos positivos ${num(r['falso-positivo'].avisos)}, ` +
      `deuda ${num(r.deuda.avisos)}, sin revisar ${num(r['sin-revisar'].avisos)} (${plural(r['sin-revisar'].reglas, 'regla', 'reglas')})`,
  );
  return 0;
}

main().then(
  (codigo) => {
    process.exitCode = codigo;
  },
  (e) => {
    console.error(e instanceof Fallo ? e.message : e.stack);
    process.exitCode = e instanceof Fallo ? e.codigo : 1;
  },
);
