/* Bipar a nota (pedido do Tálisson, 29/12): na janela "Lançar notas fiscais", o leitor do caixa ou a câmera lê o código
   de barras da DANFE (44 números) e manda só a chave para o robô. O campo fica fora da parte da janela que se redesenha
   de 10 em 10 segundos, para não perder números no meio da leitura. Pode bipar várias notas seguidas.
   Quem chama é o app.js: biparNota(elemento, { chaveOk, descreve, enviar }). */
(function () {
  "use strict";
  var leitor = null;
  function carregarLeitor() {
    leitor = leitor || new Promise(function (ok, erro) {
      if (window.ZXingWASM) return ok();
      var s = document.createElement("script");
      s.src = "/zxing/leitor.js?v=3.1.9";
      s.onload = ok;
      s.onerror = function () { s.remove(); erro(new Error("leitor não baixou")); };
      document.head.appendChild(s);
    }).then(function () {
      return window.ZXingWASM.prepareZXingModule({ overrides: { locateFile: function () { return "/zxing/leitor.wasm?v=3.1.9"; } }, fireImmediately: true });
    }).catch(function (e) { leitor = null; throw e; });
    return leitor;
  }
  var pc = !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

  window.biparNota = function (el, op) {
    el.innerHTML =
      '<label class="bn-t" for="bn-c">Bipe a nota</label>' +
      '<div class="bn-l"><input id="bn-c" type="text" inputmode="numeric" autocomplete="off" placeholder="' + (pc ? "Passe o leitor no código de barras da nota" : "Ou digite os 44 números") + '">' +
      '<button class="btn' + (pc ? "" : " primary") + '" type="button" id="bn-cam">Ler com a câmera</button></div>' +
      '<div id="bn-video" hidden><video playsinline muted></video><i></i><button class="btn" type="button" id="bn-fecha">Fechar a câmera</button></div>' +
      '<p class="bn-st" id="bn-st" role="status"></p>';
    var campo = el.querySelector("#bn-c"), st = el.querySelector("#bn-st"), quadro = el.querySelector("#bn-video"), video = quadro.querySelector("video"), bt = el.querySelector("#bn-cam");
    var fila = Promise.resolve(), feitas = {}, fluxo = null, vez = 0;
    function diz(t, c) { st.textContent = t; st.className = "bn-st " + (c || ""); }

    function manda(d) {
      if (d.slice(20, 22) === "65") return diz("Essa é nota de consumidor (compra em mercado). O robô não lança: lance à mão no Linx.", "ruim");
      if (!op.chaveOk(d)) return diz("O código não confere. Bipe de novo.", "ruim");
      if (feitas[d]) return diz("Essa nota você já bipou agora: " + op.descreve(d) + ".", "");
      feitas[d] = 1;
      diz("Mandando " + op.descreve(d) + "…");
      fila = fila.then(function () { return op.enviar(d); }).then(function (r) {
        diz(r && r.aviso ? r.aviso : op.descreve(d) + ": recebida. O robô lança no Linx em uns 10 a 15 minutos. Pode bipar a próxima.", r && r.aviso ? "ruim" : "ok");
      }, function (e) {
        delete feitas[d];
        diz(op.descreve(d) + ": " + (e.sessao ? "sua sessão expirou, entre de novo." : e.message || String(e)), "ruim");
      });
    }
    // leitor de mesa = teclado rápido, com ou sem Enter no fim
    campo.addEventListener("input", function () {
      var d = campo.value.replace(/\D/g, "");
      if (d.length < 44) return;
      campo.value = "";
      manda(d.slice(0, 44));
    });
    campo.addEventListener("keydown", function (e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      var d = campo.value.replace(/\D/g, "");
      campo.value = "";
      if (d) diz("Esse código tem " + d.length + " números. O da nota tem 44 e fica no alto da folha, à direita.", "ruim");
    });

    function fecha() {
      vez++;
      if (fluxo) fluxo.getTracks().forEach(function (t) { t.stop(); });
      fluxo = null;
      quadro.hidden = true;
      bt.hidden = false;
    }
    function abre() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return diz("Este aparelho não deixa abrir a câmera aqui. Use a foto da nota.", "ruim");
      var minha = ++vez;
      bt.hidden = true;
      diz("Abrindo a câmera…");
      Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } }).then(function (f) {
        if (minha !== vez || !el.isConnected) { f.getTracks().forEach(function (t) { t.stop(); }); return; }
        fluxo = f;
      }), carregarLeitor()]).then(function () {
        if (minha !== vez || !fluxo) return;
        video.srcObject = fluxo;
        quadro.hidden = false;
        diz("Aponte para o código de barras da nota, de perto e com luz.");
        return video.play().then(function () { olha(minha); });
      }).catch(function (e) {
        if (minha !== vez) return;
        fecha();
        diz(e && e.name === "NotAllowedError" ? "A câmera está bloqueada para este site. Libere no cadeado ao lado do endereço, ou use a foto da nota." : "Não consegui abrir a câmera. Use a foto da nota.", "ruim");
      });
    }
    var cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently: true });
    function olha(minha) {
      if (minha !== vez) return;
      if (!el.isConnected) return fecha(); // fechou a janela: solta a câmera
      var w = video.videoWidth, h = video.videoHeight;
      if (!w) return setTimeout(olha, 200, minha);
      cv.width = w;
      cv.height = h;
      cx.drawImage(video, 0, 0);
      window.ZXingWASM.readBarcodes(cx.getImageData(0, 0, w, h), { formats: ["Code128"], tryHarder: true, maxNumberOfSymbols: 4 }).catch(function () { return []; }).then(function (l) {
        if (minha !== vez) return;
        for (var i = 0; i < l.length; i++) {
          var d = l[i].text.replace(/\D/g, "");
          if (d.length === 44 && (op.chaveOk(d) || d.slice(20, 22) === "65")) {
            if (navigator.vibrate) navigator.vibrate(80);
            fecha();
            return manda(d);
          }
        }
        setTimeout(olha, 150, minha);
      });
    }
    bt.addEventListener("click", abre);
    el.querySelector("#bn-fecha").addEventListener("click", function () { fecha(); diz(""); });
    if (pc) campo.focus();
  };
})();
