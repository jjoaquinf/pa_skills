#!/usr/bin/env node
/**
 * Los avisos abiertos de un proyecto de SonarQube, agrupados por regla, para revisarlos.
 * Solo lee: no cambia nada en el servidor. Basta un token de análisis.
 *
 * Node 18.17 o posterior, sin dependencias. La ayuda, con --ayuda.
 */
import fs from 'node:fs';
import process from 'node:process';
import { parseArgs } from 'node:util';

const AYUDA = `Uso: node avisos.mjs <proyecto> [opciones]
     node avisos.mjs --explicar <regla>

Servidor: SONAR_HOST_URL (por omisión http://localhost:9000).
Token: SONAR_TOKEN, o el fichero que diga SONAR_TOKEN_FILE. Basta uno de análisis.

  --regla <r1,r2>        solo esas reglas (java:S2699,typescript:S3358)
  --severidad <s1,s2>    blocker, high, medium, low, info
  --calidad <c1,c2>      seguridad, fiabilidad, mantenibilidad
  --fichero <texto>      solo los ficheros cuya ruta contiene el texto
  --nuevos               solo los del código nuevo
  --reglas <n>           cuántas reglas enseña (30; 0, todas)
  --sitios <n>           cuántos sitios de cada regla (5; 0, todos)
  --json                 todo en JSON, con todos los sitios
  --explicar <regla>     qué pide una regla y qué parámetros tiene

Sale con 0 si ha podido leerlo, con 1 si el servidor no responde o se niega,
y con 2 si la orden está mal o falta el token.`;

const CALIDADES = {
  seguridad: 'SECURITY',
  security: 'SECURITY',
  fiabilidad: 'RELIABILITY',
  reliability: 'RELIABILITY',
  mantenibilidad: 'MAINTAINABILITY',
  maintainability: 'MAINTAINABILITY',
};
const SEVERIDADES = ['BLOCKER', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];
const CORTO = { SECURITY: 'segu', RELIABILITY: 'fiab', MAINTAINABILITY: 'mant' };
const NOMBRE_CALIDAD = { SECURITY: 'seguridad', RELIABILITY: 'fiabilidad', MAINTAINABILITY: 'mantenibilidad' };
// La API no da más allá del aviso 10.000 de una búsqueda.
const TOPE_API = 10000;
const POR_PAGINA = 500;

class Fallo extends Error {
  constructor(mensaje, codigo = 1) {
    super(mensaje);
    this.codigo = codigo;
  }
}

