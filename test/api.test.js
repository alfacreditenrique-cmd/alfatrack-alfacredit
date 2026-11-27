const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

// Use isolated local DB file for deterministic API integration tests
process.env.ALFATRACK_DB_MODE = 'local';
process.env.ALFATRACK_DB_FILE = path.join(os.tmpdir(), `alfatrack_api_test_${Date.now()}.json`);
process.env.ALFATRACK_SESSION_SECRET = 'test-hmac-secret-alfatrack-2026';
process.env.ALFATRACK_INTEGRATION_KEY = 'test-cc-integration-key-2026';

const { createServer } = require('../server.js');
const DB = require('../db.js');
const SheetsBridge = require('../sheets-bridge.js');

let srv, baseUrl;

test.before(async () => {
  srv = createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
});

test.after(async () => {
  await new Promise((r) => srv.close(r));
  try { fs.unlinkSync(process.env.ALFATRACK_DB_FILE); } catch {}
});

async function api(route, opts = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
  if (opts.token) headers.Authorization = 'Bearer ' + opts.token;
  const res = await fetch(baseUrl + route, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data, headers: res.headers };
}

async function login(username, password) {
  const r = await api('/api/auth/login', { body: { username, password } });
  assert.strictEqual(r.status, 200, `login failed for ${username}: ${JSON.stringify(r.data)}`);
  return r.data;
}

test('GET /api/health returns only safe metadata; unauthenticated /api/state returns 401; static security enforced', async () => {
  const h = await api('/api/health');
  assert.strictEqual(h.status, 200);
  assert.strictEqual(h.data.ok, true);
  assert.strictEqual(h.data.status, 'healthy');
  assert.ok(h.data.engine);
  assert.strictEqual(h.data.tables, undefined, 'health must not leak DB table metadata');
  assert.strictEqual(h.data.backups, undefined, 'health must not leak backup metadata');

  // Unauthenticated or forged token rejected with 401
  const stUnauth = await api('/api/state');
  assert.strictEqual(stUnauth.status, 401);
  const stForged = await api('/api/state', { token: 'at_tok_ZmFrZQ.badsignature' });
  assert.strictEqual(stForged.status, 401);
  const mutUnauth = await api('/api/mutate', { body: { action: 'crearProspecto', actorId: 'u-pro-esteli', payload: {} } });
  assert.strictEqual(mutUnauth.status, 401);

  // Dedicated Turso Database Manager routes serve the web application (HTTP 200 HTML)
  for (const dbRoute of ['/turso', '/db', '/gestor-db.html']) {
    const r = await fetch(baseUrl + dbRoute);
    assert.strictEqual(r.status, 200);
    const html = await r.text();
    assert.ok(html.includes('AlfaTrack'));
  }
  // Private credential files and backend source files must not be served over HTTP
  for (const blocked of ['/CREDENCIALES_ALFATRACK.txt', '/CREDENCIALES_USUARIOS.md', '/db.js', '/sheets-bridge.js', '/server.js', '/package.json', '/.env.local']) {
    const r = await fetch(baseUrl + blocked);
    assert.strictEqual(r.status, 403, `expected 403 for ${blocked}, got ${r.status}`);
  }
  // Malformed URL encoding returns 400 and never crashes server
  const badUrl = await fetch(baseUrl + '/%E0%A4%A');
  assert.strictEqual(badUrl.status, 400);
  // Malformed cookie header returns 401 and never crashes API with 500
  const badCookie = await api('/api/state', { headers: { Cookie: 'corrupt=%E0%A4%A' } });
  assert.strictEqual(badCookie.status, 401);
});

test('POST /api/auth/login signs HMAC-SHA256 tokens and scopes state strictly by role', async () => {
  const bad = await api('/api/auth/login', { body: { username: 'admin', password: 'wrong' } });
  assert.strictEqual(bad.status, 401);
  assert.ok(!bad.data.ok);

  const okAdmin = await api('/api/auth/login', { body: { username: 'admin', password: 'admin123' } });
  assert.strictEqual(okAdmin.status, 200);
  assert.ok(okAdmin.data.ok);
  assert.ok(okAdmin.data.token.startsWith('at_tok_'));
  assert.ok(okAdmin.data.token.includes('.'), 'token must carry HMAC signature segment');
  assert.strictEqual(okAdmin.data.usuario.rol, 'admin');
  assert.strictEqual(okAdmin.data.state.usuarios.length, 81);

  // Non-admin promoter receives role-scoped state: NO passwords, NO other promoters' prospects, NO audit log
  const okPro = await api('/api/auth/login', { body: { username: 'claudia.suazo', password: 'claudia123' } });
  assert.strictEqual(okPro.status, 200);
  assert.strictEqual(okPro.data.usuario.nombre, 'Claudia Cecilia Suazo Muñoz');
  assert.strictEqual(okPro.data.usuario.password, undefined, 'must not expose password to non-admin');
  assert.strictEqual(okPro.data.usuario.passwordHash, undefined, 'must not expose passwordHash to non-admin');
  assert.ok(okPro.data.state.usuarios.every((u) => u.password === undefined && u.passwordHash === undefined), 'no user passwords leaked to promoter');
  assert.ok(okPro.data.state.prospectos.every((p) => p.promotor_origen_id === okPro.data.usuario.id), 'promoter only sees own prospects');
  assert.strictEqual(okPro.data.state.auditoria.length, 0, 'promoter does not receive global audit log');

  // Authenticated GET /api/state works with Bearer token and remains scoped
  const stPro = await api('/api/state', { token: okPro.data.token });
  assert.strictEqual(stPro.status, 200);
  assert.ok(stPro.data.state.usuarios.every((u) => u.password === undefined));

  // Authenticated /api/check-dup detects duplicate from another promoter without exposing their prospect list
  const dupRes = await api('/api/check-dup?telefono=88451122', { token: okPro.data.token });
  assert.strictEqual(dupRes.status, 200);
  assert.ok(dupRes.data.duplicate && /Lester Antonio De La Rocha Rivera/.test(dupRes.data.duplicate.mensaje));
  const noDup = await api('/api/check-dup?telefono=89990000', { token: okPro.data.token });
  assert.strictEqual(noDup.status, 200);
  assert.strictEqual(noDup.data.duplicate, null);
});

