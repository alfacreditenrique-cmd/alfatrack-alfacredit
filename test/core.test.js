const test = require('node:test');
const assert = require('node:assert');
const C = require('../core.js');

const fresh = () => C.seed();
const U = (s, id) => s.usuarios.find((u) => u.id === id);
const P = (s, nombre) => s.prospectos.find((p) => p.nombre === nombre);
const datos = (o) => Object.assign({ nombre: 'Cliente Prueba', telefono: '8000-0001', direccion: 'X', negocio: 'Pulpería', monto: 1000 }, o);

test('seed: exact 81 real collaborators (incl. 2 supervisors), >=8 prospects covering every state, all operational branches covered', () => {
  const s = fresh();
  assert.strictEqual(s.usuarios.length, 81);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'admin').length, 1);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'supervisor').length, 2);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'callcenter').length, 3);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'gerente').length, 8);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'promotor').length, 13);
  assert.strictEqual(s.usuarios.filter((u) => u.rol === 'gestor').length, 54);
  assert.strictEqual(s.usuarios.find((u) => u.username === 'luis.mendez').cedula, '001-231200-1055G');
  assert.strictEqual(s.usuarios.find((u) => u.username === 'yesser.garcia').cedula, '321-210182-0001Q');
  assert.strictEqual(s.usuarios.find((u) => u.username === 'bayardo.betanco').cedula, '162-211185-0000X');
  assert.ok(s.prospectos.length >= 8);
  C.ESTADOS.forEach((e) => assert.ok(s.prospectos.some((p) => p.estado === e), e));
  ['Estelí', 'Managua', 'Masaya', 'León', 'Juigalpa', 'Sébaco', 'Jinotepe', 'Rivas'].forEach((suc) => {
    assert.ok(s.usuarios.some((u) => u.rol === 'gerente' && u.sucursal === suc), `gerente ${suc}`);
    assert.ok(s.usuarios.some((u) => u.rol === 'gestor' && u.sucursal === suc), `gestor ${suc}`);
  });
  ['Managua', 'Masaya', 'León', 'Juigalpa', 'Sébaco', 'Jinotepe'].forEach((suc) =>
    assert.ok(s.usuarios.some((u) => u.rol === 'promotor' && u.sucursal === suc), `promotor ${suc}`));
  assert.ok(s.notificaciones.some((n) => !n.leida), 'some unread notifications for the bell');
  assert.ok(JSON.parse(JSON.stringify(s)), 'serializable');
});

test('crearProspecto: origin comes from logged user, not form data', () => {
  const s = fresh();
  const pro = U(s, 'u-pro-leo-araceli');
  const r = C.crearProspecto(s, pro, datos({ promotor_origen_id: 'u-pro-mga-lester', promotor_nombre: 'Hacker', sucursal: 'Managua' }));
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.prospecto.promotor_origen_id, 'u-pro-leo-araceli');
  assert.strictEqual(r.prospecto.promotor_nombre, 'Araceli De Jesús Juárez');
  assert.strictEqual(r.prospecto.sucursal, 'León');
  assert.strictEqual(r.prospecto.estado, 'nuevo');
  assert.strictEqual(r.prospecto.historial.length, 1);
});

test('phone validation: exactly 8 digits', () => {
  assert.ok(C.validarTelefono('8888-1234'));
  assert.ok(C.validarTelefono('8888 1234'));
  assert.ok(!C.validarTelefono('8888123'));
  assert.ok(!C.validarTelefono('888812345'));
  assert.ok(!C.validarTelefono(''));
  const s = fresh();
  assert.ok(!C.crearProspecto(s, U(s, 'u-pro-leo-araceli'), datos({ telefono: '123' })).ok);
});

test('duplicates by phone or cédula are blocked and name the original promotor', () => {
  const s = fresh();
  const otro = U(s, 'u-pro-mas-fanny');
  let r = C.crearProspecto(s, otro, datos({ telefono: '88451122' })); // Juana, by Lester Antonio De La Rocha Rivera
  assert.ok(!r.ok);
  assert.match(r.error, /Lester Antonio De La Rocha Rivera/);
  r = C.crearProspecto(s, otro, datos({ cedula: '001 150385 0002k' }));
  assert.ok(!r.ok);
  assert.match(r.error, /cédula/);
  // optional cédula empty must not match other empty cédulas
  r = C.crearProspecto(s, otro, datos({ telefono: '80009999', cedula: '' }));
  assert.ok(r.ok, r.error);
});

test('only promotores can create; inactive promotor cannot', () => {
  const s = fresh();
  assert.ok(!C.crearProspecto(s, U(s, 'u-cc-betsy'), datos()).ok);
  const pro = U(s, 'u-pro-leo-araceli');
  C.toggleUsuario(s, U(s, 'u-admin'), pro.id);
  assert.ok(!C.crearProspecto(s, pro, datos()).ok);
});

test('pescado requires confirmation fields and notifies gerente of branch + promotor', () => {
  const s = fresh();
  const cc = U(s, 'u-cc-betsy');
  const p = P(s, 'Juana María Rodríguez');
  assert.ok(!C.cambiarEstado(s, cc, p.id, 'pescado', { monto: 0 }).ok);
  assert.ok(!C.cambiarEstado(s, cc, p.id, 'pescado', { monto: 100, rubro: 'x', direccionVisita: 'y' }).ok, 'comments required');
  const r = C.cambiarEstado(s, cc, p.id, 'pescado', { monto: 100, rubro: 'Pulpería', direccionVisita: 'Casa', comentarios: 'OK' });
  assert.ok(r.ok, r.error);
  const dest = r.notificaciones.map((n) => n.userId).sort();
  const gerManagua = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Managua').id;
  assert.deepStrictEqual(dest, [gerManagua, 'u-pro-mga-lester'].sort());
  const msg = r.notificaciones.find((n) => n.userId === 'u-pro-mga-lester').texto;
  assert.strictEqual(msg, '¡Atención! Call Center ya calificó a tu cliente Juana María Rodríguez y fue enviado a tu Gerente de Sucursal.');
  assert.strictEqual(p.promotor_origen_id, 'u-pro-mga-lester');
});

test('gerente assigns gestor without replacing origin; other branch gerente denied', () => {
  const s = fresh();
  const p = P(s, 'Ana Gabriela Sequeira'); // Masaya, pescado
  const gerMasaya = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Masaya');
  const gerLeon = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'León');
  assert.ok(!C.cambiarEstado(s, gerLeon, p.id, 'seguimiento', { instrucciones: 'x' }).ok);
  assert.ok(!C.cambiarEstado(s, gerMasaya, p.id, 'seguimiento', {}).ok, 'instructions required');
  const r = C.cambiarEstado(s, gerMasaya, p.id, 'seguimiento', { gestorId: 'u-ges-mas-diego', instrucciones: 'Visitar lunes' });
  assert.ok(r.ok, r.error);
  assert.strictEqual(p.promotor_origen_id, 'u-pro-mas-fanny');
  assert.strictEqual(p.gestorId, 'u-ges-mas-diego');
  assert.deepStrictEqual(r.notificaciones.map((n) => n.userId).sort(), ['u-ges-mas-diego', 'u-pro-mas-fanny']);
  assert.match(r.notificaciones.find((n) => n.userId === 'u-pro-mas-fanny').texto, /Visitar lunes/);
  // promoter of another branch can't see it, gestor can
  assert.ok(!C.puedeVer(U(s, 'u-pro-leo-araceli'), p));
  assert.ok(C.puedeVer(U(s, 'u-ges-mas-diego'), p));
  assert.ok(C.cambiarEstado(s, U(s, 'u-ges-mas-diego'), p.id, 'desembolsado', {}).ok);
});

test('descartado requires motivo; invalid transitions rejected', () => {
  const s = fresh();
  const cc = U(s, 'u-cc-betsy');
  const p = P(s, 'Rosa Elena Calero');
  assert.ok(!C.cambiarEstado(s, cc, p.id, 'descartado', {}).ok);
  assert.ok(!C.cambiarEstado(s, cc, p.id, 'desembolsado', {}).ok, 'call center cannot disburse');
  assert.ok(!C.cambiarEstado(s, U(s, 'u-pro-jin-nydia'), p.id, 'pescado', {}).ok, 'promotor cannot move states');
  assert.ok(C.cambiarEstado(s, cc, p.id, 'descartado', { motivo: 'Fuera de zona' }).ok);
  assert.ok(!C.cambiarEstado(s, cc, p.id, 'gestion', {}).ok, 'closed for call center');
});

test('history is append-only and records every change with user', () => {
  const s = fresh();
  const p = P(s, 'José Santos Moreno');
  const roles = p.historial.map((h) => h.rol);
  assert.deepStrictEqual(roles, ['promotor', 'callcenter', 'gerente', 'gerente']);
  p.historial.forEach((h) => assert.ok(h.ts && h.usuario && h.accion));
  const n = p.historial.length;
  C.agregarNota(s, U(s, 'u-pro-mga-lester'), p.id, 'Cliente satisfecho');
  assert.strictEqual(p.historial.length, n + 1);
});

