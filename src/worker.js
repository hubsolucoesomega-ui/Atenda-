// ATENDA — API em Cloudflare Workers + D1.
// Todas as regras de negócio e de permissão são aplicadas aqui, no servidor.

/* ==================== Constantes ==================== */
const CATEGORIES = ['Aferição', 'Atendimento Remoto', 'Calibração', 'Instalação de Balanças', 'Instalação de Molduras', 'Manutenção Corretiva', 'Manutenção Preventiva', 'Visita técnica'];
const STATUSES = ['Novo', 'Em triagem', 'Em atendimento', 'Aguardando cliente', 'Resolvido', 'Cancelado'];
const PRIORITIES = ['Urgente', 'Alta', 'Normal', 'Baixa'];
const SECTOR_TYPES = ['Loja', 'Interno', 'Externo'];
const PERMS = {
  gestor: ['configure', 'receive', 'report', 'review'],
  atendente: ['receive', 'report'],
  revisor: ['receive', 'review']
};
const ROLE_LABEL = {gestor: 'Gestor', atendente: 'Atendente', revisor: 'Revisor'};
// Telas do sistema. Cada perfil de acesso diz quais telas abre e quais ações faz (PERM_KEYS).
const SCREENS = {
  dashboard: 'Dashboard', chamados: 'Chamados', novo: 'Novo chamado', agenda: 'Agenda', kanban: 'Kanban',
  tarefas: 'Tarefas', clientes: 'Clientes', nfe: 'NF-e', relatorios: 'Relatórios', sla: 'SLA',
  colaboradores: 'Colaboradores', avisos: 'Avisos', config: 'Configurações', cadastro: 'Cadastro',
  rh: 'RH · EPIs e exames', analise: 'Análise de chamados'
};
const ALL_SCREENS = Object.keys(SCREENS);
const PERM_KEYS = ['receive', 'report', 'review', 'configure'];
const GESTOR_PROFILE = 'p_gestor'; // perfil fixo com acesso total (garante que sempre haja um administrador)
// Sem perfil gravado (banco antes da v7): mesmo acesso de antes. A tela de RH é restrita, por isso fica de fora do padrão.
const defaultScreens = role => ALL_SCREENS.filter(k => role === 'gestor' || (k !== 'colaboradores' && k !== 'rh'));
const parseList = (txt, allowed) => {
  try { const a = JSON.parse(txt || '[]'); return Array.isArray(a) ? allowed.filter(k => a.includes(k)) : []; } catch { return []; }
};
// A coluna role continua existindo por compatibilidade e acompanha as permissões do perfil.
const roleFromPerms = perms => perms.includes('configure') ? 'gestor' : (perms.includes('review') && !perms.includes('report') ? 'revisor' : 'atendente');
function accessOf(row) {
  if (row.pperms != null) {
    return {perms: parseList(row.pperms, PERM_KEYS), screens: parseList(row.pscreens, ALL_SCREENS), profileId: row.profile_id, profileName: row.pname};
  }
  return {perms: PERMS[row.role] || [], screens: defaultScreens(row.role), profileId: null, profileName: ROLE_LABEL[row.role] || row.role};
}
const AGENDA_TYPES = ['Manutenção Preventiva', 'Manutenção Corretiva', 'Instalação', 'Visita técnica'];
const AGENDA_STATUS = ['Aberta', 'Em andamento', 'Concluída', 'Cancelada'];
// Nomes dos tipos de relatório. Os campos ficam na tabela report_fields (editáveis pelo gestor).
const TEMPLATE_NAMES = {
  service: 'Relatório de serviço',
  attendance: 'Relatório de atendimento',
  external: 'Relatório externo',
  internal: 'Relatório interno',
  // Modelos importados dos formulários em uso pela equipe técnica (migração v8).
  afericao: 'Aferição',
  atend_presencial: 'Atendimento Presencial',
  atend_remoto: 'Atendimento Remoto',
  aval_cameras_fuga: 'Avaliação Câmeras do Vídeo/Fuga',
  aval_pista_pesagem: 'Avaliação de Pista de Pesagem - Precisão',
  calibracao: 'Calibração',
  cameras_fuga: 'Câmeras de Fuga',
  checklist_calibracao: 'Checklist - Calibração',
  checklist_sist_pesagem: 'Checklist - Sistema de Pesagem Geral',
  checklist_geral: 'Checklist Geral',
  manut_perifericos: 'Manutenção de Periféricos',
  manut_pista: 'Manutenção de Pista',
  pista_pesagem_precisao: 'Pista de Pesagem - Precisão',
  rel_manut_balanca_aprb: 'Relatório de Manutenção - Balança de Pesagem Veicular (Modelo APRB)',
  rel_visita: 'Relatório de Visita',
  sem_foros: 'Sem Foros',
  sist_pesagem_precisao_geral: 'Sistema de Pesagem - Precisão Geral'
};
// Categorias de campo (usadas nos relatórios e nos campos do chamado).
const FIELD_KINDS = {
  text: 'Texto', textarea: 'Texto longo', date: 'Data', number: 'Número',
  select: 'Lista de opções', attachment: 'Anexo (imagem ou PDF)'
};
const MAX_FIELDS = 150; // alguns modelos técnicos (checklists completos) têm bem mais campos que um relatório simples
const MAX_OPTIONS = 30;
const ATTACH_MAX = 5 * 1024 * 1024;   // 5 MB por anexo
const ATTACH_CHUNK = 96 * 1024;       // bytes por bloco gravado no D1
const parseOpts = s => {
  try {
    const o = JSON.parse(s || '{}');
    return {list: Array.isArray(o.list) ? o.list : [], free: !!o.free};
  } catch { return {list: [], free: false}; }
};
const toField = r => ({id: r.id, label: r.label, kind: r.kind, required: !!r.required, options: parseOpts(r.options_json)});
const parseCustom = s => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
function cleanOptions(kind, b) {
  if (kind !== 'select') return {list: [], free: false};
  const list = [];
  for (const o of (Array.isArray(b.options) ? b.options : [])) {
    const s = String(o ?? '').trim();
    if (!s) continue;
    if (s.length > 80) fail(400, 'Cada opção pode ter até 80 caracteres.');
    if (!list.includes(s)) list.push(s);
  }
  if (list.length > MAX_OPTIONS) fail(400, `Limite de ${MAX_OPTIONS} opções por campo.`);
  const free = !!b.free;
  if (!list.length && !free) fail(400, 'Inclua pelo menos uma opção, ou permita texto livre.');
  return {list, free};
}
function checkKind(kind) {
  if (!FIELD_KINDS[kind]) fail(400, 'Selecione a categoria do campo.');
}
function buildTemplates(rows) {
  const out = {};
  for (const id of Object.keys(TEMPLATE_NAMES)) out[id] = {name: TEMPLATE_NAMES[id], fields: []};
  for (const r of rows) if (out[r.template_id]) out[r.template_id].fields.push(toField(r));
  return out;
}
async function loadTemplate(env, id) {
  const rows = (await env.DB.prepare('SELECT * FROM report_fields WHERE template_id = ? ORDER BY position').bind(id).all()).results;
  return {name: TEMPLATE_NAMES[id], fields: rows.map(toField)};
}
async function addReportField(env, b) {
  const template = String(b.template || '');
  if (!TEMPLATE_NAMES[template]) fail(400, 'Selecione o tipo de relatório.');
  const label = reqStr(b.label, 'Nome do campo', 2, 80);
  const kind = String(b.kind || '');
  checkKind(kind);
  const opts = cleanOptions(kind, b);
  const info = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS last FROM report_fields WHERE template_id = ?').bind(template).first();
  if (info.n >= MAX_FIELDS) fail(409, `Limite de ${MAX_FIELDS} campos por relatório.`);
  await env.DB.prepare('INSERT INTO report_fields (template_id, id, label, kind, required, position, options_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(template, uid(), label, kind, b.required ? 1 : 0, info.last + 1, JSON.stringify(opts)).run();
}
async function patchReportFieldOptions(env, templateId, fieldId, b) {
  if (!TEMPLATE_NAMES[templateId]) fail(404, 'Campo não encontrado.');
  const row = await env.DB.prepare('SELECT kind FROM report_fields WHERE template_id = ? AND id = ?').bind(templateId, fieldId).first();
  if (!row) fail(404, 'Campo não encontrado.');
  if (row.kind !== 'select') fail(400, 'Só campos de lista de opções têm opções.');
  await env.DB.prepare('UPDATE report_fields SET options_json = ? WHERE template_id = ? AND id = ?')
    .bind(JSON.stringify(cleanOptions('select', b)), templateId, fieldId).run();
}
/* Campos personalizados do chamado (mesmo modelo dos relatórios, sem tipo de relatório). */
async function addTicketField(env, b) {
  const label = reqStr(b.label, 'Nome do campo', 2, 80);
  const kind = String(b.kind || '');
  checkKind(kind);
  const opts = cleanOptions(kind, b);
  const info = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS last FROM ticket_fields').first();
  if (info.n >= MAX_FIELDS) fail(409, `Limite de ${MAX_FIELDS} campos no chamado.`);
  await env.DB.prepare('INSERT INTO ticket_fields (id, label, kind, required, position, options_json) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(uid(), label, kind, b.required ? 1 : 0, info.last + 1, JSON.stringify(opts)).run();
}
async function patchTicketFieldOptions(env, fieldId, b) {
  const row = await env.DB.prepare('SELECT kind FROM ticket_fields WHERE id = ?').bind(fieldId).first();
  if (!row) fail(404, 'Campo não encontrado.');
  if (row.kind !== 'select') fail(400, 'Só campos de lista de opções têm opções.');
  await env.DB.prepare('UPDATE ticket_fields SET options_json = ? WHERE id = ?').bind(JSON.stringify(cleanOptions('select', b)), fieldId).run();
}
async function deleteTicketField(env, fieldId) {
  const res = await env.DB.prepare('DELETE FROM ticket_fields WHERE id = ?').bind(fieldId).run();
  if (!res.meta.changes) fail(404, 'Campo não encontrado.');
}
async function deleteReportField(env, templateId, fieldId) {
  if (!TEMPLATE_NAMES[templateId]) fail(404, 'Campo não encontrado.');
  // O valor do serviço alimenta a base da NF-e demonstrativa: não pode ser removido.
  if (fieldId === 'value') fail(409, 'O campo "Valor (R$)" é usado no cálculo da NF-e e não pode ser removido.');
  const row = await env.DB.prepare('SELECT id FROM report_fields WHERE template_id = ? AND id = ?').bind(templateId, fieldId).first();
  if (!row) fail(404, 'Campo não encontrado.');
  await env.DB.prepare('DELETE FROM report_fields WHERE template_id = ? AND id = ?').bind(templateId, fieldId).run();
}

const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(18)));

const SESSION_MS = 7 * 24 * 3600 * 1000;
const COOKIE = 'atenda_session';
const enc = new TextEncoder();

/* ==================== Utilitários ==================== */
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), {
  status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra}
});
const ok = (status = 200) => json({ok: true}, status);
const uid = () => crypto.randomUUID();
const r2 = n => Math.round(n * 100) / 100;
const digits = s => String(s || '').replace(/\D/g, '');
const nowText = () => new Date().toLocaleString('pt-BR', {timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'});
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const unhex = s => Uint8Array.from(s.match(/../g).map(x => parseInt(x, 16)));
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name: 'PBKDF2', hash: 'SHA-256', salt, iterations}, key, 256));
}
async function verifyPassword(password, stored) {
  const [alg, iter, saltHex, expected] = String(stored).split('$');
  if (alg !== 'pbkdf2_sha256' || !iter || !saltHex || !expected) return false;
  const actual = await pbkdf2(password, unhex(saltHex), Number(iter));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
// Mesmo formato lido por verifyPassword: pbkdf2_sha256$iteracoes$salt$hash.
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iter = 100000;
  return `pbkdf2_sha256$${iter}$${hex(salt)}$${await pbkdf2(password, salt, iter)}`;
}
function getCookie(req, name) {
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}
async function body(req) {
  if (!(req.headers.get('content-type') || '').includes('application/json')) fail(415, 'Requisição inválida.');
  try { return await req.json(); } catch { fail(400, 'JSON inválido.'); }
}
function reqStr(v, label, min, max) {
  const s = String(v ?? '').trim();
  if (s.length < min) fail(400, `${label}: informe pelo menos ${min} caracteres.`);
  if (s.length > max) fail(400, `${label}: limite de ${max} caracteres.`);
  return s;
}
function optStr(v, max, label = 'Texto') {
  const s = String(v ?? '').trim();
  if (s.length > max) fail(400, `${label}: limite de ${max} caracteres.`);
  return s;
}
async function validateFields(env, fields, values) {
  const out = {};
  for (const f of fields) {
    const v = String(values[f.id] ?? '').trim();
    if (f.required && !v) fail(400, `${f.label} é obrigatório.`);
    if (f.kind === 'attachment') {
      // O valor é o id de um anexo já enviado pelo mesmo formulário.
      if (v && !(await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(v).first())) {
        fail(400, `${f.label}: anexo inválido. Envie o arquivo novamente.`);
      }
      out[f.id] = v;
      continue;
    }
    if (v.length > (f.kind === 'textarea' ? 4000 : 255)) fail(400, `${f.label}: limite de caracteres excedido.`);
    if (f.kind === 'date' && v && !isDate(v)) fail(400, `${f.label}: data inválida.`);
    if (f.kind === 'number' && v && !/^\d+(\.\d+)?$/.test(v)) fail(400, `${f.label}: número inválido.`);
    if (f.kind === 'select' && v && !f.options.list.includes(v) && !f.options.free) {
      fail(400, `${f.label}: escolha uma das opções da lista.`);
    }
    out[f.id] = v;
  }
  return out;
}

