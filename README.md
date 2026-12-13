# Site de conferência · Sertão Beer

A pasta `site/` é o que vai para o Cloudflare Pages (projeto `sertaobeer`).
Toda mudança na pasta `site/` enviada para a branch `main` é publicada sozinha (Actions → "Publicar site no Cloudflare").
O banco D1 e os segredos (PIN, ROBO_TOKEN, chave da Stone) ficam no Cloudflare e não mudam com a publicação.
