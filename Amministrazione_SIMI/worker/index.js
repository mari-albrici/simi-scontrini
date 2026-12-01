const categories = ["Ristoranti e pasti", "Carburante", "Spesa e acquisti", "Pedaggi e parcheggi", "Trasporti", "Alloggio", "Altro"];
const statuses = ["inviato", "verificato", "rimborsato"];
const types = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };
const staffEmailPrefix = "staff_email:";
const maxFile = 10 * 1024 * 1024;
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (data, status = 200) => Response.json(data, { status, headers });
const error = (message, status = 400) => json({ error: message }, status);

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (cause) {
      console.error(cause);
      return error("Operazione non riuscita. Riprova tra poco.", 500);
    }
  }
};

async function route(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const user = request.headers.get("oai-authenticated-user-id");
  const email = request.headers.get("oai-authenticated-user-email");
  if (path === "/" && request.method === "GET") {
    return new Response(page, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'" } });
  }
  if (request.method === "POST" && (path === "/api/intake/check" || path === "/api/intake/submit")) {
    return intake(request, env, path.endsWith("/submit"));
  }
  if (!user || !email) return error("Accedi per continuare.", 401);
  if (request.method !== "GET" && request.headers.get("origin") !== url.origin) {
    return error("Richiesta non autorizzata.", 403);
  }
  const db = env.DB;
  const administrator = await db.prepare("SELECT value FROM settings WHERE key = 'admin'").first("value");
  const admin = user === administrator;
  const signedInEmail = email.trim().toLowerCase();
  if (!admin) {
    const access = await db.prepare("SELECT value FROM settings WHERE key = ?")
      .bind(staffEmailPrefix + signedInEmail).first("value");
    if (access === "disabled") return error("Questa email è disattivata. Contatta l’amministrazione.", 403);
  }
  if (path === "/api/staff-emails") {
    if (!admin) return error("Operazione riservata all’amministrazione.", 403);
    if (request.method === "GET") {
      const { results } = await db.prepare(`WITH staff AS (
        SELECT LOWER(TRIM(email)) AS email FROM receipts
        UNION
        SELECT SUBSTR(key, ?) AS email FROM settings WHERE key GLOB ?
      )
      SELECT staff.email, COALESCE(settings.value = 'enabled', 0) AS active
      FROM staff LEFT JOIN settings ON settings.key = ? || staff.email
      WHERE staff.email <> ? ORDER BY staff.email`)
        .bind(staffEmailPrefix.length + 1, staffEmailPrefix + "*", staffEmailPrefix, signedInEmail).all();
      return json(results);
    }
    if (request.method === "PUT") {
      let body;
      try { body = await request.json(); }
      catch { return error("Modulo non valido."); }
      const address = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
      if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || typeof body?.active !== "boolean") {
        return error("Inserisci un indirizzo email valido.");
      }
      if (address === signedInEmail) return error("Il tuo accesso amministrativo è già attivo.");
      await db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .bind(staffEmailPrefix + address, body.active ? "enabled" : "disabled").run();
      return json({ email: address, active: body.active });
    }
  }
  if (path === "/api/account" && request.method === "GET") {
    return json({ email, admin, setup: !administrator, categories, statuses });
  }
  // Initial setup is performed by the owner while the Site is private.
  if (path === "/api/setup" && request.method === "POST" && !administrator) {
    const result = await db.prepare("INSERT OR IGNORE INTO settings VALUES ('admin', ?)").bind(user).run();
    return result.meta.changes ? json({ ok: true }) : error("Configurazione già completata.", 409);
  }
  if (path === "/api/receipts" && request.method === "GET") {
    const query = admin
      ? db.prepare("SELECT * FROM receipts ORDER BY day DESC, created_at DESC")
      : db.prepare("SELECT * FROM receipts WHERE owner_id = ? ORDER BY day DESC, created_at DESC").bind(user);
    const { results } = await query.all();
    return json(results.map(({ owner_id, mime, ...receipt }) => receipt));
  }
  if (path === "/api/receipts" && request.method === "POST") {
    return saveReceipt(request, env, user, email);
  }
  if (path === "/api/receipts/export" && request.method === "GET") {
    if (!admin) return error("Operazione riservata all’amministrazione.", 403);
    const month = url.searchParams.get("month") ?? "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return error("Seleziona un mese valido.");
    const { results } = await db.prepare(`SELECT id, day, email, category, cents, payment, last_four, status, notes
      FROM receipts WHERE day BETWEEN ? AND ? ORDER BY day, email, created_at, id`)
      .bind(month + "-01", month + "-31").all();
    if (!results.length) return error("Nessuno scontrino per il mese selezionato.", 404);
    return new Response(receiptsWorkbook(results, url.origin), { headers: { ...headers,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="SIMI-Scontrini-' + month + '.xlsx"' } });
  }
  const match = /^\/api\/receipts\/([a-f0-9-]{36})(\/file)?$/.exec(path);
  if (match) {
    if (!match[2] && request.method === "DELETE") {
      if (!admin) return error("Operazione riservata all’amministrazione.", 403);
      await env.BUCKET.delete(match[1]);
      await db.prepare("DELETE FROM receipts WHERE id = ?").bind(match[1]).run();
      return json({ ok: true });
    }
    const row = await db.prepare("SELECT owner_id, mime FROM receipts WHERE id = ?").bind(match[1]).first();
    if (!row || (!admin && row.owner_id !== user)) return error("Scontrino non trovato.", 404);
    if (match[2] && request.method === "GET") {
      const file = await env.BUCKET.get(match[1]);
      if (!file) return error("Allegato non disponibile.", 404);
      return new Response(file.body, { headers: { ...headers, "Content-Type": row.mime,
        "Content-Disposition": 'attachment; filename="scontrino-' + match[1] + '.' + types[row.mime] + '"' } });
    }
    if (!match[2] && admin && request.method === "PATCH") {
      const { status } = await request.json();
      if (!statuses.includes(status)) return error("Stato non valido.");
      await db.prepare("UPDATE receipts SET status = ? WHERE id = ?").bind(status, match[1]).run();
      return json({ ok: true });
    }
  }
  return error("Pagina non trovata.", 404);
}

async function intake(request, env, submit) {
  const provided = request.headers.get("X-SIMI-Intake-Key") ?? "";
  const secret = env.SIMI_INTAKE_SECRET;
  if (!secret || provided.length !== secret.length) return error("Operazione non autorizzata.", 403);
  let mismatch = 0;
  for (let i = 0; i < secret.length; i++) mismatch |= provided.charCodeAt(i) ^ secret.charCodeAt(i);
  if (mismatch) return error("Operazione non autorizzata.", 403);

  const email = (request.headers.get("X-SIMI-Intake-Email") ?? "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return error("Inserisci un indirizzo email valido.");
  }
  const access = await env.DB.prepare("SELECT value FROM settings WHERE key = ?")
    .bind(staffEmailPrefix + email).first("value");
  if (access !== "enabled") return error("Email non abilitata. Contatta l’amministrazione.", 403);
  if (!submit) return json({ email, categories });
  const result = await saveReceipt(request, env, "submission:" + email, email);
  return result.status === 201 ? json({ ok: true }, 201) : result;
}

async function saveReceipt(request, env, user, email) {
  if (Number(request.headers.get("content-length")) > maxFile + 65536) return error("Allegato troppo grande.", 413);
  let fields;
  try {
    fields = await request.formData();
  } catch {
    return error("Modulo non valido.");
  }
  const value = (name) => String(fields.get(name) ?? "").trim();
  const day = value("day");
  const parsedDay = new Date(day);
  const amount = value("amount").replace(",", ".");
  const payment = value("payment");
  const lastFour = payment === "carta" ? value("lastFour") : null;
  const category = value("category");
  const notes = value("notes");
  const file = fields.get("file");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+parsedDay) || parsedDay.toISOString().slice(0, 10) !== day) {
    return error("Inserisci una data valida.");
  }
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) return error("Inserisci un importo valido.");
  if (!["carta", "contanti"].includes(payment) || (payment === "carta" && !/^\d{4}$/.test(lastFour))) {
    return error("Per i pagamenti con carta servono esattamente quattro cifre.");
  }
  if (!categories.includes(category) || notes.length > 500) return error("Controlla categoria e note.");
  if (!(file instanceof File) || !file.size || file.size > maxFile || !Object.hasOwn(types, file.type)) {
    return error("Allega una foto JPG, PNG, WebP, HEIC o un PDF fino a 10 MB.");
  }
  const id = crypto.randomUUID();
  await env.BUCKET.put(id, file.stream());
  try {
    await env.DB.prepare("INSERT INTO receipts (id, owner_id, email, day, cents, payment, last_four, category, notes, mime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, user, email, day, Math.round(Number(amount) * 100), payment, lastFour, category, notes, file.type).run();
  } catch (cause) {
    await env.BUCKET.delete(id);
    throw cause;
  }
  return json({ id }, 201);
}

const page = `<!doctype html>
<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rimborsi spese | SIMI</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#eef2f7;color:#17253d;font:16px/1.5 system-ui,sans-serif}header{background:#152842;color:#fff;padding:16px max(20px,calc((100% - 1060px)/2));display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}header img{display:block;width:126px;height:auto;background:white;border-radius:7px;padding:4px}#identity{font-size:14px;overflow-wrap:anywhere}main{max-width:1100px;margin:auto;padding:30px 20px 50px}h1{font-size:clamp(2rem,5vw,3rem);letter-spacing:-.04em;margin:0}h2{font-size:1.25rem;margin:0 0 16px}p{margin:4px 0 22px;color:#4b5f79}.layout{display:grid;grid-template-columns:minmax(300px,390px) minmax(0,1fr);gap:22px;align-items:start}.panel{background:white;border:1px solid #d7e0eb;border-radius:17px;padding:24px}.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}label{display:block;font-weight:650;font-size:.9rem;margin-bottom:13px}input,select,textarea,button{font:inherit}input,select,textarea{display:block;width:100%;min-width:0;padding:10px 11px;margin-top:5px;border:1px solid #aebcd0;border-radius:8px;background:#fbfcfe;color:#17253d}select{appearance:none;padding-right:29px;background:#fbfcfe url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 16 16'%3E%3Cpath d='m4 6 4 4 4-4' fill='none' stroke='%2317253d' stroke-width='1.5'/%3E%3C/svg%3E") no-repeat right 8px center}textarea{resize:vertical}button,.action{display:inline-block;background:#175598;color:white;border:0;border-radius:8px;padding:10px 16px;font-weight:650;text-decoration:none;cursor:pointer}button:disabled{opacity:.6;cursor:wait}a{color:#145495}small{display:block;color:#50647d}#setup{margin:0 0 18px;padding:14px;background:#e2efff;border-radius:12px}#feedback{margin-top:12px;min-height:1.5em}#error{color:#9e2121}#receipts{display:grid;gap:10px}.receipt{border:1px solid #d7e0eb;padding:13px 15px;border-radius:10px}.receipt-head,.receipt-actions{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.receipt-actions{margin-top:8px}.receipt-actions select{width:auto;margin:0}.badge{font-size:.85rem;background:#eaf1fb;padding:3px 8px;border-radius:6px}.badge[data-status=rimborsato]{background:#dbf3e5;color:#155338}.notes{overflow-wrap:anywhere;font-size:.9rem;margin:6px 0}.filters{margin-bottom:14px}[hidden]{display:none!important}@media(max-width:760px){.layout{grid-template-columns:1fr}.panel{padding:18px}main{padding-top:20px}}@media(max-width:360px){.row{grid-template-columns:1fr}}

#expense .row{grid-template-columns:repeat(2,minmax(0,1fr))}
.receipt-upload{min-width:0;border:0;padding:0;margin:0 0 13px}
.receipt-upload legend{font-size:.9rem;font-weight:650;padding:0;margin-bottom:6px}
.upload-actions{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:5px}
.upload-actions button{flex:1 1 120px;min-height:44px;background:#eaf1fb;color:#174575}
#selected-file{margin-top:8px;padding:10px;border:1px solid #d7e0eb;border-radius:8px;background:#f1f7fd}
#file-status{overflow-wrap:anywhere}
#photo-preview{display:block;max-width:100%;width:auto;height:auto;max-height:180px;margin-top:8px;border-radius:6px}
#monthly-export{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-bottom:16px}
#monthly-export label{flex:1 1 150px;min-width:0;margin:0}
#monthly-export button,#staff-form button,#staff-list button,.delete-receipt{min-height:44px}
#staff-admin{margin-top:22px}
#staff-form,.staff-row{display:flex;flex-wrap:wrap;gap:10px;align-items:end}
#staff-form label{flex:1 1 210px;min-width:0;margin:0}
#staff-list{list-style:none;padding:0;margin:10px 0 0}
.staff-row{align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid #d7e0eb}
.staff-row span{overflow-wrap:anywhere;min-width:0}
button.delete-receipt,.staff-row button[data-active="true"]{background:#fcebed;color:#8d1e2b}
.date-control{display:block;min-width:0;overflow:hidden;margin-top:5px;border:1px solid #aebcd0;border-radius:8px;background:#fbfcfe}
.date-control input[type=date]{margin:0;border:0;background:transparent;min-height:44px;text-align:left}
.date-control input::-webkit-date-and-time-value{text-align:left;min-height:1.5em}
.date-control:focus-within{outline:2px solid #175598;outline-offset:2px}
.date-control input:focus-visible{outline:0}
@media(max-width:760px){
  header{padding:12px 16px}header img{width:106px}main{padding-inline:12px}
  .layout{grid-template-columns:minmax(0,1fr)}
  #expense .row{grid-template-columns:minmax(0,1fr);gap:0}
  #expense input,#expense select,#expense textarea{font-size:1rem;min-height:44px}
  #submit-expense{width:100%;min-height:48px}
}
</style></head><body>
<header><img src="data:image/png;base64,__SIMI_LOGO_BASE64__" alt="SIMI Montaggi Industriali"><span id="identity"></span></header>
<main><h1>Rimborsi spese</h1><p>Carica lo scontrino e segui lo stato del rimborso.</p>
<div id="error" role="alert"></div>
<div id="login" hidden><a class="action" href="/signin-with-chatgpt" target="_top">Accedi con la tua email</a></div>
<div id="setup" hidden><button type="button" id="setup-button">Attiva area amministrazione</button><small>Completa questo passaggio con il tuo account prima di invitare il personale.</small></div>
<div id="workspace" class="layout" hidden>
<section class="panel"><h2>Nuovo scontrino</h2>
<form id="expense"><div class="row"><label>Data della spesa<span class="date-control"><input name="day" type="date" required></span></label><label>Importo (€)<input name="amount" inputmode="decimal" placeholder="0,00" required></label></div>
<label>Tipo di spesa<select name="category" id="category" required><option value="">Seleziona</option></select></label>
<div class="row"><label>Pagamento<select name="payment" id="payment" required><option value="">Seleziona</option><option value="carta">Carta</option><option value="contanti">Contanti</option></select></label>
<label id="digits-field" hidden>Ultime 4 cifre<input name="lastFour" id="digits" inputmode="numeric" maxlength="4" pattern="[0-9]{4}"></label></div>
<fieldset class="receipt-upload"><legend>Scontrino</legend>
<div class="upload-actions">
<button type="button" id="take-photo" aria-describedby="file-hint file-status">Scatta foto</button>
<button type="button" id="choose-file" aria-describedby="file-hint file-status">Scegli file</button>
</div>
<input id="camera-file" type="file" accept="image/*" capture="environment" hidden>
<input id="picked-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf,.pdf" hidden>
<small id="file-hint">Foto o PDF, fino a 10 MB</small>
<div id="selected-file" hidden><small id="file-status" role="status"></small><img id="photo-preview" alt="Anteprima dello scontrino" hidden></div>
</fieldset>
<label>Note facoltative<textarea name="notes" maxlength="500" rows="2"></textarea></label>
<button type="submit" id="submit-expense">Invia scontrino</button><div id="feedback" role="status"></div></form></section>
<section class="panel"><h2 id="list-title">I miei scontrini</h2>
<form id="monthly-export" action="/api/receipts/export" method="get" hidden>
<label>Mese della spesa<select name="month" id="export-month" required disabled><option value="">Nessun mese disponibile</option></select></label>
<button type="submit" id="export-button" disabled>Scarica Excel</button>
</form>
<div class="filters row"><label>Stato<select id="status-filter"><option value="">Tutti gli stati</option></select></label><label id="email-filter-label" hidden>Email<input id="email-filter" type="search" placeholder="Cerca per email"></label></div>
<div id="receipt-feedback" role="status"></div>
<div id="receipts" aria-live="polite"></div></section></div>
<section id="staff-admin" class="panel" hidden>
<h2>Email del personale</h2>
<p>Attiva l’indirizzo e condividi con il dipendente il <a href="https://simi-invio-scontrini.daringbulb4.chatgpt.site/" target="_blank" rel="noopener">modulo di invio scontrini</a>.</p>
<form id="staff-form">
<label>Email del dipendente<input id="staff-email" type="email" maxlength="254" autocomplete="off" required></label>
<button type="submit">Attiva email</button>
</form>
<div id="staff-feedback" role="status"></div>
<ul id="staff-list"></ul></section></main>
<script>
const el = id => document.getElementById(id);
const form = el('expense');
const labels = {inviato:'Inviato', verificato:'Verificato', rimborsato:'Rimborsato'};
const euros = new Intl.NumberFormat('it-IT', {style:'currency',currency:'EUR'});
let account;
let receipts = [];
const option = (value, label) => new Option(label, value);
async function api(path, options) {
  const res = await fetch('/api/' + path, options);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}
async function loadReceipts() {
  receipts = await api('receipts');
  render();
}
function add(parent, tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  parent.append(node);
  return node;
}
async function setStaffEmail(email, active) {
  return api('staff-emails', {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({email, active})
  });
}
let staffEmails = [];
function renderStaff() {
  const list = el('staff-list');
  list.replaceChildren();
  if (!staffEmails.length) {
    add(list, 'li', 'Nessuna email gestita da questa sezione.');
    return;
  }
  for (const entry of staffEmails) {
    const row = add(list, 'li', '', 'staff-row');
    add(row, 'span', entry.email + ' · ' + (entry.active ? 'Attiva' : 'Disattivata'));
    const button = add(row, 'button', entry.active ? 'Disattiva' : 'Riattiva');
    button.type = 'button';
    button.dataset.active = String(Boolean(entry.active));
    button.setAttribute('aria-label', button.textContent + ' ' + entry.email);
    button.onclick = () => changeStaffEmail(entry.email, !entry.active, button);
  }
}
async function changeStaffEmail(email, active, button) {
  button.disabled = true;
  el('staff-feedback').textContent = '';
  try {
    const saved = await setStaffEmail(email, active);
    staffEmails = staffEmails.filter(entry => entry.email !== saved.email);
    staffEmails.push(saved);
    staffEmails.sort((left, right) => left.email.localeCompare(right.email));
    renderStaff();
    el('staff-feedback').textContent = (active ? 'Email attivata: ' : 'Email disattivata: ') + saved.email;
    return true;
  } catch (error) {
    el('staff-feedback').textContent = error.message;
    return false;
  } finally {
    button.disabled = false;
  }
}
el('staff-form').onsubmit = async event => {
  event.preventDefault();
  const input = el('staff-email');
  if (await changeStaffEmail(input.value, true, event.submitter)) input.value = '';
};

const monthLabel = new Intl.DateTimeFormat('it-IT', {month:'long', year:'numeric', timeZone:'UTC'});
function updateExportMonths() {
  const months = new Map();
  for (const receipt of receipts) {
    const month = receipt.day.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  const select = el('export-month');
  const previous = select.value;
  const sorted = [...months.keys()].sort().reverse();
  const options = sorted.map(month => {
    const count = months.get(month);
    const label = monthLabel.format(new Date(month + '-01T00:00:00Z'));
    return option(month, label + ' · ' + count + (count === 1 ? ' scontrino' : ' scontrini'));
  });
  select.replaceChildren(...(options.length ? options : [option('', 'Nessun mese disponibile')]));
  select.value = months.has(previous) ? previous : (sorted[0] ?? '');
  select.disabled = !options.length;
  el('export-button').disabled = !options.length;
}

function render() {
  if (account.admin) updateExportMonths();
  const target = el('receipts');
  target.replaceChildren();
  const status = el('status-filter').value;
  const search = el('email-filter').value.trim().toLowerCase();
  const visible = receipts.filter(row => (!status || row.status === status) && (!search || row.email.toLowerCase().includes(search)));
  if (!visible.length) add(target,'p',receipts.length ? 'Nessuno scontrino corrisponde ai filtri.' : 'Nessuno scontrino caricato.');
  for (const row of visible) {
    const card = add(target,'article','','receipt');
    const head = add(card,'div','','receipt-head');
    add(head,'strong',row.category);
    add(head,'strong',euros.format(row.cents/100));
    add(card,'small',row.day.split('-').reverse().join('/') + ' · ' + (row.payment === 'carta' ? 'Carta •••• ' + row.last_four : 'Contanti'));
    if (account.admin) add(card,'small',row.email);
    if (row.notes) add(card,'div',row.notes,'notes');
    const actions = add(card,'div','','receipt-actions');
    const file = add(actions,'a','Scarica scontrino');
    file.href = '/api/receipts/' + row.id + '/file';
    if (account.admin) {
      const select = add(actions,'select');
      select.setAttribute('aria-label','Stato rimborso');
      for (const status of account.statuses) select.add(option(status,labels[status]));
      select.value = row.status;
      const remove = add(actions, 'button', 'Elimina scontrino', 'delete-receipt');
      remove.type = 'button';
      remove.onclick = async () => {
        const confirmed = window.confirm('Eliminare lo scontrino di ' + row.email + ' da ' +
          euros.format(row.cents / 100) + '? Verrà eliminato anche l’allegato.');
        if (!confirmed) return;
        remove.disabled = true;
        select.disabled = true;
        el('receipt-feedback').textContent = '';
        try {
          await api('receipts/' + row.id, {method: 'DELETE'});
          receipts = receipts.filter(receipt => receipt.id !== row.id);
          render();
          el('receipt-feedback').textContent = 'Scontrino eliminato.';
        } catch (error) {
          el('receipt-feedback').textContent = error.message;
          remove.disabled = false;
          select.disabled = false;
        }
      };
      select.onchange = async () => {
        select.disabled = true;
        el('error').textContent = '';
        try {
          await api('receipts/' + row.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status:select.value})});
          row.status = select.value;
          render();
        } catch(e) {
          el('error').textContent = e.message;
          select.value = row.status;
          select.disabled = false;
        }
      };
    } else {
      add(actions,'span',labels[row.status],'badge').dataset.status = row.status;
    }
  }
}
function updatePayment() {
  const isCard = el('payment').value === 'carta';
  el('digits-field').hidden = !isCard;
  el('digits').required = isCard;
  el('digits').disabled = !isCard;
  if (!isCard) el('digits').value = '';
}
function setDate() {
  form.elements.day.value = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date());
}
let receiptFile;
let previewUrl;

function updateAttachment(file) {
  receiptFile = file;
  const selected = el('selected-file');
  const preview = el('photo-preview');
  preview.hidden = true;
  preview.removeAttribute('src');
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  selected.hidden = !file;
  el('file-status').textContent = file ? 'Allegato pronto: ' + file.name : '';
  if (file && (file.type.startsWith('image/') || /\\.(jpe?g|png|webp|heic|heif)$/i.test(file.name))) {
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
  }
}
el('photo-preview').onload = () => { el('photo-preview').hidden = false; };
el('photo-preview').onerror = () => { el('photo-preview').hidden = true; };

function connectFilePicker(buttonId, inputId) {
  const button = el(buttonId);
  const input = el(inputId);
  button.onclick = () => {
    input.value = '';
    input.click();
  };
  input.onchange = () => {
    const file = input.files[0];
    if (!file) return;
    updateAttachment(file);
    el('feedback').textContent = '';
  };
}
connectFilePicker('take-photo', 'camera-file');
connectFilePicker('choose-file', 'picked-file');
el('payment').onchange = updatePayment;
el('status-filter').onchange = render;
el('email-filter').oninput = render;
el('setup-button').onclick = async () => {
  el('setup-button').disabled = true;
  try { await api('setup',{method:'POST'}); location.reload(); }
  catch(e) { el('error').textContent = e.message; el('setup-button').disabled = false; }
};
form.onsubmit = async event => {
  event.preventDefault();
  if (!receiptFile) {
    el('feedback').textContent = 'Scatta una foto o scegli un file da allegare.';
    el('take-photo').focus();
    return;
  }
  if (receiptFile.size > ${maxFile}) {
    el('feedback').textContent = 'L’allegato supera 10 MB. Scegli un file più piccolo.';
    el('choose-file').focus();
    return;
  }
  const data = new FormData(form);
  data.set('file', receiptFile);
  const button = el('submit-expense');
  button.disabled = true;
  el('feedback').textContent = 'Caricamento…';
  try {
    await api('receipts',{method:'POST',body:data});
    form.reset();
    updateAttachment();
    setDate();
    updatePayment();
    el('feedback').textContent = 'Scontrino inviato.';
    try { await loadReceipts(); }
    catch { el('error').textContent = 'Scontrino salvato. Ricarica la pagina per aggiornare l’elenco.'; }
  } catch(e) { el('feedback').textContent = e.message; }
  finally { button.disabled = false; }
};
(async () => {
  try {
    account = await api('account');
    el('identity').textContent = account.email;
    el('setup').hidden = !account.setup;
    el('email-filter-label').hidden = !account.admin;
    if (account.admin) {
      el('list-title').textContent = 'Rimborsi del personale';
      el('monthly-export').hidden = false;
      el('staff-admin').hidden = false;
      api('staff-emails').then(entries => {
        staffEmails = entries;
        renderStaff();
      }).catch(error => { el('staff-feedback').textContent = error.message; });
    }
    for (const category of account.categories) el('category').add(option(category,category));
    for (const status of account.statuses) el('status-filter').add(option(status,labels[status]));
    setDate();
    updatePayment();
    el('workspace').hidden = false;
    await loadReceipts();
  } catch(e) {
    if (e.message === 'Accedi per continuare.') el('login').hidden = false;
    else el('error').textContent = e.message;
  }
})();
</script></body></html>`;
