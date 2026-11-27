// End-to-end smoke test: drives the real UI in headless Chrome via CDP (no deps).
// Usage: node scripts/e2e.mjs   (or APP_URL=https://... node scripts/e2e.mjs)
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert';

const CHROME = process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL_APP = process.env.APP_URL || '';
const PORT = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let localSrv = null;
let targetUrl = URL_APP;
if (!targetUrl) {
  process.env.ALFATRACK_DB_MODE = process.env.ALFATRACK_DB_MODE || 'local';
  process.env.ALFATRACK_DB_FILE = join(tmpdir(), `alfatrack_e2e_${Date.now()}.json`);
  const mod = await import('../server.js');
  localSrv = mod.createServer();
  await new Promise((r) => localSrv.listen(0, '127.0.0.1', r));
  targetUrl = `http://127.0.0.1:${localSrv.address().port}/index.html`;
}
const proc = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'at-'))}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });

let ws, id = 0;
const pending = new Map();
const errors = [];
function send(method, params = {}) {
  return new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result.value;
}
async function shot(name, w, hgt, mobile) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: hgt, deviceScaleFactor: 1, mobile });
  await sleep(250);
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  mkdirSync('scripts/shots', { recursive: true });
  writeFileSync(`scripts/shots/${name}.png`, Buffer.from(data, 'base64'));
}

// in-page async helpers
const H = `
window.confirm = () => true;
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const waitFor=async(fn, timeout=8000)=>{
  const t0=Date.now();
  while(Date.now()-t0<timeout){
    const v=fn();
    if(v) return v;
    await new Promise(r=>setTimeout(r,60));
  }
  throw new Error('waitFor timeout: '+fn.toString());
};
const set=(el,v)=>{el.value=v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));};
const click=(sel,txt)=>{const el=$$(sel).find(e=>!txt||e.textContent.includes(txt)); if(!el) throw new Error('no '+sel+' '+txt); el.click(); return el;};
const loginAs=async(u,p)=>{
  if($('[data-action=logout]')) { $('[data-action=logout]').click(); await waitFor(()=>$('form[data-form=login]')); }
  const lf=$('form[data-form=login]');
  if(!lf) throw new Error('Login form not visible');
  set(lf.username,u); set(lf.password,p); lf.requestSubmit();
  await waitFor(()=>$('[data-action=logout]') && $('.who'));
  await new Promise(r=>setTimeout(r,80));
};
const cardOf=n=>$$('#app .card, #app tr, #app .kanban-card').find(c=>c.textContent.includes(n));
const toasts=()=>$$('#toasts .toast').map(t=>t.textContent);
`;