test('POST /api/auth/password requires signed token, ignores spoofed actorId, and persists scrypt hash', async () => {
  const betsy = await login('betsy.ruiz', 'betsy123');
  const admin = await login('admin', 'admin123');

  // Unauthenticated rejected
  const unauth = await api('/api/auth/password', {
    body: { actorId: 'u-admin', targetUserId: betsy.usuario.id, passwordNueva: 'hacked123' },
  });
  assert.strictEqual(unauth.status, 401);

  // Betsy cannot spoof actorId='u-admin' to reset admin password
  const spoof = await api('/api/auth/password', {
    token: betsy.token,
    body: { actorId: 'u-admin', targetUserId: 'u-admin', passwordActual: '', passwordNueva: 'hacked123' },
  });
  assert.strictEqual(spoof.status, 400);

  // Betsy changes own password legitimately
  const chg = await api('/api/auth/password', {
    token: betsy.token,
    body: { targetUserId: betsy.usuario.id, passwordActual: 'betsy123', passwordNueva: 'betsy2026' },
  });
  assert.strictEqual(chg.status, 200);
  assert.ok(chg.data.ok);

  const oldLogin = await api('/api/auth/login', { body: { username: 'betsy.ruiz', password: 'betsy123' } });
  assert.strictEqual(oldLogin.status, 401);

  const newLogin = await api('/api/auth/login', { body: { username: 'betsy.ruiz', password: 'betsy2026' } });
  assert.strictEqual(newLogin.status, 200);

  // Admin resets it back to betsy123
  const rst = await api('/api/auth/password', {
    token: admin.token,
    body: { targetUserId: betsy.usuario.id, passwordActual: '', passwordNueva: 'betsy123' },
  });
  assert.strictEqual(rst.status, 200);
});

test('POST /api/mutate creates prospects with token identity, imports CSVs, and restricts /api/sync to admin', async () => {
  const claudia = await login('claudia.suazo', 'claudia123');
  const betsy = await login('betsy.ruiz', 'betsy123');

  // Non-admin blocked from /api/sync
  const syncDenied = await api('/api/sync', { token: claudia.token, body: { state: { usuarios: [] } } });
  assert.strictEqual(syncDenied.status, 403);

  // Even if spoofed actorId is passed, server locks origin to authenticated token (Claudia Cecilia Suazo Muñoz)
  const m1 = await api('/api/mutate', {
    token: claudia.token,
    body: {
      action: 'crearProspecto',
      actorId: 'u-pro-mas-fanny',
      payload: {
        nombre: 'Cliente API Managua',
        telefono: '8555-4433',
        tipoCredito: 'NV(NUEVO)',
        plataforma: 'Whatsapp',
        negocio: 'Pulpería',
        monto: 18000,
        direccion: 'Bolonia, Managua',
      },
    },
  });
  assert.strictEqual(m1.status, 200);
  assert.strictEqual(m1.data.result.prospecto.promotor_nombre, 'Claudia Cecilia Suazo Muñoz');
  assert.strictEqual(m1.data.result.prospecto.promotor_origen_id, claudia.usuario.id);

  const csvImp = await api('/api/mutate', {
    token: betsy.token,
    body: {
      action: 'importarFilasCSV',
      payload: {
        filas: [
          { Cliente: 'Cliente CSV Leon', Telefono: '86667788', Promotor: 'Araceli Juarez', VALOR: '25000', Negocio: 'Taller' },
        ],
      },
    },
  });
  assert.strictEqual(csvImp.status, 200);
  assert.strictEqual(csvImp.data.result.importados.length, 1);
  assert.strictEqual(csvImp.data.result.importados[0].promotor_nombre, 'Araceli De Jesús Juárez');
});

test('Database manager API: strict auth + admin-only enforcement, real SQL errors, and backup create/restore', async () => {
  const admin = await login('admin', 'admin123');
  const lester = await login('lester.rocha', 'lester123');

  // Unauthenticated -> 401; non-admin -> 403
  assert.strictEqual((await api('/api/db/stats')).status, 401);
  assert.strictEqual((await api('/api/db/stats', { token: lester.token })).status, 403);
  assert.strictEqual((await api('/api/db/table?name=alfatrack_usuarios&limit=10')).status, 401);
  assert.strictEqual((await api('/api/db/table?name=alfatrack_usuarios&limit=10', { token: lester.token })).status, 403);

  const stats = await api('/api/db/stats', { token: admin.token });
  assert.strictEqual(stats.status, 200);
  assert.ok(stats.data.tables.some((t) => t.name === 'alfatrack_usuarios' && t.rows === 81));

  const tbl = await api('/api/db/table?name=alfatrack_usuarios&limit=10', { token: admin.token });
  assert.strictEqual(tbl.status, 200);
  assert.ok(tbl.data.ok);
  assert.strictEqual(tbl.data.rows.length, 10);

  // Non-admin rejected from SQL console
  const unauthSql = await api('/api/db/query', {
    token: lester.token,
    body: { sql: 'SELECT * FROM alfatrack_usuarios' },
  });
  assert.strictEqual(unauthSql.status, 403);

  // Destructive SQL blocked even for admin with explicit error message
  const dropSql = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'DROP TABLE alfatrack_usuarios' },
  });
  assert.strictEqual(dropSql.status, 400);
  assert.match(dropSql.data.error, /lectura/i);

  // Invalid table name returns 400 error instead of silent fallback rows
  const badTblSql = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'SELECT * FROM tabla_inexistente' },
  });
  assert.strictEqual(badTblSql.status, 400);

  // Read-only SELECT succeeds for admin
  const okSql = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'SELECT username, rol, sucursal FROM alfatrack_usuarios LIMIT 5' },
  });
  assert.strictEqual(okSql.status, 200);
  assert.ok(okSql.data.rows.length >= 5);

  // Create backup and restore
  const bk = await api('/api/db/backup', {
    token: admin.token,
    body: { action: 'create', nombre: 'Backup Test API' },
  });
  assert.strictEqual(bk.status, 200);
  assert.ok(bk.data.backup.id);

  const rst = await api('/api/db/backup', {
    token: admin.token,
    body: { action: 'restore', backupId: bk.data.backup.id },
  });
  assert.strictEqual(rst.status, 200);
  assert.ok(rst.data.ok);
});