/* ==================== Anexos (imagem ou PDF, até 5 MB) ==================== */
// O tipo é conferido pelos primeiros bytes do arquivo, não pelo que o navegador informa.
function sniffType(h) {
  const at = (sig, off = 0) => sig.every((v, i) => h[off + i] === v);
  if (at([0x89, 0x50, 0x4e, 0x47])) return 'image/png';
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at([0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  if (at([0x25, 0x50, 0x44, 0x46])) return 'application/pdf';
  return null;
}
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
function fromBase64(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function fileName(raw) {
  let s = raw;
  try { s = decodeURIComponent(raw); } catch { /* mantém o texto original */ }
  s = s.replace(/[\u0000-\u001f\u007f"\\/]/g, '').trim().slice(0, 120);
  return s || 'arquivo';
}
async function uploadAttachment(req, env, user) {
  if (Number(req.headers.get('content-length') || 0) > ATTACH_MAX + 1024) fail(413, 'Arquivo acima de 5 MB.');
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) fail(400, 'Arquivo vazio.');
  if (bytes.length > ATTACH_MAX) fail(413, 'Arquivo acima de 5 MB.');
  const mime = sniffType(bytes);
  if (!mime) fail(400, 'Envie uma imagem (JPG, PNG, GIF ou WEBP) ou um PDF.');
  const name = fileName(req.headers.get('x-filename') || 'arquivo');
  const id = uid();
  await env.DB.prepare('INSERT INTO attachments (id, filename, mime, size, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, name, mime, bytes.length, user.id, new Date().toISOString()).run();
  try {
    const stmts = [];
    for (let off = 0, seq = 0; off < bytes.length; off += ATTACH_CHUNK, seq++) {
      stmts.push(env.DB.prepare('INSERT INTO attachment_chunks (attachment_id, seq, data) VALUES (?, ?, ?)')
        .bind(id, seq, toBase64(bytes.subarray(off, off + ATTACH_CHUNK))));
    }
    for (let i = 0; i < stmts.length; i += 10) await env.DB.batch(stmts.slice(i, i + 10));
  } catch (e) {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM attachment_chunks WHERE attachment_id = ?').bind(id),
      env.DB.prepare('DELETE FROM attachments WHERE id = ?').bind(id)
    ]);
    throw e;
  }
  return {id, name, mime, size: bytes.length};
}
async function downloadAttachment(env, id) {
  const a = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first();
  if (!a) fail(404, 'Anexo não encontrado.');
  const rows = (await env.DB.prepare('SELECT data FROM attachment_chunks WHERE attachment_id = ? ORDER BY seq').bind(id).all()).results;
  const out = new Uint8Array(a.size);
  let off = 0;
  for (const r of rows) { const part = fromBase64(r.data); out.set(part, off); off += part.length; }
  const inline = a.mime === 'application/pdf' || a.mime.startsWith('image/');
  return new Response(out, {headers: {
    'content-type': a.mime,
    'content-length': String(out.length),
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${a.filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff'
  }});
}

/* ==================== Sessão e permissões ==================== */
async function login(req, env) {
  const b = await body(req);
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (!user || !user.active || !(await verifyPassword(password, user.password_hash))) fail(401, 'Email ou senha inválidos.');
  return startSession(env, user);
}
async function startSession(env, user) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256hex(token), user.id, Date.now() + SESSION_MS)
  ]);
  return json({ok: true, name: user.name}, 200, {
    'set-cookie': `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MS / 1000}`
  });
}
async function logout(req, env) {
  const tok = getCookie(req, COOKIE);
  if (tok) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256hex(tok)).run();
  return json({ok: true}, 200, {'set-cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`});
}
async function currentUser(req, env) {
  const tok = getCookie(req, COOKIE);
  if (!tok) fail(401, 'Entre para continuar.');
  const th = await sha256hex(tok);
  let row;
  try {
    row = await env.DB.prepare(
      `SELECT u.id, u.name, u.role, u.active, u.profile_id, s.expires_at, p.name AS pname, p.perms AS pperms, p.screens AS pscreens
       FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN profiles p ON p.id = u.profile_id WHERE s.token_hash = ?`
    ).bind(th).first();
  } catch {
    // Banco ainda sem a migração v7: segue com o acesso antigo por papel.
    row = await env.DB.prepare(
      'SELECT u.id, u.name, u.role, u.active, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?'
    ).bind(th).first();
  }
  if (!row || !row.active || row.expires_at < Date.now()) fail(401, 'Sessão expirada. Entre novamente.');
  return {id: row.id, name: row.name, role: row.role, ...accessOf(row)};
}
const need = (user, perm) => { if (!user.perms.includes(perm)) fail(403, 'Este perfil não tem permissão para esta ação.'); };
const needScreen = (user, screens) => { if (!screens.some(k => user.screens.includes(k))) fail(403, 'Seu perfil não tem acesso a esta tela.'); };
// Tela exigida por cada grupo de rotas. Basta ter uma das telas da lista.
function screensFor(seg) {
  const s = seg[0];
  if (s === 'tickets') return !seg[1] ? ['novo'] : (!seg[2] ? ['chamados', 'kanban'] : ['chamados']);
  if (s === 'agenda') return ['agenda', 'chamados'];
  if (s === 'reports') return ['relatorios', 'chamados'];
  if (s === 'clients') return ['clientes', 'cadastro'];
  if (s === 'products' || s === 'catalog-services') return ['cadastro'];
  if (s === 'employees' || s === 'employee-items') return ['colaboradores'];
  if (s === 'tasks') return ['tarefas'];
  if (s === 'report-fields') return ['relatorios', 'config'];
  if (s === 'ticket-fields') return ['chamados', 'config'];
  if (s === 'sla') return ['sla', 'config'];
  if (['users', 'profiles', 'sectors', 'services', 'fiscal', 'omie'].includes(s)) return ['config'];
  if (s === 'invoices') return ['nfe', 'config'];
  if (s === 'ai') return seg[1] === 'analyze-tickets' ? ['analise'] : ['config'];
  if (s === 'guides') return ['analise', 'config', 'novo', 'chamados'];
  if (s === 'email') return ['config'];
  if (s === 'google' || s === 'visit-notify') return ['config'];
  if (s === 'epis' || s === 'exams' || s === 'epi-types') return ['rh'];
  return null;
}

/* ==================== Estado para o frontend ==================== */
async function loadStateBase(env, user) {
  const db = env.DB;
  // Clientes criados antes do link (ou pelo seed) ganham o token na primeira leitura.
  for (const c of (await db.prepare('SELECT id FROM clients WHERE link_token IS NULL').all()).results) {
    await db.prepare('UPDATE clients SET link_token = ? WHERE id = ?').bind(newToken(), c.id).run();
  }
  const res = await db.batch([
    db.prepare('SELECT id, name, email, role, active, notify_chamados FROM users ORDER BY name'),
    db.prepare('SELECT * FROM tickets WHERE archived = 0 ORDER BY id DESC'),
    db.prepare('SELECT * FROM ticket_messages ORDER BY ticket_id, seq'),
    db.prepare('SELECT * FROM clients ORDER BY company'),
    db.prepare('SELECT * FROM tasks WHERE archived = 0 ORDER BY rowid DESC'),
    db.prepare('SELECT * FROM sectors ORDER BY name'),
    db.prepare('SELECT * FROM services ORDER BY code'),
    db.prepare('SELECT * FROM sla_policies'),
    db.prepare('SELECT * FROM fiscal_config WHERE id = 1'),
    db.prepare('SELECT * FROM closing_reports ORDER BY submitted_at DESC'),
    db.prepare('SELECT * FROM invoices ORDER BY number DESC'),
    db.prepare(`SELECT a.*, t.title AS ticket_title, t.client_company, t.priority AS ticket_priority
                FROM agenda_items a JOIN tickets t ON t.id = a.ticket_id WHERE t.archived = 0 ORDER BY a.scheduled_date, a.scheduled_time`),
    db.prepare('SELECT * FROM report_fields ORDER BY template_id, position'),
    db.prepare('SELECT * FROM ticket_fields ORDER BY position'),
    db.prepare('SELECT id, filename, mime, size, created_at FROM attachments ORDER BY created_at DESC'),
    db.prepare('SELECT * FROM tickets WHERE archived = 1 ORDER BY id DESC'),
    db.prepare('SELECT * FROM tasks WHERE archived = 1 ORDER BY rowid DESC')
  ]);
  const [users, tickets, msgs, clients, tasks, sectors, services, slas, fiscal, reports, invoices, agenda, reportFields, ticketFields, attachments, archivedTickets, archivedTasks] = res.map(r => r.results);
  // Perfis de acesso (tabela criada na migração v7; sem ela, a lista fica vazia).
  let profiles = [], userProfile = {};
  try {
    profiles = (await db.prepare('SELECT * FROM profiles ORDER BY builtin DESC, name').all()).results.map(p => ({
      id: p.id, name: p.name, builtin: !!p.builtin, perms: parseList(p.perms, PERM_KEYS), screens: parseList(p.screens, ALL_SCREENS)
    }));
    for (const r of (await db.prepare('SELECT id, profile_id FROM users').all()).results) userProfile[r.id] = r.profile_id;
  } catch { /* migração v7 ainda não aplicada */ }
  // Unidades e equipamentos cadastrados por cliente (tabelas criadas na migração v9; sem ela, ficam vazios).
  let unitsByClient = {}, equipByClient = {};
  try {
    for (const u of (await db.prepare('SELECT * FROM client_units ORDER BY name').all()).results) {
      (unitsByClient[u.client_id] ||= []).push({id: u.id, name: u.name, address: u.address});
    }
    for (const e of (await db.prepare('SELECT * FROM client_equipment ORDER BY name').all()).results) {
      (equipByClient[e.client_id] ||= []).push({id: e.id, name: e.name, model: e.model, serialNumber: e.serial_number});
    }
  } catch { /* migração v9 ainda não aplicada */ }
  // Catálogo de produtos e serviços comerciais (tabelas criadas na migração v11; sem ela, ficam vazios).
  let products = [], catalogServices = [];
  try {
    products = (await db.prepare('SELECT * FROM products ORDER BY name').all()).results.map(p => ({
      id: p.id, name: p.name, description: p.description, category: p.category, equipmentName: p.equipment_name,
      cost: p.cost, price: p.price, stockQty: p.stock_qty, minStock: p.min_stock, active: !!p.active
    }));
    catalogServices = (await db.prepare('SELECT * FROM catalog_services ORDER BY name').all()).results.map(s => ({
      id: s.id, name: s.name, price: s.price, externalCode: s.external_code, active: !!s.active
    }));
  } catch { /* migração v11 ainda não aplicada */ }
  // Integração Omie (tabela criada na migração v12; sem ela, fica desativada).
  let omie = {configured: false, enabled: false, appKey: '', lastSync: '', lastTest: ''};
  try {
    const o = await db.prepare('SELECT * FROM omie_config WHERE id = 1').first();
    if (o) {
      omie = {
        configured: !!(o.app_key && o.app_secret), enabled: !!o.enabled,
        appKey: o.app_key || '', lastSync: o.last_sync_text || '', lastTest: o.last_test_text || ''
      };
    }
  } catch { /* migração v12 ainda não aplicada */ }
  // Assistente de IA: chave configurada pelo gestor (tabela criada na migração v20) e tutoriais de autoatendimento.
  let ai = {configured: false, enabled: false, lastTest: ''};
  let guides = [];
  try {
    const a = await db.prepare('SELECT * FROM ai_config WHERE id = 1').first();
    if (a) ai = {configured: !!a.api_key, enabled: !!a.enabled, lastTest: a.last_test_text || ''};
    guides = (await db.prepare('SELECT * FROM self_help_guides ORDER BY created_at DESC').all()).results.map(g => ({
      id: g.id, category: g.category, title: g.title, steps: JSON.parse(g.steps_json || '[]'), createdAt: g.created_at
    }));
  } catch { /* migração v20 ainda não aplicada */ }
  // E-mail ao cliente (tabela criada na migração v21): envia o relatório validado por e-mail.
  let email = {configured: false, enabled: false, fromEmail: '', fromName: '', replyTo: '', lastTest: ''};
  try {
    const e = await db.prepare('SELECT * FROM email_config WHERE id = 1').first();
    if (e) email = {configured: !!(e.api_key && e.from_email), enabled: !!e.enabled, fromEmail: e.from_email || '', fromName: e.from_name || '', replyTo: e.reply_to || '', lastTest: e.last_test_text || ''};
  } catch { /* migração v21 ainda não aplicada */ }
  // Google Agenda automática (tabela criada na migração v22): sincronização por OAuth.
  let google = {configured: false, enabled: false, clientId: '', calendarId: 'primary', lastSync: ''};
  try {
    const g = await db.prepare('SELECT * FROM google_config WHERE id = 1').first();
    if (g) google = {configured: !!(g.client_id && g.client_secret), enabled: !!g.enabled, clientId: g.client_id || '', calendarId: g.calendar_id || 'primary', lastSync: g.last_sync_text || ''};
  } catch { /* migração v22 ainda não aplicada */ }
  const visitNotify = await getVisitNotify(env);
  // Contato do técnico: e-mail vem do usuário; telefone vem do colaborador vinculado ao usuário (ou de mesmo nome).
  const techContacts = {};
  for (const u of users) techContacts[u.name] = {email: u.email || '', phone: ''};
  try {
    for (const e of (await db.prepare('SELECT name, email, phone, user_id FROM employees WHERE active = 1').all()).results) {
      const u = users.find(x => x.id === e.user_id) || users.find(x => x.name === e.name);
      if (!u) continue;
      techContacts[u.name] = {email: techContacts[u.name].email || e.email || '', phone: e.phone || ''};
    }
  } catch { /* migração v6 ainda não aplicada */ }
  const byTicket = {};
  for (const m of msgs) (byTicket[m.ticket_id] ||= []).push({id: m.id, author: m.author, body: m.body, time: m.time_text, internal: !!m.internal, system: !!m.system});
  const sla = {};
  for (const s of slas) sla[s.priority] = {resp: s.resp_min, res: s.res_hours};
  const f = fiscal[0] || {};
  const invoicedTicketIds = new Set(invoices.map(n => n.ticket_id));
  // Despesas de viagem (Autopag, tabela criada na migração v18; sem ela, fica vazia).
  let autopagByTicket = {};
  try {
    for (const a of (await db.prepare('SELECT * FROM travel_expenses').all()).results) {
      autopagByTicket[a.ticket_id] = {
        dateFrom: a.date_from || '', dateTo: a.date_to || '', km: a.km || 0,
        vehicleRental: a.vehicle_rental || 0, fuel: a.fuel || 0, food: a.food || 0, lodging: a.lodging || 0,
        dailyRate: a.daily_rate || 0, roundTrip: a.round_trip !== 0, reimbursement: a.reimbursement || 0, invoiceSent: !!a.invoice_sent,
        invoiceAttachmentId: a.invoice_attachment_id || '', closed: !!a.closed, updated: a.updated_text || ''
      };
    }
  } catch { /* migração v18 ainda não aplicada */ }
  // EPIs e exames do chamado (tabela criada na migração v19; sem ela, fica vazia).
  let safetyByTicket = {}, rhSafety = [];
  try {
    const rows = (await db.prepare(
      `SELECT s.*, t.client_company, t.title FROM ticket_safety s JOIN tickets t ON t.id = s.ticket_id ORDER BY s.updated_text DESC`
    ).all()).results;
    for (const s of rows) {
      safetyByTicket[s.ticket_id] = {epis: s.epis || '', exams: s.exams || '', updated: s.updated_text || ''};
      if (user.screens.includes('rh')) {
        rhSafety.push({ticketId: s.ticket_id, client: s.client_company, epis: s.epis || '', exams: s.exams || '', updated: s.updated_text || ''});
      }
    }
  } catch { /* migração v19 ainda não aplicada */ }
  // Controle de EPIs e exames por técnico: só para quem tem a tela de RH.
  let rhData = {epiTypes: [], epis: [], exams: []};
  if (user.screens.includes('rh')) {
    try {
      rhData.epiTypes = (await db.prepare('SELECT * FROM epi_types WHERE active = 1 ORDER BY name').all()).results.map(x => ({id: x.id, name: x.name}));
      rhData.epis = (await db.prepare('SELECT * FROM epi_items ORDER BY delivered_on DESC, created_at DESC').all()).results.map(e => ({
        id: e.id, technician: e.technician, epiType: e.epi_type, productLine: e.product_line, caNumber: e.ca_number,
        deliveredOn: e.delivered_on, expiresOn: e.expires_on, status: e.status, statusReason: e.status_reason,
        signedName: e.signed_name, signedAt: e.signed_at, signaturePng: e.signature_png, recordHash: e.record_hash, createdBy: e.created_by
      }));
      rhData.exams = (await db.prepare('SELECT * FROM exam_records ORDER BY performed_on DESC').all()).results.map(x => ({
        id: x.id, technician: x.technician, examType: x.exam_type, performedOn: x.performed_on, expiresOn: x.expires_on,
        fileLink: x.file_link, notes: x.notes, createdBy: x.created_by
      }));
    } catch { /* migração v23 ainda não aplicada */ }
  }
  const mapTicket = t => {
    const messages = byTicket[t.id] || [];
    return {
      id: t.id, title: t.title, client: t.client_company, category: t.category, priority: t.priority, status: t.status,
      agent: t.agent, team: t.team, sectorId: t.sector_id || '', unitId: t.unit_id || '', equipmentId: t.equipment_id || '',
      sla: t.sla, due: t.due_text, created: t.created_text, description: messages[0] ? messages[0].body : '',
      updated: t.updated_text, archived: !!t.archived, custom: parseCustom(t.custom_json), messages,
      hasInvoice: invoicedTicketIds.has(t.id),
      scheduledFrom: t.scheduled_from || '', scheduledTo: t.scheduled_to || '', execTo: t.exec_to || '',
      autopag: autopagByTicket[t.id] || null,
      safety: safetyByTicket[t.id] || null
    };
  };
  const mapTask = t => ({id: t.id, title: t.title, agent: t.agent, due: t.due, priority: t.priority, done: !!t.done, ticket: t.ticket_id});
  return {
    me: user,
    roleLabels: ROLE_LABEL,
    templates: buildTemplates(reportFields),
    ticketFields: ticketFields.map(toField),
    attachments: attachments.map(a => ({id: a.id, name: a.filename, mime: a.mime, size: a.size, createdAt: a.created_at})),
    fieldKinds: FIELD_KINDS,
    categories: CATEGORIES,
    statuses: STATUSES,
    priorities: PRIORITIES,
    sectorTypes: SECTOR_TYPES,
    users: users.map(u => {
      const pr = profiles.find(p => p.id === userProfile[u.id]);
      return {id: u.id, name: u.name, email: u.email, role: u.role, active: !!u.active, notifyChamados: !!u.notify_chamados,
        profileId: pr ? pr.id : null, profileName: pr ? pr.name : (ROLE_LABEL[u.role] || u.role), perms: pr ? pr.perms : (PERMS[u.role] || [])};
    }),
    profiles: profiles.map(p => ({...p, users: Object.values(userProfile).filter(x => x === p.id).length})),
    screenLabels: SCREENS,
    rhSafety,
    tickets: tickets.map(mapTicket),
    archivedTickets: archivedTickets.map(mapTicket),
    clients: clients.map(c => ({id: c.id, name: c.name, company: c.company, email: c.email, phone: c.phone, doc: c.doc, address: c.address, initials: c.initials, active: !!c.active, linkToken: c.link_token || '',
      units: unitsByClient[c.id] || [], equipment: equipByClient[c.id] || []})),
    agenda: agenda.map(a => ({
      id: a.id, ticketId: a.ticket_id, ticketTitle: a.ticket_title, client: a.client_company, priority: a.ticket_priority,
      taskType: a.task_type, date: a.scheduled_date, time: a.scheduled_time, technician: a.technician,
      address: a.address, status: a.status, createdBy: a.created_by, dateTo: a.scheduled_to || ''
    })),
    tasks: tasks.map(mapTask),
    archivedTasks: archivedTasks.map(mapTask),
    sectors: sectors.map(s => ({id: s.id, name: s.name, type: s.type, active: !!s.active})),
    services: services.map(s => ({id: s.id, name: s.name, code: s.code, active: !!s.active})),
    products, catalogServices,
    sla,
    fiscal: {cnpj: f.cnpj || '', legalName: f.legal_name || '', address: f.address || '', city: f.city || '', state: f.state || '', zip: f.zip || '', municipalRegistration: f.municipal_registration || '', issRate: f.iss_rate || 0},
    reports: reports.map(r => ({
      id: r.id, ticketId: r.ticket_id, ticketCategory: r.ticket_category, authorId: r.author_id, authorName: r.author_name,
      submittedAt: r.submitted_at, fields: JSON.parse(r.fields_json), values: JSON.parse(r.values_json), status: r.status,
      reviewerId: r.reviewer_id, reviewerName: r.reviewer_name, reviewedAt: r.reviewed_at, feedback: r.feedback,
      templateId: r.template_id, templateName: r.template_name, serviceId: r.service_id, serviceName: r.service_name, serviceCode: r.service_code
    })),
    invoices: invoices.map(n => ({
      id: n.id, number: n.number, reportId: n.report_id, ticketId: n.ticket_id, createdAt: n.created_at, client: n.client,
      status: n.status, templateName: n.template_name, serviceName: n.service_name, serviceCode: n.service_code,
      issRate: n.iss_rate, base: n.base, iss: n.iss, net: n.net, items: JSON.parse(n.items_json),
      omieNfseNumber: n.omie_nfse_number || '', omieNfseStatus: n.omie_nfse_status || ''
    })),
    omie, ai, guides, email, google, visitNotify, techContacts, rhData
  };
}

/* ==================== Colaboradores, vencimentos e avisos ==================== */
const EXAM_KINDS = ['Admissional', 'Periódico', 'Mudança de função', 'Retorno ao trabalho', 'Demissional'];
const DOC_KINDS = ['INSS', 'FGTS', 'Nota fiscal', 'Outro'];
const ITEM_TABLE = {epi: 'employee_epis', exam: 'employee_exams', doc: 'employee_documents'};
const ALERT_DAYS = [60, 90, 180];   // 2, 3 e 6 meses antes do vencimento (ordem crescente)
const hojeIso = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10); // dia em São Paulo
const isoDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(Date.parse(v + 'T00:00:00Z'));
const addMonths = (iso, months) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
};
const daysBetween = (fromIso, toIso) => Math.round((Date.parse(toIso + 'T00:00:00Z') - Date.parse(fromIso + 'T00:00:00Z')) / 86400000);