try {
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page'); } catch { await sleep(200); }
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value || a.description).join(' '));
  });
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: targetUrl }); await sleep(1200);
  await ev(`localStorage.clear(); location.reload();`).catch(() => {}); await sleep(1200);

  // auto-accept confirm dialogs
  ws.addEventListener('message', (m) => { const d = JSON.parse(m.data); if (d.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); });

  await shot('01-login-clean', 390, 844, true);

  // 0. Clean login screen: no credentials leaked, password toggle preserves input
  let r = await ev(H + `
    const lf = $('form[data-form=login]');
    set(lf.username, 'admin');
    set(lf.password, 'secret123');
    const toggleBtn = $('[data-action=toggle-login-pwd]');
    toggleBtn.click();
    const preservedAfterShow = lf.username.value === 'admin' && lf.password.value === 'secret123' && lf.password.type === 'text';
    toggleBtn.click();
    const preservedAfterHide = lf.username.value === 'admin' && lf.password.value === 'secret123' && lf.password.type === 'password';
    set(lf.username, '');
    set(lf.password, '');
    return {
      hasLoginForm: !!lf,
      hasSelRol: !!$('#sel-rol'),
      hasSelUser: !!$('#sel-user'),
      hasQuickLogin: !!$('[data-action=quick-login]'),
      hasCredTable: $$('.login-wrap table').length,
      preservedAfterShow,
      preservedAfterHide,
      bodyTxt: document.body.textContent,
    };`);
  assert.ok(r.hasLoginForm && !r.hasSelRol && !r.hasSelUser && !r.hasQuickLogin && r.hasCredTable === 0 && r.preservedAfterShow && r.preservedAfterHide, JSON.stringify(r));
  assert.ok(!/admin123|Directorio Oficial de Usuarios/i.test(r.bodyTxt), 'No credentials leaked on login screen');

  // 1. Official Promotor (fanny.ramirez) logs in: signed token, live phone formatting, live /api/check-dup disables submit, registers prospect, promoter search bar works without focus loss
  r = await ev(H + `
    await loginAs('fanny.ramirez', 'fanny123');
    const tok = localStorage.getItem('alfatrack_token') || '';
    const hasMobileNav = !!$('.mobile-nav');
    const hasFab = !!$('.fab');
    click('.tabs button','Registrar');
    const f=$('form[data-form=nuevo]');
    set(f.nombre,'Prueba E2E Cliente');
    set(f.telefono,'88451122');
    const formattedTel = f.telefono.value;
    const telStatus = $('#tel-status')?.textContent;
    await waitFor(() => !$('#dup-alert').hidden && $('#dup-alert').textContent.includes('Lester Antonio De La Rocha Rivera'));
    const dupShown = $('#dup-alert').textContent;
    const submitDisabledOnDup = f.querySelector('button[type=submit]').disabled;
    set(f.telefono,'82223333');
    await waitFor(() => $('#dup-alert').hidden && !f.querySelector('button[type=submit]').disabled);
    const dupCleared = $('#dup-alert').hidden;
    set(f.negocio,'Taller'); set(f.monto,'12000'); f.requestSubmit();
    await waitFor(() => !!cardOf('Prueba E2E Cliente'));
    // Test Promoter search bar without focus loss
    const ps = $('[data-input=pro-search]');
    ps.focus();
    set(ps, 'Prueba E2E');
    const focusKept = document.activeElement === ps;
    const foundBySearch = !!cardOf('Prueba E2E Cliente');
    set(ps, '');
    return {
      signedTok: tok.startsWith('at_tok_') && tok.includes('.'),
      hasMobileNav, hasFab, formattedTel, telStatus, dupShown, submitDisabledOnDup, dupCleared,
      focusKept, foundBySearch, card: !!cardOf('Prueba E2E Cliente'), t: toasts()
    };`);
  assert.ok(r.signedTok && r.hasMobileNav && r.hasFab, JSON.stringify(r));
  assert.strictEqual(r.formattedTel, '8845-1122');
  assert.match(r.telStatus, /8 dígitos/);
  assert.match(r.dupShown, /Lester Antonio De La Rocha Rivera/);
  assert.ok(r.submitDisabledOnDup && r.dupCleared && r.focusKept && r.foundBySearch && r.card, JSON.stringify(r));
  await shot('01-promotor-mobile', 390, 844, true);

  // 2. Call Center (betsy.ruiz): View Switcher (Tabla / Kanban with C$ totals & SLA badges) + qualify to pescado
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  r = await ev(H + `
    await loginAs('betsy.ruiz', 'betsy123');
    // Switch to Kanban board and verify pipeline columns + totals + SLA badges
    click('[data-action=view-mode]', 'Kanban');
    const kanbanCols = $$('.kanban-col').length;
    const kanbanHasTotals = $$('.kanban-total').every(el => el.textContent.includes('C$'));
    const hasSlaBadge = $$('.sla').length > 0;
    // Switch back to Tabla and qualify prospect
    click('[data-action=view-mode]', 'Tabla');
    const row = cardOf('Prueba E2E Cliente');
    row.querySelector('[data-action=estado]').click();
    const f=$('form[data-form=estado]'); set(f.estado,'pescado');
    const visible=getComputedStyle(f.querySelector('.only-pescado')).display!=='none';
    set(f.comentarios_pescado,'Cumple requisitos'); set(f.direccionVisita,'Masaya centro'); f.requestSubmit();
    await waitFor(() => !$('.modal') && cardOf('Prueba E2E Cliente')?.textContent.includes('Pescado'));
    return { kanbanCols, kanbanHasTotals, hasSlaBadge, visible, badge: cardOf('Prueba E2E Cliente').textContent, t: toasts() };`);
  assert.ok(r.kanbanCols === 6 && r.kanbanHasTotals && r.hasSlaBadge && r.visible, JSON.stringify(r));
  assert.match(r.badge, /Pescado/);
  assert.ok(r.t.some((x) => /Se notificó a: .*Fanny Del Carmen Ramírez López/.test(x) && /Mary Cruz Cruz Matute/.test(x)), JSON.stringify(r.t));
  await shot('03-cc-desktop', 1280, 900, false);

  // 3. Promotor (fanny.ramirez) logs in and sees bell + notification toast
  r = await ev(H + `
    await loginAs('fanny.ramirez', 'fanny123');
    return { count: $('.bell .count')?.textContent, t: toasts() };`);
  assert.ok(Number(r.count) >= 1, JSON.stringify(r));
  assert.ok(r.t.some((x) => x.includes('¡Atención! Call Center ya calificó a tu cliente Prueba E2E Cliente y fue enviado a tu Gerente de Sucursal')), JSON.stringify(r.t));
  await shot('04-promotor-toast', 390, 844, true);

  // 4. Gerente Masaya (Mary Cruz Cruz Matute) assigns follow-up with Oficial/Gestor (Diego Armando Mendoza Ugarte)
  r = await ev(H + `
    await loginAs('gerente.masaya', 'masaya123');
    const c=cardOf('Prueba E2E Cliente'); const seal=c.textContent.includes('PROPIEDAD DE PROMOTOR: Fanny Del Carmen Ramírez López');
    c.querySelector('[data-pre=seguimiento]').click();
    const f=$('form[data-form=estado]'); set(f.gestorId,'u-ges-mas-diego'); set(f.instrucciones,'Visitar el lunes'); f.requestSubmit();
    await waitFor(() => !$('.modal'));
    click('.tabs button','En seguimiento');
    await waitFor(() => !!cardOf('Prueba E2E Cliente'));
    return { seal, ok: !!cardOf('Prueba E2E Cliente'), txt: cardOf('Prueba E2E Cliente')?.textContent };`);
  assert.ok(r.seal && r.ok && /Diego Armando Mendoza Ugarte/.test(r.txt) && /Visitar el lunes/.test(r.txt), JSON.stringify(r));
  await shot('05-gerente', 390, 844, true);

  // 5. Oficial/Gestor (diego.mendoza) closes case -> Slide-Over Detail Drawer shows 4 timeline steps
  r = await ev(H + `
    await loginAs('diego.mendoza', 'diego123');
    cardOf('Prueba E2E Cliente').querySelector('[data-pre=desembolsado]').click();
    $('form[data-form=estado]').requestSubmit();
    await waitFor(() => !$('.modal'));
    click('.tabs button','Historial');
    cardOf('Prueba E2E Cliente').querySelector('[data-action=ver]').click();
    return { isDrawer: !!$('.modal.drawer'), steps: $$('.modal .timeline li').length };`);
  assert.ok(r.isDrawer && r.steps === 4, JSON.stringify(r));
  await shot('06-drawer-timeline', 1280, 900, false);

  // 6. Admin: tabs, user search without focus loss, dark mode, sound prefs modal, origin lock, config edit
  r = await ev(H + `
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    await loginAs('admin', 'admin123');
    // Toggle dark mode and verify persistence
    click('[data-action=toggle-theme]');
    const darkOn = document.documentElement.dataset.theme === 'dark';
    click('[data-action=toggle-theme]');
    const lightBack = !document.documentElement.dataset.theme;
    // Open sound prefs modal and test sound cue
    click('[data-action=sound-prefs]');
    const hasSoundModal = !!$('[data-action=test-sound]');
    $('[data-action=test-sound]')?.click();
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    // Verify tabs + user search without focus loss
    const out = { darkOn, lightBack, hasSoundModal };
    for (const t of ['Métricas','Prospectos','Usuarios','Configuración','Auditoría']) { click('.tabs button',t); out[t]=$('#app').textContent.length; }
    click('.tabs button','Configuración');
    const f=$('form[data-form=config]'); f.estado_nuevo.value='Nuevo (Cola CC)'; f.requestSubmit();
    await waitFor(() => toasts().some(x => x.includes('Configuración guardada')));
    click('.tabs button','Prospectos');
    out.label=$('#app').textContent.includes('Nuevo (Cola CC)');
    cardOf('Prueba E2E Cliente').querySelector('[data-action=editar]').click();
    out.lock=$('.modal').textContent.includes('Candado de Origen');
    const e=$('form[data-form=editar]'); set(e.nombre,'Prueba E2E Editado'); e.requestSubmit();
    await waitFor(() => !$('.modal') && !!cardOf('Prueba E2E Editado'));
    out.edited=!!cardOf('Prueba E2E Editado');
    click('.tabs button','Usuarios');
    const us = $('[data-input=user-search]');
    us.focus(); set(us, 'fanny');
    out.userSearchKeptFocus = document.activeElement === us && $('#users-tbody').textContent.includes('fanny.ramirez');
    set(us, '');
    click('[data-action=usuario]','Nuevo usuario');
    const u=$('form[data-form=usuario]'); set(u.nombre,'Promotor Nuevo'); set(u.sucursal,'León'); u.requestSubmit();
    await waitFor(() => !$('.modal') && $('#app').textContent.includes('Promotor Nuevo'));
    out.user=$('#app').textContent.includes('Promotor Nuevo');
    click('.tabs button','Métricas');
    return out;`);
  assert.ok(r.darkOn && r.lightBack && r.hasSoundModal && r.label && r.lock && r.edited && r.userSearchKeptFocus && r.user, JSON.stringify(r));
  await shot('07-admin-desktop', 1280, 900, false);

  // 7. Admin DB Manager: real HTTP 400 SQL error displayed (no silent fake fallback!) + valid SELECT + CSV Depurador
  r = await ev(H + `
    click('.tabs button', 'Base de Datos');
    click('[data-action=db-ver-tabla]', 'Explorar tabla');
    await waitFor(() => $('#app').textContent.includes('Explorador de Tabla SQL'));
    const hasTable = true;
    // Test invalid/destructive SQL displays real server error
    const sqlForm = $('form[data-form=db-sql]');
    set(sqlForm.sql, 'DROP TABLE alfatrack_usuarios');
    sqlForm.requestSubmit();
    await waitFor(() => $('#app .alert')?.textContent.includes('lectura'));
    const realSqlError = $('#app .alert').textContent;
    // Test valid SELECT
    const sqlForm2 = $('form[data-form=db-sql]');
    set(sqlForm2.sql, 'SELECT username, rol, sucursal FROM alfatrack_usuarios LIMIT 5');
    sqlForm2.requestSubmit();
    await waitFor(() => $('#app').textContent.includes('Consulta ejecutada'));
    const hasSqlRes = true;
    // CSV Depurador layout + import via /api/mutate
    click('.tabs button', 'Depurador CSV');
    const hasStyledCsvTa = !!$('.csv-textarea');
    click('[data-action=csv-ejemplo]');
    const beforeCount = $$('#app table tbody tr').length;
    click('[data-action=csv-importar]');
    await waitFor(() => toasts().some(x => x.includes('importaron')));
    return { hasTable, realSqlError, hasSqlRes, hasStyledCsvTa, beforeCount };`);
  assert.ok(r.hasTable && /lectura/i.test(r.realSqlError) && r.hasSqlRes && r.hasStyledCsvTa && r.beforeCount >= 2, JSON.stringify(r));
  await shot('08-admin-db-manager', 1280, 900, false);

  // 8. Official real promoters (Yeiling Pérez, Araceli Juárez, Claudia Suazo) see their imported prospects
  r = await ev(H + `
    await loginAs('yeiling.perez', 'yeiling123');
    const seesBismarck = !!cardOf('Bismarck José López');
    const whoYeiling = $('.who')?.textContent;
    await loginAs('araceli.juarez', 'araceli123');
    const whoAraceli = $('.who')?.textContent;
    await loginAs('claudia.suazo', 'claudia123');
    const seesImported = !!cardOf('Elizabeth Lopez');
    return { seesBismarck, whoYeiling, whoAraceli, seesImported, who: $('.who')?.textContent };`);
  assert.ok(r.seesBismarck && /Yeiling Patricia Pérez Muñoz/.test(r.whoYeiling) && /Araceli De Jesús Juárez/.test(r.whoAraceli) && r.seesImported && /Claudia Cecilia Suazo Muñoz/.test(r.who), JSON.stringify(r));
  await shot('09-promotora-claudia', 390, 844, true);

  // 9. Direct /turso route opens DB Manager for Admin
  const tursoUrl = targetUrl.replace(/\/index\.html$/, '').replace(/\/+$/, '') + '/turso';
  await send('Page.navigate', { url: tursoUrl }); await sleep(1000);
  r = await ev(H + `
    await loginAs('admin', 'admin123');
    await waitFor(() => $('#app').textContent.includes('Gestor de Base de Datos en la Nube'));
    return {
      title: $('#app').textContent.includes('Gestor de Base de Datos en la Nube'),
      noRawTursoError: !document.body.textContent.includes('empty JWT token'),
    };`);
  assert.ok(r.title && r.noRawTursoError, JSON.stringify(r));

  // 10. Unified Call Center Directo -> Branch Manager Distribution -> Assigned Promoter Note -> Admin Traceability Metrics
  await send('Page.navigate', { url: targetUrl }); await sleep(900);
  r = await ev(H + `
    // 10a. Call Center (betsy.ruiz) registers a Directo a Gerencia lead (no street promoter)
    await loginAs('betsy.ruiz', 'betsy123');
    click('.tabs button', 'Captura Call Center');
    const fc = $('form[data-form=captura-cc-directo]');
    if (!fc) throw new Error('Directo form not shown by default');
    set(fc.sucursal, 'Managua');
    const autoEmail = fc.emailGerente.value;
    set(fc.nombre, 'Cliente Directo CC E2E');
    set(fc.telefono, '83334455');
    set(fc.monto, '22000');
    set(fc.negocio, 'Pulpería');
    set(fc.direccion, 'Managua, barrio Bolonia');
    set(fc.notas, 'Interesada vía Facebook');
    fc.requestSubmit();
    await waitFor(() => !!cardOf('Cliente Directo CC E2E'));

    // 10b. Gerente Managua (Claudia Lorena Cano García) sees Directo case, filters by Directo Call Center, distributes to Lester + Jamilton
    await loginAs('gerente.managua', 'managua123');
    click('[data-action=ger-origen][data-val=callcenter_directo]');
    const gc = cardOf('Cliente Directo CC E2E');
    if (!gc) throw new Error('Gerente Managua did not see Directo CC case');
    const hasCCSeal = gc.textContent.includes('CASO DIRECTO CALL CENTER');
    gc.querySelector('[data-pre=seguimiento]').click();
    const fe = $('form[data-form=estado]');
    set(fe.asignadoPromotorId, 'u-pro-mga-lester');
    set(fe.gestorId, 'u-ges-mga-jamilton');
    set(fe.instrucciones, 'Lester y Jamilton coordinar visita hoy.');
    fe.requestSubmit();
    await waitFor(() => !$('.modal'));

    // 10c. Assigned promoter (lester.rocha) sees distributed CC Directo case and adds follow-up note
    await loginAs('lester.rocha', 'lester123');
    const pc = cardOf('Cliente Directo CC E2E');
    if (!pc) throw new Error('Assigned promoter did not see distributed CC Directo case');
    pc.querySelector('[data-action=ver]').click();
    const fn = $('form[data-form=nota]');
    set(fn.texto, 'Cliente contactada, visita confirmada 3pm.');
    fn.requestSubmit();
    await waitFor(() => $('.modal .timeline').textContent.includes('visita confirmada 3pm'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    // 10d. Admin sees Call Center Directo traceability section in Métricas
    await loginAs('admin', 'admin123');
    click('.tabs button', 'Métricas');
    const hasCCMetrics = $('#app').textContent.includes('Trazabilidad Call Center Directo') && $('#app').textContent.includes('Betsy Mabell Ruíz Herrera');
    return { autoEmail, hasCCSeal, hasCCMetrics };`);
  assert.strictEqual(r.autoEmail, 'gerentemanaguabolonia@gmail.com');
  assert.ok(r.hasCCSeal && r.hasCCMetrics, JSON.stringify(r));

  // 11. Monthly / Weekly / Daily Period Control & Date/Quantity Metrics across all 5 roles (calendar-agnostic + dark/mobile layout)
  r = await ev(H + `
    // 11a. Admin Métricas: defaults to Este mes (Mes actual), toggles Día/Semana/Mes, verifies bar track alignment, month dropdown, Ver mes, CSV export & carry-over chip
    const adminDefaultMes = !!$('.period-bar') && $('.period-badge')?.textContent.includes('Mes actual') && $('#app').textContent.includes('Corte limpio cada 1° del mes');
    click('[data-action=periodo-gran][data-val=semana]');
    const granSemanaOk = $('.view-switch button.on')?.textContent.includes('Semana') && $('#app').textContent.includes('Semana a Semana');
    click('[data-action=periodo-gran][data-val=mes]');
    const granMesOk = $('#app').textContent.includes('Mes a Mes');
    click('[data-action=periodo-gran][data-val=dia]');
    const granDiaOk = $('#app').textContent.includes('Día a Día') && $$('.chart-row').length > 0;
    const trackWidths = $$('.chart-tracks').map(el => Math.round(el.getBoundingClientRect().width));
    const barsAlignedDesktop = trackWidths.length > 0 && Math.max(...trackWidths) - Math.min(...trackWidths) <= 1;

    // CSV export button works cleanly
    click('[data-action=exportar-metricas-csv]');
    const csvToastOk = toasts().some(t => t.includes('Métricas CSV'));

    // Switching to Hoy exposes carry-over chip (seed has leads from prior days) & clicking it opens Histórico
    click('[data-action=periodo-tipo][data-val=hoy]');
    const hoyOk = $('.period-badge')?.textContent.includes('Hoy');
    const carryBtn = $('.period-carry');
    const carryChipVisible = !!carryBtn;
    if (carryBtn) carryBtn.click();
    const carryToTodoOk = $('.period-badge')?.textContent.includes('Histórico completo');
    const todoTotal = Number($('.kpis .kpi b')?.textContent || '0');

    // Ver mes button in Control Histórico Mes a Mes jumps directly to that month
    const verMesBtn = $('[data-action=periodo-ir-mes]');
    const verMesTarget = verMesBtn?.dataset.val || '';
    if (verMesBtn) verMesBtn.click();
    const verMesOk = !!verMesTarget && $('[data-change=periodo-mes]')?.value === verMesTarget;

    // Month <select> dropdown selects another month and switches cleanly
    const selMes = $('[data-change=periodo-mes]');
    const optPrev = [...selMes.options].find(o => o.value && o.value !== verMesTarget);
    let selectMesOk = false;
    if (optPrev) {
      set(selMes, optPrev.value);
      selectMesOk = $('[data-change=periodo-mes]')?.value === optPrev.value;
    }

    // Calendar-agnostic empty range isolation (Jan 2020 must be 0 cleanly)
    click('[data-action=periodo-tipo][data-val=rango]');
    const rangoPickersOk = !!$('[data-change=periodo-desde]') && !!$('[data-change=periodo-hasta]');
    set($('[data-change=periodo-desde]'), '2020-01-01');
    set($('[data-change=periodo-hasta]'), '2020-01-31');
    const emptyRangeZero = Number($('.kpis .kpi b')?.textContent || '-1') === 0 && $('#app').textContent.includes('inicia limpio en 0');

    // Verify no stale desde leaks when switching Rango -> Hoy -> changing hasta in Prospectos filtrosHTML, and limpiar-filtros preserves mes_anterior
    click('[data-action=periodo-tipo][data-val=hoy]');
    const hoyStr = $('.period-badge')?.textContent || '';
    click('.tabs button', 'Prospectos');
    const filtForm = $('form[data-form=filtros]');
    const hoyDesdeVal = filtForm.desde.value;
    set(filtForm.hasta, hoyDesdeVal);
    const noStaleDesde = $('form[data-form=filtros]')?.desde.value === hoyDesdeVal;
    click('[data-action=periodo-tipo][data-val=mes_anterior]');
    const prevBadge = $('.period-badge')?.textContent || '';
    set($('form[data-form=filtros]').sucursal, 'Managua');
    click('[data-action=limpiar-filtros]');
    const limpiarPreservedMonth = $('.period-badge')?.textContent === prevBadge && $('form[data-form=filtros]').sucursal.value === '';

    click('.tabs button', 'Métricas');
    click('[data-action=periodo-tipo][data-val=mes]');
    const curMonthTotal = Number($('.kpis .kpi b')?.textContent || '0');
    const countsConsistent = curMonthTotal >= 1 && curMonthTotal <= todoTotal;

    // 11b. Promotor (fanny.ramirez): Period Bar + Mis Métricas tab + empty custom range isolation
    await loginAs('fanny.ramirez', 'fanny123');
    click('.tabs button', 'Mis Métricas');
    const proHasMetrics = !!$('.period-bar') && $('#app').textContent.includes('Mis Métricas por Fecha y Cantidades') && $('#app').textContent.includes('Control Histórico Mes a Mes');
    const proCurPositive = Number($('.kpis .kpi b')?.textContent || '0') >= 1;
    click('[data-action=periodo-tipo][data-val=rango]');
    set($('[data-change=periodo-desde]'), '2020-01-01');
    set($('[data-change=periodo-hasta]'), '2020-01-31');
    const proEmptyRangeZero = Number($('.kpis .kpi b')?.textContent || '-1') === 0;
    click('[data-action=periodo-tipo][data-val=mes]');

    // 11c. Call Center (betsy.ruiz): Period Bar + Métricas CC tab + Agent Productivity table
    await loginAs('betsy.ruiz', 'betsy123');
    click('.tabs button', 'Métricas CC');
    const ccHasMetrics = !!$('.period-bar') && $('#app').textContent.includes('Métricas Call Center por Fecha') && $('#app').textContent.includes('Productividad por Agente Call Center') && $('#app').textContent.includes('Betsy Mabell Ruíz Herrera');

    // 11d. Gestor (diego.mendoza): Period Bar + Mis Métricas tab
    await loginAs('diego.mendoza', 'diego123');
    click('.tabs button', 'Mis Métricas');
    const gesHasMetrics = !!$('.period-bar') && $('#app').textContent.includes('Mis Métricas de Evaluación y Cierre') && $('#app').textContent.includes('Control Histórico Mes a Mes');

    // 11e. Gerente Masaya (gerente.masaya): Period Bar + Métricas tab
    await loginAs('gerente.masaya', 'masaya123');
    click('.tabs button', 'Métricas');
    const gerHasMetrics = !!$('.period-bar') && $('#app').textContent.includes('Embudo Sucursal Masaya') && $('#app').textContent.includes('Métricas por Fecha — Sucursal Masaya');
    return {
      adminDefaultMes, granSemanaOk, granMesOk, granDiaOk, barsAlignedDesktop, csvToastOk,
      hoyOk, carryChipVisible, carryToTodoOk, verMesOk, selectMesOk, rangoPickersOk,
      emptyRangeZero, noStaleDesde, limpiarPreservedMonth, countsConsistent,
      proHasMetrics, proCurPositive, proEmptyRangeZero, ccHasMetrics, gesHasMetrics, gerHasMetrics,
    };`);
  assert.ok(
    r.adminDefaultMes && r.granSemanaOk && r.granMesOk && r.granDiaOk && r.barsAlignedDesktop && r.csvToastOk &&
    r.hoyOk && r.carryChipVisible && r.carryToTodoOk && r.verMesOk && r.selectMesOk && r.rangoPickersOk &&
    r.emptyRangeZero && r.noStaleDesde && r.limpiarPreservedMonth && r.countsConsistent &&
    r.proHasMetrics && r.proCurPositive && r.proEmptyRangeZero && r.ccHasMetrics && r.gesHasMetrics && r.gerHasMetrics,
    JSON.stringify(r)
  );
  await shot('10-period-metrics', 1280, 900, false);

  // 11f. Mobile 390px + Dark Mode verification on Period Bar & Date/Quantity Bar Chart (zero horizontal overflow)
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(200);
  r = await ev(H + `
    if (document.documentElement.dataset.theme !== 'dark') click('[data-action=toggle-theme]');
    const isDark = document.documentElement.dataset.theme === 'dark';
    const noHorizOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1;
    const minTrackW = Math.min(...$$('.chart-tracks').map(el => Math.round(el.getBoundingClientRect().width)));
    return { isDark, noHorizOverflow, minTrackW };`);
  assert.ok(r.isDark && r.noHorizOverflow && r.minTrackW >= 180, JSON.stringify(r));
  await shot('11-period-metrics-dark-mobile', 390, 844, true);
  await ev(H + `if (document.documentElement.dataset.theme === 'dark') click('[data-action=toggle-theme]');`);

  // 12. Admin General branch filter & bottleneck visibility in Métricas + jump to Prospectos filtered by branch
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  r = await ev(H + `
    await loginAs('admin', 'admin123');
    click('.tabs button', 'Métricas');
    click('[data-action=periodo-tipo][data-val=todo]');
    const hasBranchBar = !!$('.branch-bar') && !!$('[data-change=metrica-sucursal]');
    const hasBottleneckPanel = $('#app').textContent.includes('Rendimiento y Cuellos de Botella por Sucursal');
    const allTotal = Number($('.kpis .kpi b')?.textContent || '0');
    // Filter by Managua via branch chip
    click('.branch-chips button', 'Managua');
    const mgaTotal = Number($('.kpis .kpi b')?.textContent || '0');
    const mgaTitleOk = $('#app').textContent.includes('Avance por Fecha — Sucursal Managua') && $('[data-change=metrica-sucursal]')?.value === 'Managua';
    // Export branch CSV
    click('[data-action=exportar-metricas-csv]');
    const csvMgaToast = toasts().some(t => t.includes('Managua'));
    // Plant a stale sub-filter in Prospectos, then verify jump from Métricas clears stale filters and scopes cleanly to Managua
    click('.tabs button', 'Prospectos');
    set($('form[data-form=filtros]')?.estado, 'desembolsado');
    click('.tabs button', 'Métricas');
    click('.branch-chips button', 'Managua');
    // Jump directly to Prospectos filtered by Managua
    click('[data-action=ir-prospectos-sucursal]');
    const jumpedToProspectos = $('form[data-form=filtros]')?.sucursal.value === 'Managua' && $('form[data-form=filtros]')?.estado.value === '' && $('#app').textContent.includes('Pipeline — Sucursal Managua');
    // Switch back to Métricas and reset to Todas
    click('.tabs button', 'Métricas');
    click('.branch-chips button', 'Todas');
    const resetTotal = Number($('.kpis .kpi b')?.textContent || '0');
    return { hasBranchBar, hasBottleneckPanel, allTotal, mgaTotal, mgaTitleOk, csvMgaToast, jumpedToProspectos, resetOk: resetTotal === allTotal && mgaTotal > 0 && mgaTotal < allTotal };`);
  assert.ok(r.hasBranchBar && r.hasBottleneckPanel && r.mgaTitleOk && r.csvMgaToast && r.jumpedToProspectos && r.resetOk, JSON.stringify(r));

  // 13. Supervisor General role (Yesser & Bayardo): ONLY Métricas + Prospectos across all branches, read-only cards, bottlenecks visible, /turso blocked, mobile 390px + dark mode clean
  r = await ev(H + `
    await loginAs('yesser.garcia', 'yesser123');
    const whoYesser = $('.who')?.textContent || '';
    const tabLabels = $$('.tabs button').map(b => b.textContent.trim());
    const onlyTwoTabs = tabLabels.length === 2 && tabLabels[0].includes('Métricas') && tabLabels[1].includes('Prospectos');
    const noAdminTabs = !tabLabels.some(t => /Usuarios|Base de Datos|Configuración|Auditoría|Depurador/i.test(t));
    click('[data-action=periodo-tipo][data-val=todo]');
    const seesBranchTable = $('#app').textContent.includes('Rendimiento y Cuellos de Botella por Sucursal') && $('#app').textContent.includes('Managua') && $('#app').textContent.includes('Masaya');
    const seesBottlenecks = $('#app').textContent.includes('Casos Estancados') || $('#app').textContent.includes('Flujo saludable');
    // Filter by Masaya via select dropdown
    set($('[data-change=metrica-sucursal]'), 'Masaya');
    const supMasayaOk = $('#app').textContent.includes('Avance por Fecha — Sucursal Masaya');
    // Switch to Prospectos tab: sees all branches, ZERO edit/change-state buttons, can open Historial drawer & add supervisory note
    click('.tabs button', 'Prospectos');
    const supProspectRows = $$('#app table tbody tr').length;
    const noEditBtn = !$('[data-action=editar]');
    const noStateBtn = !$('[data-action=estado]');
    $('[data-action=ver]')?.click();
    await waitFor(() => !!$('.modal.drawer'));
    const slaBefore = $('.modal.drawer .sla')?.textContent || '';
    const nf = $('form[data-form=nota]');
    set(nf.texto, 'Revisado por Yesser desde Supervisión General.');
    nf.requestSubmit();
    await waitFor(() => $('.modal .timeline')?.textContent.includes('Revisado por Yesser'));
    const slaAfter = $('.modal.drawer .sla')?.textContent || '';
    const slaPreserved = slaBefore === slaAfter;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    // Also verify Bayardo logs in cleanly with same 2-tab supervisor interface & mi-clave requires current password
    await loginAs('bayardo.betanco', 'bayardo123');
    const whoBayardo = $('.who')?.textContent || '';
    const bayardoTwoTabs = $$('.tabs button').length === 2;
    click('[data-action=mi-clave]');
    await waitFor(() => !!$('form[data-form=mi-clave]'));
    const miClaveRequiresCurrent = !!$('form[data-form=mi-clave] input[name=passwordActual][required]');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    return {
      whoYesserOk: /Supervisor General/.test(whoYesser) && /Yesser Iván García González/.test(whoYesser),
      whoBayardoOk: /Supervisor General/.test(whoBayardo) && /Bayardo Francisco Betanco Morales/.test(whoBayardo),
      onlyTwoTabs, noAdminTabs, seesBranchTable, seesBottlenecks, supMasayaOk,
      supProspectRows, noEditBtn, noStateBtn, slaPreserved, bayardoTwoTabs, miClaveRequiresCurrent,
    };`);
  assert.ok(
    r.whoYesserOk && r.whoBayardoOk && r.onlyTwoTabs && r.noAdminTabs &&
    r.seesBranchTable && r.seesBottlenecks && r.supMasayaOk &&
    r.supProspectRows >= 5 && r.noEditBtn && r.noStateBtn && r.slaPreserved && r.bayardoTwoTabs && r.miClaveRequiresCurrent,
    JSON.stringify(r)
  );
  await shot('12-supervisor-desktop', 1280, 900, false);

  // Verify Supervisor visiting /turso does NOT see Database Manager, and mobile 390px + dark mode has zero overflow
  await send('Page.navigate', { url: tursoUrl }); await sleep(900);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(200);
  r = await ev(H + `
    if (document.documentElement.dataset.theme !== 'dark') click('[data-action=toggle-theme]');
    const noDbManager = !$('#app').textContent.includes('Gestor de Base de Datos en la Nube') && !$('#app').textContent.includes('Consola SQL');
    const supMobileTabs = $$('.mobile-nav button').length === 2;
    const noHorizOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1;
    return { noDbManager, supMobileTabs, noHorizOverflow };`);
  assert.ok(r.noDbManager && r.supMobileTabs && r.noHorizOverflow, JSON.stringify(r));
  await shot('13-supervisor-mobile-dark', 390, 844, true);
  await ev(H + `if (document.documentElement.dataset.theme === 'dark') click('[data-action=toggle-theme]');`);

  // 14. Production Clean-Start (Empezar en Limpio) + Isolated DEV Demo Sandbox (multi-role, live simulator, 0 writes to real DB, mobile/dark check, backup restore)
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: targetUrl }); await sleep(900);
  r = await ev(H + `
    await loginAs('admin', 'admin123');
    const hasCmdBar = !!$('.admin-cmd-bar') && !!$('[data-action=modal-produccion]') && !!$('[data-action=demo-toggle]');
    const hasTopDevBtn = !!$('.top-dev-btn');

    // 14a. Open Empezar en Limpio modal, verify confirmation safety gate, and execute clean start
    click('[data-action=modal-produccion]');
    await waitFor(() => !!$('form[data-form=produccion-limpia]'));
    const fProd = $('form[data-form=produccion-limpia]');
    const disabledInitially = fProd.querySelector('#btn-confirm-prod').disabled === true;
    set(fProd.confirmacion, 'NO');
    const disabledWrongWord = fProd.querySelector('#btn-confirm-prod').disabled === true;
    set(fProd.confirmacion, 'producción');
    const enabledRightWord = fProd.querySelector('#btn-confirm-prod').disabled === false;
    fProd.requestSubmit();
    await waitFor(() => !$('.modal') && $('.admin-cmd-bar')?.textContent.includes('PRODUCCIÓN EN LIMPIO'));

    // Verify 0 prospects, empty SQL explorer message, no dead # link in Auditoría, and auto-backup created
    click('.tabs button', 'Base de Datos');
    await waitFor(() => $('#app').textContent.includes('Auto-respaldo previo a Inicio en Limpio'));
    const prosBtn = $$('[data-action=db-ver-tabla]').find(b => b.dataset.table === 'alfatrack_prospectos');
    prosBtn.click();
    await waitFor(() => $('#app').textContent.includes('Esta tabla está limpia (0 registros)'));
    const emptyTableClean = true;

    click('.tabs button', 'Auditoría');
    const hashBefore = location.hash;
    const noDeadHashLinks = $$('#app .timeline a[href="#"]').length === 0;

    // 14b. Activate DEV Demo Sandbox while real DB is at 0 prospects
    click('[data-action=demo-toggle]');
    await waitFor(() => !!$('.demo-dock-wrap'));
    click('[data-action=periodo-tipo][data-val=todo]');
    const demoProsCount = Number($('.kpis .kpi b')?.textContent || '0');

    // Switch across all 6 roles inside Demo Sandbox + simulate live case + create demo prospect
    const rolesVisited = [];
    for (const rk of ['promotor', 'callcenter', 'gerente', 'gestor', 'supervisor', 'admin']) {
      $('.demo-role-pill[data-val="' + rk + '"]').click();
      rolesVisited.push($('.who')?.textContent || '');
    }
    // Simulate a live case as Call Center & register a lead as Promotor inside Sandbox
    $('.demo-role-pill[data-val="callcenter"]').click();
    click('[data-action=demo-simular]');
    $('.demo-role-pill[data-val="promotor"]').click();
    click('.tabs button', 'Registrar');
    const fNewDemo = $('form[data-form=nuevo]');
    set(fNewDemo.nombre, 'Cliente Exclusivo Sandbox Demo');
    set(fNewDemo.telefono, '89445566');
    set(fNewDemo.monto, '19000');
    set(fNewDemo.negocio, 'Pulpería');
    fNewDemo.requestSubmit();
    await waitFor(() => !!cardOf('Cliente Exclusivo Sandbox Demo'));
    const createdInDemo = true;

    // Create a temporary Demo user, switch to it in the Demo Dock selector, and click Reiniciar Demo
    // (must fall back to active Demo Admin cleanly without kicking out to Login screen)
    $('.demo-role-pill[data-val="admin"]').click();
    click('.tabs button', 'Usuarios');
    click('[data-action=usuario]', 'Nuevo usuario');
    const fDemoUsr = $('form[data-form=usuario]');
    set(fDemoUsr.nombre, 'Temporal Demo Reset');
    set(fDemoUsr.sucursal, 'Managua');
    fDemoUsr.requestSubmit();
    await waitFor(() => !$('.modal') && $('.demo-user-select')?.textContent.includes('Temporal Demo Reset'));
    const selDemoUsr = $('.demo-user-select');
    const tempOpt = Array.from(selDemoUsr.options).find(o => o.textContent.includes('Temporal Demo Reset'));
    selDemoUsr.value = tempOpt.value;
    selDemoUsr.dispatchEvent(new Event('change', { bubbles: true }));
    const switchedToTempDemoUser = $('.who')?.textContent.includes('Temporal Demo Reset');

    // Test Reiniciar Demo button while impersonating the temporary user
    click('[data-action=demo-reset]');
    const stayedInDemoAfterReset = !!$('.demo-dock-wrap') && !$('form[data-form=login]');
    const resetClearedCustomDemoLead = !cardOf('Cliente Exclusivo Sandbox Demo');

    // Test Demo SQL console rejects comment-in-string injection bypass
    click('.tabs button', 'Base de Datos');
    const demoSqlForm = $('form[data-form=db-sql]');
    set(demoSqlForm.sql, "SELECT * FROM alfatrack_usuarios WHERE id = '--'; DROP TABLE alfatrack_usuarios;");
    demoSqlForm.requestSubmit();
    await waitFor(() => $('#app .alert')?.textContent.includes('Comentarios SQL'));
    const demoSqlBlockedCommentBypass = true;

    return {
      hasCmdBar, hasTopDevBtn, disabledInitially, disabledWrongWord, enabledRightWord,
      emptyTableClean, hashBefore, noDeadHashLinks,
      demoProsCount, rolesCount: rolesVisited.length, createdInDemo,
      switchedToTempDemoUser, stayedInDemoAfterReset, resetClearedCustomDemoLead, demoSqlBlockedCommentBypass,
    };`);
  assert.ok(
    r.hasCmdBar && r.hasTopDevBtn && r.disabledInitially && r.disabledWrongWord && r.enabledRightWord &&
    r.emptyTableClean && r.noDeadHashLinks && r.demoProsCount >= 15 && r.rolesCount === 6 &&
    r.createdInDemo && r.switchedToTempDemoUser && r.stayedInDemoAfterReset && r.resetClearedCustomDemoLead && r.demoSqlBlockedCommentBypass,
    JSON.stringify(r)
  );
  await shot('14-demo-sandbox-desktop', 1280, 900, false);

  // Verify Demo Sandbox mobile 390px + dark mode has zero horizontal overflow, then exit Demo Mode and verify real DB STILL has 0 prospects!
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await sleep(200);
  r = await ev(H + `
    if (document.documentElement.dataset.theme !== 'dark') click('[data-action=toggle-theme]');
    const demoMobileNoOverflow = document.documentElement.scrollWidth <= window.innerWidth + 1;
    click('[data-action=toggle-theme]');
    click('[data-action=demo-exit]');
    await waitFor(() => !$('.demo-dock-wrap') && $('.admin-cmd-bar')?.textContent.includes('PRODUCCIÓN EN LIMPIO'));
    const tok = localStorage.getItem('alfatrack_token');
    const srvRes = await (await fetch('/api/state', { headers: { Authorization: 'Bearer ' + tok } })).json();
    const realDbZeroProspects = srvRes.ok && srvRes.state.prospectos.length === 0 && srvRes.state.usuarios.length >= 81;

    // Restore pre-clean auto-backup to verify 1-click recovery works 100%
    click('.tabs button', 'Base de Datos');
    await waitFor(() => !!$('[data-action=db-restore-backup]'));
    $('[data-action=db-restore-backup]').click();
    await waitFor(() => toasts().some(t => t.includes('restaurada con éxito')));
    const srvAfterRestore = await (await fetch('/api/state', { headers: { Authorization: 'Bearer ' + tok } })).json();
    return { demoMobileNoOverflow, realDbZeroProspects, restoredProspects: srvAfterRestore.state.prospectos.length };`);
  assert.ok(r.demoMobileNoOverflow && r.realDbZeroProspects && r.restoredProspects >= 10, JSON.stringify(r));

  assert.deepStrictEqual(errors, [], 'no console errors');
  console.log('E2E OK');
} catch (e) {
  console.error('E2E FAIL', e, errors);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  proc.kill();
  if (localSrv) try { localSrv.close(); } catch {}
}
