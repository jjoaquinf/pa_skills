// Pruebas de los scripts de skills/revisar-sonar: avisos.mjs contra un SonarQube de pega, e informe.mjs.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(RAIZ, 'skills', 'revisar-sonar', 'scripts', 'avisos.mjs');
const INFORME = path.join(RAIZ, 'skills', 'revisar-sonar', 'scripts', 'informe.mjs');
const TOKEN = 'token-de-prueba';
const lanzar = promisify(execFile);

const aviso = (regla, fichero, linea, calidad = 'MAINTAINABILITY', severidad = 'LOW') => ({
  key: `${regla}-${fichero}-${linea}`,
  rule: regla,
  component: `demo:${fichero}`,
  line: linea,
  message: `mensaje de ${regla} en ${linea}`,
  impacts: [{ softwareQuality: calidad, severity: severidad }],
});
// Cinco avisos: tres de una regla y dos de otra, de seguridad.
const conSecundarias = (a, lineas) => ({
  ...a,
  flows: lineas.map((l) => ({ locations: [{ component: a.component, textRange: { startLine: l }, msg: `miembro de la línea ${l}` }] })),
});
const AVISOS = [
  conSecundarias(aviso('ts:S1', 'src/a.ts', 1), [11, 12, 13, 14]),
  aviso('ts:S2', 'src/b.ts', 2, 'SECURITY', 'HIGH'),
  aviso('ts:S1', 'src/b.ts', 3),
  aviso('ts:S2', 'web/c.ts', 4, 'SECURITY', 'HIGH'),
  aviso('ts:S1', 'web/c.ts', 5),
];

let servidor;
let base;
const peticiones = [];

function responder(res, estado, cuerpo) {
  res.writeHead(estado, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(cuerpo));
}

