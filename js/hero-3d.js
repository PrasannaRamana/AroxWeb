/* =====================================================================
   AROX TECH — 3D hero animation  (js/hero-3d.js)
   Raw WebGL, no libraries. Drop-in layer for  <section id="hero">.

   Needs exactly one element inside #hero:
     <canvas id="hero-3d" aria-hidden="true"></canvas>

   - Extruded Arox "A" mark + circuit traces, orbit rings, particles
   - Assembles on load, follows the mouse, spins + breaks apart as the
     hero scrolls away
   - Follows your theme switch (html.dark / html.theme-light)
   - Uses the logo palette: cyan #00e8ff -> blue #0a3cff, orange arrow
   ===================================================================== */
(function () {
  'use strict';
  var hero = document.getElementById('hero');
  var cvs = document.getElementById('hero-3d');
  if (!hero || !cvs) return;
  var gl = cvs.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, powerPreference: 'high-performance' });
  if (!gl) { cvs.style.display = 'none'; return; }

  /* ---------- settings you may want to tweak ---------- */
  var ARROW_A = '#ff4d00', ARROW_B = '#ff9a2e';   // orange arrow. For an all-blue mark use '#0050ff' / '#1ab0ff'
  var SHOW_RINGS = true;
  var REPLACE_BG_IMAGE = true;                    // true = hide hero-d.png / hero-l.png and draw the animated background instead
  var PARTICLES_DESKTOP = 230, PARTICLES_MOBILE = 110;

  /* ---------- helpers ---------- */
  var RM = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hex = function (h) { return [1, 3, 5].map(function (i) { return parseInt(h.slice(i, i + 2), 16); }); };
  var to01 = function (c) { return c.map(function (v) { return v / 255; }); };
  var clamp01 = function (v) { return v < 0 ? 0 : v > 1 ? 1 : v; };
  var lerp = function (a, b, t) { return a + (b - a) * t; };
  var sm = function (t) { return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t); };
  var ease3 = function (t) { return 1 - Math.pow(1 - clamp01(t), 3); };
  function isLight() {
    var r = document.documentElement;
    return r.classList.contains('theme-light') || r.getAttribute('data-theme') === 'light' ||
      (!r.classList.contains('dark') && !r.classList.contains('theme-dark'));
  }

  /* ---------- mat4 (column-major) ---------- */
  var I = function () { return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]); };
  var mul = function (a, b) { var o = new Float32Array(16); for (var c = 0; c < 4; c++) for (var r = 0; r < 4; r++) { var s = 0; for (var k = 0; k < 4; k++) s += a[k*4+r] * b[c*4+k]; o[c*4+r] = s; } return o; };
  var persp = function (f, a, n, fa) { var t = 1 / Math.tan(f / 2), nf = 1 / (n - fa); return new Float32Array([t/a,0,0,0, 0,t,0,0, 0,0,(fa+n)*nf,-1, 0,0,2*fa*n*nf,0]); };
  var T = function (x, y, z) { var m = I(); m[12] = x; m[13] = y; m[14] = z; return m; };
  var S = function (s) { var m = I(); m[0] = m[5] = m[10] = s; return m; };
  var RX = function (a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([1,0,0,0, 0,c,s,0, 0,-s,c,0, 0,0,0,1]); };
  var RY = function (a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1]); };
  var RZ = function (a) { var c = Math.cos(a), s = Math.sin(a); return new Float32Array([c,s,0,0, -s,c,0,0, 0,0,1,0, 0,0,0,1]); };
  var chain = function () { return Array.prototype.slice.call(arguments).reduce(mul); };

  /* ---------- shaders ---------- */
  var PREC = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';
  function prog(vs, fs) {
    var mk = function (t, s) { var o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(o)); return o; };
    var p = gl.createProgram();
    gl.attachShader(p, mk(gl.VERTEX_SHADER, vs)); gl.attachShader(p, mk(gl.FRAGMENT_SHADER, PREC + fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.warn(gl.getProgramInfoLog(p));
    var u = {}, a = {}, i, n;
    n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (i = 0; i < n; i++) { var un = gl.getActiveUniform(p, i).name; u[un] = gl.getUniformLocation(p, un); }
    n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); for (i = 0; i < n; i++) { var an = gl.getActiveAttrib(p, i).name; a[an] = gl.getAttribLocation(p, an); }
    return { p: p, u: u, a: a };
  }
  var meshP = prog(
    'attribute vec3 aPos;attribute vec3 aNrm;attribute vec3 aCol;attribute vec3 aDir;' +
    'uniform mat4 uM;uniform mat4 uVP;uniform float uSpread;varying vec3 vN;varying vec3 vP;varying vec3 vC;' +
    'void main(){vec4 w=uM*vec4(aPos+aDir*uSpread,1.);vP=w.xyz;vN=(uM*vec4(aNrm,0.)).xyz;vC=aCol;gl_Position=uVP*w;}',
    'varying vec3 vN;varying vec3 vP;varying vec3 vC;uniform vec3 uCam;uniform float uAlpha;uniform float uTime;' +
    'void main(){' +
    ' vec3 N=normalize(vN);vec3 V=normalize(uCam-vP);' +
    ' vec3 L1=normalize(vec3(-.6,.8,.9));vec3 L2=normalize(vec3(.8,-.3,.5));' +
    ' float d1=max(dot(N,L1),0.),d2=max(dot(N,L2),0.);' +
    ' vec3 R=reflect(-V,N);float sky=smoothstep(-.4,.9,R.y);' +
    ' vec3 env=mix(vec3(.05,.35,.8),vec3(.88,.98,1.),sky);' +
    ' float f=pow(1.-max(dot(N,V),0.),2.5);' +
    ' vec3 col=vC*(.55+.55*d1+.2*d2);col=mix(col,env,.16+.34*f);' +
    ' float sp=pow(max(dot(reflect(-L1,N),V),0.),48.);col+=vec3(sp*.55);' +
    ' float s=fract((vP.x*.45-vP.y*.35)*.5-uTime*.13);' +
    ' float band=smoothstep(0.,.05,s)*smoothstep(.12,.05,s);col+=vec3(.6,.95,1.)*band*.26;' +
    ' col+=vec3(0.,.85,1.)*f*.35;' +
    ' gl_FragColor=vec4(col*uAlpha,uAlpha);}');
  var ringP = prog(
    'attribute vec3 aPos;attribute vec2 aUV;uniform mat4 uM;uniform mat4 uVP;varying vec2 vUV;' +
    'void main(){vUV=aUV;gl_Position=uVP*uM*vec4(aPos,1.);}',
    'varying vec2 vUV;uniform float uTime,uAlpha,uSpeed,uSeed;uniform vec3 uCol;' +
    'void main(){float a=vUV.x/6.2831853;float head=fract(a-uTime*uSpeed+uSeed);float tail=pow(head,4.);' +
    ' float edge=1.-pow(abs(vUV.y*2.-1.),2.);float al=(.12+tail*.85)*edge*uAlpha;gl_FragColor=vec4(uCol*al,al);}');
  var ptsP = prog(
    'attribute vec4 aSeed;attribute vec4 aInfo;attribute vec3 aField;' +
    'uniform mat4 uVP;uniform vec3 uCenter;uniform vec2 uHalf;uniform float uTime,uBurst,uPx,uAlpha,uLight;' +
    'varying vec3 vCol;varying float vA;' +
    'void main(){' +
    ' float a=aSeed.y+uTime*aSeed.w;' +
    ' vec3 orb=uCenter+vec3(cos(a)*aSeed.x,aSeed.z+sin(a*1.7+aInfo.z*6.)*.12,sin(a)*aSeed.x*.7);' +
    ' vec3 fld=vec3(aField.x*uHalf.x*1.1+sin(uTime*.18+aInfo.z*9.)*.3,aField.y*uHalf.y*1.1+sin(uTime*.25+aInfo.z*6.)*.25,aField.z*3.5);' +
    ' vec3 p=mix(orb,fld,uBurst);vec4 c=uVP*vec4(p,1.);gl_Position=c;' +
    ' gl_PointSize=uPx*aInfo.y*(7./max(c.w,.5));' +
    ' float k=aInfo.x;vec3 w=mix(vec3(1.),vec3(.03,.16,.32),uLight);' +
    ' vCol=k<.5?w:(k<1.5?vec3(0.,.85,1.):(k<2.5?vec3(.1,.35,1.):vec3(1.,.42,.1)));' +
    ' float tw=.65+.35*sin(uTime*2.+aInfo.z*20.);vA=uAlpha*tw*mix(1.,.6,uBurst);}',
    'varying vec3 vCol;varying float vA;' +
    'void main(){float d=length(gl_PointCoord-.5);float a=smoothstep(.5,.08,d)*vA;gl_FragColor=vec4(vCol*a,a);}');

  /* animated background: neon ribbons + glow (full-screen triangle) */
  var bgP = prog(
    'attribute vec2 aP;varying vec2 vUV;void main(){vUV=vec2(aP.x*.5+.5,.5-aP.y*.5);gl_Position=vec4(aP,0.,1.);}',
    'varying vec2 vUV;uniform float uAsp,uTime,uLight,uFade;' +
    'float rib(vec2 p,float x0,float k,float pw,float w){' +
    ' float xc=x0-k*pow(max(p.y,0.),pw)+.006*sin(p.y*7.+uTime*.5);float d=(p.x-xc)*uAsp;return exp(-d*d/(w*w));}' +
    'void main(){' +
    ' vec2 p=vUV;' +
    ' float m=smoothstep(0.,.1,p.y)*(1.-smoothstep(.62,.9,p.y));' +
    ' float core=(rib(p,.80,.56,1.5,.0045)+.6*rib(p,.845,.58,1.5,.0035)+.3*rib(p,.05,-.34,1.4,.004))*m;' +
    ' float halo=(rib(p,.80,.56,1.5,.06)*.4+rib(p,.845,.58,1.5,.05)*.22+rib(p,.05,-.34,1.4,.05)*.12)*m;' +
    ' float bot=exp(-pow((p.x-.5)*uAsp*.45,2.)*2.)*smoothstep(.5,1.,p.y)*.30;' +
    ' float top=exp(-pow((p.x-.72)*uAsp*.5,2.)*2.)*(1.-smoothstep(0.,.55,p.y))*.12;' +
    ' float a=clamp(core+halo+bot+top,0.,1.)*uFade;' +
    ' vec3 c=mix(vec3(.04,.26,1.),vec3(0.,.86,1.),clamp(core*.9+halo*.5,0.,1.));' +
    ' c=mix(c,vec3(.03,.22,.95),uLight*.7);a*=mix(1.,.5,uLight);' +
    ' gl_FragColor=vec4(c*a,a);}');
  /* animated background: flowing dot-wave field */
  var waveP = prog(
    'attribute vec2 aG;uniform mat4 uVP;uniform float uTime,uPx,uAlpha,uLight;varying vec3 vC;varying float vA;' +
    'void main(){' +
    ' float x=aG.x,z=aG.y;' +
    ' float h=.38*sin(x*.55+uTime*.55+z*.28)+.26*sin(x*.28-z*.42+uTime*.4)+.12*sin(x*1.1+z*.9-uTime*.7);' +
    ' vec4 c=uVP*vec4(x,-2.1+h,z,1.);gl_Position=c;' +
    ' gl_PointSize=clamp(uPx*2.7*(10./c.w),1.4,6.);' +
    ' float ndcy=c.y/c.w;float fb=smoothstep(-1.,-.8,ndcy);float fd=smoothstep(-24.,-8.,z);' +
    ' float crest=smoothstep(-.3,.6,h);' +
    ' vC=mix(mix(vec3(.02,.25,1.),vec3(0.,.9,1.),crest),mix(vec3(.02,.18,.85),vec3(0.,.55,.9),crest),uLight);' +
    ' vA=uAlpha*fb*(.45+.55*fd)*(.6+.4*crest)*mix(1.,.9,uLight)*1.5;}',
    'varying vec3 vC;varying float vA;void main(){float d=length(gl_PointCoord-.5);float a=smoothstep(.5,.15,d)*vA;gl_FragColor=vec4(vC*a,a);}');

  /* ---------- geometry: extruded Arox mark ---------- */
  var V = [];
  var push = function (p, n, c, d) { V.push(p[0],p[1],p[2], n[0],n[1],n[2], c[0],c[1],c[2], d[0],d[1],d[2]); };
  var sArea = function (p) { var a = 0; for (var i = 0; i < p.length; i++) { var j = (i + 1) % p.length; a += p[i][0]*p[j][1] - p[j][0]*p[i][1]; } return a / 2; };
  var cr = function (a, b, c) { return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]); };
  function triangulate(poly) {                                   // ear clipping (poly is CCW)
    var idx = poly.map(function (_, i) { return i; }), out = [], g = 0;
    while (idx.length > 3 && g++ < 500) {
      var found = false;
      for (var i = 0; i < idx.length; i++) {
        var ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
        var a = poly[ia], b = poly[ib], c = poly[ic];
        if (cr(a, b, c) <= 1e-9) continue;
        var ok = true;
        for (var q = 0; q < idx.length; q++) {
          var j = idx[q]; if (j === ia || j === ib || j === ic) continue;
          var p = poly[j]; if (cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0) { ok = false; break; }
        }
        if (ok) { out.push([ia, ib, ic]); idx.splice(i, 1); found = true; break; }
      }
      if (!found) break;
    }
    if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
    return out;
  }
  function prism(poly, z0, z1, colorFn, dir) {
    if (sArea(poly) < 0) poly = poly.slice().reverse();
    var tris = triangulate(poly), i, k, t, p;
    for (i = 0; i < tris.length; i++) {
      t = tris[i];
      for (k = 0; k < 3; k++) { p = poly[t[k]]; push([p[0], p[1], z1], [0,0,1], colorFn(p[0], p[1]), dir); }
      [t[0], t[2], t[1]].forEach(function (kk) { var pp = poly[kk]; push([pp[0], pp[1], z0], [0,0,-1], colorFn(pp[0], pp[1]), dir); });
    }
    for (i = 0; i < poly.length; i++) {
      var a = poly[i], b = poly[(i + 1) % poly.length];
      var nx = b[1] - a[1], ny = -(b[0] - a[0]), l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      var n = [nx, ny, 0], ca = colorFn(a[0], a[1]), cb = colorFn(b[0], b[1]);
      push([a[0],a[1],z1], n, ca, dir); push([b[0],b[1],z1], n, cb, dir); push([b[0],b[1],z0], n, cb, dir);
      push([a[0],a[1],z1], n, ca, dir); push([b[0],b[1],z0], n, cb, dir); push([a[0],a[1],z0], n, ca, dir);
    }
  }
  function sphere(cx, cy, cz, r, col, dir) {
    var A = 18, B = 12;
    var pt = function (i, j) { var th = i / A * Math.PI * 2, ph = j / B * Math.PI; var x = Math.sin(ph) * Math.cos(th), y = Math.cos(ph), z = Math.sin(ph) * Math.sin(th); return { p: [cx + x*r, cy + y*r, cz + z*r], n: [x, y, z] }; };
    for (var j = 0; j < B; j++) for (var i = 0; i < A; i++) {
      var a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
      [a, b, c, a, c, d].forEach(function (q) { push(q.p, q.n, col, dir); });
    }
  }
  var U = 1 / 300, OX = 456, OY = 393, LOGO_H = 566 * U, LOGO_ASPECT = 692 / 566;
  var P = function (x, y) { return [(x - OX) * U, (OY - y) * U]; };
  var G = function (c0, c1, fn) { var a = to01(hex(c0)), b = to01(hex(c1)); return function (x, y) { var t = clamp01(fn(x, y)); return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }; };

  var mainA = [[518,190],[645,402],[555,437],[517,365],[305,676],[190,676]].map(function (p) { return P(p[0], p[1]); });
  var arrow = [[368,619],[435,523],[527,523],[577,463],[561,453],[665,414],[642,521],[627,507],[541,618]].map(function (p) { return P(p[0], p[1]); });
  var tri = [[684,477],[802,676],[683,676],[621,568]].map(function (p) { return P(p[0], p[1]); });
  prism(mainA, -.12, .12, G('#0a3cff', '#00e8ff', function (x, y) { return (y + .94) / 1.62 * .8 + (x + .89) / 1.52 * .35 - .05; }), [-.9, .35, -1.3]);
  prism(arrow, -.02, .30, G(ARROW_A, ARROW_B, function (x) { return (x + .3) / .75; }), [1.3, -.9, 1.7]);
  prism(tri, -.12, .12, G('#0a8cff', '#00e5ff', function (x, y) { return (y + .94) / .7 * -1 + 1; }), [1.5, -.5, -1.1]);

  var HW = 7 * U, traceCol = to01(hex('#00d2ff')), nodeCol = to01(hex('#00c8ff'));
  function bar(a, b, dir) {
    var dx = b[0]-a[0], dy = b[1]-a[1], l = Math.hypot(dx, dy), ux = dx/l, uy = dy/l, nx = -uy*HW, ny = ux*HW;
    var A = [a[0]-ux*HW+nx, a[1]-uy*HW+ny], B = [b[0]+ux*HW+nx, b[1]+uy*HW+ny], C = [b[0]+ux*HW-nx, b[1]+uy*HW-ny], D = [a[0]-ux*HW-nx, a[1]-uy*HW-ny];
    prism([A, B, C, D], -.045, .045, function () { return traceCol; }, dir);
  }
  var t1 = [[490,140],[383,290],[275,290],[212,382]].map(function (p) { return P(p[0], p[1]); });
  var t2 = [[365,404],[290,404],[142,598]].map(function (p) { return P(p[0], p[1]); });
  var i;
  for (i = 0; i < t1.length - 1; i++) bar(t1[i], t1[i + 1], [-1.6 + i * .2, 1.3, .9]);
  for (i = 0; i < t2.length - 1; i++) bar(t2[i], t2[i + 1], [-1.8, -.4 + i * .3, .7]);
  sphere(t1[0][0], t1[0][1], 0, .10, nodeCol, [.8, 1.6, 1.4]);
  sphere(t1[3][0], t1[3][1], 0, .10, nodeCol, [-1.6, .9, 1.2]);
  sphere(t2[2][0], t2[2][1], 0, .10, nodeCol, [-1.9, -1.0, 1.5]);
  var vCount = V.length / 12;
  var meshBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(V), gl.STATIC_DRAW);

  /* rings */
  var RS = 200, rv = [], rw = .016;
  for (i = 0; i <= RS; i++) { var ang = i / RS * Math.PI * 2, c = Math.cos(ang), s = Math.sin(ang); rv.push((1-rw)*c, (1-rw)*s, 0, ang, 0, (1+rw)*c, (1+rw)*s, 0, ang, 1); }
  var ringBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ringBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(rv), gl.STATIC_DRAW);

  /* particles */
  var NP = innerWidth < 820 ? PARTICLES_MOBILE : PARTICLES_DESKTOP, pd = [], seed = 7;
  var rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (i = 0; i < NP; i++) {
    var r = rnd(), kind = r < .5 ? 0 : r < .78 ? 1 : r < .95 ? 2 : 3, rad = 1.45 + Math.pow(rnd(), .8) * 2.1, sgn = rnd() < .5 ? -1 : 1;
    pd.push(rad, rnd() * 6.283, (rnd() - .5) * 2.6, sgn * (.05 + rnd() * .22), kind, 2.2 + rnd() * 5.5, rnd(), 0, rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1);
  }
  var ptsBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ptsBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pd), gl.STATIC_DRAW);

  /* background buffers */
  var quadBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
  var COLS = innerWidth < 820 ? 100 : 190, ROWS = 72, wd = [], NW = COLS * ROWS;
  for (var rr = 0; rr < ROWS; rr++) for (var cc = 0; cc < COLS; cc++) wd.push(-14 + 28 * cc / (COLS - 1) + (rr % 2) * .09, -1.5 - 20.5 * rr / (ROWS - 1));
  var waveBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, waveBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(wd), gl.STATIC_DRAW);

  /* ---------- page integration: hide old bg image, soft bottom edge ---------- */
  var styleEl = document.createElement('style');
  styleEl.textContent =
    (REPLACE_BG_IMAGE ? '#hero .home-bg-img{opacity:0!important;visibility:hidden!important}' : '') +
    '#hero .arox-hero-fade{position:absolute;left:0;right:0;bottom:0;height:22vh;z-index:6;pointer-events:none;background:linear-gradient(to bottom,rgba(0,0,0,0),#000)}' +
    'html:not(.dark) #hero .arox-hero-fade{background:linear-gradient(to bottom,rgba(255,255,255,0),#fff)}';
  document.head.appendChild(styleEl);
  var fadeEl = document.createElement('div'); fadeEl.className = 'arox-hero-fade'; fadeEl.setAttribute('aria-hidden', 'true'); hero.appendChild(fadeEl);
  cvs.style.webkitMaskImage = cvs.style.maskImage = 'linear-gradient(to bottom,#000 0,#000 86%,transparent 100%)';

  /* ---------- sizing: canvas follows the hero box ---------- */
  var dpr = 1, cw = 1, ch = 1;
  function resize() {
    var r = hero.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    cw = Math.max(1, r.width); ch = Math.max(1, r.height);
    cvs.width = Math.round(cw * dpr); cvs.height = Math.round(ch * dpr);
    gl.viewport(0, 0, cvs.width, cvs.height);
  }
  resize();
  window.addEventListener('resize', resize);
  if (window.ResizeObserver) new ResizeObserver(resize).observe(hero);

  var mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  window.addEventListener('pointermove', function (e) { mouse.tx = (e.clientX / innerWidth - .5) * 2; mouse.ty = (e.clientY / innerHeight - .5) * 2; }, { passive: true });

  /* ---------- draw ---------- */
  var FOV = 32 * Math.PI / 180, DIST = 7;
  var st = { x: .8, y: .5, size: .4, am: 1, spread: 0, alpha: 1, rot: 0, burst: 0, light: 0 };
  var init = false, cleared = false, t0 = null, lastEl = 0;
  var enabled = [];
  function bindAttr(pr, buf, defs, stride) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    defs.forEach(function (d) { var l = pr.a[d[0]]; if (l === undefined || l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, d[1], gl.FLOAT, false, stride * 4, d[2] * 4); });
  }
  function use(pr) { enabled.forEach(function (l) { gl.disableVertexAttribArray(l); }); enabled = []; for (var n in pr.a) enabled.push(pr.a[n]); gl.useProgram(pr.p); }

  function layout(w, h) {
    // free space left/right of the centred hero text (max-w-3xl ≈ 768px)
    var free = (w - 780) / 2 - 16;
    if (free >= 210) {
      var logoW = Math.min(free * .68, .34 * h * LOGO_ASPECT);
      return { x: 1 - (free / 2 + 8) / w, y: .47, size: logoW / LOGO_ASPECT / h, am: 1 };
    }
    return { x: .5, y: .5, size: Math.min(.55, w / h * .5 / LOGO_ASPECT), am: .28 }; // faint backdrop behind the text on small screens
  }

  function frame(ts) {
    requestAnimationFrame(frame);
    var r = hero.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= innerHeight) { if (!cleared) { gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); cleared = true; } return; }
    cleared = false;
    if (Math.abs(r.width - cw) > 1 || Math.abs(r.height - ch) > 1) resize();
    if (t0 === null) t0 = ts - (RM ? 6000 : 0);
    var el = (ts - t0) / 1000, dt = Math.min(.1, Math.max(0, el - lastEl)); lastEl = el;

    var asp = cw / ch, p = clamp01(-r.top / (r.height * .9));       // hero scroll progress 0..1
    var L = layout(cw, ch), k = sm(clamp01(p / .5));
    var tgt = {
      x: lerp(L.x, .5, k), y: lerp(L.y, .5, k), size: lerp(L.size, Math.max(L.size, .5), k), am: L.am,
      spread: sm(clamp01((p - .4) / .45)) * 2.4,
      alpha: 1 - sm(clamp01((p - .45) / .45)),
      rot: sm(clamp01(p / .6)) * Math.PI * 2,
      burst: sm(clamp01((p - .25) / .6)),
      light: isLight() ? 1 : 0
    };
    if (!init) { for (var key in tgt) st[key] = tgt[key]; init = true; }
    var f = 1 - Math.exp(-dt * 8);
    for (var key2 in tgt) st[key2] += (tgt[key2] - st[key2]) * f;

    var ti = ease3((el - .4) / 2.1);
    var introSpread = (1 - ti) * 3.2, introRot = (1 - ti) * -Math.PI * 1.3, introAlpha = clamp01((el - .35) / .8);
    mouse.x += (mouse.tx - mouse.x) * .06; mouse.y += (mouse.ty - mouse.y) * .06;

    var halfH = Math.tan(FOV / 2) * DIST, halfW = halfH * asp;
    var wx = (st.x * 2 - 1) * halfW, wy = (1 - st.y * 2) * halfH;
    var boost = 1 + Math.pow(clamp01((p - .4) / .5), 2) * 1.3;
    var scale = st.size * 2 * halfH / LOGO_H * boost;
    var rotY = st.rot + introRot + Math.sin(el * .6) * .2 + mouse.x * .35;
    var rotX = -.06 + Math.sin(el * .5) * .05 + mouse.y * .18, bob = Math.sin(el * .8) * .05;
    var VP = mul(persp(FOV, asp, .1, 60), T(0, 0, -DIST));
    var alpha = introAlpha * st.alpha * st.am, spread = introSpread + st.spread;

    gl.clearColor(0,0,0,0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    if (REPLACE_BG_IMAGE) {
      gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
      var bgFade = clamp01((el - .1) / 1.2) * (1 - sm(clamp01(p / .8)) * .9);
      use(bgP); bindAttr(bgP, quadBuf, [['aP', 2, 0]], 2);
      gl.uniform1f(bgP.u.uAsp, asp); gl.uniform1f(bgP.u.uTime, el); gl.uniform1f(bgP.u.uLight, st.light); gl.uniform1f(bgP.u.uFade, bgFade);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      use(waveP); bindAttr(waveP, waveBuf, [['aG', 2, 0]], 2);
      gl.uniformMatrix4fv(waveP.u.uVP, false, VP);
      gl.uniform1f(waveP.u.uTime, el); gl.uniform1f(waveP.u.uPx, dpr); gl.uniform1f(waveP.u.uAlpha, bgFade); gl.uniform1f(waveP.u.uLight, st.light);
      gl.drawArrays(gl.POINTS, 0, NW);
    }
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true);

    if (alpha > .003) {
      use(meshP); bindAttr(meshP, meshBuf, [['aPos',3,0],['aNrm',3,3],['aCol',3,6],['aDir',3,9]], 12);
      gl.uniformMatrix4fv(meshP.u.uVP, false, VP);
      gl.uniformMatrix4fv(meshP.u.uM, false, chain(T(wx, wy + bob * scale, 0), RY(rotY), RX(rotX), S(scale)));
      gl.uniform1f(meshP.u.uSpread, spread); gl.uniform1f(meshP.u.uAlpha, alpha); gl.uniform1f(meshP.u.uTime, el); gl.uniform3f(meshP.u.uCam, 0, 0, DIST);
      gl.drawArrays(gl.TRIANGLES, 0, vCount);

      if (SHOW_RINGS) {
        gl.depthMask(false);
        use(ringP); bindAttr(ringP, ringBuf, [['aPos',3,0],['aUV',2,3]], 5);
        gl.uniformMatrix4fv(ringP.u.uVP, false, VP);
        gl.uniform1f(ringP.u.uTime, el); gl.uniform1f(ringP.u.uAlpha, alpha * (.4 + .6 * ti));
        var rs = scale * (1 + spread * .18), lt = st.light;
        gl.uniformMatrix4fv(ringP.u.uM, false, chain(T(wx, wy, 0), RX(1.15 + Math.sin(el * .3) * .08 + mouse.y * .1), RZ(el * .12 + st.rot * .4), S(rs * 1.35)));
        gl.uniform1f(ringP.u.uSpeed, .14); gl.uniform1f(ringP.u.uSeed, 0); gl.uniform3f(ringP.u.uCol, lerp(1, 0, lt), lerp(1, .72, lt), lerp(1, .95, lt));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * (RS + 1));
        gl.uniformMatrix4fv(ringP.u.uM, false, chain(T(wx, wy, 0), RY(.95 + mouse.x * .12), RX(.35), RZ(-el * .1 + st.rot * .3), S(rs * 1.7)));
        gl.uniform1f(ringP.u.uSpeed, -.09); gl.uniform1f(ringP.u.uSeed, .4); gl.uniform3f(ringP.u.uCol, lerp(.2, .04, lt), lerp(.55, .3, lt), 1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 2 * (RS + 1));
      }
    }
    gl.depthMask(false);
    use(ptsP); bindAttr(ptsP, ptsBuf, [['aSeed',4,0],['aInfo',4,4],['aField',3,8]], 11);
    gl.uniformMatrix4fv(ptsP.u.uVP, false, VP);
    gl.uniform3f(ptsP.u.uCenter, wx, wy, 0); gl.uniform2f(ptsP.u.uHalf, halfW, halfH);
    gl.uniform1f(ptsP.u.uTime, el); gl.uniform1f(ptsP.u.uBurst, st.burst); gl.uniform1f(ptsP.u.uPx, dpr);
    gl.uniform1f(ptsP.u.uAlpha, introAlpha * (st.am < 1 ? .5 : .95)); gl.uniform1f(ptsP.u.uLight, st.light);
    gl.drawArrays(gl.POINTS, 0, NP);
    gl.depthMask(true);
  }
  requestAnimationFrame(frame);
})();