async function notifyUsers(env, userIds, title, body, link, dedupe) {
  for (const uidv of [...new Set(userIds)]) {
    await env.DB.prepare(
      'INSERT OR IGNORE INTO notifications (id, user_id, title, body, link, read, created_at, dedupe_key) VALUES (?, ?, ?, ?, ?, 0, ?, ?)'
    ).bind(uid(), uidv, title, body, link, nowText(), dedupe ? `${dedupe}:${uidv}` : null).run();
  }
}
// Chamado novo: colaboradores com login, gestor e quem tem o aviso ligado (ex.: CEO).
async function notifyTicketOpened(env, id, company, subject) {
  const rows = (await env.DB.prepare(
    `SELECT id FROM users WHERE active = 1 AND (notify_chamados = 1 OR id IN (SELECT user_id FROM employees WHERE user_id IS NOT NULL AND active = 1))`
  ).all()).results;
  await notifyUsers(env, rows.map(r => r.id), `Novo chamado #${id}`, `${company} · ${subject}`, `#/chamados/${id}`, `ticket:${id}`);
}
// Vencimentos: avisa gestores e o próprio colaborador em 60, 90 e 180 dias, e quando vence.
async function syncHrAlerts(env) {
  const gestores = (await env.DB.prepare("SELECT id FROM users WHERE role = 'gestor' AND active = 1").all()).results.map(r => r.id);
  const hoje = hojeIso();
  const rows = (await env.DB.prepare(`
    SELECT 'exame' AS src, x.id, x.expires_on, x.name, e.id AS eid, e.name AS ename, e.user_id AS uid FROM employee_exams x JOIN employees e ON e.id = x.employee_id WHERE x.expires_on <> '' AND e.active = 1
    UNION ALL SELECT 'EPI', x.id, x.expires_on, x.name, e.id, e.name, e.user_id FROM employee_epis x JOIN employees e ON e.id = x.employee_id WHERE x.expires_on <> '' AND e.active = 1
    UNION ALL SELECT 'documento', x.id, x.expires_on, x.name, e.id, e.name, e.user_id FROM employee_documents x JOIN employees e ON e.id = x.employee_id WHERE x.expires_on <> '' AND e.active = 1
  `).all()).results;
  for (const r of rows) {
    const dias = daysBetween(hoje, r.expires_on);
    const faixa = dias < 0 ? 0 : ALERT_DAYS.find(d => dias <= d);
    if (faixa === undefined) continue;
    const quando = dias < 0 ? 'vencido' : (dias === 0 ? 'vence hoje' : `vence em ${dias} dia(s)`);
    await notifyUsers(env, [...gestores, ...(r.uid ? [r.uid] : [])],
      `${r.src[0].toUpperCase()}${r.src.slice(1)} ${quando}: ${r.name}`,
      `Colaborador: ${r.ename} · Vencimento: ${r.expires_on.split('-').reverse().join('/')}`,
      `#/colaboradores/${r.eid}`, `${r.src}:${r.id}:${faixa}`);
  }
}
async function requireEmployee(env, eid) {
  if (!await env.DB.prepare('SELECT id FROM employees WHERE id = ?').bind(eid).first()) fail(404, 'Colaborador não encontrado.');
}
async function createEmployee(env, b) {
  const name = reqStr(b.name, 'Nome', 2, 100);
  const roleTitle = optStr(b.roleTitle, 100, 'Cargo');
  const email = optStr(b.email, 255, 'Email').toLowerCase();
  const phone = optStr(b.phone, 30, 'Telefone');
  const id = uid();
  let userId = null;
  const senha = String(b.password || '');
  if (senha) {
    // Login próprio do colaborador: entra como atendente e recebe os avisos de chamado.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Para criar o login, informe um email válido.');
    if (senha.length < 8) fail(400, 'A senha precisa ter pelo menos 8 caracteres.');
    if (await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()) fail(409, 'Já existe usuário com este email.');
    userId = uid();
    await env.DB.prepare("INSERT INTO users (id, name, email, role, active, password_hash, notify_chamados, profile_id) VALUES (?, ?, ?, 'atendente', 1, ?, 1, 'p_atendente')")
      .bind(userId, name, email, await hashPassword(senha)).run();
  }
  await env.DB.prepare('INSERT INTO employees (id, name, role_title, email, phone, user_id, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
    .bind(id, name, roleTitle, email, phone, userId, nowText()).run();
  return id;
}
async function patchEmployee(env, id, b) {
  if (b.active === undefined) fail(400, 'Nada para alterar.');
  const res = await env.DB.prepare('UPDATE employees SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, id).run();
  if (!res.meta.changes) fail(404, 'Colaborador não encontrado.');
}
async function addEmployeeItem(env, eid, kind, b) {
  await requireEmployee(env, eid);
  const rid = uid();
  if (kind === 'epi') {
    const name = reqStr(b.name, 'EPI', 2, 100);
    const ca = optStr(b.caNumber, 30, 'CA');
    if (b.deliveredOn && !isoDate(b.deliveredOn)) fail(400, 'Data de entrega inválida.');
    if (b.expiresOn && !isoDate(b.expiresOn)) fail(400, 'Data de validade inválida.');
    await env.DB.prepare('INSERT INTO employee_epis (id, employee_id, name, ca_number, delivered_on, expires_on) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(rid, eid, name, ca, b.deliveredOn || '', b.expiresOn || '').run();
  } else if (kind === 'exam') {
    if (!EXAM_KINDS.includes(b.kind)) fail(400, 'Escolha o tipo do exame.');
    const name = reqStr(b.name, 'Nome do exame', 2, 100);
    if (!isoDate(b.doneOn)) fail(400, 'Informe a data em que o exame foi feito.');
    const months = b.validMonths === undefined || b.validMonths === '' ? 12 : Number(b.validMonths);
    if (!Number.isInteger(months) || months < 1 || months > 120) fail(400, 'Validade em meses: de 1 a 120.');
    await env.DB.prepare('INSERT INTO employee_exams (id, employee_id, kind, name, done_on, valid_months, expires_on) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(rid, eid, b.kind, name, b.doneOn, months, addMonths(b.doneOn, months)).run();
  } else {
    if (!DOC_KINDS.includes(b.kind)) fail(400, 'Escolha o tipo do documento.');
    const name = reqStr(b.name, 'Documento', 2, 100);
    if (b.expiresOn && !isoDate(b.expiresOn)) fail(400, 'Data de validade inválida.');
    await env.DB.prepare("INSERT INTO employee_documents (id, employee_id, kind, name, status, expires_on, attachment_id, updated_at) VALUES (?, ?, ?, ?, 'Pendente', ?, NULL, ?)")
      .bind(rid, eid, b.kind, name, b.expiresOn || '', nowText()).run();
  }
}
// Documento: anexar o arquivo (já enviado por /api/attachments) ou trocar a validade.
async function patchDocument(env, kind, id, b) {
  if (kind !== 'doc') fail(400, 'Só documentos podem ser alterados.');
  if (b.attachmentId !== undefined) {
    if (b.attachmentId === null) {
      await env.DB.prepare("UPDATE employee_documents SET attachment_id = NULL, status = 'Pendente', updated_at = ? WHERE id = ?").bind(nowText(), id).run();
    } else {
      if (!await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(String(b.attachmentId)).first()) fail(400, 'Anexo não encontrado.');
      await env.DB.prepare("UPDATE employee_documents SET attachment_id = ?, status = 'Enviado', updated_at = ? WHERE id = ?").bind(String(b.attachmentId), nowText(), id).run();
    }
  }
  if (b.expiresOn !== undefined) {
    if (b.expiresOn && !isoDate(b.expiresOn)) fail(400, 'Data de validade inválida.');
    await env.DB.prepare('UPDATE employee_documents SET expires_on = ?, updated_at = ? WHERE id = ?').bind(b.expiresOn || '', nowText(), id).run();
  }
}
async function deleteEmployeeItem(env, kind, id) {
  if (!ITEM_TABLE[kind]) fail(400, 'Tipo inválido.');
  const res = await env.DB.prepare(`DELETE FROM ${ITEM_TABLE[kind]} WHERE id = ?`).bind(id).run();
  if (!res.meta.changes) fail(404, 'Item não encontrado.');
}
async function readNotifications(env, user, id) {
  if (id) await env.DB.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').bind(id, user.id).run();
  else await env.DB.prepare('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0').bind(user.id).run();
}
// Dados de RH e de saúde (exames) só vão para quem tem a permissão de configurar (gestor).
async function loadHr(env, user) {
  const db = env.DB;
  const unread = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0').bind(user.id).first();
  const notes = (await db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY rowid DESC LIMIT 100').bind(user.id).all()).results;
  const out = {
    notifications: notes.map(n => ({id: n.id, title: n.title, body: n.body, link: n.link, read: !!n.read, createdAt: n.created_at})),
    unreadCount: unread ? unread.n : 0,
    employees: []
  };
  if (!user.perms.includes('configure')) return out;
  const emps = (await db.prepare('SELECT * FROM employees ORDER BY name').all()).results;
  const epis = (await db.prepare('SELECT * FROM employee_epis ORDER BY name').all()).results;
  const exams = (await db.prepare('SELECT * FROM employee_exams ORDER BY expires_on').all()).results;
  const docs = (await db.prepare('SELECT * FROM employee_documents ORDER BY kind, name').all()).results;
  out.employees = emps.map(e => ({
    id: e.id, name: e.name, roleTitle: e.role_title, email: e.email, phone: e.phone, hasLogin: !!e.user_id, active: !!e.active,
    epis: epis.filter(x => x.employee_id === e.id).map(x => ({id: x.id, name: x.name, caNumber: x.ca_number, deliveredOn: x.delivered_on, expiresOn: x.expires_on})),
    exams: exams.filter(x => x.employee_id === e.id).map(x => ({id: x.id, kind: x.kind, name: x.name, doneOn: x.done_on, validMonths: x.valid_months, expiresOn: x.expires_on})),
    documents: docs.filter(x => x.employee_id === e.id).map(x => ({id: x.id, kind: x.kind, name: x.name, expiresOn: x.expires_on, attachmentId: x.attachment_id, status: x.attachment_id ? 'Enviado' : 'Pendente'}))
  }));
  return out;
}
async function loadState(env, user) {
  await syncHrAlerts(env);
  return {...(await loadStateBase(env, user)), ...(await loadHr(env, user))};
}

/* ==================== Chamados ==================== */
// Usada só por operações de escrita: chamado arquivado não recebe mais alterações.
async function getTicket(env, id) {
  const t = await env.DB.prepare('SELECT * FROM tickets WHERE id = ?').bind(id).first();
  if (!t) fail(404, 'Chamado não encontrado.');
  if (t.archived) fail(409, 'Chamado arquivado. Restaure-o para continuar.');
  return t;
}
async function postMessage(env, ticketId, author, text, {internal = false, system = false} = {}) {
  await env.DB.prepare(
    'INSERT INTO ticket_messages (id, ticket_id, author, body, time_text, internal, system, seq) VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM ticket_messages WHERE ticket_id = ?))'
  ).bind(uid(), ticketId, author, text, nowText(), internal ? 1 : 0, system ? 1 : 0, ticketId).run();
}
/* ==================== Agenda ==================== */
async function validateAgenda(env, a) {
  if (!AGENDA_TYPES.includes(a.taskType)) fail(400, 'Selecione o tipo de tarefa.');
  const date = String(a.date || '');
  if (!isDate(date)) fail(400, 'Informe a data da visita.');
  const time = String(a.time || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) fail(400, 'Informe a hora da visita (HH:MM).');
  const technician = String(a.technician || '');
  const u = await env.DB.prepare('SELECT id FROM users WHERE name = ? AND active = 1').bind(technician).first();
  if (!u) fail(400, 'Selecione um técnico ativo.');
  const address = optStr(a.address, 255, 'Endereço');
  return {taskType: a.taskType, date, time, technician, address};
}
async function addAgenda(env, user, ticketId, a) {
  const t = await getTicket(env, ticketId);
  const v = await validateAgenda(env, a);
  let address = v.address;
  if (!address) {
    const c = await env.DB.prepare('SELECT address FROM clients WHERE company = ?').bind(t.client_company).first();
    address = c ? c.address : '';
  }
  // Período de execução: UMA visita só (um evento no Google Agenda), de "Data · De" até "Data · Até" (no máximo 31 dias).
  const dias = diasIntervalo(v.date, a.dateTo);
  const dateTo = dias.length > 1 ? dias[dias.length - 1] : '';
  const id = uid();
  await env.DB.prepare(
    `INSERT INTO agenda_items (id, ticket_id, task_type, scheduled_date, scheduled_to, scheduled_time, technician, address, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Aberta', ?, ?)`
  ).bind(id, ticketId, v.taskType, v.date, dateTo, v.time, v.technician, address, user.name, new Date().toISOString()).run();
  const fmt = iso => iso.split('-').reverse().join('/');
  const quando = dateTo ? `de ${fmt(v.date)} a ${fmt(dateTo)}` : `para ${fmt(v.date)}`;
  await postMessage(env, ticketId, 'Sistema', `${v.taskType} agendada ${quando} às ${v.time} com ${v.technician} (por ${user.name}).`, {system: true});
  const noGoogle = await syncGoogleCalendar(env, id);
  const visita = {ticketId, title: t.title, client: t.client_company, taskType: v.taskType, date: v.date, dateTo, time: v.time, technician: v.technician, address};
  await emailTechnicianVisit(env, visita);
  // A gestora recebe o convite do Google; se ele não saiu, recebe o aviso por e-mail.
  if (!noGoogle) await emailManagersVisit(env, visita);
  await notifyRhVisit(env, visita);
  return id;
}
function visitHtml(d, extra = '') {
  const fmt = iso => iso.split('-').reverse().join('/');
  const quando = d.dateTo ? `de ${fmt(d.date)} a ${fmt(d.dateTo)}, a partir das ${d.time}` : `em ${fmt(d.date)} às ${d.time}`;
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 8px">Visita agendada · Chamado #${d.ticketId}</h2>
    <p style="margin:0 0 4px"><strong>${escHtml(d.taskType)}</strong> ${escHtml(quando)}</p>
    <p style="margin:0 0 4px">Técnico: ${escHtml(d.technician)}</p>
    <p style="margin:0 0 4px">Cliente: ${escHtml(d.client)}</p>
    <p style="margin:0 0 4px">Chamado: ${escHtml(d.title)}</p>
    <p style="margin:0">Endereço: ${escHtml(d.address || 'endereço do cliente')}</p>${extra}</div>`;
}
/* Quem é avisado em TODA visita, além do técnico: gestora e RH (Configurações → Integrações). */
const VISIT_MANAGERS_DEFAULT = 'michele.camargo@balancaomega.com.br';
const splitEmails = s => [...new Set(String(s || '').toLowerCase().split(/[\s,;]+/).filter(Boolean))];
async function getVisitNotify(env) {
  try {
    const r = await env.DB.prepare('SELECT managers, rh FROM visit_notify WHERE id = 1').first();
    if (r) return {managers: r.managers, rh: r.rh};
  } catch { /* tabela criada no primeiro salvamento */ }
  return {managers: VISIT_MANAGERS_DEFAULT, rh: ''};
}
async function saveVisitNotify(env, b) {
  const clean = (v, label) => {
    const list = splitEmails(v);
    if (list.length > 10) fail(400, `${label}: limite de 10 e-mails.`);
    for (const e of list) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 255) fail(400, `${label}: e-mail inválido (${e.slice(0, 60)}).`);
    return list.join(', ');
  };
  const managers = clean(b.managers, 'Gestão'), rh = clean(b.rh, 'RH');
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS visit_notify (id INTEGER PRIMARY KEY CHECK (id = 1), managers TEXT NOT NULL DEFAULT '', rh TEXT NOT NULL DEFAULT '')").run();
  await env.DB.prepare('INSERT INTO visit_notify (id, managers, rh) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET managers = excluded.managers, rh = excluded.rh').bind(managers, rh).run();
}
async function emailManagersVisit(env, d) {
  try {
    const to = splitEmails((await getVisitNotify(env)).managers);
    if (to.length) await sendRawEmail(env, to, `Visita agendada · Chamado #${d.ticketId}`, visitHtml(d));
  } catch { /* e-mail não configurado ou falhou: o agendamento segue normal */ }
}
// Situação de EPIs, exames e documentos do técnico até o fim da visita. Vai só para o RH, nunca para o evento da agenda.
async function technicianSafety(env, technician, until) {
  const all = async (sql, ...p) => { try { return (await env.DB.prepare(sql).bind(...p).all()).results; } catch { return []; } };
  const doTecnico = '(SELECT id FROM employees WHERE active = 1 AND (name = ? OR user_id IN (SELECT id FROM users WHERE name = ?)))';
  const fmt = iso => iso.split('-').reverse().join('/');
  const hoje = hojeIso();
  // Uma linha por item: vale o registro com vencimento mais distante (sem vencimento = não vence).
  const resumo = rows => {
    const best = new Map();
    for (const x of rows) {
      const k = x.name.trim().toLowerCase(), cur = best.get(k);
      if (!cur || (cur.exp && (!x.exp || x.exp > cur.exp))) best.set(k, x);
    }
    return [...best.values()].map(x => {
      if (x.pendente) return {name: x.name, ok: false, text: 'documento pendente'};
      if (!x.exp) return {name: x.name, ok: true, text: 'sem vencimento informado'};
      if (x.exp < hoje) return {name: x.name, ok: false, text: `VENCIDO em ${fmt(x.exp)}`};
      if (x.exp < until) return {name: x.name, ok: false, text: `vence em ${fmt(x.exp)}, antes do fim da visita`};
      return {name: x.name, ok: true, text: `válido até ${fmt(x.exp)}`};
    });
  };
  const epis = resumo([
    ...await all("SELECT epi_type AS name, expires_on AS exp FROM epi_items WHERE technician = ? AND status = 'Entregue'", technician),
    ...await all(`SELECT name, expires_on AS exp FROM employee_epis WHERE employee_id IN ${doTecnico}`, technician, technician)
  ]);
  const exames = resumo([
    ...await all('SELECT exam_type AS name, expires_on AS exp FROM exam_records WHERE technician = ?', technician),
    ...await all(`SELECT name, expires_on AS exp FROM employee_exams WHERE employee_id IN ${doTecnico}`, technician, technician)
  ]);
  const docs = resumo((await all(`SELECT name, expires_on AS exp, status FROM employee_documents WHERE employee_id IN ${doTecnico}`, technician, technician))
    .map(x => ({name: x.name, exp: x.exp, pendente: x.status === 'Pendente'})));
  const grupos = [['EPIs', epis], ['Exames', exames], ['Documentos', docs]];
  return {grupos, pendencias: grupos.reduce((n, [, l]) => n + (l.length ? l.filter(x => !x.ok).length : 1), 0)};
}
// RH: aviso no sininho para quem tem a tela de RH e e-mail com a conferência do técnico.
async function notifyRhVisit(env, d) {
  try {
    const s = await technicianSafety(env, d.technician, d.dateTo || d.date);
    const situacao = s.pendencias ? `${s.pendencias} ponto(s) para conferir` : 'tudo em dia';
    try {
      const rh = (await env.DB.prepare(
        `SELECT u.id FROM users u LEFT JOIN profiles p ON p.id = u.profile_id
         WHERE u.active = 1 AND ((p.id IS NOT NULL AND p.screens LIKE '%"rh"%') OR (p.id IS NULL AND u.role = 'gestor'))`
      ).all()).results;
      await notifyUsers(env, rh.map(x => x.id), `Conferir EPIs e documentos · ${d.technician}`,
        `Visita do chamado #${d.ticketId} em ${d.date.split('-').reverse().join('/')} · ${situacao}`, '#/rh', `rhvisita:${d.ticketId}:${Date.now()}`);
    } catch { /* perfis ou avisos indisponíveis: segue para o e-mail */ }
    const to = splitEmails((await getVisitNotify(env)).rh);
    if (!to.length) return;
    const lista = s.grupos.map(([nome, itens]) => `<h3 style="margin:14px 0 4px;font-size:14px">${nome}</h3>` + (itens.length
      ? `<ul style="margin:0;padding-left:18px">${itens.map(x => `<li style="color:${x.ok ? '#111' : '#b42318'}">${escHtml(x.name)}: ${escHtml(x.text)}</li>`).join('')}</ul>`
      : '<p style="margin:0;color:#b42318">Nenhum registro no ATENDA.</p>')).join('');
    await sendRawEmail(env, to, `Conferir EPIs e documentos · ${String(d.technician).replace(/[\r\n]/g, ' ')} · Chamado #${d.ticketId}`,
      visitHtml(d, `<h2 style="margin:20px 0 0;font-size:16px">Conferência do técnico: ${situacao}</h2>${lista}`));
  } catch { /* o aviso ao RH nunca impede o agendamento */ }
}
// Avisa o técnico por e-mail, automaticamente, quando a visita é agendada (se o envio de e-mail estiver ativo e ele tiver e-mail).
async function emailTechnicianVisit(env, d) {
  try {
    const u = await env.DB.prepare('SELECT email FROM users WHERE name = ? AND active = 1').bind(d.technician).first();
    let to = u && u.email ? u.email : '';
    if (!to) { const e = await env.DB.prepare('SELECT email FROM employees WHERE name = ? AND active = 1').bind(d.technician).first(); to = e && e.email ? e.email : ''; }
    if (!to) return;
    await sendRawEmail(env, to, `Visita agendada · Chamado #${d.ticketId}`, visitHtml(d));
  } catch { /* e-mail não configurado ou falhou: o agendamento segue normal */ }
}
function diasIntervalo(de, ate) {
  const ini = new Date(de + 'T00:00:00Z');
  const fim = new Date((ate && ate >= de ? ate : de) + 'T00:00:00Z');
  const out = [];
  if (isNaN(ini) || isNaN(fim)) return [de];
  for (let d = ini; d <= fim && out.length < 31; d = new Date(d.getTime() + 86400000)) out.push(d.toISOString().slice(0, 10));
  return out.length ? out : [de];
}
async function patchAgenda(env, user, id, b) {
  const item = await env.DB.prepare('SELECT * FROM agenda_items WHERE id = ?').bind(id).first();
  if (!item) fail(404, 'Agendamento não encontrado.');
  if (b.status !== undefined) {
    if (!AGENDA_STATUS.includes(b.status)) fail(400, 'Status de agendamento inválido.');
    await env.DB.prepare('UPDATE agenda_items SET status = ? WHERE id = ?').bind(b.status, id).run();
    await postMessage(env, item.ticket_id, 'Sistema', `Agendamento de ${item.scheduled_date.split('-').reverse().join('/')} ${item.scheduled_time}: status "${b.status}" por ${user.name}.`, {system: true});
    await syncGoogleCalendar(env, id);
  }
}

async function createTicket(env, user, b) {
  const subject = reqStr(b.title, 'Assunto', 5, 160);
  const client = await env.DB.prepare('SELECT * FROM clients WHERE id = ? AND active = 1').bind(String(b.client || '')).first();
  if (!client) fail(400, 'Selecione um cliente ativo.');
  if (!CATEGORIES.includes(b.category)) fail(400, 'Selecione o tipo de chamado.');
  const sector = await env.DB.prepare('SELECT * FROM sectors WHERE id = ? AND active = 1').bind(String(b.sector || '')).first();
  if (!sector) fail(400, 'Selecione um setor ativo.');
  if (!PRIORITIES.includes(b.priority)) fail(400, 'Selecione a prioridade.');
  // Unidade e equipamento são opcionais, mas se vierem precisam pertencer ao cliente escolhido (migração v9).
  let unit = null, equipment = null;
  if (b.unitId) {
    unit = await env.DB.prepare('SELECT id FROM client_units WHERE id = ? AND client_id = ?').bind(String(b.unitId), client.id).first();
    if (!unit) fail(400, 'Unidade inválida para o cliente selecionado.');
  }
  if (b.equipmentId) {
    equipment = await env.DB.prepare('SELECT id FROM client_equipment WHERE id = ? AND client_id = ?').bind(String(b.equipmentId), client.id).first();
    if (!equipment) fail(400, 'Equipamento inválido para o cliente selecionado.');
  }
  const description = reqStr(b.description, 'Descrição', 1, 4000);
  const fields = (await env.DB.prepare('SELECT * FROM ticket_fields ORDER BY position').all()).results.map(toField);
  const custom = await validateFields(env, fields, typeof b.custom === 'object' && b.custom ? b.custom : {});
  // Valida a visita antes de criar o chamado, para não deixar chamado sem agenda por erro de preenchimento.
  if (b.visit) await validateAgenda(env, b.visit);
  const sla = await env.DB.prepare('SELECT res_hours FROM sla_policies WHERE priority = ?').bind(b.priority).first();
  const now = nowText();
  // Data de abertura e programação de execução (de/até) são de preenchimento livre: aceitam datas retroativas, sem trava.
  const scheduledFrom = b.scheduledFrom ? String(b.scheduledFrom).slice(0, 10) : '';
  const scheduledTo = b.scheduledTo ? String(b.scheduledTo).slice(0, 10) : '';
  const execTo = b.execTo ? String(b.execTo).slice(0, 10) : '';
  const res = await env.DB.prepare(
    `INSERT INTO tickets (title, client_company, category, priority, status, agent, team, sector_id, unit_id, equipment_id, sla, due_text, created_text, updated_text, custom_json, scheduled_from, scheduled_to, exec_to)
     VALUES (?, ?, ?, ?, 'Novo', 'Não atribuído', ?, ?, ?, ?, 'ok', ?, ?, 'Agora', ?, ?, ?, ?)`
  ).bind(subject, client.company, b.category, b.priority, sector.name, sector.id, unit ? unit.id : null, equipment ? equipment.id : null, `Vence em ${sla ? sla.res_hours : 24}h`, now, JSON.stringify(custom), scheduledFrom, scheduledTo, execTo).run();
  const id = res.meta.last_row_id;
  await env.DB.prepare(
    'INSERT INTO ticket_messages (id, ticket_id, author, body, time_text, internal, system, seq) VALUES (?, ?, ?, ?, ?, 0, 0, 1)'
  ).bind(uid(), id, client.name, description, now).run();
  if (b.visit) await addAgenda(env, user, id, b.visit);
  await notifyTicketOpened(env, id, client.company, subject);
  return id;
}
async function patchTicket(env, user, id, b) {
  if (b.archived !== undefined) {
    need(user, 'configure');
    const t = await env.DB.prepare('SELECT id FROM tickets WHERE id = ?').bind(id).first();
    if (!t) fail(404, 'Chamado não encontrado.');
    const flag = b.archived ? 1 : 0;
    await env.DB.prepare("UPDATE tickets SET archived = ?, updated_text = 'Agora' WHERE id = ?").bind(flag, id).run();
    await postMessage(env, id, 'Sistema', `Chamado ${flag ? 'arquivado' : 'restaurado'} por ${user.name}.`, {system: true});
    return;
  }
  await getTicket(env, id);
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) fail(400, 'Status inválido.');
    await env.DB.prepare("UPDATE tickets SET status = ?, updated_text = 'Agora' WHERE id = ?").bind(b.status, id).run();
    await postMessage(env, id, 'Sistema', `Status alterado para "${b.status}" por ${user.name}.`, {system: true});
  }
  if (b.agent !== undefined) {
    const agent = b.agent ? String(b.agent) : 'Não atribuído';
    if (agent !== 'Não atribuído') {
      const u = await env.DB.prepare('SELECT id FROM users WHERE name = ? AND active = 1').bind(agent).first();
      if (!u) fail(400, 'Responsável inválido.');
    }
    await env.DB.prepare("UPDATE tickets SET agent = ?, updated_text = 'Agora' WHERE id = ?").bind(agent, id).run();
    await postMessage(env, id, 'Sistema', `Responsável alterado para ${agent} por ${user.name}.`, {system: true});
    // As visitas ainda abertas passam a ser do novo responsável (e o evento no Google Agenda é atualizado).
    if (agent !== 'Não atribuído') {
      const abertas = (await env.DB.prepare("SELECT id FROM agenda_items WHERE ticket_id = ? AND status = 'Aberta' AND technician <> ?").bind(id, agent).all()).results;
      for (const ag of abertas) {
        await env.DB.prepare('UPDATE agenda_items SET technician = ? WHERE id = ?').bind(agent, ag.id).run();
        await syncGoogleCalendar(env, ag.id);
        // Trocou o técnico: o RH confere os EPIs e documentos do novo.
        const v = await env.DB.prepare('SELECT a.*, t.title, t.client_company FROM agenda_items a JOIN tickets t ON t.id = a.ticket_id WHERE a.id = ?').bind(ag.id).first();
        await notifyRhVisit(env, {ticketId: id, title: v.title, client: v.client_company, taskType: v.task_type, date: v.scheduled_date, dateTo: v.scheduled_to || '', time: v.scheduled_time, technician: agent, address: v.address});
      }
    }
  }
  // Edição dos dados de classificação do chamado (corrige erros de preenchimento).
  if (b.title !== undefined || b.category !== undefined || b.sector !== undefined || b.priority !== undefined || b.description !== undefined || b.scheduledFrom !== undefined || b.scheduledTo !== undefined || b.execTo !== undefined) {
    need(user, 'configure');
    const sets = [], vals = [];
    if (b.title !== undefined) { sets.push('title = ?'); vals.push(reqStr(b.title, 'Assunto', 5, 160)); }
    if (b.category !== undefined) {
      if (!CATEGORIES.includes(b.category)) fail(400, 'Selecione o tipo de chamado.');
      sets.push('category = ?'); vals.push(b.category);
    }
    if (b.priority !== undefined) {
      if (!PRIORITIES.includes(b.priority)) fail(400, 'Selecione a prioridade.');
      sets.push('priority = ?'); vals.push(b.priority);
    }
    if (b.sector !== undefined) {
      const sector = await env.DB.prepare('SELECT * FROM sectors WHERE id = ? AND active = 1').bind(String(b.sector)).first();
      if (!sector) fail(400, 'Selecione um setor ativo.');
      sets.push('sector_id = ?', 'team = ?'); vals.push(sector.id, sector.name);
    }
    // Datas de atendimento: livres, sem trava de retroatividade.
    if (b.scheduledFrom !== undefined) { sets.push('scheduled_from = ?'); vals.push(b.scheduledFrom ? String(b.scheduledFrom).slice(0, 10) : ''); }
    if (b.scheduledTo !== undefined) { sets.push('scheduled_to = ?'); vals.push(b.scheduledTo ? String(b.scheduledTo).slice(0, 10) : ''); }
    if (b.execTo !== undefined) { sets.push('exec_to = ?'); vals.push(b.execTo ? String(b.execTo).slice(0, 10) : ''); }
    if (sets.length) {
      vals.push(id);
      await env.DB.prepare(`UPDATE tickets SET ${sets.join(', ')}, updated_text = 'Agora' WHERE id = ?`).bind(...vals).run();
    }
    if (b.description !== undefined) {
      const description = reqStr(b.description, 'Descrição', 1, 4000);
      const first = await env.DB.prepare('SELECT id FROM ticket_messages WHERE ticket_id = ? ORDER BY seq LIMIT 1').bind(id).first();
      if (first) await env.DB.prepare('UPDATE ticket_messages SET body = ? WHERE id = ?').bind(description, first.id).run();
    }
    await postMessage(env, id, 'Sistema', `Chamado editado por ${user.name}.`, {system: true});
  }
}
/* Despesas de viagem (Autopag): uma linha por chamado; grava livremente, sem travar nada do chamado. */
function num(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; }
async function saveAutopag(env, user, ticketId, b) {
  need(user, 'receive');
  const t = await getTicket(env, ticketId);
  // Período: fixado na programação de execução do chamado (De/Até). Sem programação, usa o que foi informado.
  const dateFrom = t.scheduled_to ? String(t.scheduled_to).slice(0, 10) : (b.dateFrom ? String(b.dateFrom).slice(0, 10) : '');
  const dateTo = t.scheduled_to ? String(t.exec_to || t.scheduled_to).slice(0, 10) : (b.dateTo ? String(b.dateTo).slice(0, 10) : '');
  const row = {
    dateFrom, dateTo,
    km: num(b.km), vehicleRental: num(b.vehicleRental), fuel: num(b.fuel), food: num(b.food),
    lodging: num(b.lodging), dailyRate: num(b.dailyRate), roundTrip: b.roundTrip ? 1 : 0
  };
  await env.DB.prepare(
    `INSERT INTO travel_expenses (ticket_id, date_from, date_to, km, vehicle_rental, fuel, food, lodging, daily_rate, round_trip, updated_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ticket_id) DO UPDATE SET date_from=excluded.date_from, date_to=excluded.date_to, km=excluded.km,
       vehicle_rental=excluded.vehicle_rental, fuel=excluded.fuel, food=excluded.food, lodging=excluded.lodging,
       daily_rate=excluded.daily_rate, round_trip=excluded.round_trip, updated_text=excluded.updated_text WHERE closed = 0`
  ).bind(t.id, row.dateFrom, row.dateTo, row.km, row.vehicleRental, row.fuel, row.food, row.lodging, row.dailyRate, row.roundTrip, nowText()).run();
}
/* ==================== EPIs e exames do técnico (RH) ==================== */
const DATA_ISO = /^\d{4}-\d{2}-\d{2}$/;
function isoOrEmpty(v, campo) {
  const s = String(v || '').slice(0, 10);
  if (s && !DATA_ISO.test(s)) fail(400, `${campo} inválida.`);
  return s;
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function saveEpiType(env, b) {
  const name = reqStr(b.name, 'Nome do EPI', 2, 80);
  const dup = await env.DB.prepare('SELECT id FROM epi_types WHERE LOWER(name) = LOWER(?)').bind(name).first();
  if (dup) fail(409, 'Já existe um tipo de EPI com esse nome.');
  await env.DB.prepare('INSERT INTO epi_types (id, name, active) VALUES (?, ?, 1)').bind(uid(), name).run();
}
// Entrega de EPI: vinculada ao técnico, com CA, validade e certificado assinado (assinatura + nome + data/hora + hash de integridade).
async function saveEpiDelivery(env, user, b) {
  const technician = reqStr(b.technician, 'Técnico', 2, 120);
  const tipo = reqStr(b.epiType, 'Tipo de EPI', 2, 80);
  const deliveredOn = isoOrEmpty(b.deliveredOn, 'Data de entrega');
  if (!deliveredOn) fail(400, 'Informe a data de entrega.');
  const expiresOn = isoOrEmpty(b.expiresOn, 'Validade');
  const productLine = optStr(b.productLine, 120, 'Linha do EPI');
  const caNumber = optStr(b.caNumber, 30, 'CA');
  const signedName = reqStr(b.signedName, 'Nome de quem assinou', 2, 120);
  const signature = String(b.signature || '');
  if (!signature.startsWith('data:image/png;base64,') || signature.length > 300000) fail(400, 'Colete a assinatura do técnico antes de salvar.');
  const signedAt = nowText();
  const id = uid();
  const hash = await sha256Hex([id, technician, tipo, productLine, caNumber, deliveredOn, expiresOn, signedName, signedAt, signature].join('|'));
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO epi_items (id, technician, epi_type, product_line, ca_number, delivered_on, expires_on, status, status_reason,
        signed_name, signed_at, signature_png, record_hash, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Entregue', '', ?, ?, ?, ?, ?, ?)`
    ).bind(id, technician, tipo, productLine, caNumber, deliveredOn, expiresOn, signedName, signedAt, signature, hash, user.name, new Date().toISOString()),
  ]);
  // Ao providenciar um novo EPI para substituir um vencido/descartado/perdido, o antigo fica marcado como substituído.
  const replacesId = String(b.replacesId || '');
  if (replacesId) {
    await env.DB.prepare("UPDATE epi_items SET status = 'Substituído', status_reason = ? WHERE id = ? AND id <> ?")
      .bind(`Substituído pelo EPI entregue em ${deliveredOn}`, replacesId, id).run();
  }
}
async function patchEpiStatus(env, user, id, b) {
  const item = await env.DB.prepare('SELECT id FROM epi_items WHERE id = ?').bind(id).first();
  if (!item) fail(404, 'Entrega de EPI não encontrada.');
  const status = String(b.status || '');
  if (!['Descartado', 'Perdido', 'Entregue'].includes(status)) fail(400, 'Situação inválida.');
  const reason = optStr(b.reason, 200, 'Motivo');
  await env.DB.prepare('UPDATE epi_items SET status = ?, status_reason = ? WHERE id = ?').bind(status, reason, id).run();
}
// Exame do técnico: tipo, realização, vencimento e link da cópia.
async function saveExam(env, user, b) {
  const technician = reqStr(b.technician, 'Técnico', 2, 120);
  const examType = reqStr(b.examType, 'Tipo de exame', 2, 120);
  const performedOn = isoOrEmpty(b.performedOn, 'Data de realização');
  if (!performedOn) fail(400, 'Informe a data de realização.');
  const expiresOn = isoOrEmpty(b.expiresOn, 'Vencimento');
  const fileLink = optStr(b.fileLink, 500, 'Link da cópia');
  if (fileLink && !/^https?:\/\//i.test(fileLink)) fail(400, 'O link da cópia precisa começar com http:// ou https://');
  const notes = optStr(b.notes, 500, 'Observação');
  await env.DB.prepare(
    `INSERT INTO exam_records (id, technician, exam_type, performed_on, expires_on, file_link, notes, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(uid(), technician, examType, performedOn, expiresOn, fileLink, notes, user.name, new Date().toISOString()).run();
}
// EPIs e exames do chamado: registro rápido no próprio chamado, com aviso para quem tem a tela de RH.
async function saveTicketSafety(env, user, ticketId, b) {
  need(user, 'receive');
  const t = await getTicket(env, ticketId);
  const epis = optStr(b.epis, 2000, 'EPIs entregues');
  const exams = optStr(b.exams, 2000, 'Exames realizados');
  await env.DB.prepare(
    `INSERT INTO ticket_safety (ticket_id, epis, exams, updated_text) VALUES (?, ?, ?, ?)
     ON CONFLICT(ticket_id) DO UPDATE SET epis=excluded.epis, exams=excluded.exams, updated_text=excluded.updated_text`
  ).bind(t.id, epis, exams, nowText()).run();
  let rhUsers = [];
  try {
    rhUsers = (await env.DB.prepare(
      `SELECT u.id FROM users u LEFT JOIN profiles p ON p.id = u.profile_id
       WHERE u.active = 1 AND (
         (p.id IS NOT NULL AND p.screens LIKE '%"rh"%') OR
         (p.id IS NULL AND u.role = 'gestor')
       )`
    ).all()).results;
  } catch { /* migração v7 ainda não aplicada: sem perfis, ninguém tem a tela de RH ainda */ }
  if (rhUsers.length) {
    await notifyUsers(env, rhUsers.map(r => r.id), `EPIs e exames · Chamado #${t.id}`,
      `${t.client_company} · atualizado em ${nowText()}`, '#/rh', `safety:${t.id}:${Date.now()}`);
  }
}
async function deleteTicket(env, id) {
  const t = await env.DB.prepare('SELECT id FROM tickets WHERE id = ?').bind(id).first();
  if (!t) fail(404, 'Chamado não encontrado.');
  const inv = await env.DB.prepare('SELECT COUNT(*) AS n FROM invoices WHERE ticket_id = ?').bind(id).first();
  if (inv && inv.n > 0) fail(409, 'Este chamado tem NF-e emitida e não pode ser excluído. Arquive-o em vez disso.');
  await env.DB.prepare('DELETE FROM ticket_messages WHERE ticket_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM closing_reports WHERE ticket_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM agenda_items WHERE ticket_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM tasks WHERE ticket_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM tickets WHERE id = ?').bind(id).run();
}
async function deleteReport(env, id) {
  const r = await env.DB.prepare('SELECT status FROM closing_reports WHERE id = ?').bind(id).first();
  if (!r) fail(404, 'Relatório não encontrado.');
  if (r.status === 'approved') fail(409, 'Relatório validado já gerou NF-e e não pode ser excluído.');
  await env.DB.prepare('DELETE FROM closing_reports WHERE id = ?').bind(id).run();
}
async function postTicketMessage(env, user, id, b) {
  await getTicket(env, id);
  const text = reqStr(b.body, 'Mensagem', 1, 4000);
  await postMessage(env, id, user.name, text, {internal: !!b.internal});
  await env.DB.prepare("UPDATE tickets SET updated_text = 'Agora' WHERE id = ?").bind(id).run();
}

/* ==================== Relatórios e NF-e ==================== */
async function submitReport(env, user, ticketId, b) {
  const t = await getTicket(env, ticketId);
  if (t.status === 'Resolvido') fail(409, 'Chamado indisponível para encerramento.');
  const active = await env.DB.prepare("SELECT id FROM closing_reports WHERE ticket_id = ? AND status <> 'returned'").bind(ticketId).first();
  if (active) fail(409, 'Já existe um relatório aguardando revisão ou aprovado.');
  if (!TEMPLATE_NAMES[b.template]) fail(400, 'Selecione o tipo de relatório.');
  const tpl = await loadTemplate(env, b.template);
  // Tipo de serviço (código fiscal) não é mais escolhido ao escrever o relatório: é definido na validação, que gera a NF-e.
  const svc = null;
  // Itens extras ("+ Mais"): texto livre ou anexo, incluídos só neste relatório.
  const extras = Array.isArray(b.extras) ? b.extras.slice(0, 5) : [];
  const extraFields = [], extraValues = {};
  extras.forEach((x, i) => {
    const id = 'x' + (i + 1);
    const label = reqStr(x && x.label, 'Nome do campo extra', 2, 80);
    const kind = x.kind === 'attachment' ? 'attachment' : 'textarea';
    extraFields.push({id, label, kind, required: false, options: {list: [], free: false}});
    extraValues[id] = String(x.value ?? '');
  });
  const fields = [...tpl.fields, ...extraFields];
  const values = await validateFields(env, fields, {...(b.values || {}), ...extraValues});
  if (tpl.fields.some(f => f.id === 'value') && Number(values.value) <= 0) fail(400, 'O valor deve ser maior que zero.');
  const reportId = uid();
  try {
    await env.DB.prepare(
      `INSERT INTO closing_reports (id, ticket_id, ticket_category, author_id, author_name, template_id, template_name,
        service_id, service_name, service_code, fields_json, values_json, status, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).bind(reportId, ticketId, t.category, user.id, user.name, b.template, tpl.name, '', '', '',
      JSON.stringify(fields), JSON.stringify(values), new Date().toISOString()).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'Já existe um relatório aguardando revisão ou aprovado.');
    throw e;
  }
  await postMessage(env, ticketId, 'Sistema', `${tpl.name} enviado por ${user.name}. Aguardando validação.`, {system: true});
  // Encerramento do relatório fecha também a Autopag do chamado (custo final, reembolso e NF), se houver despesa lançada.
  if (b.autopag && typeof b.autopag === 'object') {
    let invoiceAttachmentId = null;
    if (b.autopag.invoiceAttachmentId) {
      if (!await env.DB.prepare('SELECT id FROM attachments WHERE id = ?').bind(String(b.autopag.invoiceAttachmentId)).first()) fail(400, 'Anexo da NF não encontrado.');
      invoiceAttachmentId = String(b.autopag.invoiceAttachmentId);
    }
    try {
      const has = await env.DB.prepare('SELECT ticket_id FROM travel_expenses WHERE ticket_id = ?').bind(ticketId).first();
      if (has) {
        const reimbursement = num(b.autopag.reimbursement);
        const invoiceSent = b.autopag.invoiceSent ? 1 : 0;
        await env.DB.prepare(
          'UPDATE travel_expenses SET reimbursement = ?, invoice_sent = ?, invoice_attachment_id = ?, closed = 1, updated_text = ? WHERE ticket_id = ?'
        ).bind(reimbursement, invoiceSent, invoiceAttachmentId, nowText(), ticketId).run();
      }
    } catch { /* migração v18 ainda não aplicada */ }
  }
}

async function invoiceIssues(env, r) {
  const fields = JSON.parse(r.fields_json), values = JSON.parse(r.values_json);
  const issues = fields.filter(f => f.required && !String(values[f.id] || '').trim()).map(f => `Campo obrigatório vazio: ${f.label}.`);
  if (!(Number(values.value) > 0)) issues.push('O relatório precisa de um "Valor (R$)" maior que zero.');
  const f = await env.DB.prepare('SELECT * FROM fiscal_config WHERE id = 1').first();
  if (!f || digits(f.cnpj).length !== 14 || !f.legal_name.trim() || !(f.iss_rate > 0)) {
    issues.push('Dados fiscais incompletos ou CNPJ inválido (Configurações → Dados fiscais).');
  }
  return {issues, fiscal: f, values};
}

async function reviewReport(env, user, reportId, b) {
  const r = await env.DB.prepare('SELECT * FROM closing_reports WHERE id = ?').bind(reportId).first();
  if (!r) fail(404, 'Relatório não encontrado.');
  if (r.status !== 'pending') fail(409, 'Este relatório já foi revisado.');
  if (r.author_id === user.id) fail(403, 'O autor não pode validar o próprio relatório.');
  const approve = b.approve === true;
  const feedback = optStr(b.feedback, 2000, 'Observação');
  const now = new Date().toISOString();
  // Na validação o revisor escolhe o tipo de serviço (código fiscal) usado na NF-e.
  // O tipo de serviço é opcional: sem ele (ou com dados fiscais incompletos) o relatório é validado e enviado ao cliente, só não gera a NF-e.
  if (approve && !r.service_name && b.service) {
    const svc = await env.DB.prepare('SELECT * FROM services WHERE id = ? AND active = 1').bind(String(b.service || '')).first();
    if (!svc) fail(400, 'Tipo de serviço inválido.');
    await env.DB.prepare('UPDATE closing_reports SET service_id = ?, service_name = ?, service_code = ? WHERE id = ? AND status = ?')
      .bind(svc.id, svc.name, svc.code, reportId, 'pending').run();
    Object.assign(r, {service_id: svc.id, service_name: svc.name, service_code: svc.code});
  }
  const update = env.DB.prepare(
    "UPDATE closing_reports SET status = ?, reviewer_id = ?, reviewer_name = ?, reviewed_at = ?, feedback = ? WHERE id = ? AND status = 'pending'"
  ).bind(approve ? 'approved' : 'returned', user.id, user.name, now, feedback, reportId);
  if (!approve) {
    await env.DB.batch([update]);
    await postMessage(env, r.ticket_id, 'Sistema', `${r.template_name} devolvido por ${user.name} para correção.`, {system: true});
    return;
  }
  const {issues, fiscal, values} = await invoiceIssues(env, r);
  if (!r.service_name) issues.unshift('Tipo de serviço não selecionado.');
  const gerarNf = issues.length === 0;
  const base = Number(values.value) || 0;
  const iss = gerarNf ? r2(base * fiscal.iss_rate / 100) : 0;
  const ticket = await env.DB.prepare('SELECT client_company FROM tickets WHERE id = ?').bind(r.ticket_id).first();
  const items = [];
  for (const f of JSON.parse(r.fields_json)) {
    let value = values[f.id] || '—';
    if (f.kind === 'attachment' && values[f.id]) {
      const a = await env.DB.prepare('SELECT filename FROM attachments WHERE id = ?').bind(values[f.id]).first();
      value = a ? `Anexo: ${a.filename}` : '—';
    }
    items.push({label: f.label, value});
  }
  const stmts = [update];
  if (gerarNf) stmts.push(env.DB.prepare(
      `INSERT INTO invoices (id, number, report_id, ticket_id, client, status, template_name, service_name, service_code,
        iss_rate, base, iss, net, items_json, created_at)
       VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM invoices), ?, ?, ?, 'Simulação — sem validade fiscal', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(uid(), reportId, r.ticket_id, ticket ? ticket.client_company : '—', r.template_name, r.service_name, r.service_code,
      fiscal.iss_rate, base, iss, r2(base - iss), JSON.stringify(items), now));
  stmts.push(env.DB.prepare(
      'INSERT INTO ticket_messages (id, ticket_id, author, body, time_text, internal, system, seq) VALUES (?, ?, ?, ?, ?, 0, 1, (SELECT COALESCE(MAX(seq), 0) + 1 FROM ticket_messages WHERE ticket_id = ?))'
    ).bind(uid(), r.ticket_id, 'Sistema', `${r.template_name} validado por ${user.name}. ${gerarNf ? 'NF-e demonstrativa gerada.' : `NF-e não gerada (${issues[0]})`}`, nowText(), r.ticket_id));
  await env.DB.batch(stmts);
  // Relatório validado: envia por e-mail ao cliente, se o e-mail estiver configurado/ativo e o cliente tiver e-mail cadastrado.
  try {
    const clientCompany = ticket ? ticket.client_company : '';
    const clientRow = await env.DB.prepare('SELECT email FROM clients WHERE company = ?').bind(clientCompany).first();
    if (clientRow && clientRow.email) {
      const cfg = await getEmailConfig(env);
      await sendReportEmail(env, clientRow.email, {ticketId: r.ticket_id, templateName: r.template_name, items, fromName: cfg.from_name || ''});
      await postMessage(env, r.ticket_id, 'Sistema', `${r.template_name} enviado por e-mail para ${clientRow.email}.`, {system: true});
    } else {
      await postMessage(env, r.ticket_id, 'Sistema', `E-mail não enviado: o cliente "${clientCompany}" não tem e-mail cadastrado.`, {system: true});
    }
  } catch (e) {
    // Não impede a validação, mas registra o motivo no histórico do chamado para o gestor corrigir e reenviar pelo botão "Enviar por e-mail".
    try { await postMessage(env, r.ticket_id, 'Sistema', `E-mail ao cliente não enviado: ${(e && e.message) || 'erro desconhecido'}`, {system: true}); } catch { /* ignora */ }
  }
}

/* ==================== Cadastros e configurações ==================== */
async function createUser(env, b) {
  const name = reqStr(b.name, 'Nome', 2, 100);
  const email = reqStr(b.email, 'Email', 5, 255).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Email inválido.');
  const profile = await getProfile(env, b.profileId || (ROLE_LABEL[b.role] ? 'p_' + b.role : ''));
  const password = String(b.password || '');
  if (password.length < 8) fail(400, 'A senha precisa ter pelo menos 8 caracteres.');
  const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (exists) fail(409, 'Já existe usuário com este email.');
  await env.DB.prepare('INSERT INTO users (id, name, email, role, active, password_hash, notify_chamados, profile_id) VALUES (?, ?, ?, ?, 1, ?, ?, ?)')
    .bind(uid(), name, email, roleFromPerms(profile.perms), await hashPassword(password), b.notifyChamados ? 1 : 0, profile.id).run();
}
async function deleteUser(env, requestingUser, id) {
  if (id === requestingUser.id) fail(400, 'Você não pode excluir o próprio usuário.');
  const target = await env.DB.prepare('SELECT id, role FROM users WHERE id = ?').bind(id).first();
  if (!target) fail(404, 'Usuário não encontrado.');
  if (target.role === 'gestor') {
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'gestor' AND active = 1 AND id <> ?").bind(id).first();
    if (!n.n) fail(409, 'Este é o único gestor ativo. Crie ou reative outro gestor antes de excluir este.');
  }
  // Histórico (chamados, relatórios) guarda o nome como texto e não é afetado.
  // Apaga explicitamente o que dependeria do usuário, em vez de confiar em cascata do banco.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM notifications WHERE user_id = ?').bind(id),
    env.DB.prepare('UPDATE employees SET user_id = NULL WHERE user_id = ?').bind(id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id)
  ]);
}
/* ==================== Senhas: alterar, redefinir pelo gestor, esqueci minha senha ==================== */
async function setUserPassword(env, id, password) {
  password = String(password || '');
  if (password.length < 8) fail(400, 'A senha precisa ter pelo menos 8 caracteres.');
  if (password.length > 200) fail(400, 'Senha longa demais.');
  const res = await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), id).run();
  if (!res.meta.changes) fail(404, 'Usuário não encontrado.');
}
// A própria pessoa troca a senha (precisa da atual). Outras sessões dela são encerradas; a atual continua.
async function changeOwnPassword(req, env, user, b) {
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  if (!row || !(await verifyPassword(String(b.current || ''), row.password_hash))) fail(400, 'A senha atual está incorreta.');
  await setUserPassword(env, user.id, b.password);
  const tok = getCookie(req, COOKIE) || '';
  await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').bind(user.id, await sha256hex(tok)).run();
}
const RESET_MS = 60 * 60 * 1000; // link de redefinição vale 1 hora
async function ensureResetTable(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0)').run();
}
// Sempre responde a mesma frase, exista ou não o e-mail, para não revelar quem tem cadastro.
async function forgotPassword(env, url, b) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Informe um e-mail válido.');
  const msg = 'Se este e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Confira a caixa de entrada e o spam. O link vale por 1 hora.';
  const user = await env.DB.prepare('SELECT id, name, email, active FROM users WHERE email = ?').bind(email).first();
  if (!user || !user.active) return msg;
  await ensureResetTable(env);
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?').bind(user.id, Date.now() - 2 * 60 * 1000).first();
  if (recent && recent.n) return msg; // evita vários e-mails seguidos
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM password_resets WHERE expires_at < ? OR user_id = ?').bind(Date.now(), user.id),
    env.DB.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)').bind(await sha256hex(token), user.id, Date.now() + RESET_MS, Date.now())
  ]);
  const link = `${url.origin}/?redefinir=${token}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <p>Olá, ${escHtml(user.name)}.</p>
    <p>Recebemos um pedido para criar uma nova senha no ATENDA.</p>
    <p><a href="${link}" style="display:inline-block;background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Criar nova senha</a></p>
    <p style="color:#667">O link vale por 1 hora e só pode ser usado uma vez. Se você não pediu, ignore este e-mail: sua senha atual continua valendo.</p></div>`;
  try { await sendRawEmail(env, user.email, 'ATENDA: criar nova senha', html); }
  catch {
    // Sem e-mail enviado, o pedido não conta: a pessoa pode tentar de novo na hora.
    await env.DB.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(user.id).run();
    fail(503, 'Não foi possível enviar o e-mail agora. Peça a um gestor para redefinir sua senha em Configurações > Usuários.');
  }
  return msg;
}