before(async () => {
  servidor = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    peticiones.push({ ruta: url.pathname, q: Object.fromEntries(url.searchParams), auth: req.headers.authorization });
    if (req.headers.authorization !== 'Basic ' + Buffer.from(`${TOKEN}:`).toString('base64')) return responder(res, 401, {});
    const proyecto = url.searchParams.get('project') ?? url.searchParams.get('projectKey') ?? url.searchParams.get('component') ?? url.searchParams.get('componentKeys');
    if (url.pathname !== '/api/rules/show' && proyecto !== 'demo') {
      return responder(res, 404, { errors: [{ msg: `Project '${proyecto}' not found` }] });
    }
    switch (url.pathname) {
      case '/api/project_branches/list':
        return responder(res, 200, { branches: [{ name: 'main', isMain: true, analysisDate: '2026-12-17T13:30:23+0000' }] });
      case '/api/qualitygates/project_status':
        return responder(res, 200, { projectStatus: { status: 'OK' } });
      case '/api/measures/component':
        return responder(res, 200, {
          component: {
            measures: [
              { metric: 'ncloc', value: '1200' },
              { metric: 'coverage', value: '91.5' },
              { metric: 'duplicated_lines_density', value: '1.0' },
              { metric: 'security_hotspots', value: '2' },
              { metric: 'software_quality_security_issues', value: '2' },
              { metric: 'software_quality_reliability_issues', value: '0' },
              { metric: 'software_quality_maintainability_issues', value: '3' },
              { metric: 'ncloc_language_distribution', value: 'css=200;ts=1000' },
              { metric: 'new_violations', period: { value: '0' } },
            ],
          },
        });
      case '/api/qualityprofiles/search':
        return responder(res, 200, { profiles: [{ language: 'ts', name: 'Perfil TS' }, { language: 'css', name: 'Perfil CSS' }] });
      case '/api/issues/search': {
        // Páginas de dos, diga lo que diga ps, para que el script tenga que paginar.
        const p = Number(url.searchParams.get('p') ?? 1);
        const reglas = url.searchParams.get('rules');
        const todos = reglas ? AVISOS.filter((a) => reglas.split(',').includes(a.rule)) : AVISOS;
        return responder(res, 200, {
          paging: { pageIndex: p, pageSize: 2, total: todos.length },
          issues: todos.slice((p - 1) * 2, p * 2),
          rules: [
            { key: 'ts:S1', name: 'Regla uno' },
            { key: 'ts:S2', name: 'Regla dos' },
          ],
        });
      }
      case '/api/rules/show':
        if (url.searchParams.get('key') !== 'ts:S1') return responder(res, 404, { errors: [{ msg: 'not found' }] });
        return responder(res, 200, {
          rule: {
            key: 'ts:S1',
            name: 'Regla uno',
            langName: 'TypeScript',
            impacts: [{ softwareQuality: 'MAINTAINABILITY', severity: 'BLOCKER' }],
            descriptionSections: [{ key: 'root_cause', content: '<p>Teme <code>a &lt; b</code>.</p><ul><li>Uno</li><li>Dos</li></ul>' }],
            params: [{ key: 'customAssertionMethods', htmlDesc: 'Métodos que cuentan.' }],
          },
        });
      default:
        return responder(res, 404, {});
    }
  });
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${servidor.address().port}`;
});

after(() => servidor.close());

/** Lanza el script sin shell. Devuelve código, salida y error, también si sale con error. */
async function avisos(args, env = {}) {
  const entorno = { PATH: process.env.PATH, SONAR_HOST_URL: base, SONAR_TOKEN: TOKEN, ...env };
  for (const [k, v] of Object.entries(entorno)) if (v === undefined) delete entorno[k];
  try {
    const { stdout, stderr } = await lanzar(process.execPath, [SCRIPT, ...args], { env: entorno });
    return { codigo: 0, stdout, stderr };
  } catch (e) {
    return { codigo: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('revisar-sonar: avisos.mjs', () => {
  it('pagina, agrupa por regla y ordena por número de avisos', async () => {
    const r = await avisos(['demo']);
    assert.equal(r.codigo, 0, r.stderr);
    assert.match(r.stdout, /demo \(main\) · analizado 2026-12-17 13:30 UTC · puerta OK · 0 avisos nuevos/);
    assert.match(r.stdout, /1200 líneas · cobertura 91\.5 % · duplicación 1 %/);
    assert.match(r.stdout, /perfiles: css Perfil CSS · ts Perfil TS/);
    assert.match(r.stdout, /5 avisos abiertos en 2 reglas/);
    const s1 = r.stdout.indexOf('ts:S1');
    const s2 = r.stdout.indexOf('ts:S2');
    assert.ok(s1 > 0 && s2 > s1, 'la regla con tres avisos va antes que la de dos');
    assert.match(r.stdout, / {3}3 {2}ts:S1 {2}\[mant:low\] {2}Regla uno/);
    assert.match(r.stdout, /src\/a\.ts:1 {2}mensaje de ts:S1 en 1/);
    assert.equal(peticiones.filter((p) => p.ruta === '/api/issues/search' && p.q.componentKeys === 'demo').length >= 3, true);
  });

  it('enseña las ubicaciones secundarias de cada sitio: tres, o todas con --sitios 0', async () => {
    let r = await avisos(['demo']);
    assert.match(r.stdout, /src\/a\.ts:1 {2}mensaje de ts:S1 en 1\n {8}↳ :11 {2}miembro de la línea 11\n/);
    assert.match(r.stdout, /↳ :13 {2}miembro de la línea 13\n {8}↳ … y 1 ubicación secundaria más/);
    r = await avisos(['demo', '--sitios', '0']);
    assert.match(r.stdout, /↳ :14 {2}miembro de la línea 14/);
    assert.doesNotMatch(r.stdout, /ubicación secundaria más/);
    const d = JSON.parse((await avisos(['demo', '--json'])).stdout);
    assert.deepEqual(d.reglas[0].sitios[0].secundarias.map((x) => [x.fichero, x.linea]), [['src/a.ts', 11], ['src/a.ts', 12], ['src/a.ts', 13], ['src/a.ts', 14]]);
    assert.deepEqual(d.reglas[0].sitios[1].secundarias, []);
  });

  it('dice que el detalle de los puntos calientes no se ve con un token de análisis', async () => {
    const r = await avisos(['demo']);
    assert.match(r.stdout, /puntos calientes 2/);
    assert.match(r.stdout, /security_hotspots\?id=demo/);
  });

  it('recorta reglas y sitios, y dice cuántos quedan y cómo verlos', async () => {
    const r = await avisos(['demo', '--reglas', '1', '--sitios', '1']);
    assert.match(r.stdout, /… y 2 sitios más \(--regla ts:S1 --sitios 0\)/);
    assert.match(r.stdout, /… y 1 regla más, con 2 avisos \(--reglas 0\)/);
  });

  it('pasa los filtros al servidor y filtra por fichero en local', async () => {
    peticiones.length = 0;
    const r = await avisos(['demo', '--regla', 'ts:S2', '--severidad', 'high', '--calidad', 'seguridad', '--nuevos', '--fichero', 'web/']);
    assert.equal(r.codigo, 0, r.stderr);
    const q = peticiones.find((p) => p.ruta === '/api/issues/search').q;
    assert.equal(q.rules, 'ts:S2');
    assert.equal(q.impactSeverities, 'HIGH');
    assert.equal(q.impactSoftwareQualities, 'SECURITY');
    assert.equal(q.inNewCodePeriod, 'true');
    assert.equal(q.issueStatuses, 'OPEN,CONFIRMED');
    assert.match(r.stdout, /1 aviso abierto en 1 regla \(filtro: regla ts:S2 · severidad high · calidad seguridad · fichero «web\/» · solo nuevos\)/);
    assert.match(r.stdout, /web\/c\.ts:4/);
    assert.doesNotMatch(r.stdout, /src\/b\.ts/);
  });

  it('da en JSON todos los sitios, sin recortar', async () => {
    const r = await avisos(['demo', '--json', '--sitios', '1']);
    const d = JSON.parse(r.stdout);
    assert.equal(d.avisos, 5);
    assert.deepEqual(d.reglas.map((g) => [g.regla, g.avisos, g.sitios.length]), [['ts:S1', 3, 3], ['ts:S2', 2, 2]]);
    assert.deepEqual(d.avisosPorCalidad, { seguridad: 2, fiabilidad: 0, mantenibilidad: 3 });
    assert.equal(d.reglas[1].sitios[0].fichero, 'src/b.ts');
  });

  it('manda el token en la cabecera y nunca en la URL', async () => {
    peticiones.length = 0;
    await avisos(['demo']);
    assert.ok(peticiones.length > 0);
    for (const p of peticiones) assert.ok(!JSON.stringify(p.q).includes(TOKEN), p.ruta);
  });

  it('lee el token del fichero de SONAR_TOKEN_FILE', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisar-sonar-'));
    const fichero = path.join(dir, 'token');
    fs.writeFileSync(fichero, `${TOKEN}\n`);
    try {
      const r = await avisos(['demo'], { SONAR_TOKEN: undefined, SONAR_TOKEN_FILE: fichero });
      assert.equal(r.codigo, 0, r.stderr);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('explica una regla con sus secciones en texto y sus parámetros', async () => {
    const r = await avisos(['--explicar', 'ts:S1']);
    assert.equal(r.codigo, 0, r.stderr);
    assert.match(r.stdout, /ts:S1 · Regla uno · TypeScript · \[mant:blocker\]/);
    assert.match(r.stdout, /Teme a < b\./);
    assert.match(r.stdout, /- Uno\n- Dos/);
    assert.match(r.stdout, /- customAssertionMethods: Métodos que cuentan\./);
  });

  it('sale con 2 si falta el token o la orden está mal, sin llamar al servidor', async () => {
    peticiones.length = 0;
    let r = await avisos(['demo'], { SONAR_TOKEN: undefined });
    assert.equal(r.codigo, 2);
    assert.match(r.stderr, /Falta el token/);
    r = await avisos(['demo', '--severidad', 'urgente']);
    assert.equal(r.codigo, 2);
    assert.match(r.stderr, /Severidad desconocida/);
    r = await avisos([]);
    assert.equal(r.codigo, 2);
    assert.equal(peticiones.length, 0);
  });

  it('sale con 1 y lo dice si el proyecto no existe, el token no vale o el servidor no responde', async () => {
    let r = await avisos(['otro']);
    assert.equal(r.codigo, 1);
    assert.match(r.stderr, /No hay ningún proyecto «otro»/);
    r = await avisos(['demo'], { SONAR_TOKEN: 'malo' });
    assert.equal(r.codigo, 1);
    assert.match(r.stderr, /no acepta el token \(401\)/);
    r = await avisos(['--explicar', 'ts:S9']);
    assert.equal(r.codigo, 1);
    assert.match(r.stderr, /No hay ninguna regla «ts:S9»/);
    r = await avisos(['demo'], { SONAR_HOST_URL: 'http://127.0.0.1:1' });
    assert.equal(r.codigo, 1);
    assert.match(r.stderr, /SonarQube no responde en http:\/\/127\.0\.0\.1:1/);
  });
});

// ------------------------------------------------------------------ informe.mjs

const regla = (clave, avisos, impactos) => ({ regla: clave, nombre: `Nombre de ${clave}`, impactos, avisos, sitios: [] });
// Ocho avisos en cinco reglas, como los da «avisos.mjs --json».
const AVISOS_JSON = {
  servidor: 'http://sonar.ejemplo',
  proyecto: 'demo',
  analizado: '2026-12-17T13:30:23+0000',
  rama: 'main',
  puerta: 'OK',
  avisosNuevos: 0,
  lineas: 1200,
  cobertura: 91.5,
  duplicacion: 1,
  avisosPorCalidad: { seguridad: 1, fiabilidad: 2, mantenibilidad: 5 },
  puntosCalientes: 0,
  perfiles: { ts: 'Perfil TS' },
  filtro: { reglas: [], severidades: [], calidades: [], fichero: null, nuevos: false },
  avisos: 8,
  truncado: false,
  reglas: [
    regla('ts:A', 3, ['mant:low']),
    regla('ts:B', 2, ['fiab:high']),
    regla('ts:C', 1, ['mant:blocker']),
    regla('ts:D', 1, ['mant:low']),
    regla('ts:E', 1, ['segu:high']),
  ],
};
const hallazgo = (h) => ({ sitios: ['src/x.ts:1'], porque: 'Se ve en el código.', propuesta: 'Arreglarlo.', ...h });
const REVISION = {
  proyecto: 'demo',
  valido: true,
  validez: ['El commit analizado es el último de `main`.'],
  hallazgos: [
    hallazgo({ regla: 'ts:B', veredicto: 'real', titulo: 'Un fallo de verdad' }),
    hallazgo({ regla: 'ts:A', veredicto: 'deuda', avisos: 1, titulo: 'Deuda cara' }),
    hallazgo({ regla: 'ts:A', veredicto: 'deuda', avisos: 1, barato: true, titulo: 'Deuda barata' }),
    hallazgo({ regla: 'ts:E', veredicto: 'falso-positivo', titulo: 'No es un problema' }),
  ],
};

/** Escribe los dos JSON en una carpeta temporal y lanza informe.mjs. */
async function informe(av, rev, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'revisar-sonar-informe-'));
  const salida = path.join(dir, 'informe.html');
  fs.writeFileSync(path.join(dir, 'avisos.json'), JSON.stringify(av));
  fs.writeFileSync(path.join(dir, 'revision.json'), JSON.stringify(rev));
  const args = [INFORME, '--avisos', path.join(dir, 'avisos.json'), '--revision', path.join(dir, 'revision.json'), '--salida', salida, ...extra];
  let r;
  try {
    const { stdout, stderr } = await lanzar(process.execPath, args);
    r = { codigo: 0, stdout, stderr };
  } catch (e) {
    r = { codigo: e.code, stdout: e.stdout, stderr: e.stderr };
  }
  r.html = fs.existsSync(salida) ? fs.readFileSync(salida, 'utf8') : null;
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

const seccion = (html, id) => html.slice(html.indexOf(`id="${id}"`), html.indexOf('</section>', html.indexOf(`id="${id}"`)));

describe('revisar-sonar: informe.mjs', () => {
  it('reparte los avisos entre los veredictos y calcula lo que queda sin revisar', async () => {
    const r = await informe(AVISOS_JSON, REVISION);
    assert.equal(r.codigo, 0, r.stderr);
    assert.match(r.stdout, /8 avisos; reales 2, falsos positivos 1, deuda 2, sin revisar 3 \(3 reglas\)/);
    assert.match(r.html, /Veredicto de los 8 avisos abiertos/);
    assert.match(r.html, /data-tip="Defectos reales: 2 avisos \(25 %\) en 1 regla"/);
    assert.match(r.html, /data-tip="Sin revisar: 3 avisos \(37,5 %\) en 3 reglas"/);
    const sin = seccion(r.html, 'sin-revisar');
    assert.match(sin, /ts:A<\/code><\/a><\/td>.*?<td class="n">1 de 3<\/td>/s, 'a ts:A le queda uno de sus tres avisos');
    assert.doesNotMatch(sin, /ts:B|ts:E/, 'lo revisado entero no sale');
  });

  it('pone lo más grave primero en lo que queda sin revisar, y lo barato primero en la deuda', async () => {
    const r = await informe(AVISOS_JSON, REVISION);
    const sin = seccion(r.html, 'sin-revisar');
    assert.ok(sin.indexOf('ts:C') < sin.indexOf('ts:A') && sin.indexOf('ts:A') < sin.indexOf('ts:D'), 'bloqueante, y después por avisos y por clave');
    const deuda = seccion(r.html, 'deuda');
    assert.ok(deuda.indexOf('Deuda barata') < deuda.indexOf('Deuda cara'));
  });

  it('enlaza cada regla a sus avisos en Sonar y pinta las cifras del análisis', async () => {
    const r = await informe(AVISOS_JSON, REVISION);
    assert.ok(r.html.includes('href="http://sonar.ejemplo/project/issues?id=demo&amp;rules=ts%3AB&amp;issueStatuses=OPEN%2CCONFIRMED"'));
    assert.match(r.html, /Cobertura<\/div><div class="valor">91,5 %/);
    // La forma exacta depende de la versión de ICU de Node («, 13:30» o « a las 13:30»).
    assert.match(r.html, /17 de diciembre de 2026(,| a las) 13:30 UTC/);
    assert.match(r.html, /mantenibilidad bloqueante/);
  });

  it('escapa los textos y solo deja código, negrita y cursiva', async () => {
    const rev = structuredClone(REVISION);
    rev.hallazgos[0].titulo = '<script>alert(1)</script> con `<b>` y **fuerte** y *suave*';
    rev.hallazgos[0].sitios = ['src/"comillas".ts:1'];
    const r = await informe(AVISOS_JSON, rev);
    assert.equal(r.codigo, 0, r.stderr);
    assert.ok(!r.html.includes('<script>'));
    assert.ok(r.html.includes('&lt;script&gt;alert(1)&lt;/script&gt; con <code>&lt;b&gt;</code> y <strong>fuerte</strong> y <em>suave</em>'));
    assert.ok(r.html.includes('<code>src/&quot;comillas&quot;.ts:1</code>'));
  });

  it('dice todo lo que no cuadra, sale con 2 y no escribe nada', async () => {
    const rev = {
      hallazgos: [
        { regla: 'ts:Z', veredicto: 'malo', titulo: 'x', sitios: [], porque: 'p' },
        hallazgo({ regla: 'ts:A', veredicto: 'deuda', titulo: 'sin número' }),
        hallazgo({ regla: 'ts:A', veredicto: 'deuda', avisos: 1, titulo: 'con número' }),
        hallazgo({ regla: 'ts:B', veredicto: 'real', avisos: 5, titulo: 'de más' }),
        { regla: 'ts:E', veredicto: 'falso-positivo', titulo: 'sin propuesta', sitios: ['f:1'], porque: 'p' },
      ],
    };
    const r = await informe(AVISOS_JSON, rev);
    assert.equal(r.codigo, 2);
    assert.equal(r.html, null);
    for (const esperado of [
      /falta «valido»/,
      /falta «validez»/,
      /ts:Z\): la regla no tiene avisos abiertos en demo/,
      /veredicto «malo»/,
      /ts:Z\): «sitios» tiene que ser una lista/,
      /ts:A: tiene 2 hallazgos, y cada uno tiene que decir cuántos «avisos» cubre/,
      /ts:B: los hallazgos suman 5 avisos y la regla tiene 2/,
      /ts:E\): falta «propuesta»/,
    ]) {
      assert.match(r.stderr, esperado);
    }
  });

  it('no acepta avisos sacados con filtros ni de otro proyecto', async () => {
    const av = structuredClone(AVISOS_JSON);
    av.filtro.calidades = ['SECURITY'];
    let r = await informe(av, REVISION);
    assert.equal(r.codigo, 2);
    assert.match(r.stderr, /con filtros/);
    r = await informe(AVISOS_JSON, { ...REVISION, proyecto: 'otro' });
    assert.equal(r.codigo, 2);
    assert.match(r.stderr, /la revisión es de «otro» y los avisos, de «demo»/);
  });

  it('pide los tres ficheros', async () => {
    const r = await lanzar(process.execPath, [INFORME, '--avisos', 'a.json']).catch((e) => e);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Falta --revision, --salida/);
  });
});