test('admin edits everything except the origin lock', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  const p = P(s, 'Rosa Elena Calero');
  assert.ok(!C.adminEditarProspecto(s, U(s, 'u-ger-esteli'), p.id, { nombre: 'X' }).ok);
  let r = C.adminEditarProspecto(s, admin, p.id, { promotor_origen_id: 'u-pro-leo-araceli' });
  assert.ok(!r.ok);
  assert.match(r.error, /CANDADO/);
  r = C.adminEditarProspecto(s, admin, p.id, { telefono: '88451122' });
  assert.ok(!r.ok, 'duplicate on edit');
  r = C.adminEditarProspecto(s, admin, p.id, { nombre: 'Rosa E. Calero', monto: 9000, gestorId: 'u-ges-leo-laleska' });
  assert.ok(r.ok, r.error);
  assert.strictEqual(p.nombre, 'Rosa E. Calero');
  assert.strictEqual(p.promotor_origen_id, 'u-pro-jin-nydia');
  assert.match(p.historial.at(-1).detalle, /monto/);
  assert.strictEqual(r.notificaciones[0].userId, 'u-ges-leo-laleska');
  // admin can force any state
  assert.ok(C.cambiarEstado(s, admin, p.id, 'desembolsado', { monto: 9000 }).ok);
});

test('admin users and config management', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  let r = C.guardarUsuario(s, admin, { nombre: 'Nuevo Promotor', rol: 'promotor', sucursal: 'Rivas' });
  assert.ok(r.ok);
  assert.ok(!C.guardarUsuario(s, admin, { nombre: 'X Y Z', rol: 'hacker', sucursal: 'Rivas' }).ok);
  assert.ok(!C.guardarUsuario(s, U(s, 'u-cc-betsy'), { nombre: 'Abc', rol: 'admin', sucursal: 'Rivas' }).ok);
  assert.ok(!C.toggleUsuario(s, admin, admin.id).ok, 'cannot deactivate self');
  assert.ok(!C.guardarUsuario(s, admin, { id: admin.id, nombre: admin.nombre, rol: 'promotor', sucursal: 'Rivas' }).ok);
  const cfg = JSON.parse(JSON.stringify(s.config));
  cfg.estados.nuevo = 'Recién llegado';
  cfg.plantillas.notif_pescado_promotor = 'Calificado: {cliente}';
  assert.ok(C.guardarConfig(s, admin, cfg).ok);
  const p = P(s, 'Rosa Elena Calero');
  r = C.cambiarEstado(s, U(s, 'u-cc-betsy'), p.id, 'pescado', { monto: 1, rubro: 'a', direccionVisita: 'b', comentarios: 'c' });
  assert.strictEqual(r.notificaciones.find((n) => n.userId === 'u-pro-jin-nydia').texto, 'Calificado: Rosa Elena Calero');
  assert.match(p.historial.at(-1).accion, /Recién llegado/);
  const bad = JSON.parse(JSON.stringify(s.config));
  bad.sucursales = bad.sucursales.filter((x) => x !== 'León');
  assert.ok(!C.guardarConfig(s, admin, bad).ok, 'cannot remove branch in use');
  bad.sucursales = []; assert.ok(!C.guardarConfig(s, admin, bad).ok);
});

test('metricas', () => {
  const s = fresh();
  const m = C.metricas(s);
  assert.strictEqual(m.total, s.prospectos.length);
  assert.strictEqual(m.porEstado.desembolsado, 2);
  assert.strictEqual(m.porPromotor['u-pro-mga-lester'].monto, 25000);
});

test('adversarial edge cases: cédula length, disbursement amount, inactive gestor, user rename & config guardrails', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  const pro = U(s, 'u-pro-mga-lester');

  // 1. Cédula must be exactly 14 normalized chars (rejects >14 as well as <14)
  assert.ok(!C.crearProspecto(s, pro, datos({ telefono: '80001111', cedula: '001-010190-0001A-EXTRA' })).ok);
  assert.ok(C.crearProspecto(s, pro, datos({ telefono: '80001111', cedula: '001-010190-0001A' })).ok);

  // 2. Desembolsado rejects negative or zero explicit monto, or 0 fallback monto
  const pSeg = P(s, 'Luisa Amanda Lacayo'); // en seguimiento
  const gerJui = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Juigalpa');
  assert.ok(!C.cambiarEstado(s, gerJui, pSeg.id, 'desembolsado', { monto: -500 }).ok);
  assert.ok(!C.cambiarEstado(s, gerJui, pSeg.id, 'desembolsado', { monto: 0 }).ok);

  // 3. Admin cannot assign an inactive gestor to a prospect
  const ges = U(s, 'u-ges-leo-laleska');
  C.toggleUsuario(s, admin, ges.id);
  const pRosa = P(s, 'Rosa Elena Calero');
  assert.ok(!C.adminEditarProspecto(s, admin, pRosa.id, { gestorId: ges.id }).ok);

  // 4. Admin moving a 'pescado' prospect to another branch notifies the new branch's gerente and keeps promoter's origin branch in metrics
  const pAna = P(s, 'Ana Gabriela Sequeira'); // Masaya, pescado
  const rEdit = C.adminEditarProspecto(s, admin, pAna.id, { sucursal: 'León' });
  assert.ok(rEdit.ok, rEdit.error);
  const gerLeon = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'León');
  assert.ok(rEdit.notificaciones.some((n) => n.userId === gerLeon.id));
  assert.strictEqual(C.metricas(s).porPromotor['u-pro-mas-fanny'].sucursal, 'Masaya');

  // 5. Admin renaming a promoter updates promotor_nombre on their prospects while keeping promotor_origen_id locked
  C.guardarUsuario(s, admin, { id: 'u-pro-mga-lester', nombre: 'Lester A. De La Rocha', rol: 'promotor', sucursal: 'Managua' });
  assert.strictEqual(P(s, 'Juana María Rodríguez').promotor_nombre, 'Lester A. De La Rocha');
  assert.strictEqual(P(s, 'Juana María Rodríguez').promotor_origen_id, 'u-pro-mga-lester');

  // 6. Admin config rejects empty negocios or empty notification templates
  const badNeg = JSON.parse(JSON.stringify(s.config));
  badNeg.negocios = [];
  assert.ok(!C.guardarConfig(s, admin, badNeg).ok);
  const badTpl = JSON.parse(JSON.stringify(s.config));
  badTpl.plantillas.notif_pescado_promotor = '   ';
  assert.ok(!C.guardarConfig(s, admin, badTpl).ok);
});

test('authentication & credentials: admin/admin123 + all 81 real staff authenticate and old/removed accounts are rejected', () => {
  const s = fresh();
  const usernames = new Set();
  for (const u of s.usuarios) {
    assert.ok(u.username && u.username.length >= 3, `missing username for ${u.nombre}`);
    assert.ok(u.password && u.password.length >= 4, `missing password for ${u.nombre}`);
    assert.ok(!usernames.has(u.username), `duplicate username ${u.username}`);
    usernames.add(u.username);
  }
  // Admin must be admin / admin123
  const rAdmin = C.autenticar(s, 'admin', 'admin123');
  assert.ok(rAdmin.ok, rAdmin.error);
  assert.strictEqual(rAdmin.usuario.rol, 'admin');

  // Wrong password & removed accounts rejected
  assert.ok(!C.autenticar(s, 'admin', 'wrongpass').ok);
  assert.ok(!C.autenticar(s, 'karla.mendoza', 'karla123').ok);
  assert.ok(!C.autenticar(s, 'laura.varela', 'laura123').ok);
  assert.ok(!C.autenticar(s, 'carlos.rivera', 'carlos123').ok);
  assert.ok(!C.autenticar(s, 'nerlin.escoto', 'nerlin123').ok);
  assert.ok(!C.autenticar(s, '', '').ok);

  // Real agents, managers, promoters, and credit officers (incl. supervisores & oficiales de desembolso as gestor) authenticate properly
  for (const [u, p, rol, suc] of [
    ['yesser.garcia', 'yesser123', 'supervisor', 'Casa Matriz'],
    ['bayardo.betanco', 'bayardo123', 'supervisor', 'Casa Matriz'],
    ['betsy.ruiz', 'betsy123', 'callcenter', 'Casa Matriz'],
    ['xochil.torrez', 'xochil123', 'callcenter', 'Casa Matriz'],
    ['eva.sevilla', 'eva123', 'callcenter', 'Casa Matriz'],
    ['gerente.managua', 'managua123', 'gerente', 'Managua'],
    ['gerente.sebaco', 'sebaco123', 'gerente', 'Sébaco'],
    ['gerente.esteli', 'esteli123', 'gerente', 'Estelí'],
    ['fanny.ramirez', 'fanny123', 'promotor', 'Masaya'],
    ['noelia.namendi', 'noelia123', 'promotor', 'Masaya'],
    ['yeiling.perez', 'yeiling123', 'promotor', 'Masaya'],
    ['lester.rocha', 'lester123', 'promotor', 'Managua'],
    ['claudia.suazo', 'claudia123', 'promotor', 'Managua'],
    ['wendy.perez', 'wendy123', 'promotor', 'Managua'],
    ['marjorie.diaz', 'marjorie123', 'promotor', 'Managua'],
    ['nydia.sanchez', 'nydia123', 'promotor', 'Jinotepe'],
    ['martha.centeno', 'martha123', 'promotor', 'Juigalpa'],
    ['araceli.juarez', 'araceli123', 'promotor', 'León'],
    ['lorena.castillo', 'lorena123', 'promotor', 'León'],
    ['evelia.diaz', 'evelia123', 'promotor', 'Sébaco'],
    ['jiurem.luna', 'jiurem123', 'promotor', 'Sébaco'],
    ['juan.salinas', 'juan123', 'gestor', 'León'],
    ['oscar.aguilar', 'oscar123', 'gestor', 'Managua'],
    ['jaqueline.soza', 'jaqueline123', 'gestor', 'León'],
    ['janhson.picado', 'janhson123', 'gestor', 'Estelí'],
    ['julio.madriz', 'julio123', 'gestor', 'Masaya'],
    ['diego.mendoza', 'diego123', 'gestor', 'Masaya'],
    ['wendy.lopez', 'wendy123', 'gestor', 'Rivas'],
  ]) {
    const res = C.autenticar(s, u, p);
    assert.ok(res.ok, `failed login for ${u}: ${res.error}`);
    assert.strictEqual(res.usuario.rol, rol);
    assert.strictEqual(res.usuario.sucursal, suc);
  }

  // Deactivated user cannot log in
  const claudia = s.usuarios.find((x) => x.username === 'claudia.suazo');
  C.toggleUsuario(s, rAdmin.usuario, claudia.id);
  assert.ok(!C.autenticar(s, 'claudia.suazo', 'claudia123').ok);
});

