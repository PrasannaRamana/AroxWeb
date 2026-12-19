/* =====================================================================
   AROX TECH — page background  (js/page-bg.js)
   Fills the empty area BELOW the hero with the same cyan / blue palette:
   soft drifting glows, a wavy aurora band, a faint dot grid and twinkling
   stars. It parallaxes as you scroll and fades in under the hero seam,
   so the hero -> next section hand-off has no hard edge.

   Self-inserting: you only need to load this file (no markup to add).
   Raw WebGL, no libraries.
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- settings ---------- */
  var ENABLE_IN_LIGHT = true;           // true = also draw a soft pastel version in the light theme
  var FORCE_TRANSPARENT_SECTIONS = true; // makes the sections below the hero transparent so the background is visible
  var INTENSITY = 1.0;                  // 0.5 = subtler, 1.5 = stronger

  var hero = document.getElementById('hero');
  var gl, cvs = document.createElement('canvas');
  cvs.id = 'arox-page-bg'; cvs.setAttribute('aria-hidden', 'true');
  cvs.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:0;pointer-events:none;display:block';
  gl = cvs.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return;
  document.body.insertBefore(cvs, document.body.firstChild);

  /* ---------- page integration ---------- */
  // The fixed canvas must sit under the page content: lift the content above it.
  var css =
    'body>main,body>section,body>footer{position:relative;z-index:1}' +
    (FORCE_TRANSPARENT_SECTIONS
      ? 'html.dark main section:not(#hero),html.theme-dark main section:not(#hero){background:transparent!important;background-image:none!important}' +
        (ENABLE_IN_LIGHT ? 'html:not(.dark):not(.theme-dark) main section:not(#hero){background:transparent!important;background-image:none!important}' : '')
      : '');
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  ['site-header', 'mobile-menu'].forEach(function (id) {       // keep the fixed header / menu on top
    var el = document.getElementById(id);
    if (el && getComputedStyle(el).zIndex === 'auto') el.style.zIndex = '1000';
  });

  function isLight() {
    var r = document.documentElement;
    return r.classList.contains('theme-light') || r.getAttribute('data-theme') === 'light' ||
      (!r.classList.contains('dark') && !r.classList.contains('theme-dark'));
  }

  /* ---------- shader ---------- */
  function mk(t, s) { var o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) console.warn(gl.getShaderInfoLog(o)); return o; }
  var prog = gl.createProgram();
  gl.attachShader(prog, mk(gl.VERTEX_SHADER,
    'attribute vec2 aP;varying vec2 vUV;void main(){vUV=vec2(aP.x*.5+.5,.5-aP.y*.5);gl_Position=vec4(aP,0.,1.);}'));
  gl.attachShader(prog, mk(gl.FRAGMENT_SHADER,
    '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n' +
    'varying vec2 vUV;uniform vec2 uRes;uniform float uTime,uScroll,uHeroB,uLight,uK;' +
    'float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}' +
    'float blobs(float d,float off,float sa,float sb,float rate,float ph){' +
    ' float asp=uRes.x/uRes.y;float id=floor((d-off)/1.7);float s=0.;' +
    ' for(int i=-1;i<=1;i++){float kk=id+float(i);float cy=kk*1.7+off;' +
    '  float cx=(mod(kk,2.)<.5?sa:sb)+.04*sin(ph+kk);float dy=d-cy+.05*cos(ph*.8+kk);float dx=(vUV.x-cx)*asp;' +
    '  s+=exp(-(dx*dx+dy*dy)*rate);}return s;}' +
    'void main(){' +
    ' vec2 px=vUV*uRes;float asp=uRes.x/uRes.y;' +
    ' float fade=smoothstep(uHeroB,uHeroB+uRes.y*.35,px.y);' +
    ' if(fade<=0.){gl_FragColor=vec4(0.);return;}' +
    ' float d=(px.y+uScroll*.5)/uRes.y;float P=1.7;float id=floor(d/P);float f=d-id*P;' +
    /* drifting glows, alternating sides down the page (summed over neighbouring tiles = no seams) */
    ' float ga=blobs(d,.8,.16,.84,1.8,uTime*.2);' +
    ' float gb=blobs(d,-.05,.86,.2,3.,uTime*.17);' +
    /* wavy aurora band */
    ' float bc=1.15+.12*sin(vUV.x*3.2+uTime*.3+id*2.)+.05*sin(vUV.x*8.-uTime*.5);' +
    ' float band=exp(-pow((f-bc)*7.,2.));' +
    /* dot grid, stronger toward the sides so centred text stays clean */
    ' vec2 gp=fract((px+vec2(0.,uScroll*.5))/26.)-.5;' +
    ' float dots=smoothstep(.12,.03,length(gp));' +
    ' float dm=.5+.5*sin(px.x*.012+(px.y+uScroll*.5)*.009+uTime*.7);' +
    ' float edge=.25+.75*smoothstep(.15,.9,abs(vUV.x-.5)*2.);' +
    /* twinkling stars */
    ' vec2 pp=px+vec2(0.,uScroll*.3);vec2 cell=floor(pp/90.);vec2 fr=fract(pp/90.);' +
    ' float h=hash(cell);vec2 sp=vec2(hash(cell+7.3),hash(cell+3.1));' +
    ' float dd=length(fr-sp)*90.;' +
    ' float star=step(.72,h)*exp(-dd*dd/5.)*(.5+.5*sin(uTime*1.5+h*40.));' +
    ' vec3 blue=vec3(.04,.27,1.),cyan=vec3(0.,.83,1.);' +
    ' vec3 L=blue*ga*.30+cyan*gb*.20+mix(blue,cyan,.5)*band*.16+cyan*dots*dm*edge*.13+vec3(.75,.92,1.)*star*.85;' +
    ' L*=uK*fade;' +
    ' float aD=clamp(max(L.r,max(L.g,L.b)),0.,1.);' +
    ' vec3 lb=vec3(.04,.36,1.),lc=vec3(0.,.72,.95);'+
 ' float a1=ga*.22,a2=gb*.17,a3=band*.13,a4=dots*dm*edge*.34,a5=star*.40;'+
 ' vec3 lc3=lb*a1+lc*a2+mix(lb,lc,.5)*a3+lb*.8*a4+lb*.7*a5;'+
 ' float la=clamp((a1+a2+a3+a4+a5)*uK*fade,0.,.9);'+
 ' vec4 dark=vec4(L,aD);vec4 light=vec4(lc3*uK*fade*(la/max((a1+a2+a3+a4+a5)*uK*fade,.0001)),la);'+
 ' gl_FragColor=mix(dark,light,uLight);}'));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(prog)); return; }
  var U = {}; ['uRes', 'uTime', 'uScroll', 'uHeroB', 'uLight', 'uK'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
  var aP = gl.getAttribLocation(prog, 'aP');
  var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.useProgram(prog); gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 2, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  var dpr = 1;
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    cvs.width = Math.round(innerWidth * dpr); cvs.height = Math.round(innerHeight * dpr);
    gl.viewport(0, 0, cvs.width, cvs.height);
  }
  resize(); addEventListener('resize', resize);

  var t0 = null, cleared = false;
  var RM = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function frame(ts) {
    requestAnimationFrame(frame);
    var light = isLight();
    var heroB = hero ? hero.getBoundingClientRect().bottom : 0;
    var hide = (light && !ENABLE_IN_LIGHT) || heroB >= innerHeight;          // hero fills the screen -> nothing to draw
    if (hide) { if (!cleared) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); cleared = true; } return; }
    cleared = false;
    if (t0 === null) t0 = ts;
    var el = RM ? 0 : (ts - t0) / 1000;
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(U.uRes, cvs.width, cvs.height);
    gl.uniform1f(U.uTime, el);
    gl.uniform1f(U.uScroll, (window.scrollY || 0) * dpr);
    gl.uniform1f(U.uHeroB, Math.max(0, heroB) * dpr);
    gl.uniform1f(U.uLight, light ? 1 : 0);
    gl.uniform1f(U.uK, INTENSITY);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  requestAnimationFrame(frame);
})();