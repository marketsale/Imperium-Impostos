import http from "node:http";
import fs from "node:fs/promises";
import crypto from "node:crypto";

const port = Number(process.env.PORT || 3002);
const version = process.env.APP_VERSION || "0.1.0";
const billingBaseUrl = process.env.BILLING_BASE_URL || "http://127.0.0.1:3001";
const auditFile = process.env.AUDIT_FILE || "/var/lib/imperium-impostos/consultations.json";
const taxEngineBaseUrl = process.env.TAX_ENGINE_BASE_URL || "";
const ncmSourceUrl = process.env.NCM_SOURCE_URL || "https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json?perfil=PUBLICO";
const ncmSourceFile = process.env.NCM_SOURCE_FILE || "/var/lib/imperium-impostos/ncm-official.json";
let taxEngineCookie = "";
let taxEngineAccessToken = "";
let ncmCatalogPromise;
let auditMutationLock = Promise.resolve();

function withAuditLock(task) {
  const run = auditMutationLock.then(task, task);
  auditMutationLock = run.catch(() => {});
  return run;
}

async function billingAuth(req, res, path, method = "GET") {
  const headers = { accept: "application/json" };
  if (req.headers.cookie) headers.cookie = req.headers.cookie;
  let body;
  if (method === "POST") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
    headers["content-type"] = "application/json";
  }
  try {
    const upstream = await fetch(`${billingBaseUrl}${path}`, { method, headers, body });
    const responseBody = await upstream.arrayBuffer();
    const setCookie = upstream.headers.get("set-cookie");
    if (setCookie) res.setHeader("set-cookie", setCookie);
    res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") || "application/json" });
    res.end(Buffer.from(responseBody));
  } catch {
    res.writeHead(503, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "billing_authentication_unavailable" }));
  }
}

async function billingSession(req) {
  const upstream = await fetch(`${billingBaseUrl}/api/auth/me`, { headers: { cookie: req.headers.cookie || "" } });
  if (!upstream.ok) return null;
  return upstream.json();
}

async function taxEngineRequest(payload) {
  if (!taxEngineBaseUrl) return null;
  const base = taxEngineBaseUrl.replace(/\/$/, "");
  let headers = { "content-type": "application/json" };
  if (process.env.TAX_ENGINE_AUTH_TOKEN) headers.authorization = `Bearer ${process.env.TAX_ENGINE_AUTH_TOKEN}`;
  else {
    if (!taxEngineAccessToken && process.env.TAX_ENGINE_EMAIL && process.env.TAX_ENGINE_PASSWORD) {
      const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: process.env.TAX_ENGINE_EMAIL, senha: process.env.TAX_ENGINE_PASSWORD }) });
      if (!login.ok) return null;
      const token = await login.json();
      taxEngineAccessToken = token.access_token || "";
    }
    if (!taxEngineAccessToken) return null;
    headers.authorization = `Bearer ${taxEngineAccessToken}`;
  }
  return fetch(`${base}/motor-tributario/calcular-ibs-cbs`, { method: "POST", headers, body: JSON.stringify(payload || {}) });
}

async function taxEngineGet(path) {
  if (!taxEngineBaseUrl) return null;
  const base = taxEngineBaseUrl.replace(/\/$/, "");
  const headers = { accept: "application/json" };
  if (process.env.TAX_ENGINE_AUTH_TOKEN) headers.authorization = `Bearer ${process.env.TAX_ENGINE_AUTH_TOKEN}`;
  else {
    if (!taxEngineAccessToken && process.env.TAX_ENGINE_EMAIL && process.env.TAX_ENGINE_PASSWORD) {
      const login = await fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: process.env.TAX_ENGINE_EMAIL, senha: process.env.TAX_ENGINE_PASSWORD }) });
      if (!login.ok) return null;
      taxEngineAccessToken = (await login.json()).access_token || "";
    }
    if (!taxEngineAccessToken) return null;
    headers.authorization = `Bearer ${taxEngineAccessToken}`;
  }
  return fetch(`${base}${path}`, { headers });
}