test('password management & duplicate username protection', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  const pro = s.usuarios.find((x) => x.username === 'lester.rocha');

  // User changes own password with valid current password
  assert.ok(!C.cambiarPassword(s, pro, pro.id, 'wrong', 'nueva1234').ok);
  assert.ok(!C.cambiarPassword(s, pro, pro.id, 'lester123', '123').ok, 'too short');
  assert.ok(C.cambiarPassword(s, pro, pro.id, 'lester123', 'lester2026').ok);
  assert.ok(C.autenticar(s, 'lester.rocha', 'lester2026').ok);

  // User cannot change another user's password; admin can reset without old password
  assert.ok(!C.cambiarPassword(s, pro, admin.id, 'admin123', 'hacked123').ok);
  assert.ok(C.cambiarPassword(s, admin, pro.id, '', 'reset123').ok);
  assert.ok(C.autenticar(s, 'lester.rocha', 'reset123').ok);

  // Duplicate username blocked in guardarUsuario
  assert.ok(!C.guardarUsuario(s, admin, { nombre: 'Otro Admin', rol: 'promotor', sucursal: 'Estelí', username: 'admin', password: '1234' }).ok);
});

test('CSV Depurador & Bulk Promoter Form Importer: classifies phones, resolves real promoters and locks origin', () => {
  const s = fresh();
  const cc = s.usuarios.find((x) => x.username === 'betsy.ruiz');
  const filas = [
    { Cliente: 'Elizabeth Lopez', Telefono: '84943179', Promotor: 'Claudia Suazo', VALOR: '15000', Negocio: 'Pulpería' },
    { Cliente: 'Juan Jose Torrez', Telefono: '8423266', Pomotor: 'Araceli Juarez', VALOR: '10000' }, // 7 digits -> longitud
    { Cliente: 'Junieth Carballo', Telefono: '89624881/ 75016969', Pomotor: 'Nydia Sanchez', VALOR: '20000' }, // especiales (recoverable)
    { Cliente: 'Sin Telefono', Telefono: 'nan', Pomotor: 'Evelia Díaz', VALOR: '5000' }, // vacios
    { Cliente: 'Con Texto', Telefono: 'NO TIENE', Pomotor: 'Evelia Díaz', VALOR: '5000' }, // texto
    { Cliente: 'Duplicado Existente', Telefono: '88451122', Pomotor: 'Lester De La Rocha', VALOR: '12000' }, // already in seed (Juana)
    { Cliente: 'Elizabeth Lopez', Telefono: '84943179', Promotor: 'Claudia Suazo', VALOR: '15000' }, // repeated in same CSV
  ];

  const clasif = C.clasificarFilasCSV(s, filas, { recuperarEspeciales: true });
  assert.strictEqual(clasif.validos.length, 2, 'Elizabeth + recovered Junieth');
  assert.strictEqual(clasif.validos[0].promotorNombre, 'Claudia Cecilia Suazo Muñoz');
  assert.strictEqual(clasif.validos[1].telefono, '89624881');
  assert.strictEqual(clasif.validos[1].telefonoSecundario, '75016969');
  assert.strictEqual(clasif.longitud.length, 1);
  assert.strictEqual(clasif.vacios.length, 1);
  assert.strictEqual(clasif.texto.length, 1);
  assert.strictEqual(clasif.duplicadosDB.length, 2);
  assert.strictEqual(clasif.repetidosTelefono.length, 1);
  assert.strictEqual(clasif.repetidosCliente.length, 1);

  const imp = C.importarFilasCSV(s, cc, filas, { recuperarEspeciales: true });
  assert.ok(imp.ok);
  assert.strictEqual(imp.importados.length, 2);
  assert.strictEqual(imp.importados[0].promotor_nombre, 'Claudia Cecilia Suazo Muñoz');
  assert.strictEqual(imp.importados[0].sucursal, 'Managua');
  assert.strictEqual(imp.importados[1].promotor_nombre, 'Nydia Yessenia Sánchez Pérez');
  assert.strictEqual(imp.importados[1].sucursal, 'Jinotepe');

  // Verify fuzzy promoter resolution for real CSV typos and Latin-1 variants
  assert.strictEqual(C.resolverPromotorCSV(s, 'Noelia Ñamendi').nombre, 'Noelia Sylvana Ñamendi Contreras');
  assert.strictEqual(C.resolverPromotorCSV(s, 'Marha lenis centeno chavarria').nombre, 'Martha Lenys Centeno Chavarría');
  assert.strictEqual(C.resolverPromotorCSV(s, 'Nidia Sánchez sucursal').nombre, 'Nydia Yessenia Sánchez Pérez');
  assert.strictEqual(C.resolverPromotorCSV(s, 'Yeiling Perez Munoz').nombre, 'Yeiling Patricia Pérez Muñoz');
  assert.strictEqual(C.resolverPromotorCSV(s, 'Aracely Juarez').nombre, 'Araceli De Jesús Juárez');
});

test('scrypt password hashing: per-user random salt, timingSafeEqual verify, and seamless migration on login', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  // Seeded user initially uses fast hash; autenticar upgrades to scrypt$salt$derived
  const r = C.autenticar(s, 'admin', 'admin123');
  assert.ok(r.ok);
  assert.ok(admin.passwordHash.startsWith('scrypt$'), `expected scrypt hash, got ${admin.passwordHash}`);
  assert.strictEqual(admin.passwordHash.split('$').length, 3);
  assert.ok(C.verifyPwd(admin, 'admin123'));
  assert.ok(!C.verifyPwd(admin, 'admin124'));
  assert.ok(!C.autenticar(s, 'admin', 'wrong').ok);

  // Two users with the same password get distinct salts & hashes
  const h1 = C.hashPwdScrypt('samepass123');
  const h2 = C.hashPwdScrypt('samepass123');
  assert.notStrictEqual(h1, h2);
  assert.ok(C.verifyPwd({ passwordHash: h1 }, 'samepass123'));
  assert.ok(C.verifyPwd({ passwordHash: h2 }, 'samepass123'));
});

test('Core.upgradeState preserves scoped mode without re-injecting secrets or hidden prospects', () => {
  const scoped = C.upgradeState({
    version: 1,
    _scoped: true,
    usuarios: [{ id: 'u-pro-mga-lester', username: 'lester.rocha', nombre: 'Lester Antonio De La Rocha Rivera', rol: 'promotor', sucursal: 'Managua', activo: true }],
    prospectos: [],
    notificaciones: [],
    auditoria: [],
  }, { scoped: true });
  assert.strictEqual(scoped.usuarios.length, 1);
  assert.strictEqual(scoped.usuarios[0].password, undefined);
  assert.strictEqual(scoped.usuarios[0].passwordHash, undefined);
  assert.strictEqual(scoped.prospectos.length, 0);
});