/* Entrar sem senha: e-mail com um código de 6 números e um link. Vale 15 minutos, uma vez só. */
const CODE_MS = 15 * 60 * 1000, CODE_TRIES = 5, CODES_PER_HOUR = 6;
async function ensureLoginCodes(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS login_codes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL, link_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)').run();
}
function sixDigits() {
  const n = new Uint32Array(1);
  do crypto.getRandomValues(n); while (n[0] >= 4294000000); // descarta a sobra para todos os códigos terem a mesma chance
  return String(n[0] % 1000000).padStart(6, '0');
}
async function requestLoginCode(env, url, b) {
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Informe um e-mail válido.');
  const msg = 'Se este e-mail estiver cadastrado, enviamos um código de acesso. Confira a caixa de entrada e o spam.';
  const user = await env.DB.prepare('SELECT id, name, email, active FROM users WHERE email = ?').bind(email).first();
  if (!user || !user.active) return msg;
  await ensureLoginCodes(env);
  const now = Date.now();
  const c = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM login_codes WHERE user_id = ? AND created_at > ?').bind(user.id, now - 60 * 60 * 1000).first();
  if (c && (c.n >= CODES_PER_HOUR || (c.last && c.last > now - 60 * 1000))) return msg;
  const id = uid(), code = sixDigits(), token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const link = `${url.origin}/?entrar=${token}`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <p>Olá, ${escHtml(user.name)}.</p>
    <p>Seu código para entrar no ATENDA:</p>
    <p style="font-size:30px;font-weight:bold;letter-spacing:6px;margin:12px 0">${code}</p>
    <p>Ou entre direto pelo botão:</p>
    <p><a href="${link}" style="display:inline-block;background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Entrar no ATENDA</a></p>
    <p style="color:#667">Vale por 15 minutos e só pode ser usado uma vez. Não passe este código para ninguém. Se você não pediu, ignore este e-mail.</p></div>`;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_codes WHERE created_at < ?').bind(now - 60 * 60 * 1000),
    env.DB.prepare('INSERT INTO login_codes (id, user_id, code_hash, link_hash, expires_at, attempts, used, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)').bind(id, user.id, await sha256hex(`${id}:${code}`), await sha256hex(token), now + CODE_MS, now)
  ]);
  try { await sendRawEmail(env, user.email, 'ATENDA: seu código de acesso', html); }
  catch {
    await env.DB.prepare('DELETE FROM login_codes WHERE id = ?').bind(id).run();
    fail(503, 'Não foi possível enviar o e-mail agora. Entre com a sua senha ou fale com um gestor.');
  }
  // Só o código mais novo vale.
  await env.DB.prepare('UPDATE login_codes SET used = 1 WHERE user_id = ? AND id <> ?').bind(user.id, id).run();
  return msg;
}
async function loginWithCode(env, b) {
  await ensureLoginCodes(env);
  const now = Date.now();
  let row;
  if (b.token) {
    row = await env.DB.prepare('SELECT * FROM login_codes WHERE link_hash = ? AND used = 0 AND expires_at > ?').bind(await sha256hex(String(b.token)), now).first();
    if (!row) fail(400, 'Este link expirou ou já foi usado. Peça um novo código.');
  } else {
    const bad = 'Código incorreto ou vencido. Confira os 6 números ou peça um novo código.';
    const code = String(b.code || '').replace(/\D/g, '');
    row = await env.DB.prepare('SELECT c.* FROM login_codes c JOIN users u ON u.id = c.user_id WHERE u.email = ? AND c.used = 0 AND c.expires_at > ? ORDER BY c.created_at DESC LIMIT 1').bind(String(b.email || '').trim().toLowerCase(), now).first();
    if (!row) fail(400, bad);
    // Conta a tentativa antes de conferir: no máximo 5 por código.
    const t = await env.DB.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ? AND used = 0 AND attempts < ?').bind(row.id, CODE_TRIES).run();
    if (!t.meta.changes) fail(400, 'Muitas tentativas com este código. Peça um novo código.');
    if (await sha256hex(`${row.id}:${code}`) !== row.code_hash) fail(400, bad);
  }
  const claim = await env.DB.prepare('UPDATE login_codes SET used = 1 WHERE id = ? AND used = 0').bind(row.id).run();
  if (!claim.meta.changes) fail(400, 'Este código já foi usado. Peça um novo código.');
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.user_id).first();
  if (!user || !user.active) fail(401, 'Este usuário está desativado.');
  return startSession(env, user);
}
async function resetPassword(env, b) {
  const token = String(b.token || '');
  if (token.length < 20) fail(400, 'Link inválido. Peça um novo em "Esqueci minha senha".');
  await ensureResetTable(env);
  const th = await sha256hex(token);
  const r = await env.DB.prepare('SELECT user_id, expires_at, used FROM password_resets WHERE token_hash = ?').bind(th).first();
  if (!r || r.used || r.expires_at < Date.now()) fail(400, 'Este link expirou ou já foi usado. Peça um novo em "Esqueci minha senha".');
  await setUserPassword(env, r.user_id, b.password);
  await env.DB.batch([
    env.DB.prepare('UPDATE password_resets SET used = 1 WHERE token_hash = ?').bind(th),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(r.user_id)
  ]);
}

async function getProfile(env, id) {
  const p = id ? await env.DB.prepare('SELECT * FROM profiles WHERE id = ?').bind(String(id)).first() : null;
  if (!p) fail(400, 'Escolha o perfil de acesso.');
  return {id: p.id, name: p.name, builtin: !!p.builtin, perms: parseList(p.perms, PERM_KEYS), screens: parseList(p.screens, ALL_SCREENS)};
}
async function findProfile(env, id) {
  const p = await env.DB.prepare('SELECT id FROM profiles WHERE id = ?').bind(String(id)).first();
  if (!p) fail(404, 'Perfil não encontrado.');
  return getProfile(env, id);
}
function profileInput(b, partial) {
  const out = {};
  if (!partial || b.name !== undefined) out.name = reqStr(b.name, 'Nome do perfil', 2, 60);
  if (!partial || b.perms !== undefined) {
    if (!Array.isArray(b.perms)) fail(400, 'Permissões inválidas.');
    out.perms = PERM_KEYS.filter(k => b.perms.includes(k));
  }
  if (!partial || b.screens !== undefined) {
    if (!Array.isArray(b.screens)) fail(400, 'Telas inválidas.');
    out.screens = ALL_SCREENS.filter(k => b.screens.includes(k));
    if (!out.screens.length) fail(400, 'Marque pelo menos uma tela.');
  }
  return out;
}
async function createProfile(env, b) {
  const p = profileInput(b, false);
  if (await env.DB.prepare('SELECT id FROM profiles WHERE name = ?').bind(p.name).first()) fail(409, 'Já existe perfil com este nome.');
  const id = uid();
  await env.DB.prepare('INSERT INTO profiles (id, name, perms, screens, builtin, created_at) VALUES (?, ?, ?, ?, 0, ?)')
    .bind(id, p.name, JSON.stringify(p.perms), JSON.stringify(p.screens), nowText()).run();
  return id;
}
async function patchProfile(env, user, id, b) {
  if (id === GESTOR_PROFILE) fail(400, 'O perfil Gestor tem acesso total e não pode ser alterado.');
  const cur = await findProfile(env, id);
  const p = profileInput(b, true);
  if (p.name && await env.DB.prepare('SELECT id FROM profiles WHERE name = ? AND id <> ?').bind(p.name, id).first()) fail(409, 'Já existe perfil com este nome.');
  const perms = p.perms || cur.perms, screens = p.screens || cur.screens;
  // Quem está editando não pode tirar de si mesmo o acesso às configurações.
  if (user.profileId === id && (!perms.includes('configure') || !screens.includes('config'))) {
    fail(400, 'Você usa este perfil: ele precisa manter a tela Configurações e a permissão de configurar.');
  }
  await env.DB.batch([
    env.DB.prepare('UPDATE profiles SET name = ?, perms = ?, screens = ? WHERE id = ?').bind(p.name || cur.name, JSON.stringify(perms), JSON.stringify(screens), id),
    env.DB.prepare('UPDATE users SET role = ? WHERE profile_id = ?').bind(roleFromPerms(perms), id)
  ]);
}
async function deleteProfile(env, id) {
  const cur = await findProfile(env, id);
  if (cur.builtin) fail(400, 'Os perfis padrão não podem ser excluídos.');
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE profile_id = ?').bind(id).first();
  if (n.n) fail(409, 'Há usuários com este perfil. Troque o perfil deles antes de excluir.');
  await env.DB.prepare('DELETE FROM profiles WHERE id = ?').bind(id).run();
}
async function createClient(env, b) {
  const name = reqStr(b.name, 'Nome', 2, 100);
  const company = reqStr(b.company, 'Empresa', 2, 100);
  const email = optStr(b.email, 255, 'Email');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Email inválido.');
  const initials = company.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  await env.DB.prepare('INSERT INTO clients (id, name, company, email, phone, doc, address, initials, active, link_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
    .bind(uid(), name, company, email, optStr(b.phone, 30), optStr(b.doc, 20), optStr(b.address, 255, 'Endereço'), initials, newToken()).run();
}
async function updateClient(env, id, b) {
  const name = reqStr(b.name, 'Nome', 2, 100);
  const company = reqStr(b.company, 'Empresa', 2, 100);
  const email = optStr(b.email, 255, 'Email');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Email inválido.');
  const phone = optStr(b.phone, 30);
  const doc = optStr(b.doc, 20);
  const address = optStr(b.address, 255, 'Endereço');
  const initials = company.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const res = await env.DB.prepare('UPDATE clients SET name = ?, company = ?, email = ?, phone = ?, doc = ?, address = ?, initials = ? WHERE id = ?')
    .bind(name, company, email, phone, doc, address, initials, id).run();
  if (!res.meta.changes) fail(404, 'Cliente não encontrado.');
}
async function deleteClient(env, id) {
  const c = await env.DB.prepare('SELECT company FROM clients WHERE id = ?').bind(id).first();
  if (!c) fail(404, 'Cliente não encontrado.');
  const t = await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets WHERE client_company = ?').bind(c.company).first();
  if (t && t.n > 0) fail(409, 'Este cliente tem chamados no histórico e não pode ser excluído. Arquive-o em vez disso.');
  await env.DB.prepare('DELETE FROM client_units WHERE client_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM client_equipment WHERE client_id = ?').bind(id).run();
  await env.DB.prepare('DELETE FROM clients WHERE id = ?').bind(id).run();
}
async function getActiveClient(env, id) {
  const c = await env.DB.prepare('SELECT id FROM clients WHERE id = ? AND active = 1').bind(String(id || '')).first();
  if (!c) fail(404, 'Cliente não encontrado.');
  return c;
}
async function createClientUnit(env, clientId, b) {
  await getActiveClient(env, clientId);
  const name = reqStr(b.name, 'Nome da unidade', 2, 160);
  const address = optStr(b.address, 255, 'Endereço');
  const id = uid();
  await env.DB.prepare('INSERT INTO client_units (id, client_id, name, address, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, clientId, name, address, nowText()).run();
  return {id, name, address};
}
async function createClientEquipment(env, clientId, b) {
  await getActiveClient(env, clientId);
  const name = reqStr(b.name, 'Nome do equipamento', 2, 160);
  const model = optStr(b.model, 120, 'Modelo');
  const serial = optStr(b.serialNumber, 120, 'Identificador/nº de série');
  const id = uid();
  await env.DB.prepare('INSERT INTO client_equipment (id, client_id, name, model, serial_number, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, clientId, name, model, serial, nowText()).run();
  return {id, name, model, serialNumber: serial};
}
function optNum(v, label = 'Número') {
  if (v === undefined || v === null || v === '') return 0;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) fail(400, `${label}: informe um número válido.`);
  return n;
}
async function createProduct(env, b) {
  const name = reqStr(b.name, 'Nome do produto', 2, 160);
  const description = optStr(b.description, 500, 'Descrição');
  const category = optStr(b.category, 120, 'Categoria');
  const equipmentName = optStr(b.equipmentName, 160, 'Equipamento associado');
  const cost = optNum(b.cost, 'Custo unitário');
  const price = optNum(b.price, 'Valor unitário');
  const stockQty = optNum(b.stockQty, 'Estoque');
  const minStock = optNum(b.minStock, 'Estoque mínimo');
  const id = uid();
  await env.DB.prepare('INSERT INTO products (id, name, description, category, equipment_name, cost, price, stock_qty, min_stock, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
    .bind(id, name, description, category, equipmentName, cost, price, stockQty, minStock, nowText()).run();
  return {id, name, description, category, equipmentName, cost, price, stockQty, minStock, active: true};
}
async function createCatalogService(env, b) {
  const name = reqStr(b.name, 'Nome do serviço', 2, 160);
  const externalCode = optStr(b.externalCode, 60, 'Código externo');
  const price = optNum(b.price, 'Preço');
  const id = uid();
  await env.DB.prepare('INSERT INTO catalog_services (id, name, price, external_code, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
    .bind(id, name, price, externalCode, nowText()).run();
  return {id, name, price, externalCode, active: true};
}
async function createTask(env, b) {
  const title = reqStr(b.title, 'Título', 3, 160);
  const agent = String(b.agent || '');
  const u = await env.DB.prepare('SELECT id FROM users WHERE name = ? AND active = 1').bind(agent).first();
  if (!u) fail(400, 'Responsável inválido.');
  if (!isDate(String(b.due || ''))) fail(400, 'Informe um prazo válido.');
  if (!PRIORITIES.includes(b.priority)) fail(400, 'Prioridade inválida.');
  const ticketId = Number(b.ticket);
  await getTicket(env, ticketId);
  await env.DB.prepare('INSERT INTO tasks (id, title, agent, due, priority, done, ticket_id) VALUES (?, ?, ?, ?, ?, 0, ?)')
    .bind(uid(), title, agent, b.due, b.priority, ticketId).run();
}
async function createSector(env, b) {
  const name = reqStr(b.name, 'Nome', 2, 80);
  if (!SECTOR_TYPES.includes(b.type)) fail(400, 'Tipo de setor inválido.');
  try {
    await env.DB.prepare('INSERT INTO sectors (id, name, type, active) VALUES (?, ?, ?, 1)').bind(uid(), name, b.type).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'Setor já existente.');
    throw e;
  }
}
async function createService(env, b) {
  const name = reqStr(b.name, 'Nome do serviço', 2, 120);
  const code = String(b.code || '').trim();
  if (!/^\d{1,2}\.\d{2}$/.test(code)) fail(400, 'Código LC 116 no formato 1.07.');
  await env.DB.prepare('INSERT INTO services (id, name, code, active) VALUES (?, ?, ?, 1)').bind(uid(), name, code).run();
}

/* ==================== Integração Omie ====================
   Adaptador para a API REST v1 do Omie (https://app.omie.com.br/api/v1/...).
   Observação: os nomes de chamada e de campos abaixo seguem a documentação pública do Omie,
   mas não puderam ser testados contra uma conta real nesta implementação (sem credenciais
   disponíveis). Ao configurar com uma chave de verdade, use "Testar conexão" primeiro; se o Omie
   devolver um erro de campo, ele aparece na tela tal como veio da API, para ajustarmos aqui. */
async function getOmieConfig(env) {
  const o = await env.DB.prepare('SELECT * FROM omie_config WHERE id = 1').first();
  if (!o || !o.app_key || !o.app_secret) fail(400, 'Configure o App Key e o App Secret do Omie antes de usar a integração.');
  return o;
}
async function omieCall(env, module, call, param) {
  const cfg = await getOmieConfig(env);
  const res = await fetch(`https://app.omie.com.br/api/v1/${module}/`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({call, param: [param], app_key: cfg.app_key, app_secret: cfg.app_secret})
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.faultstring) {
    fail(502, `Omie recusou a chamada (${call}): ${out.faultstring || res.status}`);
  }
  return out;
}
async function saveOmieConfig(env, b) {
  const appKey = reqStr(b.appKey, 'App Key', 4, 60);
  const enabled = b.enabled ? 1 : 0;
  // "__manter__" (vindo do formulário quando o campo é deixado em branco) preserva o App Secret já salvo.
  if (String(b.appSecret || '') === '__manter__') {
    const cur = await env.DB.prepare('SELECT app_secret FROM omie_config WHERE id = 1').first();
    if (!cur || !cur.app_secret) fail(400, 'Informe o App Secret do Omie.');
    await env.DB.prepare('UPDATE omie_config SET app_key = ?, enabled = ? WHERE id = 1').bind(appKey, enabled).run();
    return;
  }
  const appSecret = reqStr(b.appSecret, 'App Secret', 4, 120);
  await env.DB.prepare('UPDATE omie_config SET app_key = ?, app_secret = ?, enabled = ? WHERE id = 1').bind(appKey, appSecret, enabled).run();
}
async function testOmieConnection(env) {
  await omieCall(env, 'geral/clientes', 'ListarClientes', {pagina: 1, registros_por_pagina: 1, apenas_importado_api: 'N'});
  const now = nowText();
  await env.DB.prepare('UPDATE omie_config SET last_test_text = ? WHERE id = 1').bind(`Conexão OK em ${now}`).run();
  return `Conexão com o Omie confirmada em ${now}.`;
}
async function syncClientsToOmie(env) {
  const clients = (await env.DB.prepare('SELECT * FROM clients WHERE active = 1').all()).results;
  let sent = 0, failed = 0;
  for (const c of clients) {
    try {
      await omieCall(env, 'geral/clientes', 'IncluirCliente', {
        codigo_cliente_integracao: c.id,
        razao_social: c.company,
        nome_fantasia: c.name || c.company,
        cnpj_cpf: digits(c.doc) || undefined,
        email: c.email || undefined,
        endereco: c.address || undefined
      });
      await env.DB.prepare('UPDATE clients SET omie_code = ? WHERE id = ?').bind(c.id, c.id).run();
      sent++;
    } catch { failed++; }
  }
  await env.DB.prepare('UPDATE omie_config SET last_sync_text = ? WHERE id = 1').bind(`Clientes: ${sent} enviados, ${failed} com erro em ${nowText()}`).run();
  return `${sent} cliente(s) enviados ao Omie, ${failed} com erro.`;
}
async function syncProductsToOmie(env) {
  const products = (await env.DB.prepare('SELECT * FROM products WHERE active = 1').all()).results;
  let sent = 0, failed = 0;
  for (const p of products) {
    try {
      await omieCall(env, 'geral/produtos', 'IncluirProduto', {
        codigo_produto_integracao: p.id,
        descricao: p.name,
        unidade: 'UN',
        valor_unitario: p.price || 0,
        ncm: '00000000'
      });
      await env.DB.prepare('UPDATE products SET omie_code = ? WHERE id = ?').bind(p.id, p.id).run();
      sent++;
    } catch { failed++; }
  }
  await env.DB.prepare('UPDATE omie_config SET last_sync_text = ? WHERE id = 1').bind(`Produtos: ${sent} enviados, ${failed} com erro em ${nowText()}`).run();
  return `${sent} produto(s) enviados ao Omie, ${failed} com erro.`;
}
async function syncServicesToOmie(env) {
  const services = (await env.DB.prepare('SELECT * FROM catalog_services WHERE active = 1').all()).results;
  let sent = 0, failed = 0;
  for (const s of services) {
    try {
      await omieCall(env, 'servicos/servico', 'IncluirCadastroServico', {
        codigo_servico_integracao: s.id,
        descricao: s.name,
        valor_unitario: s.price || 0
      });
      await env.DB.prepare('UPDATE catalog_services SET omie_code = ? WHERE id = ?').bind(s.id, s.id).run();
      sent++;
    } catch { failed++; }
  }
  await env.DB.prepare('UPDATE omie_config SET last_sync_text = ? WHERE id = 1').bind(`Serviços: ${sent} enviados, ${failed} com erro em ${nowText()}`).run();
  return `${sent} serviço(s) enviados ao Omie, ${failed} com erro.`;
}
async function emitOmieNfse(env, invoiceId) {
  const inv = await env.DB.prepare('SELECT * FROM invoices WHERE id = ?').bind(invoiceId).first();
  if (!inv) fail(404, 'NF-e demonstrativa não encontrada.');
  if (inv.omie_nfse_number) fail(409, 'Esta NF-e já foi emitida pelo Omie.');
  const out = await omieCall(env, 'servicos/nfse', 'IncluirNfse', {
    cCodIntNFSe: inv.id,
    nCodCliente: 0, // preenchido após o cliente estar sincronizado (ver "Sincronizar clientes" em Cadastro)
    cCodServico: inv.service_code,
    nValorServicos: inv.base,
    dDataEmissao: nowText().slice(0, 10)
  });
  const numero = String(out.nNumeroNFSe || out.cCodStatus || 'enviado');
  await env.DB.prepare('UPDATE invoices SET omie_nfse_number = ?, omie_nfse_status = ? WHERE id = ?')
    .bind(numero, 'Enviado ao Omie', invoiceId).run();
  return `NF-e enviada ao Omie (protocolo ${numero}).`;
}