function simulationPayload(input, session) {
  if (!input || typeof input !== "object") return { error: "invalid_payload" };
  const items = Array.isArray(input.items) ? input.items : [];
  const regime = String(input.regime || "").toUpperCase();
  if (!regime) return { error: "regime_required", message: "Informe o regime tributário do cenário." };
  if (!["REGULAR", "REGIME_REGULAR"].includes(regime)) return { error: "regime_not_supported", message: "Este cenário integrado cobre somente o regime regular; Simples Nacional permanece explicitamente não suportado." };
  let mappedCompanyId = input.taxEngineEmpresaId;
  if (!mappedCompanyId && process.env.TAX_ENGINE_COMPANY_MAP_JSON) {
    try { mappedCompanyId = JSON.parse(process.env.TAX_ENGINE_COMPANY_MAP_JSON)[session?.companyId]; } catch { mappedCompanyId = null; }
  }
  if (!Number.isInteger(Number(mappedCompanyId)) || Number(mappedCompanyId) <= 0) {
    return { error: "tax_engine_company_mapping_required", message: "Informe taxEngineEmpresaId para vincular a empresa do TaxEngine." };
  }
  if (items.length !== 1) {
    return { error: "single_item_scenario_required", message: "A primeira integração suporta exatamente um item por simulação." };
  }
  const item = items[0] || {};
  const date = String(input.referenceDate || "");
  const ncm = String(item.ncm || item.ncmCodigo || "").replace(/\D/g, "");
  const value = item.value ?? item.valorOperacao ?? item.valor;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{8}$/.test(ncm) || value === undefined || value === null || value === "") {
    return { error: "simulation_input_incomplete", message: "Informe referenceDate, NCM com 8 dígitos e valor do item." };
  }
  if (typeof value === "number" || String(value).includes(",") || String(value).includes("R$")) {
    return { error: "money_must_be_decimal_string", message: "Valores monetários devem ser strings decimais, sem formatação." };
  }
  const context = {
    empresa_id: Number(mappedCompanyId),
    data_operacao: date,
    ncm_codigo: ncm,
    uf_origem: item.ufOrigem || input.ufOrigem || null,
    uf_destino: item.ufDestino || input.ufDestino || null,
    valor_operacao: String(value),
    tipo_operacao: input.operationType || null,
    direcao_operacao: input.operationDirection || null,
    finalidade_operacao: input.operationPurpose || null,
    regime_tributario_id: input.regimeTributarioId || null,
    consumidor_final: input.finalConsumer ?? null,
    contribuinte_destino: input.destinationTaxpayer ?? null
  };
  return {
    empresa_id: context.empresa_id,
    data_operacao: context.data_operacao,
    ncm_codigo: context.ncm_codigo,
    uf_origem: context.uf_origem,
    uf_destino: context.uf_destino,
    valor_operacao: context.valor_operacao,
    tributos: ["IBS", "CBS"],
    contexto_economico: { valor_operacao: context.valor_operacao, valor_produtos: String(value) },
    incluir_memoria: true,
    incluir_candidatos: true,
    incluir_descartadas: true
  };
}

async function readAudit() {
  try {
    const rows = JSON.parse(await fs.readFile(auditFile, "utf8"));
    return rows.map(row => row.billingStatus ? row : ({ ...row, billingStatus: row.type === "NCM_REFERENCE" && row.result?.status === "OFFICIAL_CATALOG" || row.type === "SIMULATION" && row.result?.status === "CALCULATED" ? "BILLABLE" : "NOT_BILLABLE" }));
  } catch { return []; }
}

async function appendAudit(item) {
  return withAuditLock(async () => {
    const rows = await readAudit();
    rows.push(item);
    await fs.mkdir(new URL(".", `file://${auditFile}`).pathname, { recursive: true }).catch(() => {});
    await fs.writeFile(auditFile, JSON.stringify(rows, null, 2), { mode: 0o640 });
  });
}

async function updateAudit(predicate, update) {
  return withAuditLock(async () => {
    const rows = await readAudit();
    let changed = 0;
    for (const row of rows) if (predicate(row)) { Object.assign(row, update(row)); changed++; }
    await fs.mkdir(new URL(".", `file://${auditFile}`).pathname, { recursive: true }).catch(() => {});
    await fs.writeFile(auditFile, JSON.stringify(rows, null, 2), { mode: 0o640 });
    return changed;
  });
}

function billingPolicy() {
  let companyMap = {};
  try { companyMap = JSON.parse(process.env.BILLING_CLIENT_MAP_JSON || "{}"); } catch { companyMap = {}; }
  const unitPriceCents = Number(process.env.BILLING_UNIT_PRICE_CENTS || 0);
  const missing = [];
  if (!["consulta_concluida", "item", "simulacao_documento"].includes(process.env.BILLING_UNIT || "")) missing.push("BILLING_UNIT");
  if (!Number.isInteger(unitPriceCents) || unitPriceCents <= 0) missing.push("BILLING_UNIT_PRICE_CENTS");
  if (!process.env.BILLING_SERVICE_ID) missing.push("BILLING_SERVICE_ID");
  if (!Object.keys(companyMap).length) missing.push("BILLING_CLIENT_MAP_JSON");
  const configured = missing.length === 0;
  return { enabled: process.env.BILLING_CLOSE_ENABLED === "true", configured, missing, unit: process.env.BILLING_UNIT || null, unitPriceCents: unitPriceCents > 0 ? unitPriceCents : null, serviceConfigured: Boolean(process.env.BILLING_SERVICE_ID), clientMappings: Object.keys(companyMap).length };
}

