const headers = {"Cache-Control":"no-store", "X-Content-Type-Options":"nosniff"};
const error = (message, status) => Response.json({error:message}, {status, headers});
const maxFile = 10 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/amministrazione") {
      return new Response(null, {status:303, headers:{...headers,
        Location:"https://simi-rimborsi-spese.daringbulb4.chatgpt.site/"}});
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response(page, {headers: {...headers, "Content-Type":"text/html; charset=utf-8",
        "Content-Security-Policy":"default-src 'self'; img-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"}});
    }
    if (request.method !== "POST" || !["/api/intake/check","/api/intake/submit"].includes(url.pathname)) {
      return error("Pagina non trovata.", 404);
    }
    if (request.headers.get("origin") !== url.origin) return error("Richiesta non autorizzata.", 403);
    const submit = url.pathname.endsWith("/submit");
    if (submit && Number(request.headers.get("content-length")) > maxFile + 65536) {
      return error("L’allegato supera 10 MB.", 413);
    }
    const email = (request.headers.get("X-SIMI-Intake-Email") ?? "").trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return error("Inserisci un indirizzo email valido.", 400);
    try {
      const upstream = await fetch(new URL(url.pathname, env.SIMI_PRIVATE_ORIGIN), {
        method: "POST",
        redirect: "manual",
        headers: {
          "OAI-Sites-Authorization": "Bearer " + env.SIMI_PRIVATE_BYPASS,
          "X-SIMI-Intake-Key": env.SIMI_INTAKE_SECRET,
          "X-SIMI-Intake-Email": email,
          "Content-Type": request.headers.get("content-type") ?? "application/json"
        },
        body: submit ? request.body : undefined
      });
      if (![200,201,400,403,413].includes(upstream.status) ||
          !upstream.headers.get("content-type")?.includes("application/json")) {
        return error("Il servizio di invio non è disponibile. Riprova tra poco.", 502);
      }
      return new Response(upstream.body, {status:upstream.status, headers:{...headers,"Content-Type":"application/json"}});
    } catch {
      return error("Il servizio di invio non è disponibile. Riprova tra poco.", 502);
    }
  }
};

