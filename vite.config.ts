import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

// Banco D1 real, criado na conta Cloudflare da Hapvida (projetos.agendas@hapvida.com.br).
const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "84ad8389-b00a-4a45-92d1-fb0544042eda";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

// App do Cloudflare Access que protege o Worker publicado
// (site-creator-vinext-starter.projetos-agendas.workers.dev). Só entra no
// build de produção — em dev local o dev-proxy.mjs segue injetando a
// identidade diretamente, sem passar pelo Access.
const CLOUDFLARE_ACCESS_VARS = {
  ACCESS_TEAM_DOMAIN: "projetos-agendas.cloudflareaccess.com",
  ACCESS_AUD: "0778f0bda395f4fa08f5556df7d1ee161d6302b33dfc06a54983960b5b35b83e",
};

const buildLocalBindingConfig = (isProductionBuild: boolean) => ({
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  vars: isProductionBuild ? CLOUDFLARE_ACCESS_VARS : {},
  // O banco D1 fica nos EUA (região ENAM) e o Worker atendia no Brasil: cada
  // consulta cruzava o continente (~130 ms). O posicionamento inteligente
  // roda o Worker perto do banco; a viagem longa passa a ser uma por pedido.
  ...(isProductionBuild ? { placement: { mode: "smart" as const } } : {}),
  // Sem URLs de pré-visualização: são um caminho alternativo para o mesmo
  // Worker que a política do Access não necessariamente cobre, e não usamos
  // essa funcionalidade.
  preview_urls: false,
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  ai: { binding: "AI" },
  // Identificador e data da versao publicada, exibidos na barra lateral.
  version_metadata: { binding: "CF_VERSION_METADATA" },
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
});

export default defineConfig(async ({ command }) => {
  const localBindingConfig = buildLocalBindingConfig(command === "build");
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