function previousMonth(month) {
  if (month) return month;
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

function billingDueDate(month) {
  const day = Math.min(Math.max(Number(process.env.BILLING_DEFAULT_DUE_DAY || 15), 1), 28);
  const [year, number] = month.split("-").map(Number);
  return `${String(number === 12 ? year + 1 : year).padStart(4, "0")}-${String(number === 12 ? 1 : number + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return null; }
}

function ncmResult(code) {
  const ncm = String(code || "").replace(/\D/g, "");
  if (!/^\d{8}$/.test(ncm)) return { valid: false, status: "INVALID_INPUT", message: "Informe um NCM com 8 dígitos." };
  return {
    valid: true, status: "REFERENCE_ONLY", ncm,
    hierarchy: { chapter: ncm.slice(0, 2), position: ncm.slice(0, 4), subposition: ncm.slice(0, 6), item: ncm },
    treatment: null,
    warnings: ["Descrição oficial, vigência e tratamento IBS/CBS ainda dependem de tabela oficial cadastrada."],
    supported: false
  };
}

async function officialNcmResult(ncm) {
  if (!ncmCatalogPromise) {
    ncmCatalogPromise = fs.readFile(ncmSourceFile, "utf8").then(JSON.parse).catch(() => fetch(ncmSourceUrl, { signal: AbortSignal.timeout(10000) }).then(response => response.ok ? response.json() : null).catch(() => null));
  }
  const catalog = await ncmCatalogPromise;
  const item = catalog?.Nomenclaturas?.find(row => String(row.Codigo || "").replace(/\D/g, "") === ncm);
  if (!item) return null;
  return {
    status: "OFFICIAL_CATALOG",
    source: { system: "Portal Único Siscomex", update: catalog.Data_Ultima_Atualizacao_NCM || null, act: catalog.Ato || null },
    description: item.Descricao || null,
    validity: { start: item.Data_Inicio || null, end: item.Data_Fim || null },
    officialCode: item.Codigo || ncm,
    treatment: null,
    supported: true,
    warnings: ["A descrição e a vigência foram obtidas da tabela oficial; tratamento IBS/CBS depende de regra específica aplicável ao cenário."]
  };
}

async function officialNcmSuggestions(query) {
  if (!ncmCatalogPromise) {
    ncmCatalogPromise = fs.readFile(ncmSourceFile, "utf8").then(JSON.parse).catch(() => fetch(ncmSourceUrl, { signal: AbortSignal.timeout(10000) }).then(response => response.ok ? response.json() : null).catch(() => null));
  }
  const catalog = await ncmCatalogPromise;
  const term = String(query || "").trim().toLocaleLowerCase("pt-BR");
  if (term.length < 3 || !catalog?.Nomenclaturas) return [];
  const ranked = catalog.Nomenclaturas.filter(row => String(row.Descricao || "").toLocaleLowerCase("pt-BR").includes(term)).sort((left, right) => {
    const score = (row) => {
      const description = String(row.Descricao || "").toLocaleLowerCase("pt-BR");
      let value = description === term ? 100 : 0;
      value += description.startsWith(term) ? 20 : 0;
      value -= /(semeadura|sementeira|semente)/i.test(description) ? 30 : 0;
      return value;
    };
    return score(right) - score(left);
  }).slice(0, 20);
  return ranked.map(row => ({
    code: String(row.Codigo || "").replace(/\D/g, ""), officialCode: row.Codigo || null, description: row.Descricao || null,
    validity: { start: row.Data_Inicio || null, end: row.Data_Fim || null }, source: { system: "Portal Único Siscomex", update: catalog.Data_Ultima_Atualizacao_NCM || null, act: catalog.Ato || null },
    status: "SUGGESTION_ONLY", requiresConfirmation: true, supported: false
  }));
}

function reportPdf(item) {
  const esc = value => String(value ?? "").replace(/\\/g, "\\\\").replace(/[()]/g, "\\$&").replace(/[^\x20-\x7E]/g, "?");
  const lines = ["IMPERIUM IMPOSTOS", `Consulta: ${item.id}`, `Tipo: ${item.type}`, `Empresa: ${item.companyId}`, `Data: ${item.createdAt}`, `Status: ${item.result?.status || "REGISTRADA"}`, `Entrada: ${JSON.stringify(item.input || {})}`, `Avisos: ${(item.result?.warnings || []).join(" | ")}`, "Material explicativo e simulado; não é parecer vinculante."];
  const stream = ["BT", "/F1 11 Tf", "50 790 Td", ...lines.map((line, i) => `${i ? "0 -20 Td" : ""} (${esc(line)}) Tj`), "ET"].join("\n");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>", `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let pdf = "%PDF-1.4\n"; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf); pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, "0") + " 00000 n ").join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "binary");
}