test('upgradeState migrates legacy roster to realRosterV3 once and preserves subsequent admin edits', async () => {
  const admin = await login('admin', 'admin123');
  const legacy = DB.upgradeState({
    version: 1,
    usuarios: [
      { id: 'u-admin', nombre: 'Admin Viejo', rol: 'admin', sucursal: 'Casa Matriz', username: 'admin', password: 'customAdminPassword123' },
      { id: 'u-cc1', nombre: 'Karla Mendoza', rol: 'callcenter', sucursal: 'Casa Matriz', username: 'karla.mendoza', password: 'karla123' },
      { id: 'u-pro-leo-araceli', nombre: 'ARACELY JUÁREZ', rol: 'promotor', sucursal: 'León', username: 'aracely.juarez', password: 'araceli123' },
    ],
    prospectos: [
      { id: 'p-1', nombre: 'Cliente 1', telefono: '88881111', promotor_origen_id: 'u-pro-leo-araceli', promotor_nombre: 'ARACELY JUÁREZ', sucursal: 'León', estado: 'nuevo', creado: new Date().toISOString(), actualizado: new Date().toISOString(), historial: [] },
    ],
  });
  assert.strictEqual(legacy.realRosterV4, true);
  assert.strictEqual(legacy.supervisorsV5, true);
  assert.strictEqual(legacy.usuarios.length, 81);
  assert.strictEqual(legacy.usuarios.find((u) => u.username === 'karla.mendoza'), undefined, 'old demo user removed');
  const adm = legacy.usuarios.find((u) => u.id === 'u-admin');
  assert.strictEqual(adm.password, 'customAdminPassword123', 'preserves custom password during migration');
  const araceli = legacy.usuarios.find((u) => u.id === 'u-pro-leo-araceli');
  assert.strictEqual(araceli.nombre, 'Araceli De Jesús Juárez');
  assert.strictEqual(araceli.username, 'araceli.juarez');
  assert.strictEqual(legacy.prospectos[0].promotor_nombre, 'Araceli De Jesús Juárez');

  const editRes = await api('/api/mutate', {
    token: admin.token,
    body: {
      action: 'guardarUsuario',
      payload: {
        id: 'u-pro-mas-fanny',
        nombre: 'Fanny Del Carmen Ramírez López',
        rol: 'promotor',
        sucursal: 'Managua',
        username: 'fanny.ramirez',
        password: 'fannyNewPwd2026',
      },
    },
  });
  assert.strictEqual(editRes.status, 200);
  const fannyAfter = editRes.data.state.usuarios.find((u) => u.id === 'u-pro-mas-fanny');
  assert.strictEqual(fannyAfter.sucursal, 'Managua');
  assert.strictEqual(fannyAfter.password, 'fannyNewPwd2026');

  // Revert back to Masaya / fanny123
  await api('/api/mutate', {
    token: admin.token,
    body: {
      action: 'guardarUsuario',
      payload: {
        id: 'u-pro-mas-fanny',
        nombre: 'Fanny Del Carmen Ramírez López',
        rol: 'promotor',
        sucursal: 'Masaya',
        username: 'fanny.ramirez',
        password: 'fanny123',
      },
    },
  });
});

test('POST /api/mutate handles concurrent requests from two promoters without lost updates', async () => {
  const lester = await login('lester.rocha', 'lester123');
  const fanny = await login('fanny.ramirez', 'fanny123');
  const admin = await login('admin', 'admin123');

  const [r1, r2] = await Promise.all([
    api('/api/mutate', {
      token: lester.token,
      body: {
        action: 'crearProspecto',
        payload: { nombre: 'Concurrente Uno', telefono: '8111-0001', negocio: 'Pulpería', monto: 10000 },
      },
    }),
    api('/api/mutate', {
      token: fanny.token,
      body: {
        action: 'crearProspecto',
        payload: { nombre: 'Concurrente Dos', telefono: '8111-0002', negocio: 'Taller', monto: 12000 },
      },
    }),
  ]);
  assert.strictEqual(r1.status, 200);
  assert.strictEqual(r2.status, 200);
  const st = await api('/api/state', { token: admin.token });
  assert.ok(st.data.state.prospectos.some((p) => p.nombre === 'Concurrente Uno'));
  assert.ok(st.data.state.prospectos.some((p) => p.nombre === 'Concurrente Dos'));
});