/* ==================== Assistente de IA ====================
   Resumo de chamados, análise de chamados recorrentes e rascunho de tutoriais de autoatendimento.
   Usa a API de mensagens da Anthropic; a chave fica guardada em ai_config (configurada pelo gestor
   em Configurações, do mesmo jeito que a integração Omie), nunca em código. */
async function getAiConfig(env) {
  const c = await env.DB.prepare('SELECT * FROM ai_config WHERE id = 1').first();
  if (!c || !c.enabled || !c.api_key) fail(400, 'Configure e ative a chave de IA em Configurações antes de usar o assistente.');
  return c;
}
async function callAI(env, system, userText, maxTokens = 1024) {
  const cfg = await getAiConfig(env);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {'content-type': 'application/json', 'x-api-key': cfg.api_key, 'anthropic-version': '2023-06-01'},
    body: JSON.stringify({model: 'claude-sonnet-4-5', max_tokens: maxTokens, system, messages: [{role: 'user', content: userText}]})
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || out.type === 'error') fail(502, `A IA recusou a chamada: ${(out.error && out.error.message) || res.status}`);
  const text = (out.content || []).map(b => b.text || '').join('').trim();
  if (!text) fail(502, 'A IA não retornou texto.');
  return text;
}
async function saveAiConfig(env, b) {
  const enabled = b.enabled ? 1 : 0;
  // "__manter__" (campo deixado em branco no formulário) preserva a chave já salva.
  if (String(b.apiKey || '') === '__manter__') {
    const cur = await env.DB.prepare('SELECT api_key FROM ai_config WHERE id = 1').first();
    if (!cur || !cur.api_key) fail(400, 'Informe a chave de API.');
    await env.DB.prepare('UPDATE ai_config SET enabled = ? WHERE id = 1').bind(enabled).run();
    return;
  }
  const apiKey = reqStr(b.apiKey, 'Chave de API', 8, 200);
  await env.DB.prepare('UPDATE ai_config SET api_key = ?, enabled = ? WHERE id = 1').bind(apiKey, enabled).run();
}
async function testAiConnection(env) {
  await callAI(env, 'Responda só com a palavra ok.', 'teste de conexão', 10);
  const now = nowText();
  await env.DB.prepare('UPDATE ai_config SET last_test_text = ? WHERE id = 1').bind(`Conexão OK em ${now}`).run();
  return `Conexão com a IA confirmada em ${now}.`;
}
async function summarizeTicket(env, ticketId) {
  const t = await getTicket(env, ticketId);
  const msgs = (await env.DB.prepare('SELECT author, body, system FROM ticket_messages WHERE ticket_id = ? ORDER BY seq').bind(ticketId).all()).results;
  const thread = msgs.filter(m => !m.system).map(m => `${m.author}: ${m.body}`).join('\n');
  if (!thread.trim()) fail(400, 'Este chamado ainda não tem mensagens para resumir.');
  return await callAI(env,
    'Você resume chamados de suporte técnico em português do Brasil. Seja objetivo: de 3 a 5 frases, direto ao ponto, sem repetir o óbvio e sem inventar informação que não está na conversa.',
    `Título: ${t.title}\nCliente: ${t.client_company}\nCategoria: ${t.category}\n\nConversa:\n${thread}\n\nResuma este atendimento.`);
}
async function analyzeRecurringTickets(env) {
  const rows = (await env.DB.prepare('SELECT title, category, created_text FROM tickets ORDER BY created_text DESC LIMIT 300').all()).results;
  if (rows.length < 3) fail(400, 'Poucos chamados registrados ainda para uma análise útil.');
  const lista = rows.map(r => `- [${r.category}] ${r.title}`).join('\n');
  return await callAI(env,
    'Você analisa listas de chamados de suporte técnico em português do Brasil e identifica problemas recorrentes. ' +
    'Responda em tópicos curtos: liste de 3 a 6 problemas que mais se repetem, com uma estimativa de frequência e uma ' +
    'sugestão prática para reduzir a recorrência de cada um. Não invente números exatos que não dá para calcular pela lista.',
    `Lista de chamados (mais recentes primeiro):\n${lista}`, 1400);
}
async function draftSelfHelpGuide(env, b) {
  const category = optStr(b.category, 100, 'Categoria');
  const topic = reqStr(b.topic, 'Assunto', 3, 200);
  const text = await callAI(env,
    'Você escreve tutoriais curtos de autoatendimento para clientes de suporte técnico, em português do Brasil, em passos ' +
    'simples e numerados, sem jargão técnico, do jeito que um provedor de internet orienta o cliente a testar antes de ligar ' +
    'pro suporte. Responda SOMENTE com um JSON no formato {"title": "...", "steps": ["passo 1", "passo 2", ...]}, sem nenhum texto antes ou depois.',
    `Categoria do chamado: ${category || 'Geral'}\nProblema: ${topic}\nEscreva um tutorial de até 6 passos para o cliente tentar resolver sozinho antes de precisar de um técnico.`, 700);
  let parsed;
  try { parsed = JSON.parse(text.replace(/^```json\s*|```\s*$/g, '').trim()); } catch { fail(502, 'A IA retornou um formato inesperado. Tente novamente.'); }
  if (!parsed.title || !Array.isArray(parsed.steps) || !parsed.steps.length) fail(502, 'A IA retornou um tutorial incompleto. Tente novamente.');
  return {title: String(parsed.title).slice(0, 200), category, steps: parsed.steps.map(s => String(s).slice(0, 300)).slice(0, 10)};
}
async function createGuide(env, b) {
  const title = reqStr(b.title, 'Título', 3, 200);
  const category = optStr(b.category, 100, 'Categoria');
  const steps = (Array.isArray(b.steps) ? b.steps : []).map(s => String(s || '').trim()).filter(Boolean);
  if (!steps.length) fail(400, 'Adicione ao menos um passo.');
  await env.DB.prepare('INSERT INTO self_help_guides (id, category, title, steps_json, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(uid(), category, title, JSON.stringify(steps.slice(0, 10)), nowText()).run();
}
async function deleteGuide(env, id) {
  const res = await env.DB.prepare('DELETE FROM self_help_guides WHERE id = ?').bind(id).run();
  if (!res.meta.changes) fail(404, 'Tutorial não encontrado.');
}

/* ==================== E-mail ao cliente ====================
   Envia o relatório de encerramento validado por e-mail, usando a API da Resend
   (https://resend.com). A chave fica guardada em email_config, configurada pelo gestor
   em Configurações, do mesmo jeito que a integração Omie e o assistente de IA. */
async function getEmailConfig(env) {
  const c = await env.DB.prepare('SELECT * FROM email_config WHERE id = 1').first();
  if (!c || !c.enabled || !c.api_key || !c.from_email) fail(400, 'Configure e ative o envio de e-mail em Configurações antes de usar.');
  return c;
}
async function sendRawEmail(env, to, subject, html) {
  const cfg = await getEmailConfig(env);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {'content-type': 'application/json', authorization: `Bearer ${cfg.api_key}`},
    body: JSON.stringify({from: cfg.from_name ? `${String(cfg.from_name).replace(/[<>"]/g, '')} <${cfg.from_email}>` : cfg.from_email, to: [].concat(to), reply_to: cfg.reply_to || cfg.from_email, subject, html})
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) fail(502, `O envio de e-mail falhou: ${(out && out.message) || res.status}`);
  return out;
}
async function saveEmailConfig(env, b) {
  const enabled = b.enabled ? 1 : 0;
  const fromEmail = reqStr(b.fromEmail, 'E-mail remetente', 5, 255);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) fail(400, 'E-mail remetente inválido.');
  const fromName = optStr(b.fromName, 80, 'Nome do remetente');
  const replyTo = optStr(b.replyTo, 255, 'Responder para');
  if (replyTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) fail(400, 'E-mail de "Responder para" inválido.');
  // Bancos sem a migração v27 ganham a coluna aqui; se ela já existe, o erro é esperado.
  try { await env.DB.prepare("ALTER TABLE email_config ADD COLUMN reply_to TEXT NOT NULL DEFAULT ''").run(); } catch { /* coluna já existe */ }
  if (String(b.apiKey || '') === '__manter__') {
    const cur = await env.DB.prepare('SELECT api_key FROM email_config WHERE id = 1').first();
    if (!cur || !cur.api_key) fail(400, 'Informe a chave de API.');
    await env.DB.prepare('UPDATE email_config SET from_email = ?, from_name = ?, reply_to = ?, enabled = ? WHERE id = 1').bind(fromEmail, fromName, replyTo, enabled).run();
    return;
  }
  const apiKey = reqStr(b.apiKey, 'Chave de API', 8, 200);
  await env.DB.prepare('UPDATE email_config SET api_key = ?, from_email = ?, from_name = ?, reply_to = ?, enabled = ? WHERE id = 1').bind(apiKey, fromEmail, fromName, replyTo, enabled).run();
}
async function testEmailConnection(env, toAddress) {
  if (!toAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(toAddress)) fail(400, 'Seu usuário precisa de um e-mail válido para receber o teste.');
  await sendRawEmail(env, toAddress, 'Teste do ATENDA', '<p>Se você recebeu este e-mail, o envio está funcionando.</p>');
  const now = nowText();
  await env.DB.prepare('UPDATE email_config SET last_test_text = ? WHERE id = 1').bind(`Teste enviado em ${now}`).run();
  return `E-mail de teste enviado para ${toAddress}.`;
}
// Linha por linha, igual à tela de validação — sem colunas lado a lado.
async function sendReportEmail(env, to, r) {
  const linhas = r.items.map(i => `<tr><td style="padding:4px 12px 4px 0;color:#667;white-space:nowrap">${escHtml(i.label)}</td><td style="padding:4px 0">${escHtml(String(i.value))}</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 4px">Relatório do chamado #${r.ticketId}</h2>
    <p style="margin:0 0 16px;color:#667">${escHtml(r.templateName)} · validado</p>
    <table style="border-collapse:collapse">${linhas}</table>
    ${r.fromName ? `<p style="margin:20px 0 0;color:#667">${escHtml(r.fromName)}</p>` : ''}
  </div>`;
  await sendRawEmail(env, to, `Relatório de atendimento · Chamado #${r.ticketId}${r.fromName ? ` · ${String(r.fromName).replace(/[\r\n]/g, ' ')}` : ''}`, html);
}
// Itens do relatório, linha por linha (rótulo + valor), com anexos pelo nome do arquivo.
async function reportItems(env, r) {
  const values = JSON.parse(r.values_json || '{}');
  const items = [];
  for (const f of JSON.parse(r.fields_json)) {
    let value = values[f.id] || '—';
    if (f.kind === 'attachment' && values[f.id]) {
      const a = await env.DB.prepare('SELECT filename FROM attachments WHERE id = ?').bind(values[f.id]).first();
      value = a ? `Anexo: ${a.filename}` : '—';
    }
    items.push({label: f.label, value});
  }
  return items;
}
// Envio manual (botão "Enviar por e-mail" na tela de validação): só relatório já validado.
async function emailReportManual(env, user, reportId, b) {
  const r = await env.DB.prepare('SELECT * FROM closing_reports WHERE id = ?').bind(reportId).first();
  if (!r) fail(404, 'Relatório não encontrado.');
  if (r.status !== 'approved') fail(409, 'Valide o relatório antes de enviar ao cliente.');
  let to = String(b.to || '').trim().toLowerCase();
  if (!to) {
    const t = await env.DB.prepare('SELECT client_company FROM tickets WHERE id = ?').bind(r.ticket_id).first();
    const c = t ? await env.DB.prepare('SELECT email FROM clients WHERE company = ?').bind(t.client_company).first() : null;
    to = c && c.email ? String(c.email).trim().toLowerCase() : '';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) fail(400, 'Informe um e-mail válido para o cliente.');
  const cfg = await getEmailConfig(env);
  await sendReportEmail(env, to, {ticketId: r.ticket_id, templateName: r.template_name, items: await reportItems(env, r), fromName: cfg.from_name || ''});
  await postMessage(env, r.ticket_id, 'Sistema', `${r.template_name} enviado por e-mail para ${to} por ${user.name}.`, {system: true});
  return `Relatório enviado para ${to}.`;
}
function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ==================== Google Agenda (sincronização automática) ====================
   OAuth2 com a API do Google Calendar. O gestor cria um "OAuth client ID" no Google Cloud Console
   e cola o Client ID/Secret em Configurações; a partir daí, "Conectar com o Google" abre a tela de
   permissão do Google e guarda um refresh_token (renovado sozinho, sem precisar reconectar depois).
   Ao agendar uma visita, o evento é criado automaticamente na agenda conectada; mudanças de status
   atualizam o mesmo evento. Se o Google recusar ou não estiver conectado, o agendamento no ATENDA
   continua funcionando normalmente — a sincronização nunca bloqueia o uso do sistema. */
function googleRedirectUri(url) { return `${url.origin}/api/google/callback`; }
async function googleAuthUrl(env, url) {
  const cfg = await env.DB.prepare('SELECT client_id FROM google_config WHERE id = 1').first();
  if (!cfg || !cfg.client_id) fail(400, 'Salve o Client ID e o Client Secret antes de conectar.');
  const state = uid();
  await env.DB.prepare('UPDATE google_config SET oauth_state = ? WHERE id = 1').bind(state).run();
  const params = new URLSearchParams({
    client_id: cfg.client_id, redirect_uri: googleRedirectUri(url), response_type: 'code',
    scope: 'https://www.googleapis.com/auth/calendar.events', access_type: 'offline', prompt: 'consent', state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}
async function googleOauthCallback(env, url, code, state) {
  const cfg = await env.DB.prepare('SELECT * FROM google_config WHERE id = 1').first();
  if (!cfg || !cfg.client_id || !cfg.client_secret) fail(400, 'Configuração do Google incompleta.');
  if (!state || state !== cfg.oauth_state) fail(400, 'Autorização expirada. Tente conectar novamente.');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      code, client_id: cfg.client_id, client_secret: cfg.client_secret,
      redirect_uri: googleRedirectUri(url), grant_type: 'authorization_code'
    })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.refresh_token) fail(502, `Google recusou a autorização: ${out.error_description || out.error || res.status}`);
  if (out.scope && !out.scope.includes('calendar.events')) fail(400, 'A permissão da agenda não foi marcada. Conecte de novo e marque a caixinha de acesso à Google Agenda.');
  await env.DB.prepare("UPDATE google_config SET refresh_token = ?, enabled = 1, oauth_state = '', last_sync_text = ? WHERE id = 1")
    .bind(out.refresh_token, `Conectado em ${nowText()}`).run();
}
async function saveGoogleConfig(env, b) {
  const clientId = reqStr(b.clientId, 'Client ID', 8, 300);
  const calendarId = optStr(b.calendarId, 255, 'ID da agenda') || 'primary';
  if (String(b.clientSecret || '') === '__manter__') {
    const cur = await env.DB.prepare('SELECT client_secret FROM google_config WHERE id = 1').first();
    if (!cur || !cur.client_secret) fail(400, 'Informe o Client Secret.');
    await env.DB.prepare('UPDATE google_config SET client_id = ?, calendar_id = ? WHERE id = 1').bind(clientId, calendarId).run();
    return;
  }
  const clientSecret = reqStr(b.clientSecret, 'Client Secret', 8, 300);
  // Trocar o Client ID/Secret invalida a conexão anterior: é preciso conectar de novo.
  await env.DB.prepare("UPDATE google_config SET client_id = ?, client_secret = ?, calendar_id = ?, refresh_token = '', enabled = 0 WHERE id = 1")
    .bind(clientId, clientSecret, calendarId).run();
}
function googleResultHtml(ok, message) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Google Agenda</title>
  <style>body{font-family:Arial,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f4f5f7;margin:0}
  .box{background:#fff;padding:32px 40px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);text-align:center;max-width:380px}
  h1{font-size:18px;margin:0 0 8px;color:${ok ? '#166534' : '#991b1b'}}p{color:#555;margin:0;font-size:14px}</style></head>
  <body><div class="box"><h1>${ok ? 'Conectado com sucesso!' : 'Não foi possível conectar'}</h1><p>${escHtml(message)}</p>
  <p style="margin-top:16px"><a href="/">Voltar para o ATENDA</a></p></div></body></html>`;
  return new Response(html, {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}});
}
async function googleOauthCallbackRoute(env, url) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const errorParam = url.searchParams.get('error');
  if (errorParam) return googleResultHtml(false, `O Google recusou a autorização (${errorParam}).`);
  try {
    await googleOauthCallback(env, url, code, state);
    return googleResultHtml(true, 'Sua agenda do Google já está conectada ao ATENDA. Você pode fechar esta janela.');
  } catch (e) {
    return googleResultHtml(false, (e && e.message) || 'Erro inesperado ao conectar com o Google.');
  }
}
async function disconnectGoogle(env) {
  await env.DB.prepare("UPDATE google_config SET refresh_token = '', enabled = 0, last_sync_text = ? WHERE id = 1").bind(`Desconectado em ${nowText()}`).run();
}
async function googleAccessToken(env) {
  const cfg = await env.DB.prepare('SELECT * FROM google_config WHERE id = 1').first();
  if (!cfg || !cfg.enabled || !cfg.refresh_token) return null;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      refresh_token: cfg.refresh_token, client_id: cfg.client_id, client_secret: cfg.client_secret, grant_type: 'refresh_token'
    })
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.access_token) return null;
  return {accessToken: out.access_token, calendarId: cfg.calendar_id || 'primary'};
}
// Cria ou atualiza o evento do agendamento no Google Agenda. Nunca lança erro: uma falha aqui não
// pode impedir o agendamento de visita no ATENDA, então qualquer problema é apenas ignorado.
async function syncGoogleCalendar(env, agendaId) {
  try {
    const auth = await googleAccessToken(env);
    if (!auth) return;
    const a = await env.DB.prepare('SELECT * FROM agenda_items WHERE id = ?').bind(agendaId).first();
    if (!a) return;
    const t = await env.DB.prepare('SELECT title, client_company FROM tickets WHERE id = ?').bind(a.ticket_id).first();
    const [y, mo, d] = a.scheduled_date.split('-').map(Number);
    const [hh, mi] = a.scheduled_time.split(':').map(Number);
    // Sem o "Z": o Google interpreta como horário de Brasília (timeZone abaixo). Com "Z" o evento cairia 3 horas antes.
    const startIso = new Date(Date.UTC(y, mo - 1, d, hh, mi)).toISOString().slice(0, 19);
    const endIso = new Date(Date.UTC(y, mo - 1, d, hh + 1, mi)).toISOString().slice(0, 19);
    const multi = a.scheduled_to && a.scheduled_to > a.scheduled_date;
    const fim = multi ? new Date(new Date(a.scheduled_to + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10) : '';
    const fmtBr = iso => iso.split('-').reverse().join('/');
    // E-mail do técnico (cadastro do usuário) entra como convidado, junto com a gestão e o RH: cada um recebe o convite no Google.
    const tech = await env.DB.prepare('SELECT email FROM users WHERE name = ? AND active = 1').bind(a.technician).first();
    const avisos = await getVisitNotify(env);
    const convidados = splitEmails([tech && tech.email, avisos.managers, avisos.rh].filter(Boolean).join(','));
    const event = {
      summary: `${a.task_type} · Chamado #${a.ticket_id}${a.status === 'Cancelada' ? ' [CANCELADA]' : ''}`,
      description: `${t ? t.title : ''} — ${t ? t.client_company : ''} · Técnico: ${a.technician} · ${multi ? `Período: ${fmtBr(a.scheduled_date)} a ${fmtBr(a.scheduled_to)} · ` : ''}Horário: ${a.scheduled_time} · Status: ${a.status}`,
      location: a.address || '',
      start: multi ? {date: a.scheduled_date} : {dateTime: startIso, timeZone: 'America/Sao_Paulo'},
      end: multi ? {date: fim} : {dateTime: endIso, timeZone: 'America/Sao_Paulo'},
      attendees: convidados.map(email => ({email}))
    };
    const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(auth.calendarId)}/events`;
    const url = (a.google_event_id ? `${base}/${a.google_event_id}` : base) + '?sendUpdates=all';
    const res = await fetch(url, {
      method: a.google_event_id ? 'PATCH' : 'POST',
      headers: {'content-type': 'application/json', authorization: `Bearer ${auth.accessToken}`},
      body: JSON.stringify(event)
    });
    const out = await res.json().catch(() => ({}));
    if (res.ok && out.id && out.id !== a.google_event_id) {
      await env.DB.prepare('UPDATE agenda_items SET google_event_id = ? WHERE id = ?').bind(out.id, agendaId).run();
    }
    // Guarda o resultado para aparecer em Configurações → Integrações (ajuda a achar o motivo se o evento não for criado).
    const resumo = res.ok ? `Último evento criado em ${nowText()} (chamado #${a.ticket_id}).` : `Falha ao criar evento em ${nowText()}: ${(out.error && out.error.message) || res.status}`;
    await env.DB.prepare('UPDATE google_config SET last_sync_text = ? WHERE id = 1').bind(resumo).run();
    return res.ok;
  } catch { /* integração com o Google indisponível no momento: o agendamento no ATENDA segue normal */ }
}