test('Call Center Directo: capture without promoter, branch/phone/monto normalization, idempotency & manager distribution', () => {
  const s = fresh();
  const betsy = s.usuarios.find((u) => u.username === 'betsy.ruiz');
  const gerManagua = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Managua');
  const gerLeon = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'León');
  const proManagua = s.usuarios.find((u) => u.rol === 'promotor' && u.sucursal === 'Managua' && u.activo);
  const gesManagua = s.usuarios.find((u) => u.rol === 'gestor' && u.sucursal === 'Managua' && u.activo);
  const admin = U(s, 'u-admin');

  // 1. Capture from Python app format ("Sucursal Managua", "+505 8311-2233 / 7722-3344", "C$ 20,000")
  const r1 = C.capturarCasoCallCenterDirecto(s, betsy, {
    externalId: 'cc-py-r150-abc',
    sheetRow: 150,
    agenteNombre: 'Betsy Mabell Ruíz Herrera',
    nombre: 'María Elena Torres',
    tipoCredito: 'NV(NUEVO)',
    telefono: '+505 8311-2233 / 7722-3344',
    sucursal: 'Sucursal Managua',
    emailGerente: 'gerentemanaguabolonia@gmail.com',
    monto: 'C$ 20,000',
    negocio: 'Pulpería',
    direccion: 'Barrio Bolonia 2c al sur',
    plataforma: 'Facebook',
    campana: 'Campaña Noviembre',
    origenApp: 'python_callcenter',
  });
  assert.ok(r1.ok, r1.error);
  assert.strictEqual(r1.deduplicated, false);
  const p = r1.prospecto;
  assert.strictEqual(C.esCallCenterDirecto(p), true);
  assert.strictEqual(p.sucursal, 'Managua');
  assert.strictEqual(p.telefono, '83112233');
  assert.strictEqual(p.telefonoSecundario, '77223344');
  assert.strictEqual(p.monto, 20000);
  assert.strictEqual(p.estado, 'pescado', 'arrives directly at Branch Manager inbox');
  assert.strictEqual(p.promotor_origen_id, C.ORIGEN_CC_ID);
  assert.strictEqual(p.sheetSync.status, 'synced');
  assert.strictEqual(p.sheetSync.sheetRow, 150);
  assert.ok(r1.notificaciones.some((n) => n.userId === gerManagua.id), 'notifies branch manager');

  // 2. Visibility before distribution: Gerente Managua & Call Center & Admin see it; Promoter & other branch manager do NOT
  assert.ok(C.puedeVer(gerManagua, p));
  assert.ok(C.puedeVer(betsy, p));
  assert.ok(C.puedeVer(admin, p));
  assert.ok(!C.puedeVer(proManagua, p));
  assert.ok(!C.puedeVer(gerLeon, p));

  // 3. Idempotent retry by externalId or sheetRow does NOT duplicate
  const rDupExt = C.capturarCasoCallCenterDirecto(s, betsy, {
    externalId: 'cc-py-r150-abc',
    nombre: 'María Elena Torres',
    telefono: '8311-2233',
    sucursal: 'Sucursal Managua',
  });
  assert.ok(rDupExt.ok);
  assert.strictEqual(rDupExt.deduplicated, true);
  assert.strictEqual(rDupExt.prospecto.id, p.id);

  const rDupRow = C.capturarCasoCallCenterDirecto(s, betsy, {
    sheetRow: 150,
    nombre: 'María Elena Torres',
    telefono: '8311-2233',
    sucursal: 'Sucursal Managua',
  });
  assert.ok(rDupRow.ok && rDupRow.deduplicated === true);

  // 4. Different lead with same phone is blocked as duplicate
  const rDupPhone = C.capturarCasoCallCenterDirecto(s, betsy, {
    externalId: 'cc-py-r151-xyz',
    sheetRow: 151,
    nombre: 'Otro Nombre',
    telefono: '83112233',
    sucursal: 'Sucursal Esteli',
  });
  assert.ok(!rDupPhone.ok);
  assert.strictEqual(rDupPhone.duplicate, true);
  assert.match(rDupPhone.error, /Call Center Directo/);

  // 5. Cross-branch manager cannot distribute
  assert.ok(!C.cambiarEstado(s, gerLeon, p.id, 'seguimiento', { instrucciones: 'Intento externo' }).ok);

  // 6. Branch Manager distributes to Promotor + Gestor; both see it, promoter can add follow-up note, CC agent notified
  const rDist = C.cambiarEstado(s, gerManagua, p.id, 'seguimiento', {
    asignadoPromotorId: proManagua.id,
    gestorId: gesManagua.id,
    instrucciones: 'Visitar hoy por la tarde y levantar expediente.',
  });
  assert.ok(rDist.ok, rDist.error);
  assert.strictEqual(p.asignadoPromotorId, proManagua.id);
  assert.strictEqual(p.asignadoPromotorNombre, proManagua.nombre);
  assert.strictEqual(p.gestorId, gesManagua.id);
  assert.strictEqual(p.promotor_origen_id, C.ORIGEN_CC_ID, 'origin remains Call Center Directo');
  assert.ok(C.puedeVer(proManagua, p), 'assigned promoter now sees the case');
  assert.ok(C.puedeVer(gesManagua, p), 'assigned gestor now sees the case');
  assert.ok(rDist.notificaciones.some((n) => n.userId === proManagua.id));
  assert.ok(rDist.notificaciones.some((n) => n.userId === gesManagua.id));
  assert.ok(rDist.notificaciones.some((n) => n.userId === betsy.id));

  // Assigned promoter adds follow-up note; cannot force state transitions
  assert.ok(C.agregarNota(s, proManagua, p.id, 'Visitada en pulpería, entrega cédula mañana.').ok);
  assert.ok(!C.cambiarEstado(s, proManagua, p.id, 'desembolsado', { monto: 20000 }).ok);

  // Admin cannot override Call Center origin lock either
  assert.ok(!C.adminEditarProspecto(s, admin, p.id, { promotor_origen_id: proManagua.id }).ok);

  // 7. Gestor closes as desembolsado; metrics track Call Center Directo separately from street promoter commissions
  const rClose = C.cambiarEstado(s, gesManagua, p.id, 'desembolsado', { monto: 20000 });
  assert.ok(rClose.ok, rClose.error);
  const m = C.metricas(s);
  assert.strictEqual(m.porPromotor[C.ORIGEN_CC_ID], undefined, 'CC Directo must not pollute street promoter commission table');
  assert.strictEqual(m.callCenterDirecto.total, 1);
  assert.strictEqual(m.callCenterDirecto.desembolsados, 1);
  assert.strictEqual(m.callCenterDirecto.montoDesembolsado, 20000);
  assert.strictEqual(m.callCenterDirecto.porSucursal['Managua'].desembolsado, 1);
  assert.strictEqual(m.callCenterDirecto.porAgente['Betsy Mabell Ruíz Herrera'].desembolsado, 1);

  // 8. Direct manager handling (no promoter, no gestor) & dash monto ("-") works cleanly
  const r2 = C.capturarCasoCallCenterDirecto(s, betsy, {
    nombre: 'Carlos Alberto Morales',
    telefono: '8777-1122',
    sucursal: 'Sucursal Sebaco',
    monto: '-',
    origenApp: 'alfatrack',
  });
  assert.ok(r2.ok, r2.error);
  assert.strictEqual(r2.prospecto.sucursal, 'Sébaco');
  assert.strictEqual(r2.prospecto.monto, 0);
  const gerSebaco = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Sébaco');
  const rDir = C.cambiarEstado(s, gerSebaco, r2.prospecto.id, 'seguimiento', {
    instrucciones: 'Atención directa por gerencia en oficina.',
  });
  assert.ok(rDir.ok, rDir.error);
  assert.strictEqual(r2.prospecto.gerencia.tipoDistribucion, 'gerencia_directa');
});