test('Call Center unification API: Python ingest (idempotent, auth, branch routing) + Web capture <-> Google Sheets bidirectional sync', async () => {
  const sheetsCalls = [];
  let nextMockRow = 205;
  let failNextAppend = false;

  SheetsBridge.setTransport(async (req) => {
    sheetsCalls.push(req);
    if (req.op === 'append') {
      await new Promise((r) => setTimeout(r, 30));
      if (failNextAppend) {
        failNextAppend = false;
        return { ok: false, error: 'Simulated Google Sheets timeout' };
      }
      const row = nextMockRow++;
      return { ok: true, sheetRow: row, range: `Clientes!A${row}:J${row}`, values: req.values };
    }
    if (req.op === 'update_followup') {
      return { ok: true, sheetRow: req.row, range: `Clientes!K${req.row}:O${req.row}`, values: req.values };
    }
    return { ok: false, error: 'Unknown op' };
  });

  try {
    const betsy = await login('betsy.ruiz', 'betsy123');
    const gerManagua = await login('gerente.managua', 'managua123');
    const proManagua = await login('lester.rocha', 'lester123');
    const admin = await login('admin', 'admin123');

    // 1. Auth enforcement on /api/integrations/callcenter/ingest and /status
    assert.strictEqual((await api('/api/integrations/callcenter/ingest', { body: { nombre: 'Sin Auth', telefono: '81119999', sucursal: 'Managua' } })).status, 401);
    assert.strictEqual((await api('/api/integrations/callcenter/ingest', { headers: { 'X-AlfaTrack-Key': 'wrong-key' }, body: { nombre: 'Bad Key', telefono: '81119999', sucursal: 'Managua' } })).status, 401);
    assert.strictEqual((await api('/api/integrations/callcenter/ingest', { token: proManagua.token, body: { nombre: 'Promotor No', telefono: '81119999', sucursal: 'Managua' } })).status, 403);
    assert.strictEqual((await api('/api/integrations/callcenter/status')).status, 401);
    assert.strictEqual((await api('/api/integrations/callcenter/status', { token: proManagua.token })).status, 403);

    // 2. Python app pushes a new Call Center case via X-AlfaTrack-Key (must NOT echo back to Google Sheets!)
    const ing1 = await api('/api/integrations/callcenter/ingest', {
      headers: { 'X-AlfaTrack-Key': process.env.ALFATRACK_INTEGRATION_KEY },
      body: {
        externalId: 'cc-py-r180-test',
        sheetRow: 180,
        agente: 'Xochil María Torrez Silva',
        nombre: 'Sofía Martínez Python',
        tipoCredito: 'NV(NUEVO)',
        telefono: '8444-5566',
        direccion: 'Managua, Barrio Bolonia',
        negocio: 'Comedor / Fritanga',
        emailGerente: 'gerentemanaguabolonia@gmail.com',
        sucursal: 'Sucursal Managua',
        monto: 'C$ 18,000',
        plataforma: 'Facebook',
        detalle: 'Campaña Crédito Rápido',
      },
    });
    assert.strictEqual(ing1.status, 201, JSON.stringify(ing1.data));
    assert.strictEqual(ing1.data.ok, true);
    assert.strictEqual(ing1.data.deduplicated, false);
    assert.strictEqual(ing1.data.prospecto.sucursal, 'Managua');
    assert.strictEqual(ing1.data.prospecto.estado, 'pescado');
    assert.strictEqual(ing1.data.prospecto.sheetSync.sheetRow, 180);
    assert.strictEqual(sheetsCalls.length, 0, 'ingest from Python must NOT write duplicate row back to Google Sheets');

    // Idempotent replay -> 200 deduplicated
    const ingReplay = await api('/api/integrations/callcenter/ingest', {
      headers: { 'X-AlfaTrack-Key': process.env.ALFATRACK_INTEGRATION_KEY },
      body: {
        externalId: 'cc-py-r180-test',
        sheetRow: 180,
        agente: 'Xochil María Torrez Silva',
        nombre: 'Sofía Martínez Python',
        telefono: '8444-5566',
        sucursal: 'Sucursal Managua',
      },
    });
    assert.strictEqual(ingReplay.status, 200);
    assert.strictEqual(ingReplay.data.deduplicated, true);
    assert.strictEqual(ingReplay.data.prospecto.id, ing1.data.prospecto.id);

    // Different case with same phone -> 409 duplicate
    const ingDupPhone = await api('/api/integrations/callcenter/ingest', {
      headers: { 'X-AlfaTrack-Key': process.env.ALFATRACK_INTEGRATION_KEY },
      body: {
        externalId: 'cc-py-r181-dup',
        sheetRow: 181,
        agente: 'Eva Nerys Sevilla Rivera',
        nombre: 'Otra Persona',
        telefono: '84445566',
        sucursal: 'Sucursal Esteli',
      },
    });
    assert.strictEqual(ingDupPhone.status, 409);
    assert.strictEqual(ingDupPhone.data.duplicate, true);

    // Branch Manager sees Python lead immediately; promoter does NOT until distributed
    const gerState = await api('/api/state', { token: gerManagua.token });
    assert.ok(gerState.data.state.prospectos.some((p) => p.id === ing1.data.prospecto.id));
    const proStateBefore = await api('/api/state', { token: proManagua.token });
    assert.ok(!proStateBefore.data.state.prospectos.some((p) => p.id === ing1.data.prospecto.id));

    // 3. Dual entry: Call Center creates Directo lead INSIDE AlfaTrack Web -> appends to Google Sheets (triggering manager email!)
    const webCC = await api('/api/mutate', {
      token: betsy.token,
      body: {
        action: 'capturarCasoCallCenterDirecto',
        payload: {
          nombre: 'Roberto Sánchez Web',
          telefono: '8444-7788',
          sucursal: 'Managua',
          tipoCredito: 'RP(REPRESTAMO)',
          monto: 25000,
          negocio: 'Taller',
          direccion: 'Managua, salida norte',
          plataforma: 'Whatsapp',
          campana: 'WhatsApp Directo',
          notas: 'Solicita visita mañana',
        },
      },
    });
    assert.strictEqual(webCC.status, 200, JSON.stringify(webCC.data));
    const pWeb = webCC.data.result.prospecto;
    assert.strictEqual(pWeb.estado, 'pescado');
    assert.strictEqual(pWeb.sheetSync.status, 'synced');
    assert.strictEqual(pWeb.sheetSync.sheetRow, 205);
    assert.strictEqual(sheetsCalls.length, 1);
    assert.strictEqual(sheetsCalls[0].op, 'append');
    assert.strictEqual(sheetsCalls[0].values[0], 'Betsy Mabell Ruíz Herrera');
    assert.strictEqual(sheetsCalls[0].values[2], 'Roberto Sánchez Web');
    assert.strictEqual(sheetsCalls[0].values[7], 'gerentemanaguabolonia@gmail.com');
    assert.strictEqual(sheetsCalls[0].values[8], 'Sucursal Managua');
    assert.strictEqual(sheetsCalls[0].values[9], 'C$ 25,000');

    // 4. Branch Manager distributes the Web Call Center lead to Lester -> updates AlfaTrack AND syncs K:O in Google Sheets!
    const dist = await api('/api/mutate', {
      token: gerManagua.token,
      body: {
        action: 'cambiarEstado',
        payload: {
          id: pWeb.id,
          estado: 'seguimiento',
          datos: {
            asignadoPromotorId: proManagua.usuario.id,
            instrucciones: 'Lester, contactar hoy y evaluar taller.',
          },
        },
      },
    });
    assert.strictEqual(dist.status, 200, JSON.stringify(dist.data));
    assert.strictEqual(sheetsCalls.length, 2);
    assert.strictEqual(sheetsCalls[1].op, 'update_followup');
    assert.strictEqual(sheetsCalls[1].row, 205);
    assert.strictEqual(sheetsCalls[1].values[0], 'Proceso');
    assert.match(sheetsCalls[1].values[1], /Lester, contactar hoy/);
    assert.strictEqual(sheetsCalls[1].values[2], 'Lester Antonio De La Rocha Rivera');

    // Promoter now sees distributed lead and can add follow-up note (which also syncs K:O!)
    const proStateAfter = await api('/api/state', { token: proManagua.token });
    assert.ok(proStateAfter.data.state.prospectos.some((p) => p.id === pWeb.id));
    const noteRes = await api('/api/mutate', {
      token: proManagua.token,
      body: { action: 'agregarNota', payload: { id: pWeb.id, texto: 'Visitado, documentación completa.' } },
    });
    assert.strictEqual(noteRes.status, 200);
    assert.strictEqual(sheetsCalls.length, 3);
    assert.match(sheetsCalls[2].values[1], /Visitado, documentación completa/);

    // Manager closes as desembolsado -> syncs Desembolsado + monto to Google Sheets!
    const closeRes = await api('/api/mutate', {
      token: gerManagua.token,
      body: { action: 'cambiarEstado', payload: { id: pWeb.id, estado: 'desembolsado', datos: { monto: 25000 } } },
    });
    assert.strictEqual(closeRes.status, 200);
    assert.strictEqual(sheetsCalls.length, 4);
    assert.strictEqual(sheetsCalls[3].values[0], 'Desembolsado');
    assert.strictEqual(sheetsCalls[3].values[3], 25000);

    // 5. Resilience: transient Google Sheets failure still saves AlfaTrack lead; manager moves it to seguimiento + note;
    //    concurrent reintentarSyncSheet calls append ONLY ONCE AND immediately chain K:O follow-up sync!
    failNextAppend = true;
    const webFail = await api('/api/mutate', {
      token: betsy.token,
      body: {
        action: 'capturarCasoCallCenterDirecto',
        payload: { nombre: 'Cliente Reintento Sheet', telefono: '8444-9900', sucursal: 'Managua', monto: 12000 },
      },
    });
    assert.strictEqual(webFail.status, 200);
    const pRetryId = webFail.data.result.prospecto.id;
    assert.strictEqual(webFail.data.result.prospecto.sheetSync.status, 'error');

    // Manager distributes BEFORE Sheets append recovers
    const distBeforeRetry = await api('/api/mutate', {
      token: gerManagua.token,
      body: {
        action: 'cambiarEstado',
        payload: { id: pRetryId, estado: 'seguimiento', datos: { asignadoPromotorId: proManagua.usuario.id, instrucciones: 'Llamar en cuanto vuelva Sheets' } },
      },
    });
    assert.strictEqual(distBeforeRetry.status, 200);

    const callsBeforeRetry = sheetsCalls.length;
    // Fire two concurrent retry clicks -> must only append ONCE and must chain update_followup for K:O!
    const [retry1, retry2] = await Promise.all([
      api('/api/mutate', { token: betsy.token, body: { action: 'reintentarSyncSheet', payload: { id: pRetryId } } }),
      api('/api/mutate', { token: betsy.token, body: { action: 'reintentarSyncSheet', payload: { id: pRetryId } } }),
    ]);
    assert.strictEqual(retry1.status, 200);
    assert.strictEqual(retry2.status, 200);
    assert.strictEqual(retry1.data.result.prospecto.sheetSync.status, 'synced');
    assert.strictEqual(retry1.data.result.prospecto.sheetSync.sheetRow, 206);
    const retryCalls = sheetsCalls.slice(callsBeforeRetry);
    assert.strictEqual(retryCalls.filter((c) => c.op === 'append').length, 1, 'concurrent retries must NOT append duplicate rows');
    assert.strictEqual(retryCalls.filter((c) => c.op === 'update_followup').length, 1, 'delayed append must chain K:O follow-up sync');
    assert.strictEqual(retryCalls.find((c) => c.op === 'update_followup').values[0], 'Proceso');

    // 6. Status endpoint reports accurate summary for Admin
    const stCC = await api('/api/integrations/callcenter/status', { token: admin.token });
    assert.strictEqual(stCC.status, 200);
    assert.strictEqual(stCC.data.integrationKeyConfigured, true);
    assert.strictEqual(stCC.data.stats.totalDirectos, 3);
    assert.strictEqual(stCC.data.stats.syncedToSheet, 3);
    assert.strictEqual(stCC.data.stats.fromPythonApp, 1);
    assert.strictEqual(stCC.data.stats.fromWebApp, 2);
  } finally {
    SheetsBridge.setTransport(null);
  }
});