async function putSla(env, b) {
  const stmts = PRIORITIES.map(p => {
    const v = b[p] || {};
    const resp = Number(v.resp), res = Number(v.res);
    if (!Number.isInteger(resp) || resp < 1 || !Number.isInteger(res) || res < 1 || resp > 10080 || res > 8760) {
      fail(400, 'Os prazos precisam ser números inteiros positivos.');
    }
    return env.DB.prepare(
      'INSERT INTO sla_policies (priority, resp_min, res_hours) VALUES (?, ?, ?) ON CONFLICT(priority) DO UPDATE SET resp_min = excluded.resp_min, res_hours = excluded.res_hours'
    ).bind(p, resp, res);
  });
  await env.DB.batch(stmts);
}
async function putFiscal(env, b) {
  const cnpj = String(b.cnpj || '').trim();
  if (digits(cnpj).length !== 14) fail(400, 'CNPJ deve ter 14 dígitos.');
  const legal = reqStr(b.legalName, 'Razão social', 2, 150);
  const rate = Number(b.issRate);
  if (!(rate > 0 && rate <= 5)) fail(400, 'Alíquota ISS deve estar entre 0 e 5%.');
  await env.DB.prepare(
    `INSERT INTO fiscal_config (id, cnpj, legal_name, address, city, state, zip, municipal_registration, iss_rate)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET cnpj = excluded.cnpj, legal_name = excluded.legal_name, address = excluded.address,
       city = excluded.city, state = excluded.state, zip = excluded.zip,
       municipal_registration = excluded.municipal_registration, iss_rate = excluded.iss_rate`
  ).bind(cnpj, legal, optStr(b.address, 200), optStr(b.city, 100), optStr(b.state, 2).toUpperCase(), optStr(b.zip, 12),
    optStr(b.municipalRegistration, 40), rate).run();
}

