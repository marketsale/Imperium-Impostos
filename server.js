import http from "node:http";

const port = Number(process.env.PORT || 3002);
const version = process.env.APP_VERSION || "0.1.0";
const billingBaseUrl = process.env.BILLING_BASE_URL || "http://127.0.0.1:3001";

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
      <div class="grid">
        <div class="card"><strong>Consulta por NCM</strong><span>Pesquisa tributária com vigência e fonte.</span></div>
        <div class="card"><strong>Simulações</strong><span>Cenários identificados como simulação.</span></div>
        <div class="card"><strong>Histórico auditável</strong><span>Resultados vinculados a cliente e empresa.</span></div>
      </div>
      <footer>Versão ${version} · Próxima etapa: autenticação e consulta inicial por NCM.</footer>
    </section>
  </main>
</body>
</html>`;

const server = http.createServer((req, res) => {
  if (req.url === "/api/auth/login" && req.method === "POST") return billingAuth(req, res, "/api/auth/login", "POST");
  if (req.url === "/api/auth/me" && req.method === "GET") return billingAuth(req, res, "/api/auth/me");
  if (req.url === "/api/auth/logout" && req.method === "POST") return billingAuth(req, res, "/api/auth/logout", "POST");
  if (req.url.startsWith("/api/portal/")) return billingAuth(req, res, req.url, req.method);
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