test('Call Center Directo adversarial edge cases: real dual phones, negative/dot montos, branch matching, atomic validation & admin sync', () => {
  const s = fresh();
  const betsy = s.usuarios.find((u) => u.username === 'betsy.ruiz');
  const gerManagua = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Managua');
  const proManagua = s.usuarios.find((u) => u.rol === 'promotor' && u.sucursal === 'Managua' && u.activo);
  const gesManagua = s.usuarios.find((u) => u.rol === 'gestor' && u.sucursal === 'Managua' && u.activo);
  const admin = U(s, 'u-admin');

  // 1. Real production phone strings from Call Center clientes_cache.json
  assert.deepStrictEqual(C.limpiarTelefonoCC('86962464 - 57962751'), { telefono: '86962464', telefonoSecundario: '57962751' });
  assert.deepStrictEqual(C.limpiarTelefonoCC('82397793-87803687'), { telefono: '82397793', telefonoSecundario: '87803687' });
  assert.deepStrictEqual(C.limpiarTelefonoCC('8888-9999 y 7777-1111'), { telefono: '88889999', telefonoSecundario: '77771111' });
  assert.deepStrictEqual(C.limpiarTelefonoCC('+505 8811 2233'), { telefono: '88112233', telefonoSecundario: '' });

  // 2. parseMonto handles negatives, dot-thousands, and decimals safely
  assert.strictEqual(C.parseMonto('-500'), '');
  assert.strictEqual(C.parseMonto('C$ -15,000'), '');
  assert.strictEqual(C.parseMonto('C$ 15.000'), 15000);
  assert.strictEqual(C.parseMonto('C$ 1.500.000'), 1500000);
  assert.strictEqual(C.parseMonto('C$ 15,000.50'), 15000.5);
  assert.strictEqual(C.parseMonto('C$0'), '');

  // 3. normalizarSucursal does not falsely match short strings to Casa Matriz, and honors custom emailsGerentes
  assert.strictEqual(C.normalizarSucursal('a', ''), '');
  assert.strictEqual(C.normalizarSucursal('ma', ''), '');
  assert.strictEqual(C.normalizarSucursal('', 'custom-esteli@alfa.ni', s.config.sucursales, { 'Estelí': 'custom-esteli@alfa.ni' }), 'Estelí');

  // 4. Validation failure on asignadoPromotorId must NOT corrupt p.gestorId
  const cap = C.capturarCasoCallCenterDirecto(s, betsy, {
    nombre: 'Cliente Atomicidad CC',
    telefono: '86962464 - 57962751',
    sucursal: 'Sucursal Managua',
    monto: 'C$ 15.000',
  });
  assert.ok(cap.ok, cap.error);
  const p = cap.prospecto;
  assert.strictEqual(p.telefono, '86962464');
  assert.strictEqual(p.telefonoSecundario, '57962751');
  assert.strictEqual(p.monto, 15000);

  const failDist = C.cambiarEstado(s, gerManagua, p.id, 'seguimiento', {
    gestorId: gesManagua.id,
    asignadoPromotorId: 'u-inexistente',
    instrucciones: 'Debe fallar sin mutar gestorId',
  });
  assert.ok(!failDist.ok);
  assert.strictEqual(p.gestorId, null, 'gestorId must remain null when asignadoPromotorId validation fails');

  // 5. Distribute cleanly, then Admin clears asignadoPromotorId & changes sucursal -> gerencia.asignadoA & notifications stay consistent
  assert.ok(C.cambiarEstado(s, gerManagua, p.id, 'seguimiento', {
    asignadoPromotorId: proManagua.id,
    instrucciones: 'Evaluar negocio',
  }).ok);
  assert.match(p.gerencia.asignadoA, /Lester Antonio De La Rocha Rivera/);

  const ed = C.adminEditarProspecto(s, admin, p.id, { asignadoPromotorId: '', sucursal: 'León' });
  assert.ok(ed.ok, ed.error);
  assert.strictEqual(p.asignadoPromotorId, null);
  assert.match(p.gerencia.asignadoA, /Gerencia directa/);
  assert.ok(ed.notificaciones.some((n) => /caso directo/i.test(n.texto)), 'new branch manager gets Call Center Directo notification template');
});

test('memory & payload bounds: auditoria and notificaciones cap at 500 while preserving unread notifications', () => {
  const s = fresh();
  const pro = U(s, 'u-pro-mas-fanny');
  for (let i = 0; i < 515; i++) {
    s.auditoria.push({ ts: new Date().toISOString(), userId: 'u-admin', usuario: 'Admin', rol: 'admin', accion: 'Old', detalle: String(i) });
  }
  C.autenticar(s, 'admin', 'admin123');
  assert.ok(s.auditoria.length <= 500, `auditoria grew to ${s.auditoria.length}`);

  // Flood read + unread notifications and verify cap <= 500 while unread survive
  for (let i = 0; i < 520; i++) {
    s.notificaciones.push({ id: `old-read-${i}`, userId: pro.id, texto: 'read', ts: new Date().toISOString(), leida: true, toasted: true });
  }
  const r = C.capturarCasoCallCenterDirecto(s, U(s, 'u-cc-betsy'), {
    nombre: 'Notif Cap Test',
    telefono: '87778899',
    sucursal: 'Masaya',
    monto: 10000,
  });
  assert.ok(r.ok);
  assert.ok(s.notificaciones.length <= 500, `notificaciones grew to ${s.notificaciones.length}`);
  assert.ok(s.notificaciones.some((n) => n.id === r.notificaciones[0].id), 'newest unread notification preserved');
});