/* ==================== Link de abertura de chamado (cliente, sem login) ==================== */
// Cada cliente tem um link próprio. Pelo link só é possível abrir chamado para aquele cliente.
async function clientByToken(env, token) {
  const t = String(token || '');
  if (t.length < 16) fail(404, 'Link inválido.');
  const c = await env.DB.prepare('SELECT * FROM clients WHERE link_token = ? AND active = 1').bind(t).first();
  if (!c) fail(404, 'Link inválido ou indisponível. Fale com a equipe.');
  return c;
}
async function publicRoute(req, env, url) {
  const path = url.pathname;
  if (req.method === 'GET' && path === '/api/public/client') {
    const c = await clientByToken(env, url.searchParams.get('t'));
    // Campos com anexo não entram no formulário público (o upload exige login).
    const ticketFields = (await env.DB.prepare("SELECT * FROM ticket_fields WHERE kind <> 'attachment' ORDER BY position").all()).results.map(toField);
    const blocked = await env.DB.prepare("SELECT COUNT(*) AS n FROM ticket_fields WHERE kind = 'attachment' AND required = 1").first();
    const sectors = (await env.DB.prepare('SELECT id, name FROM sectors WHERE active = 1 ORDER BY name').all()).results;
    return json({company: c.company, name: c.name, categories: CATEGORIES, sectors, ticketFields, unavailable: blocked.n > 0});
  }
  if (req.method === 'POST' && path === '/api/public/tickets') {
    const b = await body(req);
    const c = await clientByToken(env, b.token);
    const blocked = await env.DB.prepare("SELECT COUNT(*) AS n FROM ticket_fields WHERE kind = 'attachment' AND required = 1").first();
    if (blocked.n > 0) fail(409, 'Este formulário não está disponível. Fale com a equipe.');
    const id = await createTicket(env, {name: c.name}, {
      title: b.title, client: c.id, category: b.category, sector: b.sector, priority: 'Normal',
      description: b.description, custom: typeof b.custom === 'object' && b.custom ? b.custom : {}
    });
    return json({id}, 201);
  }
  fail(404, 'Não encontrado.');
}

