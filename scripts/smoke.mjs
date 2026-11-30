const base = (process.env.IMPOSTOS_BASE_URL || "https://impostos.imperiummarecontabil.com.br").replace(/\/$/, "");

for (const path of ["/api/health", "/api/ready"]) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(10000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || (path === "/api/health" && body.ok !== true) || (path === "/api/ready" && body.ready !== true)) throw new Error(`${path} failed with HTTP ${response.status}`);
  console.log(`${path}: ok`);
}