test('SheetsBridge helpers: Managua timestamp, sheet row formatting, status mapping & local-mode live-call guard', async () => {
  SheetsBridge.setTransport(null);
  // In local test mode without mock transport, appendCallCenterRow must NOT hit real Google Sheets
  const skipped = await SheetsBridge.appendCallCenterRow({
    nombre: 'No Live Call', telefono: '88881111', sucursal: 'Estelí', monto: 5000,
  });
  assert.strictEqual(skipped.ok, false);
  assert.strictEqual(skipped.skipped, true);

  assert.strictEqual(SheetsBridge.formatDateManagua('2026-11-19T20:30:45.000Z'), '19/11/2026 14:30:45');
  assert.strictEqual(SheetsBridge.formatTelefonoSheet('83633886', '77771111'), '8363-3886 / 7777-1111');
  assert.strictEqual(SheetsBridge.formatMontoSheet(15000), 'C$ 15,000');
  assert.strictEqual(SheetsBridge.formatMontoSheet(0), '-');
  assert.strictEqual(SheetsBridge.mapEstadoToSheetStatus('pescado'), 'Pendiente');
  assert.strictEqual(SheetsBridge.mapEstadoToSheetStatus('seguimiento'), 'Proceso');
  assert.strictEqual(SheetsBridge.mapEstadoToSheetStatus('desembolsado'), 'Desembolsado');
  assert.strictEqual(SheetsBridge.mapEstadoToSheetStatus('descartado'), 'Denegado');

  const row = SheetsBridge.buildAppendRow({
    cc: { agente: 'Eva', monto: 12000, rubro: 'Pulpería', direccionVisita: 'Barrio Sur' },
    creado: '2026-11-19T20:30:45.000Z',
    nombre: 'Ana Pérez',
    tipoCredito: 'NV(NUEVO)',
    telefono: '88991122',
    emailGerente: 'gerentesebaco@gmail.com',
    sucursal: 'Sébaco',
  });
  assert.deepStrictEqual(row, [
    'Eva', '19/11/2026 14:30:45', 'Ana Pérez', 'NV(NUEVO)', '8899-1122',
    'Barrio Sur', 'Pulpería', 'gerentesebaco@gmail.com', 'Sucursal Sebaco', 'C$ 12,000',
  ]);

  // Formula injection neutralization + multiline flattening (keeps '-' placeholder intact)
  const dangerous = SheetsBridge.buildAppendRow({
    cc: { agente: '=HYPERLINK("http://evil")', monto: 0, rubro: 'Taller\nCentral', direccionVisita: '+cmd|calc' },
    creado: '2026-11-19T20:30:45.000Z',
    nombre: '=IMPORTXML("http://x")',
    tipoCredito: 'NV(NUEVO)',
    telefono: '88991122',
    emailGerente: 'gerentesebaco@gmail.com',
    sucursal: 'Sébaco',
  });
  assert.strictEqual(dangerous[0], `'=HYPERLINK("http://evil")`);
  assert.strictEqual(dangerous[2], `'=IMPORTXML("http://x")`);
  assert.strictEqual(dangerous[5], `'+cmd|calc`);
  assert.strictEqual(dangerous[6], 'Taller Central');
  assert.strictEqual(dangerous[9], '-');

  // Direct discard from pescado falls back to manager actor name in collaborator column
  const fuDiscard = SheetsBridge.buildFollowUpRow({
    estado: 'descartado',
    motivoDescarte: 'No contesta',
    gerencia: null,
    historial: [
      { rol: 'callcenter', usuario: 'Betsy Ruiz', accion: 'Caso Call Center Directo creado', detalle: '' },
      { rol: 'gerente', usuario: 'Gerente Estelí', accion: 'Pescado → Descartado', detalle: 'Motivo: No contesta' },
    ],
    actualizado: '2026-11-19T21:00:00.000Z',
  }, { usuarios: [] });
  assert.strictEqual(fuDiscard[0], 'Denegado');
  assert.strictEqual(fuDiscard[2], 'Gerente Estelí');
});