test('period & calendar engine: Nicaragua UTC-6 boundaries, 1st-of-month clean reset, carry-over & cross-month disbursement', () => {
  const s = fresh();
  s.prospectos = []; // isolate exact timestamps
  const pro = U(s, 'u-pro-mga-lester');
  const cc = U(s, 'u-cc-betsy');
  const ger = U(s, 'u-ger-managua');
  const ges = U(s, 'u-ges-mga-jamilton');

  try {
    // 1. Nicaragua UTC-6 boundary check: 2026-12-01T05:30:00Z is Nov 30 23:30 Managua -> November!
    assert.strictEqual(C.fechaClave('2026-12-01T05:30:00.000Z'), '2026-11-30');
    assert.strictEqual(C.mesClave('2026-12-01T05:30:00.000Z'), '2026-11');
    // 2026-12-01T06:00:00Z is Dec 1 00:00 Managua -> December!
    assert.strictEqual(C.fechaClave('2026-12-01T06:00:00.000Z'), '2026-12-01');
    assert.strictEqual(C.mesClave('2026-12-01T06:00:00.000Z'), '2026-12');

    // 2. Sunday belongs to the Monday-starting week (2026-11-22 is Sunday -> week starts Mon 2026-11-16)
    assert.strictEqual(C.semanaClave('2026-11-22'), '2026-11-16');
    assert.strictEqual(C.semanaClave('2026-11-16'), '2026-11-16');

    // 3. Create prospects in October and November
    C.setClock(() => new Date('2026-10-15T16:00:00.000Z')); // Oct 15 10:00 Managua
    const pOct = C.crearProspecto(s, pro, datos({ nombre: 'Cliente Octubre', telefono: '81000001', monto: 10000 })).prospecto;
    C.cambiarEstado(s, cc, pOct.id, 'pescado', { monto: 10000, rubro: 'Pulpería', direccionVisita: 'Managua', comentarios: 'OK' });
    C.cambiarEstado(s, ger, pOct.id, 'seguimiento', { gestorId: ges.id, instrucciones: 'Cerrar' });
    C.setClock(() => new Date('2026-10-20T16:00:00.000Z'));
    C.cambiarEstado(s, ger, pOct.id, 'desembolsado', { monto: 10000 });

    // Nov 29 lead still open on Dec 1 (carry-over pending)
    C.setClock(() => new Date('2026-11-29T18:00:00.000Z'));
    const pNovOpen = C.crearProspecto(s, pro, datos({ nombre: 'Cliente Nov Abierto', telefono: '81000002', monto: 18000 })).prospecto;
    assert.strictEqual(pNovOpen.estado, 'nuevo');

    // Nov 30 at 23:30 Managua (Dec 1 05:30 UTC) — must stay in November!
    C.setClock(() => new Date('2026-12-01T05:30:00.000Z'));
    const pNovLate = C.crearProspecto(s, pro, datos({ nombre: 'Cliente Nov 30 Noche', telefono: '81000003', monto: 25000 })).prospecto;
    C.cambiarEstado(s, cc, pNovLate.id, 'pescado', { monto: 25000, rubro: 'Taller', direccionVisita: 'Bolonia', comentarios: 'Calificado' });
    C.cambiarEstado(s, ger, pNovLate.id, 'seguimiento', { gestorId: ges.id, instrucciones: 'Evaluar' });

    // 4. Now simulate the 1st of December at 08:00 Managua (2026-12-01T14:00:00Z):
    // Current month ('mes') MUST start cleanly at 0 — previous months do NOT clutter December!
    C.setClock(() => new Date('2026-12-01T14:00:00.000Z'));
    const rDic = C.rangoPeriodo({ tipo: 'mes' });
    assert.strictEqual(rDic.mes, '2026-12');
    assert.strictEqual(rDic.esMesActual, true);
    assert.strictEqual(rDic.desde, '2026-12-01');
    assert.strictEqual(rDic.hasta, '2026-12-31');

    const mDic1 = C.metricas(s, { periodo: rDic, incluirComparativo: true, granularidad: 'dia' });
    assert.strictEqual(mDic1.total, 0, 'Dec 1 starts at 0 captados');
    assert.strictEqual(mDic1.desembolsados, 0, 'Dec 1 starts at 0 desembolsados');
    assert.strictEqual(mDic1.montoColocado, 0, 'Dec 1 starts at C$ 0');
    assert.strictEqual(mDic1.comparativo.total, 2, 'Nov comparison shows 2 captados');
    assert.strictEqual(mDic1.comparativo.deltaTotal, -2);

    // Carry-over detector flags the 2 active open cases from November without polluting Dec metrics
    const pend = C.pendientesAnteriores(s.prospectos, rDic);
    assert.strictEqual(pend.length, 2);

    // Previous month ('mes_anterior') accurately shows November's 2 leads
    const rNov = C.rangoPeriodo({ tipo: 'mes_anterior' });
    assert.strictEqual(rNov.mes, '2026-11');
    const mNov = C.metricas(s, { periodo: rNov });
    assert.strictEqual(mNov.total, 2);
    assert.strictEqual(mNov.calificados, 1);

    // 5. Cross-month disbursement: pNovLate (created Nov 30) is disbursed on Dec 2 -> counts in Dec desembolsados & montoColocado with arrastre = 1!
    C.setClock(() => new Date('2026-12-02T16:00:00.000Z'));
    C.cambiarEstado(s, ger, pNovLate.id, 'desembolsado', { monto: 25000 });
    const pDicNuevo = C.capturarCasoCallCenterDirecto(s, cc, { nombre: 'Cliente Dic CC Directo', telefono: '81000004', sucursal: 'Managua', monto: 30000 }).prospecto;
    assert.ok(pDicNuevo.id);

    const mDic2 = C.metricas(s, { periodo: C.rangoPeriodo({ tipo: 'mes' }), incluirComparativo: true, granularidad: 'dia' });
    assert.strictEqual(mDic2.total, 1, '1 lead captured in Dec');
    assert.strictEqual(mDic2.desembolsados, 1, '1 credit disbursed in Dec');
    assert.strictEqual(mDic2.desembolsosArrastre, 1, 'flagged as 1 disbursement from prior-month lead');
    assert.strictEqual(mDic2.montoColocado, 25000);
    assert.strictEqual(mDic2.porPromotor[pro.id].desembolsado, 1);
    assert.strictEqual(mDic2.porPromotor[pro.id].monto, 25000);
    assert.strictEqual(mDic2.porAgenteCC[cc.nombre].directos, 1);
    assert.strictEqual(mDic2.porAgenteCC[cc.nombre].desembolsados, 1);
    assert.strictEqual(mDic2.series.granularidad, 'dia');
    assert.strictEqual(mDic2.series.items.length, 1);
    assert.strictEqual(mDic2.series.items[0].clave, '2026-12-02');
    assert.strictEqual(mDic2.series.items[0].captados, 1);
    assert.strictEqual(mDic2.series.items[0].desembolsados, 1);
    assert.strictEqual(mDic2.series.items[0].montoDesembolsado, 25000);

    // 6. Monthly ledger (resumenMensual) shows Dec, Nov, Oct cleanly descending
    const hist = C.resumenMensual(s.prospectos);
    assert.deepStrictEqual(hist.map((x) => x.clave), ['2026-12', '2026-11', '2026-10']);
    assert.strictEqual(hist[0].montoDesembolsado, 25000);
    assert.strictEqual(hist[1].captados, 2);
    assert.strictEqual(hist[2].montoDesembolsado, 10000);

    // 7. Edge cases: Jan -> Dec year rollover, reversed custom range swap, empty list, invalid dates
    C.setClock(() => new Date('2027-01-01T15:00:00.000Z'));
    const rEnePrev = C.rangoPeriodo({ tipo: 'mes_anterior' });
    assert.strictEqual(rEnePrev.mes, '2026-12');
    assert.strictEqual(rEnePrev.anterior.mes, '2026-11');

    const rSwap = C.rangoPeriodo({ tipo: 'rango', desde: '2026-11-20', hasta: '2026-11-10' });
    assert.strictEqual(rSwap.desde, '2026-11-10');
    assert.strictEqual(rSwap.hasta, '2026-11-20');

    const emptySeries = C.seriesTemporales([], { periodo: rDic, granularidad: 'semana' });
    assert.strictEqual(emptySeries.granularidad, 'semana');
    assert.deepStrictEqual(emptySeries.items, []);
    assert.strictEqual(C.fechaClave('not-a-date'), '');
    assert.strictEqual(C.mesClave(''), '');

    const meses = C.mesesDisponibles(s.prospectos);
    assert.ok(meses.some((m) => m.key === '2027-01' && m.esActual));
    assert.ok(meses.some((m) => m.key === '2026-12'));
    assert.ok(meses.some((m) => m.key === '2026-10'));

    // 8. Regression checks: bare YYYY-MM-DD in enRango/pendientesAnteriores, invalid refDate, operativo cross-month pescado/seguimiento, multi-year labels
    assert.strictEqual(C.enRango('2026-12-01', rDic), true, 'bare YYYY-MM-DD on 1st of month must match that month in UTC-6');
    assert.strictEqual(C.enRango('2026-12-01', rNov), false, 'bare YYYY-MM-DD on Dec 1 must not fall into November');
    assert.strictEqual(C.pendientesAnteriores([{ estado: 'nuevo', creado: '2026-12-01' }], rDic).length, 0);
    assert.strictEqual(C.rangoPeriodo({ tipo: 'mes', refDate: 'invalid-date' }).mes, '2027-01', 'invalid refDate falls back to clock');

    // Cross-month qualification & assignment visibility via operativo without polluting Dec 1
    C.setClock(() => new Date('2026-12-03T16:00:00.000Z'));
    assert.strictEqual(C.filtrarPorPeriodo([pNovOpen], rDic, { campo: 'operativo' }).length, 0, 'untouched Nov lead stays out of Dec operativo');
    C.cambiarEstado(s, cc, pNovOpen.id, 'pescado', { monto: 18000, rubro: 'Pulpería', direccionVisita: 'Managua', comentarios: 'Calificado en Dic' });
    assert.strictEqual(C.filtrarPorPeriodo([pNovOpen], rDic, { campo: 'operativo' }).length, 1, 'Nov lead qualified in Dec appears in Dec operativo');
    C.cambiarEstado(s, ger, pNovOpen.id, 'seguimiento', { gestorId: ges.id, instrucciones: 'Evaluar hoy' });
    assert.strictEqual(C.fechaAsignado(pNovOpen).startsWith('2026-12-03'), true);
    assert.strictEqual(C.filtrarPorPeriodo([pNovOpen], rDic, { campo: 'operativo' }).length, 1, 'Nov lead assigned in Dec appears in Gestor/Gerente Dec operativo');

    // Multi-year series labels include year so same calendar days across years never collide
    const serMulti = C.seriesTemporales([
      { id: 'y1', creado: '2025-11-20T16:00:00.000Z', estado: 'nuevo', monto: 5000 },
      { id: 'y2', creado: '2026-11-20T16:00:00.000Z', estado: 'nuevo', monto: 8000 },
    ], { periodo: { tipo: 'todo' }, granularidad: 'dia' });
    assert.deepStrictEqual(serMulti.items.map((x) => x.etiqueta), ['20 nov 2025', '20 nov 2026']);
    const serMultiSem = C.seriesTemporales([
      { id: 'y1', creado: '2025-11-20T16:00:00.000Z', estado: 'nuevo', monto: 5000 },
      { id: 'y2', creado: '2026-11-20T16:00:00.000Z', estado: 'nuevo', monto: 8000 },
    ], { periodo: { tipo: 'todo' }, granularidad: 'semana' });
    assert.ok(serMultiSem.items[0].etiqueta.includes('2025') && serMultiSem.items[1].etiqueta.includes('2026'));
  } finally {
    C.setClock(null);
  }
});

