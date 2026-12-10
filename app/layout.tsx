import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Portal de Projetos Hapvida",
  description: "Gestão de projetos, melhorias e incidentes.",
  icons: {
    icon: "/favicon.png",
    shortcut: "/favicon.png",
    apple: "/favicon.png",
  },
};

// Cor da barra do navegador quando instalado como app (Chrome/Edge/Android).
export const viewport: Viewport = {
  themeColor: "#16297F",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR">
      <head>
        {/* O navegador busca o manifesto sem enviar cookies por padrão, e o
            Cloudflare Access devolve a tela de login em vez do arquivo.
            "use-credentials" faz a sessão viajar junto, e o Access libera. */}
        <link rel="manifest" href="/manifest.json" crossOrigin="use-credentials" />
        {/* O Chrome dispara "beforeinstallprompt" logo no início do
            carregamento, antes de o React montar. Capturando aqui, no head,
            o evento fica guardado e a tela o encontra quando estiver pronta. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "window.__instalarPrompt=null;" +
              "window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__instalarPrompt=e;window.dispatchEvent(new Event('instalar-disponivel'));});" +
              "window.addEventListener('appinstalled',function(){window.__instalarPrompt=null;window.dispatchEvent(new Event('instalar-disponivel'));});",
          }}
        />
      </head>
      <body>{children}</body>
    </html>
  );
}