test('SheetsBridge live HTTP protocol: RS256 JWT cryptographic verification + OAuth2 -> Drive v3 -> Sheets v4 PUT A:J & K:O', async () => {
  const crypto = require('node:crypto');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const fakeCreds = {
    client_email: 'test-sa@alfacredit-app.iam.gserviceaccount.com',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
  };

  // 1. Verify RS256 JWT signature & claims directly against publicKey
  const jwt = SheetsBridge.signServiceAccountJwt(fakeCreds);
  const [hdrB64, claimB64, sigB64] = jwt.split('.');
  assert.ok(hdrB64 && claimB64 && sigB64);
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${hdrB64}.${claimB64}`);
  verifier.end();
  const sigBuf = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.strictEqual(verifier.verify(publicKey, sigBuf), true, 'JWT RS256 signature must verify');
  const claims = JSON.parse(Buffer.from(claimB64, 'base64url').toString('utf8'));
  assert.strictEqual(claims.iss, fakeCreds.client_email);
  assert.match(claims.scope, /spreadsheets/);

  // 2. Drive the real HTTP path with mocked globalThis.fetch (no real network traffic)
  const origFetch = globalThis.fetch;
  const origMode = process.env.ALFATRACK_SHEETS_MODE;
  const origSa = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const origId = process.env.GOOGLE_SHEETS_ID;
  const calls = [];
  let currentColC = [['Nombre'], ['Cliente 1'], ['Cliente 2']];

  SheetsBridge.setTransport(null);
  SheetsBridge.resetCaches();
  process.env.ALFATRACK_SHEETS_MODE = 'live';
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify(fakeCreds);
  delete process.env.GOOGLE_SHEETS_ID;

  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    calls.push({ url: u, method: (opts && opts.method) || 'GET', body: opts && opts.body });
    if (u.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'ya29.mock-token', expires_in: 3600 }), { status: 200 });
    }
    if (u.startsWith('https://www.googleapis.com/drive/v3/files')) {
      return new Response(JSON.stringify({ files: [{ id: 'sheet-id-123', name: 'base de datos' }] }), { status: 200 });
    }
    if (u.includes('/values/') && (!opts || opts.method === 'GET')) {
      return new Response(JSON.stringify({ values: currentColC }), { status: 200 });
    }
    if (u.includes('/values/') && opts && opts.method === 'PUT') {
      const parsed = JSON.parse(opts.body);
      if (parsed.range.includes('!A')) currentColC.push([parsed.values[0][2]]);
      return new Response(JSON.stringify({ updatedRange: parsed.range, updatedRows: 1 }), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  try {
    // Concurrent appends must serialize through appendLock and get distinct rows (#4 and #5)
    const [a1, a2] = await Promise.all([
      SheetsBridge.appendCallCenterRow({
        cc: { agente: 'Betsy Ruiz', monto: 10000, rubro: 'Pulpería', direccionVisita: 'Centro' },
        creado: '2026-11-19T20:30:45.000Z', nombre: 'Primero', tipoCredito: 'NV(NUEVO)',
        telefono: '88001122', emailGerente: 'gerenteesteli7@gmail.com', sucursal: 'Estelí',
      }),
      SheetsBridge.appendCallCenterRow({
        cc: { agente: 'Eva', monto: 15000, rubro: 'Taller', direccionVisita: 'Norte' },
        creado: '2026-11-19T20:31:00.000Z', nombre: 'Segundo', tipoCredito: 'NV(NUEVO)',
        telefono: '88003344', emailGerente: 'gerenteleon8@gmail.com', sucursal: 'León',
      }),
    ]);
    assert.strictEqual(a1.ok, true, a1.error);
    assert.strictEqual(a2.ok, true, a2.error);
    assert.strictEqual(a1.sheetRow, 4);
    assert.strictEqual(a2.sheetRow, 5, 'serialized concurrent appends must not collide on same row');
    assert.strictEqual(calls.filter((c) => c.url.includes('oauth2.googleapis.com')).length, 1, 'OAuth token must be cached');
    assert.strictEqual(calls.filter((c) => c.url.includes('drive/v3/files')).length, 1, 'Spreadsheet ID must be cached');

    const fu = await SheetsBridge.updateCallCenterFollowUp({
      estado: 'desembolsado',
      desembolso: { monto: 10000 },
      asignadoPromotorNombre: 'Carlos Rivera',
      gerencia: { gerente: 'Gerente Estelí', instrucciones: 'Aprobado' },
      sheetSync: { sheetRow: 4 },
      actualizado: '2026-11-19T22:00:00.000Z',
    }, { usuarios: [] });
    assert.strictEqual(fu.ok, true, fu.error);
    assert.strictEqual(fu.range, "'Clientes'!K4:O4");
  } finally {
    globalThis.fetch = origFetch;
    if (origMode === undefined) delete process.env.ALFATRACK_SHEETS_MODE;
    else process.env.ALFATRACK_SHEETS_MODE = origMode;
    if (origSa === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = origSa;
    if (origId === undefined) delete process.env.GOOGLE_SHEETS_ID;
    else process.env.GOOGLE_SHEETS_ID = origId;
    SheetsBridge.resetCaches();
  }
});

test('resilience under load: 10 concurrent simultaneous logins all succeed 200 OK and >4MB body returns 413', async () => {
  const creds = [
    ['admin', 'admin123'],
    ['betsy.ruiz', 'betsy123'],
    ['xochil.torrez', 'xochil123'],
    ['eva.sevilla', 'eva123'],
    ['gerente.managua', 'managua123'],
    ['gerente.masaya', 'masaya123'],
    ['gerente.sebaco', 'sebaco123'],
    ['fanny.ramirez', 'fanny123'],
    ['lester.rocha', 'lester123'],
    ['diego.mendoza', 'diego123'],
  ];
  const results = await Promise.all(
    creds.map(([username, password]) => api('/api/auth/login', { body: { username, password } }))
  );
  results.forEach((r, idx) => {
    assert.strictEqual(r.status, 200, `concurrent login #${idx} (${creds[idx][0]}) failed with ${r.status}: ${JSON.stringify(r.data)}`);
    assert.ok(r.data.ok && r.data.token);
  });

  // Oversized payload > 4 MB rejected cleanly with HTTP 413
  const huge = 'x'.repeat(4 * 1024 * 1024 + 512);
  const res413 = await fetch(baseUrl + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: huge }),
  });
  assert.strictEqual(res413.status, 413);
});