/* ==================== Roteamento ==================== */
async function route(req, env, url) {
  const method = req.method, path = url.pathname;
  if (method === 'POST' && path === '/api/login') return login(req, env);
  if (method === 'POST' && path === '/api/logout') return logout(req, env);
  if (method === 'POST' && path === '/api/login/code') return json({message: await requestLoginCode(env, url, await body(req))});
  if (method === 'POST' && path === '/api/login/code/verify') return loginWithCode(env, await body(req));
  if (method === 'POST' && path === '/api/password/forgot') return json({message: await forgotPassword(env, url, await body(req))});
  if (method === 'POST' && path === '/api/password/reset') { await resetPassword(env, await body(req)); return ok(); }
  if (path.startsWith('/api/public/')) return publicRoute(req, env, url);
  // Callback do OAuth do Google: chega por um redirect de fora, sem o cookie de sessão do ATENDA
  // garantido — por isso a validação usa o "state" guardado em google_config, não o login.
  if (method === 'GET' && path === '/api/google/callback') return googleOauthCallbackRoute(env, url);

  const user = await currentUser(req, env);
  if (method === 'GET' && path === '/api/state') return json(await loadState(env, user));
  // Upload de anexo: corpo binário (não JSON), tratado antes de body().
  if (method === 'POST' && path === '/api/attachments') return json(await uploadAttachment(req, env, user), 201);
  if (method === 'GET' && path.startsWith('/api/attachments/')) return downloadAttachment(env, path.split('/')[3]);
  if (method === 'GET' && path === '/api/google/auth-url') { needScreen(user, ['config']); need(user, 'configure'); return json({url: await googleAuthUrl(env, url)}); }
  if (method === 'GET') fail(404, 'Não encontrado.');

  const seg = path.split('/').filter(Boolean).slice(1); // sem "api"
  const b = await body(req);
  const telas = screensFor(seg);
  if (telas) needScreen(user, telas);

  if (seg[0] === 'tickets' && !seg[1] && method === 'POST') { need(user, 'receive'); return json({id: await createTicket(env, user, b)}, 201); }
  if (seg[0] === 'tickets' && seg[1] && !seg[2] && method === 'PATCH') { need(user, 'receive'); await patchTicket(env, user, Number(seg[1]), b); return ok(); }
  if (seg[0] === 'tickets' && seg[1] && !seg[2] && method === 'DELETE') { need(user, 'configure'); await deleteTicket(env, Number(seg[1])); return ok(); }
  if (seg[0] === 'reports' && seg[1] && !seg[2] && method === 'DELETE') { need(user, 'configure'); await deleteReport(env, seg[1]); return ok(); }
  if (seg[0] === 'tickets' && seg[2] === 'messages' && method === 'POST') { need(user, 'receive'); await postTicketMessage(env, user, Number(seg[1]), b); return ok(201); }
  if (seg[0] === 'tickets' && seg[2] === 'reports' && method === 'POST') { need(user, 'report'); await submitReport(env, user, Number(seg[1]), b); return ok(201); }
  if (seg[0] === 'tickets' && seg[2] === 'autopag' && method === 'PATCH') { await saveAutopag(env, user, Number(seg[1]), b); return ok(); }
  if (seg[0] === 'tickets' && seg[2] === 'safety' && method === 'PATCH') { await saveTicketSafety(env, user, Number(seg[1]), b); return ok(); }
  if (seg[0] === 'tickets' && seg[2] === 'agenda' && method === 'POST') { need(user, 'receive'); return json({id: await addAgenda(env, user, Number(seg[1]), b)}, 201); }
  if (seg[0] === 'agenda' && seg[1] && method === 'PATCH') { need(user, 'receive'); await patchAgenda(env, user, seg[1], b); return ok(); }
  if (seg[0] === 'reports' && seg[2] === 'email' && method === 'POST') { need(user, 'review'); return json({message: await emailReportManual(env, user, seg[1], b)}); }
  if (seg[0] === 'reports' && seg[2] === 'review' && method === 'POST') { need(user, 'review'); await reviewReport(env, user, seg[1], b); return ok(); }
  // Gera um novo link de abertura de chamado (o anterior deixa de funcionar).
  if (seg[0] === 'clients' && seg[1] && seg[2] === 'link' && method === 'POST') {
    need(user, 'receive');
    const token = newToken();
    const res = await env.DB.prepare('UPDATE clients SET link_token = ? WHERE id = ?').bind(token, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Cliente não encontrado.');
    return json({token});
  }
  if (seg[0] === 'clients' && !seg[1] && method === 'POST') { need(user, 'receive'); await createClient(env, b); return ok(201); }
  // Arquivar cliente = active 0: some da seleção de novos chamados e das listas de atendimento.
  // Edição completa dos dados do cliente (nome, empresa, contato) usa os mesmos campos do cadastro.
  if (seg[0] === 'clients' && seg[1] && method === 'PATCH') {
    if (Object.keys(b).length === 1 && Object.prototype.hasOwnProperty.call(b, 'active')) {
      need(user, 'configure');
      const res = await env.DB.prepare('UPDATE clients SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, seg[1]).run();
      if (!res.meta.changes) fail(404, 'Cliente não encontrado.');
      return ok();
    }
    need(user, 'receive');
    await updateClient(env, seg[1], b);
    return ok();
  }
  if (seg[0] === 'clients' && seg[1] && !seg[2] && method === 'DELETE') {
    need(user, 'configure');
    await deleteClient(env, seg[1]);
    return ok();
  }
  // Unidades/postos e equipamentos cadastrados por cliente (migração v9). Quem abre chamado também pode cadastrar na hora.
  if (seg[0] === 'clients' && seg[1] && seg[2] === 'units' && method === 'POST') {
    need(user, 'receive'); return json(await createClientUnit(env, seg[1], b), 201);
  }
  if (seg[0] === 'clients' && seg[1] && seg[2] === 'equipment' && method === 'POST') {
    need(user, 'receive'); return json(await createClientEquipment(env, seg[1], b), 201);
  }
  // Cadastro: catálogo de produtos e serviços comerciais (migração v11).
  if (seg[0] === 'products' && !seg[1] && method === 'POST') { need(user, 'receive'); return json(await createProduct(env, b), 201); }
  if (seg[0] === 'products' && seg[1] && method === 'PATCH') {
    need(user, 'configure');
    const res = await env.DB.prepare('UPDATE products SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Produto não encontrado.');
    return ok();
  }
  if (seg[0] === 'catalog-services' && !seg[1] && method === 'POST') { need(user, 'receive'); return json(await createCatalogService(env, b), 201); }
  if (seg[0] === 'catalog-services' && seg[1] && method === 'PATCH') {
    need(user, 'configure');
    const res = await env.DB.prepare('UPDATE catalog_services SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Serviço não encontrado.');
    return ok();
  }
  // Colaboradores: cadastro, EPIs, exames e documentos (só o gestor).
  if (seg[0] === 'employees' && !seg[1] && method === 'POST') { need(user, 'configure'); return json({id: await createEmployee(env, b)}, 201); }
  if (seg[0] === 'employees' && seg[1] && !seg[2] && method === 'PATCH') { need(user, 'configure'); await patchEmployee(env, seg[1], b); return ok(); }
  if (seg[0] === 'employees' && seg[1] && seg[2] === 'epis' && method === 'POST') { need(user, 'configure'); await addEmployeeItem(env, seg[1], 'epi', b); return ok(201); }
  if (seg[0] === 'employees' && seg[1] && seg[2] === 'exams' && method === 'POST') { need(user, 'configure'); await addEmployeeItem(env, seg[1], 'exam', b); return ok(201); }
  if (seg[0] === 'employees' && seg[1] && seg[2] === 'documents' && method === 'POST') { need(user, 'configure'); await addEmployeeItem(env, seg[1], 'doc', b); return ok(201); }
  if (seg[0] === 'employee-items' && seg[1] && seg[2] && method === 'PATCH') { need(user, 'configure'); await patchDocument(env, seg[1], seg[2], b); return ok(); }
  if (seg[0] === 'employee-items' && seg[1] && seg[2] && method === 'DELETE') { need(user, 'configure'); await deleteEmployeeItem(env, seg[1], seg[2]); return ok(); }
  // A própria pessoa troca a senha (qualquer perfil).
  if (seg[0] === 'me' && seg[1] === 'password' && method === 'POST') { await changeOwnPassword(req, env, user, b); return ok(); }
  // Avisos do próprio usuário.
  if (seg[0] === 'notifications' && seg[1] === 'read-all' && method === 'POST') { await readNotifications(env, user, null); return ok(); }
  if (seg[0] === 'notifications' && seg[1] && seg[2] === 'read' && method === 'POST') { await readNotifications(env, user, seg[1]); return ok(); }
  // Perfis de usuário (só o gestor). Desativar mantém o histórico e impede o login.
  if (seg[0] === 'users' && !seg[1] && method === 'POST') { need(user, 'configure'); await createUser(env, b); return ok(201); }
  if (seg[0] === 'users' && seg[1] && !seg[2] && method === 'DELETE') { need(user, 'configure'); await deleteUser(env, user, seg[1]); return ok(); }
  if (seg[0] === 'profiles' && !seg[1] && method === 'POST') { need(user, 'configure'); return json({id: await createProfile(env, b)}, 201); }
  if (seg[0] === 'profiles' && seg[1] && method === 'PATCH') { need(user, 'configure'); await patchProfile(env, user, seg[1], b); return ok(); }
  if (seg[0] === 'profiles' && seg[1] && method === 'DELETE') { need(user, 'configure'); await deleteProfile(env, seg[1]); return ok(); }
  if (seg[0] === 'users' && seg[1] && method === 'PATCH') {
    need(user, 'configure');
    // Gestor define uma nova senha para outra pessoa: a pessoa é desconectada e entra com a senha nova.
    if (b.password !== undefined) {
      await setUserPassword(env, seg[1], b.password);
      if (seg[1] !== user.id) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(seg[1]).run();
      return ok();
    }
    if (b.profileId !== undefined) {
      if (seg[1] === user.id) fail(400, 'Você não pode trocar o próprio perfil.');
      const pr = await getProfile(env, b.profileId);
      const r3 = await env.DB.prepare('UPDATE users SET profile_id = ?, role = ? WHERE id = ?').bind(pr.id, roleFromPerms(pr.perms), seg[1]).run();
      if (!r3.meta.changes) fail(404, 'Usuário não encontrado.');
      return ok();
    }
    if (b.notifyChamados !== undefined) {
      const r2 = await env.DB.prepare('UPDATE users SET notify_chamados = ? WHERE id = ?').bind(b.notifyChamados ? 1 : 0, seg[1]).run();
      if (!r2.meta.changes) fail(404, 'Usuário não encontrado.');
      return ok();
    }
    if (seg[1] === user.id && b.active === false) fail(400, 'Você não pode desativar o próprio usuário.');
    const res = await env.DB.prepare('UPDATE users SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Usuário não encontrado.');
    if (!b.active) await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(seg[1]).run();
    return ok();
  }
  if (seg[0] === 'tasks' && !seg[1] && method === 'POST') { need(user, 'receive'); await createTask(env, b); return ok(201); }
  if (seg[0] === 'tasks' && seg[1] && method === 'PATCH') {
    if (b.archived !== undefined) {
      need(user, 'configure');
      const res = await env.DB.prepare('UPDATE tasks SET archived = ? WHERE id = ?').bind(b.archived ? 1 : 0, seg[1]).run();
      if (!res.meta.changes) fail(404, 'Tarefa não encontrada.');
      return ok();
    }
    need(user, 'receive');
    const res = await env.DB.prepare('UPDATE tasks SET done = ? WHERE id = ?').bind(b.done ? 1 : 0, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Tarefa não encontrada.');
    return ok();
  }
  if (seg[0] === 'sectors' && method === 'POST') { need(user, 'configure'); await createSector(env, b); return ok(201); }
  if (seg[0] === 'services' && !seg[1] && method === 'POST') { need(user, 'configure'); await createService(env, b); return ok(201); }
  if (seg[0] === 'services' && seg[1] && method === 'PATCH') {
    need(user, 'configure');
    const res = await env.DB.prepare('UPDATE services SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, seg[1]).run();
    if (!res.meta.changes) fail(404, 'Serviço não encontrado.');
    return ok();
  }
  // Integração Omie: configuração, teste de conexão e sincronização de cadastros (migração v12).
  if (seg[0] === 'omie' && !seg[1] && method === 'PUT') { need(user, 'configure'); await saveOmieConfig(env, b); return ok(); }
  if (seg[0] === 'omie' && seg[1] === 'test' && method === 'POST') { need(user, 'configure'); return json({message: await testOmieConnection(env)}); }
  if (seg[0] === 'omie' && seg[1] === 'sync-clients' && method === 'POST') { need(user, 'configure'); return json({message: await syncClientsToOmie(env)}); }
  if (seg[0] === 'omie' && seg[1] === 'sync-products' && method === 'POST') { need(user, 'configure'); return json({message: await syncProductsToOmie(env)}); }
  if (seg[0] === 'omie' && seg[1] === 'sync-services' && method === 'POST') { need(user, 'configure'); return json({message: await syncServicesToOmie(env)}); }
  if (seg[0] === 'invoices' && seg[1] && seg[2] === 'omie-nfse' && method === 'POST') { need(user, 'configure'); return json({message: await emitOmieNfse(env, seg[1])}); }
  if (seg[0] === 'ai' && !seg[1] && method === 'PUT') { need(user, 'configure'); await saveAiConfig(env, b); return ok(); }
  if (seg[0] === 'ai' && seg[1] === 'test' && method === 'POST') { need(user, 'configure'); return json({message: await testAiConnection(env)}); }
  if (seg[0] === 'ai' && seg[1] === 'analyze-tickets' && method === 'POST') { need(user, 'receive'); return json({text: await analyzeRecurringTickets(env)}); }
  if (seg[0] === 'tickets' && seg[2] === 'ai-summary' && method === 'POST') { need(user, 'receive'); return json({summary: await summarizeTicket(env, Number(seg[1]))}); }
  if (seg[0] === 'guides' && seg[1] === 'draft' && method === 'POST') { need(user, 'receive'); return json(await draftSelfHelpGuide(env, b)); }
  if (seg[0] === 'guides' && !seg[1] && method === 'POST') { need(user, 'receive'); await createGuide(env, b); return ok(201); }
  if (seg[0] === 'guides' && seg[1] && method === 'DELETE') { need(user, 'configure'); await deleteGuide(env, seg[1]); return ok(); }
  if (seg[0] === 'email' && !seg[1] && method === 'PUT') { need(user, 'configure'); await saveEmailConfig(env, b); return ok(); }
  if (seg[0] === 'email' && seg[1] === 'test' && method === 'POST') {
    need(user, 'configure');
    const me = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(user.id).first();
    return json({message: await testEmailConnection(env, (me && me.email) || '')});
  }
  if (seg[0] === 'report-fields' && !seg[1] && method === 'POST') { need(user, 'configure'); await addReportField(env, b); return ok(201); }
  if (seg[0] === 'report-fields' && seg[1] && seg[2] && method === 'DELETE') { need(user, 'configure'); await deleteReportField(env, seg[1], seg[2]); return ok(); }
  if (seg[0] === 'report-fields' && seg[1] && seg[2] && method === 'PATCH') { need(user, 'configure'); await patchReportFieldOptions(env, seg[1], seg[2], b); return ok(); }
  if (seg[0] === 'ticket-fields' && !seg[1] && method === 'POST') { need(user, 'configure'); await addTicketField(env, b); return ok(201); }
  if (seg[0] === 'ticket-fields' && seg[1] && method === 'PATCH') { need(user, 'configure'); await patchTicketFieldOptions(env, seg[1], b); return ok(); }
  if (seg[0] === 'ticket-fields' && seg[1] && method === 'DELETE') { need(user, 'configure'); await deleteTicketField(env, seg[1]); return ok(); }
  if (seg[0] === 'epi-types' && !seg[1] && method === 'POST') { needScreen(user, ['rh']); await saveEpiType(env, b); return ok(); }
  if (seg[0] === 'epis' && !seg[1] && method === 'POST') { needScreen(user, ['rh']); await saveEpiDelivery(env, user, b); return ok(); }
  if (seg[0] === 'epis' && seg[1] && method === 'PATCH') { needScreen(user, ['rh']); await patchEpiStatus(env, user, seg[1], b); return ok(); }
  if (seg[0] === 'exams' && !seg[1] && method === 'POST') { needScreen(user, ['rh']); await saveExam(env, user, b); return ok(); }
  if (seg[0] === 'visit-notify' && method === 'PUT') { need(user, 'configure'); await saveVisitNotify(env, b); return ok(); }
  if (seg[0] === 'google' && !seg[1] && method === 'PUT') { need(user, 'configure'); await saveGoogleConfig(env, b); return ok(); }
  if (seg[0] === 'google' && seg[1] === 'disconnect' && method === 'POST') { need(user, 'configure'); await disconnectGoogle(env); return ok(); }
  if (path === '/api/fiscal' && method === 'PUT') { need(user, 'configure'); await putFiscal(env, b); return ok(); }
  if (path === '/api/sla' && method === 'PUT') { need(user, 'configure'); await putSla(env, b); return ok(); }
  fail(404, 'Não encontrado.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({error: err.message}, err.status);
      console.error(err);
      // Diagnóstico temporário: mostra a mensagem real do erro no aviso da tela.
      return json({error: `Erro interno: ${(err && err.message) || String(err)}`}, 500);
    }
  }
};
