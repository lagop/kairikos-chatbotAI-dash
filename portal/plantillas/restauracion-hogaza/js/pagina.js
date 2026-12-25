/* Hogaza · comportamiento de la página. Viene del main.js de la landing
   original: el fondo de la portada, los dos motores de la hogaza y las
   animaciones son los suyos, con los mismos tiempos. Lo que cambia:
   - El encargo lee los panes y los precios de la página (los escribe cada
     negocio) y se manda con el formulario del portal.
   - Las letras que entran una a una las parte este archivo, porque el titular
     y el nombre ya no están escritos a mano.
   - Aguanta lo que falte: menos capítulos, otra página, una sección quitada. */
(function () {
  var raiz = document.documentElement;
  var porId = function (id) { return document.getElementById(id); };
  var todos = function (sel, en) { return Array.prototype.slice.call((en || document).querySelectorAll(sel)); };
  // El editor (site-template.ts, EDIT_MODE_HEAD) dice preferir menos movimiento.
  var quieto = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var editando = !!document.querySelector('k-dato');
  if (quieto) raiz.classList.add('quieto');

  // La cabecera va dentro de la escena, para que acompañe toda la historia
  var escena = porId('stage'), cab = porId('cab');
  if (escena && cab) { escena.insertBefore(cab, porId('inicio')); escena.classList.add('con-cab'); }

  // ---- El encargo -----------------------------------------------------------
  (function () {
    var form = porId('kairikos-form'), cesta = porId('cesta'), nota = porId('kairikos-form-note'), fallo = porId('pedidoError'), cuentaCab = porId('cuenta');
    var muestra = !!form && form.hasAttribute('data-muestra');
    if (muestra) form.querySelector('[type="submit"]').disabled = false;
    // Solo se puede sumar un precio que sea una cifra: «Desde 3 €» o «Según peso», no.
    var enEuros = function (t) { var m = /^\s*(\d{1,4})(?:[.,](\d{1,2}))?\s*(?:€|euros?)?\s*$/i.exec(t || ''); return m ? Number(m[1] + '.' + (m[2] || '0')) : null; };
    var eur = function (v) { return v.toFixed(2).replace('.', ',') + ' €'; };
    var panes = form ? todos('[data-pan]').map(function (el) {
      var precio = el.querySelector('.pan-precio');
      return { nombre: el.querySelector('h3').textContent.trim(), eur: enEuros(precio && precio.textContent), precio: precio ? precio.textContent.trim() : '', boton: el.querySelector('[data-anadir]'), n: 0 };
    }) : [];
    var conCesta = panes.length > 0;
    function avisa(texto) { fallo.textContent = texto; fallo.hidden = !texto; }
    function lineas() { return panes.filter(function (p) { return p.n; }); }
    function cuenta() { return panes.reduce(function (s, p) { return s + p.n; }, 0); }
    // El total solo si se sabe el de todo: uno a medias engaña
    function total() { var l = lineas(); return l.every(function (p) { return p.eur !== null; }) ? eur(l.reduce(function (s, p) { return s + p.n * p.eur; }, 0)) : null; }
    function importe(p) { return p.eur === null ? p.precio : eur(p.n * p.eur); }
    function pinta() {
      var c = cuenta();
      if (cuentaCab) cuentaCab.textContent = c;
      porId('cestaCuenta').textContent = c;
      porId('cestaPiezas').textContent = c === 1 ? 'pieza' : 'piezas';
      porId('cestaVacia').hidden = c > 0;
      porId('cestaTotal').hidden = !c || total() === null;
      porId('cestaSuma').textContent = total() || '';
      var caja = porId('cestaLineas');
      caja.textContent = '';
      lineas().forEach(function (p) {
        var fila = document.createElement('div'); fila.className = 'cesta-linea';
        var nombre = document.createElement('span'); nombre.textContent = p.n + ' × ' + p.nombre;
        var dcha = document.createElement('span');
        var suma = document.createElement('span'); suma.textContent = importe(p);
        var menos = document.createElement('button'); menos.type = 'button'; menos.textContent = '−'; menos.setAttribute('aria-label', 'Quitar uno de ' + p.nombre);
        menos.addEventListener('click', function () { p.n = Math.max(0, p.n - 1); nota.hidden = true; pinta(); });
        dcha.appendChild(suma); dcha.appendChild(menos); fila.appendChild(nombre); fila.appendChild(dcha); caja.appendChild(fila);
      });
      panes.forEach(function (p) { p.boton.textContent = p.n ? 'Añadido · ' + p.n : 'Añadir'; });
    }
    if (!form) return;
    if (conCesta) {
      cesta.hidden = false;
      if (cuentaCab) { cuentaCab.previousSibling.nodeValue = 'Tu encargo ('; cuentaCab.parentNode.appendChild(document.createTextNode(')')); }
      porId('campoMensaje').hidden = true;
      panes.forEach(function (p) {
        p.boton.hidden = false;
        p.boton.addEventListener('click', function () { p.n++; nota.hidden = true; avisa(''); pinta(); });
      });
      pinta();
    }
    // Se registra antes que el envío del portal (va al final de la página), así
    // que puede pararlo si falta algo.
    form.addEventListener('submit', function (e) {
      var tel = form.elements.contact.value.replace(/[^0-9]/g, ''), mensaje = form.elements.message, mal = '';
      if (conCesta && !cuenta()) mal = 'Añade al menos un pan a tu encargo antes de confirmarlo.';
      else if (form.elements.name.value.trim().length < 2) mal = 'Escribe tu nombre para que podamos marcar la bolsa.';
      else if (tel.length < 9) mal = 'Escribe un teléfono de 9 cifras para confirmarte el encargo.';
      else if (!conCesta && !mensaje.value.trim()) mal = 'Cuéntanos qué quieres que te apartemos.';
      avisa(mal);
      if (mal || muestra) { e.preventDefault(); e.stopImmediatePropagation(); }
      if (mal) { nota.hidden = true; return; }
      if (conCesta) {
        mensaje.value = 'Encargo:\n' + lineas().map(function (p) { return p.n + ' × ' + p.nombre + (importe(p) ? ' (' + importe(p) + ')' : ''); }).join('\n') + (total() ? '\nTotal al recoger: ' + total() : '');
      }
      if (muestra) {
        var c = cuenta();
        nota.textContent = (conCesta ? 'Encargo completo: ' + c + (c === 1 ? ' pieza' : ' piezas') + (total() ? ', ' + total() : '') + '. ' : '') + 'Esto es una muestra: en la web publicada, aquí se envía a la panadería.';
        nota.hidden = false;
      }
    });
    // El portal vacía el formulario cuando el encargo ha llegado
    form.addEventListener('reset', function () { panes.forEach(function (p) { p.n = 0; }); if (conCesta) pinta(); });
  })();

  // ---- Letras y cinta ---------------------------------------------------------
  function parte(el, clase, trozos) {
    var nodos = [], w = document.createTreeWalker(el, 4);
    while (w.nextNode()) nodos.push(w.currentNode);
    nodos.forEach(function (n) {
      var f = document.createDocumentFragment();
      trozos(n.nodeValue).forEach(function (t) {
        if (clase === 'hw' && /^\s+$/.test(t)) { f.appendChild(document.createTextNode(' ')); return; }
        if (!t) return;
        var caja = document.createElement('span'), s = document.createElement('span');
        caja.className = clase + '-caja'; s.className = clase; s.textContent = t === ' ' ? '\u00a0' : t;
        caja.appendChild(s); f.appendChild(caja);
      });
      n.parentNode.replaceChild(f, n);
    });
  }
  // El nombre del pie estaba medido para «Masa Lenta»; uno más largo se encoge
  // hasta caber.
  var pie = porId('pieNombre');
  function encajaPie() {
    if (!pie) return;
    pie.style.fontSize = ''; pie.style.letterSpacing = '';
    var r = document.createRange(); r.selectNodeContents(pie);
    var cs = getComputedStyle(pie), hueco = pie.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), ancho = r.getBoundingClientRect().width;
    if (ancho <= hueco || hueco <= 0) return;
    // Más pequeño, el apretado de la letra grande las pegaría
    pie.style.letterSpacing = '-.03em';
    ancho = r.getBoundingClientRect().width;
    if (ancho > hueco) pie.style.fontSize = Math.floor(parseFloat(cs.fontSize) * hueco / ancho * 0.99) + 'px';
  }
  // La cinta da la vuelta a la mitad: con pocas palabras cada mitad tiene que
  // llenar la pantalla o se vería el final.
  var grupos = todos('.cinta-grupo');
  if (grupos.length && !quieto) {
    var originales = todos(':scope > span', grupos[0]).map(function (s) { return s.cloneNode(true); });
    for (var v = 0; v < 12 && originales.length && grupos[0].offsetWidth < Math.max(window.innerWidth, 1400); v++) {
      grupos.forEach(function (g) { originales.forEach(function (s) { var c = s.cloneNode(true); c.setAttribute('aria-hidden', 'true'); g.appendChild(c); }); });
    }
  }
  if (!quieto) {
    if (porId('titular')) parte(porId('titular'), 'hw', function (t) { return t.split(/(\s+)/); });
    if (pie) parte(pie, 'fw', function (t) { return Array.from(t.trim()); });
  }
  encajaPie();
  window.addEventListener('resize', encajaPie);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(encajaPie);

  // ---- El fondo de la portada: brasas, luz y harina en el aire ------------------
  (function () {
    var cv = porId('heroFx');
    if (!cv) return;
    var ctx = cv.getContext('2d');
    var W = 0, H = 0, dpr = 1, parts = [], raf = 0;
    function seed() {
      parts = [];
      var n = Math.round(Math.min(150, Math.max(60, W / 9)));
      for (var i = 0; i < n; i++) {
        var big = Math.random() < 0.2;
        parts.push({
          x: Math.random(), y: Math.random(),
          r: big ? 10 + Math.random() * 26 : 0.8 + Math.random() * 2.4,
          v: (big ? 0.006 : 0.012) + Math.random() * 0.02,
          sw: Math.random() * 6.28, sp: 0.2 + Math.random() * 0.6,
          a: big ? 0.05 + Math.random() * 0.1 : 0.35 + Math.random() * 0.55,
          big: big, warm: Math.random() < 0.6
        });
      }
    }
    function size() {
      var w = cv.clientWidth, h = cv.clientHeight;
      if (w === W && h === H) return;
      W = w; H = h; dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      seed();
    }
    function glow(x, y, r, c, a) {
      var g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, 'rgba(' + c + ',' + a + ')');
      g.addColorStop(1, 'rgba(' + c + ',0)');
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    function draw(t) {
      size();
      if (!W || !H) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      var breathe = 0.5 + 0.5 * Math.sin(t * 0.6);
      ctx.globalCompositeOperation = 'lighter';
      glow(W * 0.78, H * 0.62, Math.max(W, H) * 0.55, '217,98,43', 0.30 + 0.12 * breathe);
      glow(W * 0.70 + Math.sin(t * 0.25) * 40, H * 0.70, Math.max(W, H) * 0.30, '245,196,81', 0.16 + 0.08 * breathe);
      glow(W * 0.10, H * 1.05, Math.max(W, H) * 0.40, '120,70,160', 0.16);
      // haz de luz que cruza el obrador
      ctx.save();
      ctx.translate(W * 0.86, -H * 0.1); ctx.rotate(0.5 + Math.sin(t * 0.15) * 0.03);
      var beam = ctx.createLinearGradient(-W * 0.22, 0, W * 0.22, 0);
      beam.addColorStop(0, 'rgba(245,196,81,0)'); beam.addColorStop(0.5, 'rgba(245,196,81,' + (0.07 + 0.03 * breathe) + ')'); beam.addColorStop(1, 'rgba(245,196,81,0)');
      ctx.fillStyle = beam; ctx.fillRect(-W * 0.22, 0, W * 0.44, H * 1.8);
      ctx.restore();
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        var y = ((p.y - t * p.v) % 1 + 1) % 1;
        var x = p.x + Math.sin(t * p.sp + p.sw) * 0.012;
        var px = x * W, py = y * (H + 80) - 40;
        var edge = Math.min(1, y * 6, (1 - y) * 6);
        var tw = p.big ? 1 : 0.6 + 0.4 * Math.sin(t * (1 + p.sp) + p.sw);
        var lit = 0.35 + 0.65 * Math.max(0, 1 - Math.abs(px - W * 0.72) / (W * 0.6));
        var a = p.a * edge * tw * lit;
        var c = p.warm ? '245,196,81' : '255,244,224';
        if (p.big) { glow(px, py, p.r, c, a); }
        else { ctx.fillStyle = 'rgba(' + c + ',' + a + ')'; ctx.beginPath(); ctx.arc(px, py, p.r, 0, 6.2832); ctx.fill(); }
      }
      ctx.globalCompositeOperation = 'source-over';
    }
    var t0 = performance.now(), aLaVista = true;
    function loop(now) {
      raf = 0;
      draw((now - t0) / 1000 + 20);
      if (!quieto && !document.hidden && aLaVista) raf = requestAnimationFrame(loop);
    }
    function kick() { if (!raf && !quieto) raf = requestAnimationFrame(loop); }
    window.addEventListener('resize', function () { draw(20); });
    document.addEventListener('visibilitychange', kick);
    // Fuera de la pantalla no se dibuja: el original seguía gastando batería
    // con la portada ya pasada.
    if (window.IntersectionObserver) new IntersectionObserver(function (e) { aLaVista = e[e.length - 1].isIntersecting; if (aLaVista) kick(); }).observe(cv);
    draw(20); kick();
  })();

  // ---- La hogaza --------------------------------------------------------------
  var self = { loafIdle: false, story: null, u: { rot: 0.6, cut: 0, zoom: 0.66 } };
  (function () {
    var cv = porId('loaf'), sq = porId('loafSeq');
    if (!cv || !sq) return;
    // Dos motores: 3D en vivo (WebGL) y, de respaldo, 48 fotogramas ya renderizados que se dibujan según el scroll
    var imgs = todos('#seq img'), N = imgs.length, ctx = sq.getContext('2d');
    // En el editor la vista se repinta con cada cambio: compilar el 3D cada vez
    // bloquearía la tarjeta gráfica. Allí basta el fotograma.
    var L = (window.Loaf && !window.__noGL && !editando) ? window.Loaf.create(cv) : null;
    var mode = L ? 'wait' : 'seq';
    var u = self.u;
    var m = { x: 0, y: 0, tx: 0, ty: 0 };
    var scale = window.__loafScale || Math.min(1.25, window.devicePixelRatio || 1), slow = 0, last = '', lastSeq = '', prev = 0, born = performance.now(), all = false;
    if (L) L.setScale(scale);
    var ok = function (im) { return im && im.complete && im.naturalWidth > 0; };
    function loadAll() { if (all || quieto) return; all = true; imgs.forEach(function (im) { im.loading = 'eager'; im.addEventListener('load', function () { lastSeq = ''; }); }); }
    function toSeq() { mode = 'seq'; cv.style.display = 'none'; sq.style.display = ''; lastSeq = ''; loadAll(); }
    if (!L) toSeq();
    function drawSeq(r, z, offX, offY) {
      var dpr = Math.min(1.5, window.devicePixelRatio || 1), w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
      var T = self.story ? self.story.time() : 0, i = Math.round(Math.min(T, 8.3) / 8.3 * (N - 1)), im = imgs[i];
      if (!ok(im)) { im = null; for (var d = 1; d < N && !im; d++) { if (ok(imgs[i - d])) im = imgs[i - d]; else if (ok(imgs[i + d])) im = imgs[i + d]; } }
      var key = [im ? im.src : '', z, w, h].join();
      if (key === lastSeq) return;
      lastSeq = key;
      if (sq.width !== w || sq.height !== h) { sq.width = w; sq.height = h; }
      ctx.clearRect(0, 0, w, h);
      if (!im) { lastSeq = ''; return; }
      var dh = h * z / 0.7, dw = dh * 760 / 600;
      ctx.drawImage(im, w / 2 + offX * h - dw / 2, h / 2 - offY * h - dh / 2, dw, dh);
    }
    window.addEventListener('pointermove', function (e) { m.tx = (e.clientX / window.innerWidth - 0.5) * 2; m.ty = (e.clientY / window.innerHeight - 0.5) * 2; });
    function frame(now) {
      requestAnimationFrame(frame);
      var r = cv.getBoundingClientRect();
      if (mode === 'seq') r = sq.getBoundingClientRect();
      if (document.hidden || r.bottom < 0 || r.top > window.innerHeight || !r.width) { prev = 0; return; }
      var narrow = r.width < 820, asp = r.width / r.height;
      var z = u.zoom * (narrow ? 0.72 : 1), offX = narrow ? 0 : 0.225 * asp, offY = narrow ? -0.24 : -0.02;
      if (mode === 'wait') {
        var s = L.state();
        if (s === 'ready') { mode = 'gl'; sq.style.display = 'none'; }
        else if (s === 'failed' || now - born > 6000) toSeq();
      } else if (mode === 'gl' && L.state() === 'failed') toSeq();
      if (mode !== 'gl') { drawSeq(r, z, offX, offY); return; }
      var t = self.loafIdle ? (now - born) / 1000 : 0;
      m.x += (m.tx - m.x) * 0.06; m.y += (m.ty - m.y) * 0.06;
      var st = { time: t, rot: u.rot + Math.sin(t * 0.45) * 0.14 * (1 - u.cut), cut: u.cut, zoom: z, offX: offX, offY: offY, mx: self.loafIdle ? m.x : 0, my: self.loafIdle ? m.y : 0 };
      var key = self.loafIdle ? '' : [st.rot, st.cut, st.zoom, r.width, r.height].join();
      if (!self.loafIdle && key === last) return;
      last = key;
      L.render(st);
      // Si el equipo va justo, baja la resolución; si ni así, pasa a los fotogramas
      if (self.loafIdle && prev && now - prev > 34) {
        if (++slow > 10) { slow = 0; if (scale > 0.5) { scale *= 0.8; L.setScale(scale); } else if (now - prev > 50 && !window.__loafScale) toSeq(); }
      } else if (slow > 0) slow--;
      prev = now;
    }
    requestAnimationFrame(frame);
  })();

  // ---- Animaciones ------------------------------------------------------------
  var gsap = window.gsap, ST = window.ScrollTrigger;
  if (quieto) return;
  if (!gsap || !ST) { raiz.classList.add('quieto'); return; }
  gsap.registerPlugin(ST);
  gsap.config({ nullTargetWarn: false });
  var q = gsap.utils.toArray;
  // Las reseñas y citas llegan ya escritas (site-draft-markup.ts), sin la clase
  todos('.op-lista > *').forEach(function (el) { el.classList.add('rv'); });
  // Entrada del hero
  if (porId('titular')) {
    var tl = gsap.timeline({ defaults: { ease: 'power4.out' } });
    tl.from('.hw', { yPercent: 115, rotate: 6, duration: 1.1, stagger: 0.06 })
      .from('.hfade', { y: 34, opacity: 0, duration: 0.9, stagger: 0.12 }, '-=0.8');
  }
  // Historia del hero: la hogaza gira, se acerca y se abre con el scroll
  var top = porId('top'), caps = todos('.cap'), hcol = document.querySelector('.hcol');
  self.loafIdle = true;
  if (top && caps.length) {
    // Un capítulo más alto que el titular también tiene que caber
    var mide = function () {
      hcol.style.minHeight = '';
      var alto = Math.max.apply(null, caps.map(function (c) { var h = 0; todos(':scope > *', c).forEach(function (x) { h += x.offsetHeight + 20; }); return h; }));
      if (alto > hcol.offsetHeight) hcol.style.minHeight = alto + 'px';
      top.style.height = (escena.offsetHeight + 2800) + 'px';
    };
    mide();
    ST.addEventListener('refreshInit', mide);
    // Cuándo entra y sale cada uno. Con tres, los tiempos del original; el
    // último se queda hasta el final, con la hogaza ya abierta.
    var tiempos = { 1: [[1.3]], 2: [[1.3, 4.2], [5]], 3: [[1.3, 3.2], [4, 5.8], [6.5]] }[Math.min(3, caps.length)];
    gsap.set('#hint', { autoAlpha: 1 });
    gsap.fromTo('#hintLine', { scaleY: 0 }, { scaleY: 1, duration: 1.2, repeat: -1, yoyo: true, ease: 'power2.inOut' });
    var st = self.story = gsap.timeline({ defaults: { ease: 'power2.out' }, scrollTrigger: { trigger: top, start: 'top top', end: 'bottom bottom', scrub: 0.8 } });
    st.to(self.u, { rot: 5.58, duration: 7.6, ease: 'none' }, 0)
      .to(self.u, { zoom: 0.86, duration: 2, ease: 'power2.inOut' }, 0.5)
      .to(self.u, { zoom: 0.78, duration: 1.5, ease: 'power2.inOut' }, 3.5)
      .to(self.u, { zoom: 0.62, duration: 1.5, ease: 'power2.inOut' }, 6)
      .to(self.u, { cut: 1, duration: 2, ease: 'power2.inOut' }, 6.3)
      .to('#hint', { autoAlpha: 0, duration: 0.5 }, 0.2)
      .to('.htext', { autoAlpha: 0, y: -70, duration: 1 }, 0.3);
    caps.slice(0, 3).forEach(function (cap, i) {
      st.fromTo(cap, { autoAlpha: 0, y: 70 }, { autoAlpha: 1, y: 0, duration: 0.8 }, tiempos[i][0]);
      if (tiempos[i][1]) st.to(cap, { autoAlpha: 0, y: -70, duration: 0.7 }, tiempos[i][1]);
    });
    st.to({}, { duration: 1.6 }, 8.4);
  }
  // Tarjeta de hornadas
  todos('.k-hornadas-tarjeta').forEach(function (hc) {
    var disparo = { trigger: hc, start: 'top 85%' };
    gsap.from(hc, { y: 120, opacity: 0, rotate: 10, scale: 0.85, duration: 1.4, ease: 'elastic.out(1, 0.8)', scrollTrigger: disparo });
    gsap.from(todos('.k-hornada', hc), { x: 40, opacity: 0, duration: 0.6, stagger: 0.09, delay: 0.3, ease: 'power3.out', scrollTrigger: disparo });
  });
  todos('.par').forEach(function (p) { gsap.to(p, { y: -60, ease: 'none', scrollTrigger: { trigger: p, start: 'top bottom', end: 'bottom top', scrub: 0.6 } }); });
  // Rótulo del pie
  if (pie) gsap.from('.fw', { yPercent: 110, duration: 1.1, stagger: 0.05, ease: 'power4.out', scrollTrigger: { trigger: '.fw', start: 'top 96%' } });
  // Barra de progreso
  gsap.to('#bar', { scaleX: 1, ease: 'none', scrollTrigger: { start: 0, end: 'max', scrub: 0.3 } });
  // Títulos y bloques sueltos
  q('.rv').forEach(function (el) {
    if (el.parentNode.classList.contains('stag')) return;
    var head = el.tagName === 'H2';
    gsap.from(el, { y: head ? 70 : 60, opacity: 0, skewY: head ? 4 : 0, transformOrigin: '0 100%', duration: head ? 1.2 : 1, ease: 'power4.out', scrollTrigger: { trigger: el, start: 'top 90%' } });
  });
  // Grupos en cascada
  q('.stag').forEach(function (g) {
    var items = q(g.children).filter(function (c) { return c.classList.contains('rv'); });
    if (!items.length) return;
    gsap.set(items, { y: 80, opacity: 0, rotate: 2.5 });
    ST.batch(items, { start: 'top 90%', once: true, onEnter: function (b) {
      gsap.to(b, { y: 0, opacity: 1, rotate: 0, duration: 1, stagger: 0.13, ease: 'power3.out' });
      var art = [];
      b.forEach(function (c) { var a = c.classList.contains('card') && c.querySelector('svg'); if (a) art.push(a); });
      if (art.length) gsap.from(art, { scale: 0.3, rotate: -30, opacity: 0, duration: 1.1, delay: 0.2, stagger: 0.13, ease: 'back.out(2.2)' });
    } });
  });
  // Iconos que se dibujan (de los tres de cada razón, el que se ve)
  q('.ico').forEach(function (svg) {
    if (getComputedStyle(svg).display === 'none') return;
    var st = { trigger: svg, start: 'top 92%' };
    gsap.from(svg, { scale: 0.2, rotate: -60, duration: 1, ease: 'back.out(2.5)', scrollTrigger: st });
    todos('path, circle', svg).forEach(function (sh) {
      var len = sh.getTotalLength ? sh.getTotalLength() : 60;
      gsap.fromTo(sh, { strokeDasharray: len, strokeDashoffset: len }, { strokeDashoffset: 0, duration: 1.4, delay: 0.2, ease: 'power2.inOut', scrollTrigger: st });
    });
  });
  // Números de los pasos y cifras del obrador
  if (document.querySelector('.num')) gsap.from('.num', { scale: 0, rotate: -120, duration: 1, stagger: 0.18, ease: 'back.out(3)', scrollTrigger: { trigger: '.num', start: 'top 88%' } });
  if (document.querySelector('.stat')) gsap.from('.stat', { y: 40, opacity: 0, duration: 0.8, stagger: 0.14, ease: 'power3.out', scrollTrigger: { trigger: '.stat', start: 'top 92%' } });
  if (document.querySelector('.slot')) gsap.fromTo('.slot', { y: 50, scale: 0.94 }, { y: -50, scale: 1, ease: 'none', scrollTrigger: { trigger: '.slot', start: 'top bottom', end: 'bottom top', scrub: 0.6 } });
  // La cinta se inclina con la velocidad del scroll
  if (document.querySelector('.marquee')) ST.create({ onUpdate: function (st) {
    var v = gsap.utils.clamp(-14, 14, st.getVelocity() / 120);
    gsap.to('.marquee', { keyframes: [{ skewX: -v, duration: 0.15 }, { skewX: 0, duration: 0.7, ease: 'power3.out' }], overwrite: true });
  } });
  // Botones magnéticos
  q('.btn').forEach(function (b) {
    b.addEventListener('pointermove', function (e) { var r = b.getBoundingClientRect(); gsap.to(b, { x: (e.clientX - r.left - r.width / 2) * 0.25, y: (e.clientY - r.top - r.height / 2) * 0.35, duration: 0.3, ease: 'power2.out' }); });
    b.addEventListener('pointerleave', function () { gsap.to(b, { x: 0, y: 0, duration: 0.7, ease: 'elastic.out(1, 0.45)' }); });
  });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { ST.refresh(); });
})();
