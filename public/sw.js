// Existe por dois motivos: o Chrome/Edge só consideram a plataforma
// "instalável" com um service worker registrado, e é por ele que as
// notificações são exibidas de forma confiável com a aba em segundo plano.
// O ouvinte de fetch é intencionalmente vazio: sem respondWith, o navegador
// trata cada requisição normalmente. Uma versão anterior reencaminhava tudo
// com fetch(), o que quebrava as requisições barradas pelo Cloudflare Access.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

// Clicar no aviso traz a plataforma para a frente em vez de abrir outra aba.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const abas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const aba of abas) {
      if (aba.url.includes(self.location.origin)) return aba.focus();
    }
    return self.clients.openWindow("/");
  })());
});