test('supervisor role (Yesser & Bayardo): sees all branches, strictly blocked from operational/admin mutations, upgradeState v5 non-destructive migration', () => {
  const s = fresh();
  const yesser = s.usuarios.find((u) => u.username === 'yesser.garcia');
  const bayardo = s.usuarios.find((u) => u.username === 'bayardo.betanco');
  assert.ok(yesser && yesser.rol === 'supervisor' && yesser.sucursal === 'Casa Matriz');
  assert.ok(bayardo && bayardo.rol === 'supervisor' && bayardo.sucursal === 'Casa Matriz');

  // Sees ALL prospects across ALL branches
  assert.strictEqual(C.visibles(s, yesser).length, s.prospectos.length);
  assert.strictEqual(C.visibles(s, bayardo).length, s.prospectos.length);

  // Strictly read-only on pipeline & admin actions (transiciones empty, all admin/create/edit/csv ops blocked)
  const p = s.prospectos[0];
  assert.deepStrictEqual(C.transiciones(yesser, p), []);
  assert.ok(!C.cambiarEstado(s, yesser, p.id, 'gestion', { comentarios: 'test' }).ok);
  assert.ok(!C.crearProspecto(s, yesser, datos({ telefono: '80001234' })).ok);
  assert.ok(!C.capturarProspectoCallCenter(s, yesser, datos({ telefono: '80001234', promotorOrigenId: 'u-pro-mga-lester' })).ok);
  assert.ok(!C.capturarCasoCallCenterDirecto(s, yesser, { nombre: 'Test', telefono: '80001234', sucursal: 'Managua' }).ok);
  assert.ok(!C.importarFilasCSV(s, yesser, [{ Cliente: 'Test CSV', Telefono: '80001234', Promotor: 'Lester De La Rocha' }]).ok);
  assert.ok(!C.adminEditarProspecto(s, yesser, p.id, { nombre: 'Cambio' }).ok);
  assert.ok(!C.guardarUsuario(s, yesser, { nombre: 'Otro', rol: 'promotor', sucursal: 'Managua' }).ok);
  assert.ok(!C.toggleUsuario(s, yesser, 'u-pro-mga-lester').ok);
  assert.ok(!C.guardarConfig(s, yesser, s.config).ok);
  assert.ok(!C.cambiarPassword(s, yesser, 'u-admin', '', 'hack123').ok);

  // Allowed: append-only supervisory note (MUST NOT reset operational SLA p.actualizado) & own password change
  const prevActualizado = p.actualizado;
  assert.ok(C.agregarNota(s, yesser, p.id, 'Seguimiento desde supervisión general.').ok);
  assert.strictEqual(p.actualizado, prevActualizado, 'supervisory note must preserve operational SLA timestamp');
  assert.ok(!C.agregarNota(s, Object.assign({}, yesser, { activo: false }), p.id, 'Inactivo').ok, 'inactive supervisor cannot add notes');
  assert.ok(C.cambiarPassword(s, bayardo, bayardo.id, 'bayardo123', 'bayardo2026').ok);
  assert.ok(C.autenticar(s, 'bayardo.betanco', 'bayardo2026').ok);

  // Non-destructive v5 migration from an existing 79-user realRosterV4 state preserves custom prospects & passwords
  const legacyV4 = fresh();
  legacyV4.usuarios = legacyV4.usuarios.filter((u) => u.rol !== 'supervisor');
  delete legacyV4.supervisorsV5;
  const admPrev = legacyV4.usuarios.find((u) => u.id === 'u-admin');
  admPrev.password = 'miClaveProduccion99';
  admPrev.passwordHash = C.hashPwd('miClaveProduccion99');
  const prospectCountBefore = legacyV4.prospectos.length;
  const upgraded = C.upgradeState(legacyV4);
  assert.strictEqual(upgraded.supervisorsV5, true);
  assert.strictEqual(upgraded.usuarios.length, 81);
  assert.ok(upgraded.usuarios.some((u) => u.username === 'yesser.garcia' && u.rol === 'supervisor'));
  assert.ok(upgraded.usuarios.some((u) => u.username === 'bayardo.betanco' && u.rol === 'supervisor'));
  assert.strictEqual(upgraded.usuarios.find((u) => u.id === 'u-admin').password, 'miClaveProduccion99');
  assert.strictEqual(upgraded.prospectos.length, prospectCountBefore);
});

test('branch filtering in metricas() and bottleneck detection in analizarSucursales()', () => {
  const s = fresh();
  s.prospectos = [];
  const proMga = U(s, 'u-pro-mga-lester');
  const proMas = U(s, 'u-pro-mas-fanny');
  const cc = U(s, 'u-cc-betsy');
  const gerMas = s.usuarios.find((u) => u.rol === 'gerente' && u.sucursal === 'Masaya');
  const gesMas = U(s, 'u-ges-mas-diego');

  try {
    // 1. Stalled carry-over lead in Managua from Oct 28 (still open in Nov)
    C.setClock(() => new Date('2026-10-28T16:00:00.000Z'));
    const pArr = C.crearProspecto(s, proMga, datos({ nombre: 'Arrastre Managua', telefono: '8111-1100', monto: 10000 })).prospecto;

    // 2. Two stalled leads in Managua in Nov (4 days old in 'pescado' -> critical bottleneck)
    C.setClock(() => new Date('2026-11-10T16:00:00.000Z'));
    const pMga1 = C.crearProspecto(s, proMga, datos({ nombre: 'Estancado Mga 1', telefono: '8111-1101', monto: 15000 })).prospecto;
    C.cambiarEstado(s, cc, pMga1.id, 'pescado', { monto: 15000, rubro: 'Pulpería', direccionVisita: 'Bolonia', comentarios: 'Listo' });
    const pMga2 = C.crearProspecto(s, proMga, datos({ nombre: 'Estancado Mga 2', telefono: '8111-1102', monto: 20000 })).prospecto;
    C.cambiarEstado(s, cc, pMga2.id, 'pescado', { monto: 20000, rubro: 'Taller', direccionVisita: 'Centro', comentarios: 'Listo' });

    // 3. Healthy fast disbursement in Masaya in Nov (2 hours ago -> saludable)
    C.setClock(() => new Date('2026-11-15T14:00:00.000Z'));
    const pMas1 = C.crearProspecto(s, proMas, datos({ nombre: 'Fluido Masaya', telefono: '8111-1103', monto: 25000 })).prospecto;
    C.cambiarEstado(s, cc, pMas1.id, 'pescado', { monto: 25000, rubro: 'Comedor', direccionVisita: 'Monimbó', comentarios: 'OK' });
    C.cambiarEstado(s, gerMas, pMas1.id, 'seguimiento', { gestorId: gesMas.id, instrucciones: 'Cerrar' });
    C.cambiarEstado(s, gesMas, pMas1.id, 'desembolsado', { monto: 25000 });

    // Evaluate on Nov 15 at 16:00 UTC (10:00 Managua)
    C.setClock(() => new Date('2026-11-15T16:00:00.000Z'));
    const rNov = C.rangoPeriodo({ tipo: 'mes', mes: '2026-11' });

    // metricas() scoped to Managua vs Masaya vs empty branch Estelí
    const mMga = C.metricas(s, { periodo: rNov, sucursal: 'Managua' });
    assert.strictEqual(mMga.sucursal, 'Managua');
    assert.strictEqual(mMga.total, 2);
    assert.strictEqual(mMga.desembolsados, 0);
    assert.strictEqual(mMga.porEstado.pescado, 2);

    const mMas = C.metricas(s, { periodo: rNov, sucursal: 'Masaya' });
    assert.strictEqual(mMas.total, 1);
    assert.strictEqual(mMas.desembolsados, 1);
    assert.strictEqual(mMas.montoColocado, 25000);

    const mEst = C.metricas(s, { periodo: rNov, sucursal: 'Estelí' });
    assert.strictEqual(mEst.total, 0);
    assert.strictEqual(mEst.desembolsados, 0);

    // analizarSucursales() identifies Managua as critical bottleneck (2 in-period + 1 carry-over stalled = 3 total active), Masaya as saludable, Estelí as sin_actividad
    const an = C.analizarSucursales(s, { periodo: rNov });
    assert.strictEqual(an.totalEstancados, 2);
    assert.strictEqual(an.totalEstancadosArrastre, 1);
    assert.strictEqual(an.totalEstancadosActivos, 3);
    assert.strictEqual(an.sucursalesConCuello, 1);
    assert.strictEqual(an.sucursales[0].sucursal, 'Managua', 'critical bottleneck branch ranked first');
    const rowMga = an.sucursales.find((x) => x.sucursal === 'Managua');
    assert.strictEqual(rowMga.salud, 'critico');
    assert.strictEqual(rowMga.estancados, 2);
    assert.strictEqual(rowMga.estancadosArrastre, 1);
    assert.strictEqual(rowMga.estancadosTotal, 3);
    assert.strictEqual(rowMga.cuelloEtapa, 'pescado');
    assert.ok(rowMga.maxHoras >= 120);
    assert.strictEqual(an.casosEstancados.length, 3, 'carry-over stalled lead is visible in detail list');
    assert.strictEqual(an.casosEstancados.find((c) => c.id === pArr.id)?.arrastre, true);

    // Supervisory note on a stalled lead MUST NOT clear the bottleneck
    const yesser = s.usuarios.find((u) => u.username === 'yesser.garcia');
    assert.ok(C.agregarNota(s, yesser, pMga1.id, '¿Por qué sigue estancado?').ok);
    const anAfterNote = C.analizarSucursales(s, { periodo: rNov, sucursal: 'Managua' });
    assert.strictEqual(anAfterNote.totalEstancadosActivos, 3, 'supervisory note keeps stalled lead visible');

    // 1st-of-month carry-over bottleneck: a branch with 0 Dec leads but stalled Nov leads is STILL flagged critico
    C.setClock(() => new Date('2026-12-01T16:00:00.000Z'));
    const rDic = C.rangoPeriodo({ tipo: 'mes', mes: '2026-12' });
    const anDic = C.analizarSucursales(s, { periodo: rDic });
    const rowMgaDic = anDic.sucursales.find((x) => x.sucursal === 'Managua');
    assert.strictEqual(rowMgaDic.captados, 0);
    assert.strictEqual(rowMgaDic.estancadosArrastre, 3);
    assert.strictEqual(rowMgaDic.estancadosTotal, 3);
    assert.strictEqual(rowMgaDic.salud, 'critico', '1st-of-month carry-over bottlenecks must stay flagged critical');
    assert.strictEqual(anDic.casosEstancados.filter((c) => c.sucursal === 'Managua' && c.arrastre).length, 3);

    // Custom high threshold (e.g. 1000h) does not falsely mark a non-stalled branch critical even if maxHoras >= 72
    const anHigh = C.analizarSucursales(s, { periodo: rDic, umbralHoras: 1000 });
    assert.strictEqual(anHigh.totalEstancadosActivos, 0);
    assert.notStrictEqual(anHigh.sucursales.find((x) => x.sucursal === 'Managua').salud, 'critico');

    // Restore Nov 15 clock for remaining assertions
    C.setClock(() => new Date('2026-11-15T16:00:00.000Z'));

    const rowMas = an.sucursales.find((x) => x.sucursal === 'Masaya');
    assert.strictEqual(rowMas.salud, 'saludable');
    assert.strictEqual(rowMas.estancados, 0);
    assert.strictEqual(rowMas.desembolsado, 1);
    assert.strictEqual(rowMas.conversion, 100);

    const rowEst = an.sucursales.find((x) => x.sucursal === 'Estelí');
    assert.strictEqual(rowEst.salud, 'sin_actividad');
    assert.strictEqual(rowEst.captados, 0);

    // Single-branch filter on analizarSucursales
    const anMas = C.analizarSucursales(s, { periodo: rNov, sucursal: 'Masaya' });
    assert.strictEqual(anMas.sucursales.length, 1);
    assert.strictEqual(anMas.totalEstancados, 0);
    assert.strictEqual(anMas.casosEstancados.length, 0);

    // Empty period yields 0 bottlenecks cleanly
    const rEmpty = C.rangoPeriodo({ tipo: 'rango', desde: '2020-01-01', hasta: '2020-01-31' });
    const anEmpty = C.analizarSucursales(s, { periodo: rEmpty });
    assert.strictEqual(anEmpty.totalEstancados, 0);
    assert.strictEqual(anEmpty.casosEstancados.length, 0);
    assert.ok(pArr.id);
  } finally {
    C.setClock(null);
  }
});