function lista(valor) {
  return (valor ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}

function entero(valor, nombre) {
  if (!/^\d+$/.test(valor)) throw new Fallo(`--${nombre} pide un número, no «${valor}»`, 2);
  return Number(valor);
}

function leerOpciones(argv) {
  let r;
  try {
    r = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        regla: { type: 'string' },
        severidad: { type: 'string' },
        calidad: { type: 'string' },
        fichero: { type: 'string' },
        nuevos: { type: 'boolean' },
        reglas: { type: 'string', default: '30' },
        sitios: { type: 'string', default: '5' },
        json: { type: 'boolean' },
        explicar: { type: 'string' },
        ayuda: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw new Fallo(`${e.message}\n\n${AYUDA}`, 2);
  }
  const { values: v, positionals: p } = r;
  if (v.ayuda) return { ayuda: true };
  if (v.explicar) return { explicar: v.explicar, json: Boolean(v.json) };
  if (p.length !== 1) throw new Fallo(`Falta el proyecto, o sobra algo\n\n${AYUDA}`, 2);
  const severidades = lista(v.severidad).map((s) => s.toUpperCase());
  const mala = severidades.find((s) => !SEVERIDADES.includes(s));
  if (mala) throw new Fallo(`Severidad desconocida «${mala}»: ${SEVERIDADES.join(', ').toLowerCase()}`, 2);
  const calidades = lista(v.calidad).map((c) => {
    const k = CALIDADES[c.toLowerCase()];
    if (!k) throw new Fallo(`Calidad desconocida «${c}»: seguridad, fiabilidad o mantenibilidad`, 2);
    return k;
  });
  return {
    proyecto: p[0],
    reglasFiltro: lista(v.regla),
    severidades,
    calidades,
    fichero: v.fichero ?? '',
    nuevos: Boolean(v.nuevos),
    maxReglas: entero(v.reglas, 'reglas'),
    maxSitios: entero(v.sitios, 'sitios'),
    json: Boolean(v.json),
  };
}

function leerToken(env) {
  if (env.SONAR_TOKEN) return env.SONAR_TOKEN.trim();
  if (env.SONAR_TOKEN_FILE) {
    let t;
    try {
      t = fs.readFileSync(env.SONAR_TOKEN_FILE, 'utf8').trim();
    } catch (e) {
      throw new Fallo(`No puedo leer el token de ${env.SONAR_TOKEN_FILE}: ${e.code ?? e.message}`, 2);
    }
    if (t) return t;
    throw new Fallo(`El fichero del token está vacío: ${env.SONAR_TOKEN_FILE}`, 2);
  }
  throw new Fallo('Falta el token: SONAR_TOKEN, o SONAR_TOKEN_FILE con la ruta del fichero que lo guarda', 2);
}

function cliente(servidor, token) {
  // El token va en la cabecera, nunca en la URL.
  const cabeceras = { Authorization: 'Basic ' + Buffer.from(`${token}:`).toString('base64') };
  return async function api(ruta, consulta = {}) {
    const url = new URL(servidor + ruta);
    for (const [k, v] of Object.entries(consulta)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    let r;
    try {
      r = await fetch(url, { headers: cabeceras });
    } catch (e) {
      const causa = e.cause?.code ?? e.cause?.errors?.[0]?.code ?? e.cause?.message ?? e.message;
      throw new Fallo(`SonarQube no responde en ${servidor} (${causa})`);
    }
    const texto = await r.text();
    let cuerpo;
    try {
      cuerpo = JSON.parse(texto);
    } catch {
      cuerpo = {};
    }
    const motivo = cuerpo.errors?.map((x) => x.msg).join('; ') || texto.slice(0, 200);
    if (r.status === 401) throw new Fallo(`El servidor no acepta el token (401)`);
    if (r.status === 403) throw new Fallo(`El token no tiene permiso para ${ruta} (403)`);
    if (!r.ok) throw Object.assign(new Fallo(`${ruta}: ${r.status} ${motivo}`), { estado: r.status });
    return cuerpo;
  };
}

function entidades(t) {
  return t
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

// El HTML de una regla en texto: los espacios del HTML no cuentan, salvo en <pre>.
function quitarHtml(html) {
  return html
    .split(/(<pre[\s\S]*?<\/pre>)/i)
    .map((parte, i) =>
      i % 2
        ? `\n${entidades(parte.replace(/<[^>]+>/g, ''))}\n`
        : entidades(
            parte
              .replace(/\s+/g, ' ')
              .replace(/<li[^>]*>/gi, '\n- ')
              .replace(/<(h\d)[^>]*>/gi, '\n\n')
              .replace(/<\/(p|ul|ol|h\d|div|table|tr)>/gi, '\n\n')
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<[^>]+>/g, ''),
          ),
    )
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function explicar(api, regla, json) {
  const { rule: r } = await api('/api/rules/show', { key: regla }).catch((e) => {
    if (e.estado === 404) throw new Fallo(`No hay ninguna regla «${regla}»`);
    throw e;
  });
  const secciones = (r.descriptionSections ?? []).map((s) => ({ clave: s.key, texto: quitarHtml(s.content ?? '') }));
  const descripcion = secciones.length ? secciones : [{ clave: 'descripcion', texto: quitarHtml(r.htmlDesc ?? r.mdDesc ?? '') }];
  const parametros = (r.params ?? []).map((p) => ({
    clave: p.key,
    omision: p.defaultValue ?? null,
    descripcion: quitarHtml(p.htmlDesc ?? p.desc ?? ''),
  }));
  const impactos = (r.impacts ?? []).map((i) => `${CORTO[i.softwareQuality] ?? i.softwareQuality}:${i.severity.toLowerCase()}`);
  if (json) {
    console.log(JSON.stringify({ regla: r.key, nombre: r.name, lenguaje: r.langName, impactos, descripcion, parametros }, null, 2));
    return;
  }
  console.log(`${r.key} · ${r.name} · ${r.langName}${impactos.length ? ` · [${impactos.join(',')}]` : ''}`);
  for (const s of descripcion) if (s.texto) console.log(`\n## ${s.clave}\n${s.texto}`);
  console.log(parametros.length ? '\n## parámetros' : '\nSin parámetros: no se puede ajustar, solo activar o desactivar.');
  for (const p of parametros) {
    console.log(`- ${p.clave}${p.omision !== null ? ` (por omisión: ${p.omision})` : ''}: ${p.descripcion}`);
  }
}

async function todosLosAvisos(api, o) {
  const avisos = [];
  const reglas = new Map();
  let total = 0;
  for (let pagina = 1; ; pagina++) {
    const d = await api('/api/issues/search', {
      componentKeys: o.proyecto,
      issueStatuses: 'OPEN,CONFIRMED',
      rules: o.reglasFiltro.join(','),
      impactSeverities: o.severidades.join(','),
      impactSoftwareQualities: o.calidades.join(','),
      inNewCodePeriod: o.nuevos ? 'true' : '',
      additionalFields: 'rules',
      ps: POR_PAGINA,
      p: pagina,
    });
    total = d.paging?.total ?? d.total ?? 0;
    for (const r of d.rules ?? []) reglas.set(r.key, r.name);
    avisos.push(...d.issues);
    if (d.issues.length === 0 || avisos.length >= Math.min(total, TOPE_API)) break;
  }
  return { avisos, reglas, total, truncado: total > TOPE_API };
}

const rutaDe = (componente) => (componente.includes(':') ? componente.slice(componente.indexOf(':') + 1) : componente);

function agrupar(avisos, nombres, fichero) {
  const grupos = new Map();
  for (const a of avisos) {
    const ruta = rutaDe(a.component);
    if (fichero && !ruta.includes(fichero)) continue;
    if (!grupos.has(a.rule)) grupos.set(a.rule, { regla: a.rule, nombre: nombres.get(a.rule) ?? '', impactos: new Set(), sitios: [] });
    const g = grupos.get(a.rule);
    for (const i of a.impacts ?? []) g.impactos.add(`${CORTO[i.softwareQuality] ?? i.softwareQuality}:${i.severity.toLowerCase()}`);
    // Algunas reglas marcan una línea (la clase) y ponen los sitios concretos (cada miembro)
    // como ubicaciones secundarias.
    const secundarias = (a.flows ?? [])
      .flatMap((f) => f.locations ?? [])
      .map((l) => ({ fichero: rutaDe(l.component ?? a.component), linea: l.textRange?.startLine ?? null, mensaje: l.msg ?? '' }));
    g.sitios.push({ fichero: ruta, linea: a.line ?? null, mensaje: a.message, aviso: a.key, secundarias });
  }
  return [...grupos.values()]
    .map((g) => ({ ...g, avisos: g.sitios.length, impactos: [...g.impactos].sort() }))
    .sort((a, b) => b.avisos - a.avisos || a.regla.localeCompare(b.regla));
}

async function resumen(api, o) {
  const ramas = await api('/api/project_branches/list', { project: o.proyecto }).catch((e) => {
    if (e.estado === 404) throw new Fallo(`No hay ningún proyecto «${o.proyecto}» en el servidor`);
    throw e;
  });
  const principal = (ramas.branches ?? []).find((b) => b.isMain) ?? ramas.branches?.[0];
  const claves = [
    'ncloc',
    'coverage',
    'duplicated_lines_density',
    'security_hotspots',
    'software_quality_security_issues',
    'software_quality_reliability_issues',
    'software_quality_maintainability_issues',
    'ncloc_language_distribution',
    'new_violations',
  ];
  const [puerta, medidas, perfiles, lectura] = await Promise.all([
    api('/api/qualitygates/project_status', { projectKey: o.proyecto }),
    api('/api/measures/component', { component: o.proyecto, metricKeys: claves.join(',') }),
    api('/api/qualityprofiles/search', { project: o.proyecto }),
    todosLosAvisos(api, o),
  ]);
  const m = {};
  for (const x of medidas.component?.measures ?? []) m[x.metric] = x.value ?? x.period?.value ?? x.periods?.[0]?.value;
  const lenguajes = (m.ncloc_language_distribution ?? '')
    .split(';')
    .filter((x) => x.includes('='))
    .map((x) => x.split('=')[0]);
  const perfilDe = Object.fromEntries((perfiles.profiles ?? []).map((p) => [p.language, p.name]));
  const reglas = agrupar(lectura.avisos, lectura.reglas, o.fichero);
  return {
    proyecto: o.proyecto,
    analizado: principal?.analysisDate ?? null,
    rama: principal?.name ?? null,
    puerta: puerta.projectStatus?.status ?? null,
    avisosNuevos: m.new_violations !== undefined ? Number(m.new_violations) : null,
    lineas: m.ncloc !== undefined ? Number(m.ncloc) : null,
    cobertura: m.coverage !== undefined ? Number(m.coverage) : null,
    duplicacion: m.duplicated_lines_density !== undefined ? Number(m.duplicated_lines_density) : null,
    avisosPorCalidad: {
      seguridad: Number(m.software_quality_security_issues ?? 0),
      fiabilidad: Number(m.software_quality_reliability_issues ?? 0),
      mantenibilidad: Number(m.software_quality_maintainability_issues ?? 0),
    },
    puntosCalientes: Number(m.security_hotspots ?? 0),
    perfiles: Object.fromEntries(lenguajes.map((l) => [l, perfilDe[l] ?? null])),
    filtro: {
      reglas: o.reglasFiltro,
      severidades: o.severidades,
      calidades: o.calidades,
      fichero: o.fichero || null,
      nuevos: o.nuevos,
    },
    avisos: reglas.reduce((n, g) => n + g.avisos, 0),
    truncado: lectura.truncado,
    reglas,
  };
}

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const corto = (t) => (t.length > 120 ? t.slice(0, 119) + '…' : t);

function texto(r, o, servidor) {
  const fecha = r.analizado ? r.analizado.replace('T', ' ').replace(/:\d\d(\+0000|Z)$/, ' UTC') : 'sin fecha';
  const out = [];
  const nuevos = r.avisosNuevos === null ? '' : ` · ${r.avisosNuevos} avisos nuevos`;
  out.push(`${r.proyecto} (${r.rama ?? '?'}) · analizado ${fecha} · puerta ${r.puerta ?? '?'}${nuevos}`);
  const cob = r.cobertura === null ? 'sin cobertura' : `cobertura ${r.cobertura} %`;
  out.push(`${r.lineas ?? '?'} líneas · ${cob} · duplicación ${r.duplicacion ?? '?'} %`);
  const c = r.avisosPorCalidad;
  out.push(
    `avisos por calidad: seguridad ${c.seguridad} · fiabilidad ${c.fiabilidad} · mantenibilidad ${c.mantenibilidad}` +
      ` · puntos calientes ${r.puntosCalientes}`,
  );
  if (r.puntosCalientes > 0) {
    out.push(`  (el detalle de los puntos calientes no lo da un token de análisis: ${servidor}/security_hotspots?id=${encodeURIComponent(r.proyecto)})`);
  }
  out.push('perfiles: ' + (Object.entries(r.perfiles).map(([l, p]) => `${l} ${p ?? '?'}`).join(' · ') || '?'));
  const f = r.filtro;
  const filtros = [
    f.reglas.length && `regla ${f.reglas.join(',')}`,
    f.severidades.length && `severidad ${f.severidades.join(',').toLowerCase()}`,
    f.calidades.length && `calidad ${f.calidades.map((k) => NOMBRE_CALIDAD[k]).join(',')}`,
    f.fichero && `fichero «${f.fichero}»`,
    f.nuevos && 'solo nuevos',
  ].filter(Boolean);
  out.push(`${plural(r.avisos, 'aviso abierto', 'avisos abiertos')} en ${plural(r.reglas.length, 'regla', 'reglas')}${filtros.length ? ` (filtro: ${filtros.join(' · ')})` : ''}`);
  if (r.truncado) out.push(`  (la API solo da los ${TOPE_API} primeros: filtra por regla o por calidad para ver el resto)`);
  const reglas = o.maxReglas ? r.reglas.slice(0, o.maxReglas) : r.reglas;
  for (const g of reglas) {
    out.push('');
    out.push(`${String(g.avisos).padStart(4)}  ${g.regla}  [${g.impactos.join(',')}]  ${g.nombre}`);
    const sitios = o.maxSitios ? g.sitios.slice(0, o.maxSitios) : g.sitios;
    for (const s of sitios) {
      const donde = s.linea ? `${s.fichero}:${s.linea}` : s.fichero;
      out.push(`      ${donde}  ${corto(s.mensaje)}`);
      // Con --sitios 0, todas; si no, las tres primeras.
      const secundarias = o.maxSitios ? s.secundarias.slice(0, 3) : s.secundarias;
      for (const x of secundarias) {
        const lugar = x.fichero === s.fichero ? `:${x.linea ?? '?'}` : `${x.fichero}:${x.linea ?? '?'}`;
        out.push(`        ↳ ${lugar}  ${corto(x.mensaje)}`);
      }
      if (secundarias.length < s.secundarias.length) {
        out.push(`        ↳ … y ${plural(s.secundarias.length - secundarias.length, 'ubicación secundaria', 'ubicaciones secundarias')} más`);
      }
    }
    if (sitios.length < g.sitios.length) out.push(`      … y ${plural(g.sitios.length - sitios.length, 'sitio', 'sitios')} más (--regla ${g.regla} --sitios 0)`);
  }
  const resto = r.reglas.slice(reglas.length);
  if (resto.length) {
    out.push('');
    out.push(`… y ${plural(resto.length, 'regla', 'reglas')} más, con ${plural(resto.reduce((n, g) => n + g.avisos, 0), 'aviso', 'avisos')} (--reglas 0)`);
  }
  return out.join('\n');
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const o = leerOpciones(argv);
  if (o.ayuda) {
    console.log(AYUDA);
    return 0;
  }
  const servidor = (env.SONAR_HOST_URL || 'http://localhost:9000').replace(/\/+$/, '');
  const api = cliente(servidor, leerToken(env));
  if (o.explicar) {
    await explicar(api, o.explicar, o.json);
    return 0;
  }
  const r = await resumen(api, o);
  console.log(o.json ? JSON.stringify({ servidor, ...r }, null, 2) : texto(r, o, servidor));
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
