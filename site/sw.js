// Service worker mínimo: só para o navegador oferecer "Instalar aplicativo".
// Não guarda nada em cache: o site sempre usa os dados novos do servidor.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