const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Imperium Impostos</title>
  <style>
    :root { color-scheme: light; font-family: Inter, system-ui, sans-serif; color: #17233f; background: #f4f7fc; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
    main { width: min(920px, calc(100% - 40px)); background: white; border: 1px solid #dbe3f0; border-radius: 22px; box-shadow: 0 18px 50px #17233f18; overflow: hidden; }
    header { background: linear-gradient(135deg, #16294f, #23447d); color: white; padding: 46px 52px; }
    header small { letter-spacing: .14em; font-size: .64rem; text-transform: uppercase; color: #d9e5ff; }
    h1 { font-size: clamp(1.35rem, 3.4vw, 2.4rem); margin: 8px 0; }
    header p { max-width: 640px; font-size: .76rem; line-height: 1.45; color: #e4edff; }
    section { padding: 34px 52px 44px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 26px; }
    .card { border: 1px solid #e0e7f2; border-radius: 14px; padding: 20px; background: #fbfcff; }
    .card { font-size: .78rem; }
    .card strong { display: block; margin-bottom: 8px; font-size: .82rem; }
    .status { display: inline-flex; gap: 8px; align-items: center; color: #16734a; font-size: .78rem; font-weight: 650; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #21a366; }
    form { margin-top: 26px; display: flex; gap: 10px; flex-wrap: wrap; }
    input, button { border: 1px solid #cbd7e8; border-radius: 9px; padding: 10px 12px; font: inherit; }
    input { flex: 1 1 180px; min-width: 0; }
    button { background: #2467cf; border-color: #2467cf; color: white; cursor: pointer; }
    #result { margin-top: 14px; color: #53627b; white-space: pre-wrap; font-size: .78rem; }
    #access { margin-top: 22px; padding-top: 18px; border-top: 1px solid #e3e9f2; }
    .nav { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 24px; padding-bottom: 14px; border-bottom: 1px solid #e3e9f2; }
    .nav button { background: #f4f7fc; border-color: #d5dfef; color: #25385d; font-size: .76rem; }
    .nav button.active { background: #2467cf; border-color: #2467cf; color: white; }
    .screen { display: none; margin-top: 24px; }
    .screen.active { display: block; }
    .screen h2 { margin: 0 0 8px; font-size: 1rem; }
    .screen p { margin: 0; color: #53627b; font-size: .78rem; line-height: 1.5; }
    #portal { display: none; }
    .suggestions { display: grid; gap: 10px; margin-top: 12px; }
    .suggestion { display: flex; justify-content: space-between; align-items: center; gap: 16px; border: 1px solid #e0e7f2; border-radius: 10px; padding: 12px 14px; background: #fbfcff; }
    .suggestion p { margin: 4px 0; }
    .suggestion small { color: #64718b; font-size: .68rem; }
    .suggestion button { flex: 0 0 auto; font-size: .72rem; }
    .detail-card { margin-top: 12px; border: 1px solid #dbe3f0; border-radius: 12px; padding: 16px; background: #fbfcff; }
    .detail-heading { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .badge { border-radius: 999px; padding: 4px 8px; background: #e5f5ec; color: #16734a; font-size: .65rem; }
    .detail-description { margin: 12px 0 !important; color: #17233f !important; font-size: .9rem !important; }
    .detail-card dl { display: grid; grid-template-columns: 90px 1fr; gap: 6px 12px; margin: 0; font-size: .74rem; }
    .detail-card dt { color: #64718b; }
    .detail-card dd { margin: 0; }
    .detail-warning { margin-top: 14px !important; padding-top: 12px; border-top: 1px solid #e3e9f2; font-size: .7rem !important; }
    .detail-card h3 { margin: 16px 0 8px; font-size: .82rem; }
    .rule-list { display: grid; gap: 7px; }
    .rule { display: flex; flex-wrap: wrap; gap: 8px 16px; padding: 9px; border: 1px solid #e0e7f2; border-radius: 8px; font-size: .7rem; }
    footer { margin-top: 28px; color: #64718b; font-size: .78rem; }
    @media (max-width: 700px) { header, section { padding: 30px 26px; } .grid { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <main>
    <header>
      <small>Plataforma Imperium</small>
      <h1>Impostos</h1>
      <p>Consultas e simulações de IBS/CBS com rastreabilidade, memória de cálculo e integração segura ao faturamento.</p>
    </header>
    <section>
      <div class="status"><span class="dot"></span> Serviço online</div>
      <div id="access"><strong>Acesso do cliente</strong><form id="access-form"><input id="cnpj" inputmode="numeric" placeholder="CNPJ/CPF"><input id="code" inputmode="numeric" maxlength="6" placeholder="Código de acesso"><button type="button" id="request-code">Enviar código</button><button type="submit">Entrar</button></form></div>
      <div id="portal">
      <nav class="nav" aria-label="Navegação principal">
        <button class="active" type="button" data-screen="home-screen">Visão geral</button>
        <button type="button" data-screen="ncm-screen">Consulta NCM</button>
        <button type="button" data-screen="simulation-screen">Simulações</button>
        <button type="button" data-screen="history-screen">Histórico</button>
      </nav>
      <div class="screen active" id="home-screen">
        <div class="grid">
          <div class="card"><strong>Consulta por NCM</strong><span>Pesquisa tributária com vigência e fonte.</span></div>
          <div class="card"><strong>Simulações</strong><span>Cenários identificados como simulação.</span></div>
          <div class="card"><strong>Histórico auditável</strong><span>Resultados vinculados a cliente e empresa.</span></div>
        </div>
      </div>
      <div class="screen" id="ncm-screen">
        <h2>Consulta NCM</h2><p>Consulte a classificação oficial ou pesquise sugestões para confirmação.</p>
        <form id="ncm-form"><input id="ncm" inputmode="text" maxlength="10" placeholder="NCM com 8 dígitos (ex.: 0102.21.10)" aria-label="NCM"><button>Consultar NCM</button></form>
        <form id="ncm-search-form"><input id="ncm-search" placeholder="Descrever produto para sugerir NCM" aria-label="Descrição do produto"><button>Buscar sugestões</button></form>
      </div>
      <div class="screen" id="simulation-screen">
        <h2>Simulação regular</h2><p>Calcule um cenário IBS/CBS com memória de cálculo e identificação de simulação.</p>
        <form id="simulation-form"><input id="sim-date" type="date" value="2026-11-30" aria-label="Data da operação"><input id="sim-ncm" inputmode="text" maxlength="10" placeholder="NCM (ex.: 0102.21.10)" aria-label="NCM da simulação"><input id="sim-value" inputmode="decimal" placeholder="Valor decimal (ex.: 100.00)" aria-label="Valor da operação"><input id="sim-origin" maxlength="2" placeholder="UF origem" aria-label="UF de origem"><input id="sim-destination" maxlength="2" placeholder="UF destino" aria-label="UF destino"><button>Simular IBS/CBS</button></form>
      </div>
      <div class="screen" id="history-screen">
        <h2>Histórico auditável</h2><p>Visualize consultas e simulações vinculadas ao cliente e à empresa.</p>
        <form id="history-form"><button type="submit">Carregar histórico</button></form>
      </div>
      <div id="result">A consulta exige autenticação pelo sistema de clientes do boleto.</div>
      <footer>Versão ${version} · Resultados explicativos e simulados; não são parecer vinculante.</footer>
      </div>
    </section>
  </main>
  <script>
    const accessMessage = (text) => { document.querySelector('#result').textContent = text; };
    document.querySelector('#request-code').addEventListener('click', async () => {
      const cnpj = document.querySelector('#cnpj').value;
      const response = await fetch('/api/portal/request-code', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({cnpj}) });
      accessMessage(response.ok ? 'Se o cadastro existir, o código foi enviado ao e-mail.' : 'Não foi possível solicitar o código.');
    });
    document.querySelector('#access-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const response = await fetch('/api/portal/verify-code', { method: 'POST', headers: {'content-type':'application/json'}, credentials: 'include', body: JSON.stringify({cnpj: document.querySelector('#cnpj').value, code: document.querySelector('#code').value}) });
      if (response.ok) {
        accessMessage('Acesso confirmado.');
        document.querySelector('#portal').style.display = 'block';
        document.querySelector('#access').style.display = 'none';
      } else {
        accessMessage('Código inválido ou expirado.');
      }
    });
    document.querySelector('#ncm-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const result = document.querySelector('#result');
      const code = document.querySelector('#ncm').value.replace(/\D/g, '');
      result.textContent = 'Consultando...';
      const response = await fetch('/api/ncm?code=' + encodeURIComponent(code), { credentials: 'include' });
      const data = await response.json();
      if (!response.ok) { result.textContent = data.error || data.message || 'Não foi possível consultar.'; return; }
      const item = data.result || {};
      const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
      const rules = item.treatment?.rules || [];
      const ruleList = rules.length ? '<h3>Tratamento IBS/CBS</h3><div class="rule-list">' + rules.map((rule) => '<div class="rule"><strong>CST ' + escapeHtml(rule.cst_ibs_cbs || rule.cst || 'não informado') + '</strong><span>cClassTrib: ' + escapeHtml(rule.cclasstrib || 'não informado') + '</span><span>Redução IBS: ' + escapeHtml(rule.reducao_ibs_pct || '0') + '%</span><span>Redução CBS: ' + escapeHtml(rule.reducao_cbs_pct || '0') + '%</span><span>Artigo: ' + escapeHtml(rule.fundamento_legal || 'não informado') + '</span><span>Anexo: ' + escapeHtml(rule.anexo || 'não informado') + '</span><span>Item: ' + escapeHtml(rule.item_anexo || 'não informado') + '</span><span>Condição: ' + escapeHtml(rule.condicao_anexo || 'não informada') + '</span>' + (rule.legalReference ? '<p><strong>Conteúdo legal:</strong> ' + escapeHtml(rule.legalReference.content || 'Conteúdo disponível na fonte oficial.') + ' <a href="' + escapeHtml(rule.legalReference.sourceUrl) + '" target="_blank" rel="noopener">Abrir fonte oficial</a></p>' : '') + '</div>').join('') + '</div>' : '<p class="detail-warning">Tratamento IBS/CBS não cadastrado para este NCM.</p>';
      result.innerHTML = '<div class="detail-card"><div class="detail-heading"><strong>NCM ' + escapeHtml(item.officialCode || item.ncm) + '</strong><span class="badge">' + escapeHtml(item.status || 'CONSULTADO') + '</span></div><p class="detail-description">' + escapeHtml(item.description || 'Descrição não informada') + '</p><dl><dt>Fonte</dt><dd>' + escapeHtml(item.source?.system || 'Não informada') + '</dd><dt>Vigência</dt><dd>' + escapeHtml(item.validity?.start || 'não informada') + ' a ' + escapeHtml(item.validity?.end || 'não informada') + '</dd></dl>' + ruleList + '<p class="detail-warning">' + escapeHtml((item.warnings || [])[0] || 'Tratamento tributário depende do cenário.') + '</p></div>';
    });
    document.querySelector('#ncm-search-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const result = document.querySelector('#result');
      const q = document.querySelector('#ncm-search').value;
      result.textContent = 'Buscando sugestões...';
      const response = await fetch('/api/ncm/search?q=' + encodeURIComponent(q), { credentials: 'include' });
      const data = await response.json();
      if (!response.ok) { result.textContent = data.error || 'Não foi possível buscar sugestões.'; return; }
      const suggestions = data.result?.suggestions || [];
      if (!suggestions.length) { result.textContent = 'Nenhuma sugestão encontrada. Informe uma descrição mais específica.'; return; }
      const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
      result.innerHTML = '<strong>' + suggestions.length + ' sugestões encontradas</strong><div class="suggestions">' + suggestions.map((item, index) => '<div class="suggestion"><div><strong>' + (index + 1) + '. ' + escapeHtml(item.officialCode || item.code) + '</strong><p>' + escapeHtml(item.description) + '</p><small>Vigência: ' + escapeHtml(item.validity?.start || 'não informada') + ' a ' + escapeHtml(item.validity?.end || 'não informada') + '</small></div><button type="button" data-suggestion-code="' + escapeHtml(item.code) + '">Consultar</button></div>').join('') + '</div>';
      result.querySelectorAll('[data-suggestion-code]').forEach((button) => button.addEventListener('click', async () => {
        document.querySelector('#ncm').value = button.dataset.suggestionCode;
        document.querySelector('[data-screen="ncm-screen"]').click();
        document.querySelector('#ncm-form').requestSubmit();
      }));
    });
    document.querySelector('#simulation-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const result = document.querySelector('#result');
      const body = { regime: 'REGULAR', referenceDate: document.querySelector('#sim-date').value, items: [{ ncm: document.querySelector('#sim-ncm').value.replace(/\D/g, ''), value: document.querySelector('#sim-value').value }], ufOrigem: document.querySelector('#sim-origin').value.toUpperCase(), ufDestino: document.querySelector('#sim-destination').value.toUpperCase() };
      result.textContent = 'Calculando cenário...';
      const response = await fetch('/api/simulations', { method: 'POST', headers: {'content-type':'application/json'}, credentials: 'include', body: JSON.stringify(body) });
      const data = await response.json();
      result.textContent = JSON.stringify(data.result || data, null, 2);
    });
    document.querySelectorAll('[data-screen]').forEach((button) => {
      button.addEventListener('click', () => {
        document.querySelectorAll('[data-screen]').forEach((item) => item.classList.toggle('active', item === button));
        document.querySelectorAll('.screen').forEach((screen) => screen.classList.toggle('active', screen.id === button.dataset.screen));
        document.querySelector('#result').textContent = '';
      });
    });
    document.querySelector('#history-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const result = document.querySelector('#result');
      result.textContent = 'Carregando histórico...';
      const response = await fetch('/api/consultations', { credentials: 'include' });
      const data = await response.json();
      result.textContent = response.ok ? JSON.stringify(data, null, 2) : (data.error || 'Não foi possível carregar o histórico.');
    });
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  if (req.url === "/api/auth/login" && req.method === "POST") return billingAuth(req, res, "/api/auth/login", "POST");
  if (req.url === "/api/auth/me" && req.method === "GET") return billingAuth(req, res, "/api/auth/me");
  if (req.url === "/api/auth/logout" && req.method === "POST") return billingAuth(req, res, "/api/auth/logout", "POST");
  if (req.url.startsWith("/api/portal/")) return billingAuth(req, res, req.url, req.method);
  if (req.url.startsWith("/api/ncm/search") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const query = new URL(req.url, "http://localhost").searchParams.get("q") || "";
    const suggestions = await officialNcmSuggestions(query);
    const record = { id: crypto.randomUUID(), type: "NCM_SUGGESTION", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: { query }, result: { status: "SUGGESTION_ONLY", requiresConfirmation: true, source: "Portal Único Siscomex", suggestions }, billingStatus: "NOT_BILLABLE" };
    if (query.trim().length >= 3) await appendAudit(record);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(record)); return;
  }
  if (req.url.startsWith("/api/ncm") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const result = ncmResult(new URL(req.url, "http://localhost").searchParams.get("code"));
    if (result.valid) {
      const official = await officialNcmResult(result.ncm);
      if (official) Object.assign(result, official);
    }
    if (result.valid && result.status !== "OFFICIAL_CATALOG" && taxEngineBaseUrl && (process.env.TAX_ENGINE_AUTH_TOKEN || (process.env.TAX_ENGINE_EMAIL && process.env.TAX_ENGINE_PASSWORD))) {
      const officialResponse = await taxEngineGet(`/ncms?codigo=${encodeURIComponent(result.ncm)}&ativo=true&page=1&page_size=1`).catch(() => null);
      if (officialResponse?.ok) {
        const catalog = await officialResponse.json().catch(() => ({}));
        const item = catalog.items?.[0];
        result.source = item ? { system: "Projeto-Imperium/TaxEngine", id: item.id, name: item.fonte || null, version: item.versao_fonte || null } : null;
        result.description = item?.descricao || null;
        result.validity = item ? { start: item.data_inicio || null, end: item.data_fim || null } : null;
        result.status = item ? "OFFICIAL_CATALOG" : "NOT_FOUND";
        result.supported = Boolean(item);
        result.warnings = item ? [] : ["NCM não encontrado no catálogo oficial ativo do TaxEngine."];
      }
    }
    if (result.valid && taxEngineBaseUrl && (process.env.TAX_ENGINE_AUTH_TOKEN || (process.env.TAX_ENGINE_EMAIL && process.env.TAX_ENGINE_PASSWORD))) {
      const catalogResponse = await fetch(`${taxEngineBaseUrl.replace(/\/$/, "")}/api/admin/catalog/public-lookup?ncm=${encodeURIComponent(result.ncm)}`).catch(() => null);
      if (catalogResponse?.ok) {
        const catalogResult = await catalogResponse.json().catch(() => null);
        if (catalogResult?.matches?.length) {
          result.treatment = { source: "TaxEngine", versionId: catalogResult.versionId, rules: catalogResult.matches };
          result.warnings = ["CST IBS/CBS, cClassTrib e reduções foram obtidos da versão ativa do TaxEngine."];
        }
      }
    }
    const consultation = { id: crypto.randomUUID(), type: "NCM_REFERENCE", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: { ncm: result.ncm || null }, result, billingStatus: result.status === "OFFICIAL_CATALOG" ? "BILLABLE" : "NOT_BILLABLE" };
    await appendAudit(consultation);
    res.writeHead(result.valid ? 200 : 422, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(consultation)); return;
  }
  if (req.url === "/api/consultations" && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const rows = (await readAudit()).filter(x => x.companyId === session.companyId);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(rows)); return;
  }
  if (req.url.startsWith("/api/consumption") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const query = new URL(req.url, "http://localhost").searchParams;
    const month = query.get("month");
    if (month && !/^\d{4}-\d{2}$/.test(month)) { res.writeHead(422, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "invalid_month" })); return; }
    const rows = (await readAudit()).filter(x => x.companyId === session.companyId && (!month || x.createdAt?.startsWith(month)));
    const billable = rows.filter(x => x.billingStatus === "BILLABLE");
    const byType = rows.reduce((out, row) => { out[row.type] = (out[row.type] || 0) + 1; return out; }, {});
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ companyId: session.companyId, month: month || null, total: rows.length, billable: billable.length, notBillable: rows.length - billable.length, byType })); return;
  }
  if (req.url.startsWith("/api/consultations/") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const id = new URL(req.url, "http://localhost").pathname.split("/").pop();
    const item = (await readAudit()).find(x => x.id === id && x.companyId === session.companyId);
    if (!item) { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "consultation_not_found" })); return; }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(item)); return;
  }
  if (req.url === "/api/simulations" && req.method === "POST") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const input = await readJson(req);
    const mapped = simulationPayload(input, session);
    if (mapped.error) {
      const consultation = { id: crypto.randomUUID(), type: "SIMULATION", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: input || {}, result: { status: "INCOMPLETE", isSimulation: true, engine: null, engineVersion: null, error: mapped.error, warnings: [mapped.message] }, billingStatus: "NOT_BILLABLE" };
      await appendAudit(consultation); res.writeHead(422, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(consultation)); return;
    }
    if (taxEngineBaseUrl && (process.env.TAX_ENGINE_AUTH_TOKEN || (process.env.TAX_ENGINE_EMAIL && process.env.TAX_ENGINE_PASSWORD))) {
      const upstream = await taxEngineRequest(mapped).catch(() => null);
      if (upstream?.ok) {
        const official = await upstream.json();
        const consultation = { id: crypto.randomUUID(), type: "SIMULATION", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: input || {}, result: { status: official.valido_para_simulacao ? "CALCULATED" : "INCOMPLETE", isSimulation: true, engine: "Projeto-Imperium/TaxEngine", engineVersion: official.versao || null, official }, billingStatus: official.valido_para_simulacao ? "BILLABLE" : "NOT_BILLABLE" };
        await appendAudit(consultation); res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(consultation)); return;
      }
      if (upstream) {
        const details = await upstream.json().catch(() => ({}));
        const consultation = { id: crypto.randomUUID(), type: "SIMULATION", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: input || {}, result: { status: "INCOMPLETE", isSimulation: true, engine: "Projeto-Imperium/TaxEngine", engineVersion: null, error: "tax_engine_rejected_input", upstreamStatus: upstream.status, details, warnings: ["O motor oficial rejeitou o cenário; nenhum resultado tributário foi apresentado como calculado."] }, billingStatus: "NOT_BILLABLE" };
        await appendAudit(consultation); res.writeHead(422, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(consultation)); return;
      }
    }
    const required = ["regime", "referenceDate", "items"];
    const missing = required.filter(key => input?.[key] === undefined || input?.[key] === null || input?.[key] === "");
    const result = { status: missing.length ? "INCOMPLETE" : "UNSUPPORTED", isSimulation: true, engine: null, engineVersion: null, missing, warnings: missing.length ? ["Dados essenciais ausentes; nenhum cálculo foi executado."] : ["O motor oficial para este cenário ainda não está integrado; nenhum cálculo foi executado."] };
    const consultation = { id: crypto.randomUUID(), type: "SIMULATION", companyId: session.companyId, userId: session.userId, createdAt: new Date().toISOString(), input: input || {}, result, billingStatus: "NOT_BILLABLE" };
    await appendAudit(consultation);
    res.writeHead(missing.length ? 422 : 501, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(consultation)); return;
  }
  if (req.url === "/api/billing/charges" && req.method === "POST") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const input = await readJson(req);
    const key = String(input?.idempotencyKey || "").trim();
    if (!key) { res.writeHead(422, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "idempotency_key_required" })); return; }
    const rows = await readAudit();
    const previous = rows.find(x => x.type === "BILLING_CHARGE" && x.companyId === session.companyId && x.idempotencyKey === key);
    if (previous) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(previous.response)); return; }
    const upstream = await fetch(`${billingBaseUrl}/api/charges`, { method: "POST", headers: { cookie: req.headers.cookie || "", "content-type": "application/json" }, body: JSON.stringify(input.payload || {}) }).catch(() => null);
    if (!upstream) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "billing_unavailable" })); return; }
    const response = await upstream.json().catch(() => ({ error: "invalid_billing_response" }));
    if (!upstream.ok) { res.writeHead(upstream.status, { "content-type": "application/json" }); res.end(JSON.stringify(response)); return; }
    await appendAudit({ id: crypto.randomUUID(), type: "BILLING_CHARGE", companyId: session.companyId, userId: session.userId, idempotencyKey: key, createdAt: new Date().toISOString(), response });
    res.writeHead(upstream.status, { "content-type": "application/json" }); res.end(JSON.stringify(response)); return;
  }
  if (req.url === "/api/billing/policy" && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ ...billingPolicy(), mode: billingPolicy().enabled && billingPolicy().configured ? "automatic_close_ready" : "preview_only" })); return;
  }
  if (req.url === "/api/billing/close" && req.method === "POST") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const policy = billingPolicy();
    if (!policy.enabled || !policy.configured) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "billing_close_not_configured", mode: "preview_only", policy })); return; }
    const input = await readJson(req);
    const month = previousMonth(input?.month);
    if (!/^\d{4}-\d{2}$/.test(month)) { res.writeHead(422, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "invalid_month" })); return; }
    let clientMap = {};
    try { clientMap = JSON.parse(process.env.BILLING_CLIENT_MAP_JSON || "{}"); } catch { clientMap = {}; }
    const clientId = clientMap[session.companyId];
    if (!clientId) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "billing_client_mapping_missing" })); return; }
    const key = `close:${session.companyId}:${month}`;
    const existing = (await readAudit()).find(x => x.type === "BILLING_CLOSE" && x.companyId === session.companyId && x.idempotencyKey === key);
    if (existing) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(existing.response)); return; }
    const rows = (await readAudit()).filter(x => x.companyId === session.companyId && x.createdAt?.startsWith(month) && x.billingStatus === "BILLABLE");
    const amountCents = rows.length * policy.unitPriceCents;
    const payload = { clientId, serviceId: process.env.BILLING_SERVICE_ID, amountCents, dueDate: input?.dueDate || billingDueDate(month), description: `Imperium Impostos - competência ${month}`, mode: "IMPOSTOS_MENSAL" };
    const upstream = await fetch(`${billingBaseUrl}/api/charges`, { method: "POST", headers: { cookie: req.headers.cookie || "", "content-type": "application/json" }, body: JSON.stringify(payload) }).catch(() => null);
    if (!upstream) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "billing_unavailable" })); return; }
    const response = await upstream.json().catch(() => ({ error: "invalid_billing_response" }));
    if (!upstream.ok) { res.writeHead(upstream.status, { "content-type": "application/json" }); res.end(JSON.stringify(response)); return; }
    const closeResponse = { month, companyId: session.companyId, consultationCount: rows.length, amountCents, charge: response, status: "CLOSED" };
    await appendAudit({ id: crypto.randomUUID(), type: "BILLING_CLOSE", companyId: session.companyId, userId: session.userId, idempotencyKey: key, createdAt: new Date().toISOString(), response: closeResponse });
    const ids = new Set(rows.map(row => row.id));
    await updateAudit(row => ids.has(row.id), row => ({ billingStatus: "BILLED", billingChargeId: response.id || null, billingCloseKey: key }));
    res.writeHead(201, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(closeResponse)); return;
  }
  if (req.url.startsWith("/api/billing/close-preview") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const month = new URL(req.url, "http://localhost").searchParams.get("month") || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) { res.writeHead(422, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "invalid_month" })); return; }
    const rows = (await readAudit()).filter(x => x.companyId === session.companyId && x.createdAt?.startsWith(month) && ["NCM_REFERENCE", "SIMULATION"].includes(x.type));
    const included = rows.filter(x => x.billingStatus === "BILLABLE");
    const excluded = rows.filter(x => !included.includes(x));
    const report = { month, period: { start: `${month}-01`, end: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10) }, companyId: session.companyId, totalConsultations: rows.length, included: included.length, excluded: excluded.length, consultations: rows.map(x => ({ id: x.id, type: x.type, createdAt: x.createdAt, status: x.result?.status || "RECORDED" })) };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(report)); return;
  }
  if (req.url.startsWith("/api/reports/") && req.url.endsWith(".pdf") && req.method === "GET") {
    const session = await billingSession(req).catch(() => null);
    if (!session) { res.writeHead(401, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "authentication_required" })); return; }
    const id = req.url.slice("/api/reports/".length, -4);
    const item = (await readAudit()).find(x => x.id === id && x.companyId === session.companyId);
    if (!item) { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "consultation_not_found" })); return; }
    const pdf = reportPdf(item); res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `attachment; filename="${id}.pdf"`, "content-length": pdf.length }); res.end(pdf); return;
  }
  if (req.url === "/api/ready" && req.method === "GET") {
    const checks = { impostos: true, billing: false, taxEngine: !taxEngineBaseUrl };
    const probe = async url => fetch(url, { signal: AbortSignal.timeout(2500) }).catch(() => null);
    const billing = await probe(`${billingBaseUrl}/api/health`);
    checks.billing = Boolean(billing?.ok);
    if (taxEngineBaseUrl) {
      const tax = await probe(`${taxEngineBaseUrl.replace(/\/$/, "")}/health`);
      checks.taxEngine = Boolean(tax?.ok);
    }
    const ready = checks.impostos && checks.billing;
    res.writeHead(ready ? 200 : 503, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ready, checks }));
    return;
  }
  if (req.url === "/health" || req.url === "/api/health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, service: "impostos", version }));
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(port, "127.0.0.1", () => console.log(`impostos listening on ${port}`));