test('Supervisor General API (Yesser & Bayardo): sees all branches without secrets/audit and is strictly blocked from admin/DB/user/mutation endpoints', async () => {
  const admin = await login('admin', 'admin123');
  const yesser = await login('yesser.garcia', 'yesser123');
  const bayardo = await login('bayardo.betanco', 'bayardo123');

  assert.strictEqual(yesser.usuario.rol, 'supervisor');
  assert.strictEqual(yesser.usuario.nombre, 'Yesser Iván García González');
  assert.strictEqual(bayardo.usuario.rol, 'supervisor');
  assert.strictEqual(bayardo.usuario.nombre, 'Bayardo Francisco Betanco Morales');

  // Scoped state: ALL prospects from ALL branches visible, ZERO passwords/hashes, ZERO audit log
  assert.strictEqual(yesser.state._scoped, true);
  assert.strictEqual(yesser.usuario.password, undefined);
  assert.strictEqual(yesser.usuario.passwordHash, undefined);
  assert.ok(yesser.state.usuarios.every((u) => u.password === undefined && u.passwordHash === undefined), 'no user passwords leaked to supervisor');
  assert.strictEqual(yesser.state.auditoria.length, 0, 'supervisor must not receive global security audit log');
  assert.strictEqual(yesser.state.prospectos.length, admin.state.prospectos.length, 'supervisor sees all prospects across all branches');
  const branches = new Set(yesser.state.prospectos.map((p) => p.sucursal));
  assert.ok(branches.size >= 4, 'supervisor sees multiple branches');

  // Admin / DB / Sync / Integration endpoints strictly forbidden (403)
  assert.strictEqual((await api('/api/db/stats', { token: yesser.token })).status, 403);
  assert.strictEqual((await api('/api/db/table?name=alfatrack_usuarios&limit=5', { token: yesser.token })).status, 403);
  assert.strictEqual((await api('/api/db/query', { token: yesser.token, body: { sql: 'SELECT * FROM alfatrack_usuarios' } })).status, 403);
  assert.strictEqual((await api('/api/db/backup', { token: yesser.token, body: { action: 'create', nombre: 'No' } })).status, 403);
  assert.strictEqual((await api('/api/sync', { token: yesser.token, body: { state: { usuarios: [] } } })).status, 403);
  assert.strictEqual((await api('/api/integrations/callcenter/status', { token: yesser.token })).status, 403);
  assert.strictEqual((await api('/api/integrations/callcenter/ingest', { token: yesser.token, body: { nombre: 'No', telefono: '81112233', sucursal: 'Managua' } })).status, 403);

  // Admin & operational /api/mutate actions strictly blocked
  const p0 = yesser.state.prospectos[0];
  assert.strictEqual((await api('/api/mutate', { token: yesser.token, body: { action: 'reset' } })).status, 403);
  for (const [action, payload] of [
    ['guardarUsuario', { nombre: 'Intruso', rol: 'admin', sucursal: 'Casa Matriz' }],
    ['toggleUsuario', { id: 'u-pro-mga-lester' }],
    ['guardarConfig', { config: yesser.state.config }],
    ['adminEditarProspecto', { id: p0.id, patch: { nombre: 'Editado' } }],
    ['cambiarEstado', { id: p0.id, estado: 'descartado', datos: { motivo: 'No contesta' } }],
    ['crearProspecto', { nombre: 'Nuevo', telefono: '80001234', monto: 5000 }],
    ['capturarCasoCallCenterDirecto', { nombre: 'Directo', telefono: '80001234', sucursal: 'Managua' }],
    ['importarFilasCSV', { filas: [{ Cliente: 'Test', Telefono: '80001234', Promotor: 'Lester' }] }],
  ]) {
    const r = await api('/api/mutate', { token: yesser.token, body: { action, payload } });
    assert.strictEqual(r.status, 400, `supervisor must be blocked from ${action}, got ${r.status}`);
  }

  // Allowed: agregarNota on any prospect (preserves operational SLA actualizado) & Admin creating another supervisor
  const prevActualizado = p0.actualizado;
  const notaRes = await api('/api/mutate', {
    token: yesser.token,
    body: { action: 'agregarNota', payload: { id: p0.id, texto: 'Revisión de supervisión general.' } },
  });
  assert.strictEqual(notaRes.status, 200);
  assert.ok(notaRes.data.ok);
  assert.strictEqual(notaRes.data.result.prospecto.actualizado, prevActualizado, 'supervisory note must not reset SLA timestamp');

  // Admin can create a new supervisor account and that account logs in with scoped multi-branch visibility
  const newSupRes = await api('/api/mutate', {
    token: admin.token,
    body: { action: 'guardarUsuario', payload: { nombre: 'Ana Supervisora Prueba', rol: 'supervisor', sucursal: 'Casa Matriz', username: 'ana.sup', password: 'sup2026' } },
  });
  assert.strictEqual(newSupRes.status, 200);
  const anaSup = await login('ana.sup', 'sup2026');
  assert.strictEqual(anaSup.usuario.rol, 'supervisor');
  assert.strictEqual(anaSup.state._scoped, true);
  assert.strictEqual(anaSup.state.prospectos.length, admin.state.prospectos.length);

  // Local store migration: a pre-v5 79-user JSON file on disk is upgraded to 81 users and persisted without wiping prospects
  const dbPath = process.env.ALFATRACK_DB_FILE;
  const rawDisk = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  rawDisk.state.usuarios = rawDisk.state.usuarios.filter((u) => u.rol !== 'supervisor');
  delete rawDisk.state.supervisorsV5;
  const diskProsBefore = rawDisk.state.prospectos.length;
  fs.writeFileSync(dbPath, JSON.stringify(rawDisk), 'utf8');
  const migratedState = await DB.getState();
  assert.strictEqual(migratedState.state.supervisorsV5, true);
  assert.strictEqual(migratedState.state.usuarios.length, 81);
  assert.strictEqual(migratedState.state.prospectos.length, diskProsBefore);
  const afterDisk = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  assert.strictEqual(afterDisk.state.supervisorsV5, true, 'v5 migration must be persisted to local store on disk');
  assert.strictEqual(afterDisk.state.usuarios.length, 81);
});