test('audit fixes: secondary phone duplicate protection, CSV thousands/negative/cédula edge cases', () => {
  const s = fresh();
  const pro1 = U(s, 'u-pro-mga-lester');
  const pro2 = U(s, 'u-pro-mas-fanny');

  // 1. Registering with identical primary and secondary phone deduplicates secondary phone cleanly
  const rSame = C.crearProspecto(s, pro1, datos({
    nombre: 'Cliente Tel Doble',
    telefono: '8910-2030',
    telefonoSecundario: '89102030',
  }));
  assert.ok(rSame.ok, rSame.error);
  assert.strictEqual(rSame.prospecto.telefonoSecundario, '');

  // 2. Registering with a secondary phone blocks another promoter from registering that secondary phone as primary or secondary
  const rWithSec = C.crearProspecto(s, pro1, datos({
    nombre: 'Cliente Con Secundario',
    telefono: '8910-3040',
    telefonoSecundario: '7710-4050',
  }));
  assert.ok(rWithSec.ok, rWithSec.error);

  const dupPrimaryVsSec = C.crearProspecto(s, pro2, datos({
    nombre: 'Intento Robo Comisión 1',
    telefono: '7710-4050',
  }));
  assert.ok(!dupPrimaryVsSec.ok, 'secondary phone must block new primary registration');
  assert.match(dupPrimaryVsSec.error, /Lester Antonio De La Rocha Rivera/);

  const dupSecVsPrimary = C.crearProspecto(s, pro2, datos({
    nombre: 'Intento Robo Comisión 2',
    telefono: '8910-9999',
    telefonoSecundario: '8910-3040',
  }));
  assert.ok(!dupSecVsPrimary.ok, 'existing primary phone must block new secondary registration');

  // 3. CSV classifier parses Latin American dot thousands ("15.000" -> 15000), rejects negative montos ("-500" -> 0), and catches invalid/duplicate cédulas
  const cl = C.clasificarFilasCSV(s, [
    { Cliente: 'María Miles Punto', Telefono: '86112233', Promotor: 'Fanny Ramírez', VALOR: '15.000', Cedula: '401-101090-0001A' },
    { Cliente: 'Pedro Misma Cedula', Telefono: '86112244', Promotor: 'Fanny Ramírez', VALOR: '-500', Cedula: '401-101090-0001A' },
    { Cliente: 'Luis Cedula Corta', Telefono: '86112255', Promotor: 'Fanny Ramírez', VALOR: '12,500', Cedula: '12345' },
  ], { recuperarEspeciales: true });

  assert.strictEqual(cl.validos.length, 1);
  assert.strictEqual(cl.validos[0].nombre, 'María Miles Punto');
  assert.strictEqual(cl.validos[0].monto, 15000);
  assert.strictEqual(cl.duplicadosDB.length, 1, 'duplicate cédula inside same CSV flagged in duplicadosDB');
  assert.strictEqual(cl.duplicadosDB[0].monto, 0, 'negative CSV monto sanitized to 0');
});

test('limpiarParaProduccion & seedDemo: clean start preserves real staff/passwords/config and demo sandbox never mutates real state', () => {
  const s = fresh();
  const admin = U(s, 'u-admin');
  const sup = U(s, 'u-sup-yesser');
  const pro = U(s, 'u-pro-mga-lester');

  // Customize a password, add a custom user, and customize a branch config before cleaning for production
  assert.ok(C.cambiarPassword(s, pro, pro.id, 'lester123', 'miClaveProd2026').ok);
  assert.ok(C.guardarUsuario(s, admin, { nombre: 'Promotora Nueva Producción', rol: 'promotor', sucursal: 'Estelí', username: 'nueva.prod', password: 'prod999' }).ok);
  const cfgCustom = JSON.parse(JSON.stringify(s.config));
  cfgCustom.estados.nuevo = 'En Cola Oficial';
  assert.ok(C.guardarConfig(s, admin, cfgCustom).ok);

  const usersBefore = s.usuarios.length;
  const prosBefore = s.prospectos.length;
  assert.ok(prosBefore >= 8);

  // Non-admin roles strictly rejected
  assert.ok(!C.limpiarParaProduccion(s, sup).ok);
  assert.ok(!C.limpiarParaProduccion(s, pro).ok);
  assert.strictEqual(s.prospectos.length, prosBefore);

  // Admin cleans for production
  const cleanRes = C.limpiarParaProduccion(s, admin);
  assert.ok(cleanRes.ok, cleanRes.error);
  assert.strictEqual(cleanRes.prospectosEliminados, prosBefore);
  assert.strictEqual(s.prospectos.length, 0, '0 prospects after clean start');
  assert.strictEqual(s.notificaciones.length, 0, '0 notifications after clean start');
  assert.strictEqual(s.usuarios.length, usersBefore, 'all real & custom collaborators preserved');
  assert.strictEqual(s.config.estados.nuevo, 'En Cola Oficial', 'custom config preserved');
  assert.ok(C.autenticar(s, 'lester.rocha', 'miClaveProd2026').ok, 'custom user password preserved');
  assert.ok(C.autenticar(s, 'nueva.prod', 'prod999').ok, 'newly added user preserved');
  assert.ok(s.auditoria.some((a) => /Producción iniciada en limpio/i.test(a.accion)), 'clean start recorded in audit');

  // upgradeState on a clean 0-prospect production state MUST keep 0 prospects (never re-seed fake leads)
  const afterUpgrade = C.upgradeState(JSON.parse(JSON.stringify(s)));
  assert.strictEqual(afterUpgrade.prospectos.length, 0, 'upgradeState must not re-inject seed prospects into clean production DB');

  // seedDemo builds a rich isolated sandbox from clean production state WITHOUT mutating s
  const demo = C.seedDemo(s);
  assert.strictEqual(demo._demo, true);
  assert.strictEqual(s.prospectos.length, 0, 'real clean state remains 100% untouched at 0 prospects');
  assert.ok(demo.prospectos.length >= 15, 'demo sandbox has rich realistic portfolio');
  C.ESTADOS.forEach((st) => assert.ok(demo.prospectos.some((p) => p.estado === st), `demo covers state ${st}`));
  assert.ok(demo.prospectos.some((p) => C.esCallCenterDirecto(p)), 'demo includes Call Center Directo cases');

  // Mutating demo state never affects real state
  const demoPro = demo.usuarios.find((u) => u.rol === 'promotor' && u.activo);
  assert.ok(C.crearProspecto(demo, demoPro, datos({ nombre: 'Solo En Demo', telefono: '8199-8877' })).ok);
  assert.strictEqual(s.prospectos.length, 0, 'real state still has 0 prospects');
});