const page = `<!doctype html>
<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rimborsi spese | SIMI</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#eef2f7;color:#17253d;font:16px/1.5 system-ui,sans-serif}
header{background:#152842;padding:12px max(16px,calc((100% - 560px)/2))}
header img{display:block;width:106px;height:auto;background:white;border-radius:7px;padding:4px}
main{max-width:592px;margin:auto;padding:20px 16px 40px}
h1{font-size:clamp(1.85rem,6vw,2.5rem);line-height:1.15;margin:0 0 14px}
section{background:#fff;border:1px solid #d7e0eb;border-radius:17px;padding:16px}
label,legend{font-size:.9rem;font-weight:650}
label{display:block;margin-bottom:12px}
input,select,textarea,button{font:inherit}
input,select,textarea{display:block;width:100%;min-width:0;min-height:44px;padding:9px 11px;margin-top:5px;border:1px solid #aebcd0;border-radius:8px;background:#fbfcfe;color:#17253d}
textarea{resize:vertical}
.date-control{display:block;min-width:0;overflow:hidden;border:1px solid #aebcd0;border-radius:8px;background:#fbfcfe;margin-top:5px}
.date-control input{border:0;background:transparent;margin:0;text-align:left}
.date-control input::-webkit-date-and-time-value{text-align:left;min-height:1.5em}
.date-control:focus-within{outline:2px solid #175598}
button{min-height:44px;border:0;border-radius:8px;padding:9px 14px;background:#175598;color:#fff;font-weight:650;cursor:pointer}
button:disabled{opacity:.6;cursor:wait}
button.secondary{background:#eaf1fb;color:#174575}
form>button{width:100%}
#admin-access{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-top:12px}
#admin-access a{display:inline-flex;align-items:center;min-height:44px;padding:8px 12px;border-radius:8px;background:#eaf1fb;color:#174575;font-weight:650}
section h2{margin:0 0 12px;font-size:1.15rem}
.identity{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:14px}
#active-email,#file-status{overflow-wrap:anywhere}
fieldset{padding:0;border:0;margin:0 0 12px;min-width:0}
legend{padding:0;margin-bottom:5px}
.upload-actions{display:flex;flex-wrap:wrap;gap:8px}
.upload-actions button{flex:1 1 120px}
small{display:block;color:#50647d;margin-top:5px}
#selected-file{margin-top:8px;padding:8px;background:#f1f7fd;border-radius:8px}
#photo-preview{display:block;max-width:100%;max-height:180px;margin-top:8px;border-radius:6px}
#email-status,#receipt-status{white-space:pre-line;margin-top:8px}
[hidden]{display:none!important}
</style></head><body>
<header><img src="data:image/png;base64,__SIMI_LOGO_BASE64__" alt="SIMI Montaggi Industriali"></header>
<main><h1>Rimborsi spese</h1>
<section id="email-panel">
<h2>Invio scontrini</h2>
<form id="email-form"><label>Email del dipendente<input id="email" type="email" autocomplete="email" maxlength="254" required></label>
<button type="submit">Continua</button></form><div id="email-status" role="status"></div>
</section>
<section id="receipt-panel" hidden>
<div class="identity"><span id="active-email"></span><button id="change-email" type="button" class="secondary">Cambia email</button></div>
<form id="receipt-form">
<label>Data della spesa<span class="date-control"><input name="day" type="date" required></span></label>
<label>Importo (€)<input name="amount" inputmode="decimal" placeholder="0,00" required></label>
<label>Tipo di spesa<select id="category" name="category" required></select></label>
<label>Pagamento<select id="payment" name="payment" required><option value="">Seleziona</option><option value="carta">Carta</option><option value="contanti">Contanti</option></select></label>
<label id="digits-field" hidden>Ultime 4 cifre<input id="digits" name="lastFour" inputmode="numeric" maxlength="4" pattern="[0-9]{4}"></label>
<fieldset><legend>Scontrino</legend>
<div class="upload-actions"><button id="take-photo" type="button" class="secondary">Scatta foto</button><button id="choose-file" type="button" class="secondary">Scegli file</button></div>
<input id="camera-file" type="file" accept="image/*" capture="environment" hidden>
<input id="picked-file" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,application/pdf,.pdf" hidden>
<small>Foto o PDF fino a 10 MB</small>
<div id="selected-file" hidden><div id="file-status" role="status"></div><img id="photo-preview" alt="Anteprima dello scontrino" hidden></div>
</fieldset>
<label>Note facoltative<textarea name="notes" maxlength="500" rows="2"></textarea></label>
<button type="submit">Invia scontrino</button>
</form><div id="receipt-status" role="status"></div>
</section>
<section id="admin-access" aria-label="Amministrazione"><strong>Amministrazione</strong><a href="/amministrazione">Accedi all’area rimborsi</a></section>
</main>
<script>
const el = id => document.getElementById(id);
const form = el('receipt-form');
const emailForm = el('email-form');
const emailInput = el('email');
const storageKey = 'simi-intake-email';
let activeEmail = '';
let attachment;
let previewUrl;

function remember(email) {
  try {
    if (email) localStorage.setItem(storageKey,email);
    else localStorage.removeItem(storageKey);
  } catch {}
}
async function api(action, email, body) {
  const response = await fetch('/api/intake/' + action, {
    method:'POST', headers:{'X-SIMI-Intake-Email':email}, body
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error);
  return payload;
}
function setDate() {
  form.elements.day.value = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(new Date());
}
function setPayment() {
  const card = el('payment').value === 'carta';
  el('digits-field').hidden = !card;
  el('digits').disabled = !card;
  el('digits').required = card;
  if (!card) el('digits').value = '';
}
function setAttachment(file) {
  attachment = file;
  const preview = el('photo-preview');
  preview.hidden = true;
  preview.removeAttribute('src');
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  el('selected-file').hidden = !file;
  el('file-status').textContent = file ? 'Allegato pronto: ' + file.name : '';
  if (file?.type.startsWith('image/')) {
    previewUrl = URL.createObjectURL(file);
    preview.src = previewUrl;
  }
}
function connectPicker(buttonId,inputId) {
  const input = el(inputId);
  el(buttonId).onclick = () => { input.value = ''; input.click(); };
  input.onchange = () => {
    if (!input.files[0]) return;
    setAttachment(input.files[0]);
    el('receipt-status').textContent = '';
  };
}
function resetReceipt() {
  form.reset();
  setDate();
  setPayment();
  setAttachment();
}
async function openForm(email) {
  const button = emailForm.querySelector('button');
  button.disabled = true;
  el('email-status').textContent = 'Verifica email…';
  try {
    const account = await api('check', email);
    activeEmail = account.email;
    remember(activeEmail);
    const category = el('category');
    category.replaceChildren(new Option('Seleziona',''), ...account.categories.map(value => new Option(value,value)));
    el('active-email').textContent = activeEmail;
    resetReceipt();
    el('receipt-status').textContent = '';
    el('email-panel').hidden = true;
    el('receipt-panel').hidden = false;
  } catch(error) {
    el('email-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}
emailForm.onsubmit = event => {
  event.preventDefault();
  void openForm(emailInput.value.trim().toLowerCase());
};
el('change-email').onclick = () => {
  remember('');
  activeEmail = '';
  resetReceipt();
  el('receipt-panel').hidden = true;
  el('email-panel').hidden = false;
  el('email-status').textContent = '';
  emailInput.value = '';
  emailInput.focus();
};
el('payment').onchange = setPayment;
el('photo-preview').onload = () => { el('photo-preview').hidden = false; };
el('photo-preview').onerror = () => { el('photo-preview').hidden = true; };
connectPicker('take-photo','camera-file');
connectPicker('choose-file','picked-file');
form.onsubmit = async event => {
  event.preventDefault();
  const status = el('receipt-status');
  if (!attachment || attachment.size > ${maxFile}) {
    status.textContent = attachment ? 'L’allegato supera 10 MB.' : 'Scatta una foto o scegli un file da allegare.';
    el('choose-file').focus();
    return;
  }
  const body = new FormData(form);
  body.set('file', attachment);
  const submit = event.submitter;
  submit.disabled = true;
  el('change-email').disabled = true;
  status.textContent = 'Caricamento…';
  try {
    await api('submit', activeEmail, body);
    resetReceipt();
    status.textContent = 'Scontrino inviato. Puoi caricarne un altro con la stessa email.';
  } catch(error) {
    status.textContent = error.message;
  } finally {
    submit.disabled = false;
    el('change-email').disabled = false;
  }
};
try { emailInput.value = localStorage.getItem(storageKey) || ''; } catch {}
if (emailInput.value) void openForm(emailInput.value);
</script></body></html>`;