test('SQL security hardening, token revocation on password reset, and Production Clean Start (limpiarProduccion) with auto-backup', async () => {
  const admin = await login('admin', 'admin123');
  const yesser = await login('yesser.garcia', 'yesser123');
  const wendy = await login('wendy.perez', 'wendy123');

  // 1. Multi-line SQL injection & writable PRAGMA blocked in /api/db/query
  const mlSql = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'SELECT username FROM alfatrack_usuarios LIMIT 1;\nSELECT * FROM alfatrack_backups' },
  });
  assert.strictEqual(mlSql.status, 400, 'multi-line stacked SQL statements must be rejected');

  const writePragma = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'PRAGMA writable_schema = 1' },
  });
  assert.strictEqual(writePragma.status, 400, 'writable PRAGMA assignment must be rejected');

  const fnWritePragma = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'PRAGMA writable_schema(1)' },
  });
  assert.strictEqual(fnWritePragma.status, 400, 'function-call writable PRAGMA must be rejected');

  const commentBypass1 = await api('/api/db/query', {
    token: admin.token,
    body: { sql: "SELECT * FROM alfatrack_usuarios WHERE id = '--'; DROP TABLE alfatrack_usuarios;" },
  });
  assert.strictEqual(commentBypass1.status, 400, 'comment-in-string SQL injection bypass must be rejected');

  const commentBypass2 = await api('/api/db/query', {
    token: admin.token,
    body: { sql: "SELECT '/*'; DROP TABLE alfatrack_usuarios; -- */" },
  });
  assert.strictEqual(commentBypass2.status, 400, 'block-comment SQL injection bypass must be rejected');

  const readPragma = await api('/api/db/query', {
    token: admin.token,
    body: { sql: 'PRAGMA table_info(alfatrack_prospectos)' },
  });
  assert.strictEqual(readPragma.status, 200, 'read-only PRAGMA table_info must succeed');
  assert.ok(readPragma.data.rows.length >= 5);

  // Oversized (>4MB) /api/db/backup import returns 413
  const oversizedBackupRes = await fetch(`${baseUrl}/api/db/backup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.token}` },
    body: JSON.stringify({ action: 'import', state: { usuarios: [], prospectos: [], pad: 'X'.repeat(4 * 1024 * 1024 + 50000) } }),
  });
  assert.strictEqual(oversizedBackupRes.status, 413, 'oversized /api/db/backup import must return 413');

  // 2. Session token revocation when Admin resets another user's password + seamless token rotation on self password change
  const wendySelfChg = await api('/api/mutate', {
    token: wendy.token,
    body: { action: 'cambiarPassword', payload: { targetUserId: wendy.usuario.id, passwordActual: 'wendy123', passwordNueva: 'wendySelf2026' } },
  });
  assert.strictEqual(wendySelfChg.status, 200);
  assert.ok(wendySelfChg.data.token, 'self password change via /api/mutate returns rotated token');
  assert.strictEqual((await api('/api/state', { token: wendy.token })).status, 401, 'old token before password change is revoked');
  assert.strictEqual((await api('/api/state', { token: wendySelfChg.data.token })).status, 200, 'rotated token works seamlessly');

  // Admin resets Wendy back to wendy123 -> Wendy's active session token is immediately revoked
  const adminResetWendy = await api('/api/auth/password', {
    token: admin.token,
    body: { targetUserId: wendy.usuario.id, passwordActual: '', passwordNueva: 'wendy123' },
  });
  assert.strictEqual(adminResetWendy.status, 200);
  assert.strictEqual((await api('/api/state', { token: wendySelfChg.data.token })).status, 401, 'admin password reset immediately revokes user session');

  // 3. Production Clean Start (limpiarProduccion): auth guards, confirmation guard, auto-backup, 0 prospects, empty table columns, and 1-click restore
  assert.strictEqual((await api('/api/mutate', { body: { action: 'limpiarProduccion', payload: { confirmacion: 'PRODUCCION' } } })).status, 401);
  assert.strictEqual((await api('/api/mutate', { token: yesser.token, body: { action: 'limpiarProduccion', payload: { confirmacion: 'PRODUCCION' } } })).status, 403);
  assert.strictEqual((await api('/api/mutate', { token: admin.token, body: { action: 'limpiarProduccion', payload: { confirmacion: 'NO' } } })).status, 400);

  const prosBeforeClean = (await api('/api/state', { token: admin.token })).data.state.prospectos.length;
  assert.ok(prosBeforeClean > 0);

  const cleanRes = await api('/api/mutate', {
    token: admin.token,
    body: { action: 'limpiarProduccion', payload: { confirmacion: 'PRODUCCION' } },
  });
  assert.strictEqual(cleanRes.status, 200, JSON.stringify(cleanRes.data));
  assert.strictEqual(cleanRes.data.state.prospectos.length, 0);
  assert.strictEqual(cleanRes.data.state.notificaciones.length, 0);
  assert.ok(cleanRes.data.state.usuarios.length >= 81, 'all collaborators preserved');
  assert.ok(cleanRes.data.result.backup && cleanRes.data.result.backup.id, 'automatic pre-clean backup created');

  // Empty prospectos table still returns valid column metadata for SQL explorer
  const emptyTbl = await api('/api/db/table?name=alfatrack_prospectos&limit=50', { token: admin.token });
  assert.strictEqual(emptyTbl.status, 200);
  assert.strictEqual(emptyTbl.data.rows.length, 0);
  assert.ok(emptyTbl.data.columns.includes('nombre') && emptyTbl.data.columns.includes('estado'));

  // Restore pre-clean auto-backup so subsequent manual inspection or tests have full state if needed
  // First change Admin's password to verify backup restore rotates Admin's token instead of locking Admin out with 401
  const admPwdChg = await api('/api/auth/password', {
    token: admin.token,
    body: { targetUserId: admin.usuario.id, passwordActual: 'admin123', passwordNueva: 'adminTemp2026!' },
  });
  assert.strictEqual(admPwdChg.status, 200);
  assert.ok(admPwdChg.data.token);
  const restorePreClean = await api('/api/db/backup', {
    token: admPwdChg.data.token,
    body: { action: 'restore', backupId: cleanRes.data.result.backup.id },
  });
  assert.strictEqual(restorePreClean.status, 200);
  assert.ok(restorePreClean.data.token, 'backup restore must rotate self token when password hash reverts');
  assert.strictEqual(restorePreClean.data.state.prospectos.length, prosBeforeClean);
  assert.strictEqual((await api('/api/state', { token: restorePreClean.data.token })).status, 200, 'rotated token after restore stays authenticated');

  // Verify reset also rotates self token cleanly when admin password differed from seed
  const admPwdChg2 = await api('/api/auth/password', {
    token: restorePreClean.data.token,
    body: { targetUserId: admin.usuario.id, passwordActual: 'admin123', passwordNueva: 'adminTemp2026B!' },
  });
  assert.strictEqual(admPwdChg2.status, 200);
  const resetAfterPwd = await api('/api/mutate', {
    token: admPwdChg2.data.token,
    body: { action: 'reset', payload: {} },
  });
  assert.strictEqual(resetAfterPwd.status, 200);
  assert.ok(resetAfterPwd.data.token, 'reset must rotate self token when password hash reverts to seed');
  assert.strictEqual((await api('/api/state', { token: resetAfterPwd.data.token })).status, 200, 'rotated token after reset stays authenticated');
});

