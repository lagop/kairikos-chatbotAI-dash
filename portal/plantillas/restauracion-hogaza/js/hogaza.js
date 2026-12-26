/* Hogaza 3D generada por código: raymarching de un campo de distancias en WebGL. Sin modelos ni texturas.
   v3: WebGL2 cuando existe (bucles reales, compila mucho más rápido), compilación en segundo plano y aviso de fallo. */
(function () {
  function src(gl2) {
    var head = gl2
      ? '#version 300 es\nprecision highp float;\nout vec4 outCol;\n#define ZERO min(0,int(uTime))\n'
      : 'precision highp float;\n#define outCol gl_FragColor\n#define ZERO 0\n';
    return head + [
      'uniform vec2 uRes;uniform float uTime,uRot,uCut,uZoom;uniform vec2 uOff;uniform vec2 uMouse;',
      'const float CUTX=0.22;',
      'float hash(vec3 p){p=fract(p*0.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}',
      'float noise(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);',
      ' return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),',
      '  mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}',
      'float fbm(vec3 p){float a=.5,s=0.;for(int i=ZERO;i<4;i++){s+=a*noise(p);p=p*2.03+7.1;a*=.5;}return s;}',
      'float fbm2(vec3 p){return .62*noise(p)+.38*noise(p*2.03+7.1);}',
      'vec3 hash3(vec3 p){p=vec3(dot(p,vec3(127.1,311.7,74.7)),dot(p,vec3(269.5,183.3,246.1)),dot(p,vec3(113.5,271.9,124.6)));return fract(sin(p)*43758.5453);}',
      'float worley(vec3 p){vec3 i=floor(p),f=fract(p);float d=1.;for(int x=ZERO-1;x<=1;x++)for(int y=ZERO-1;y<=1;y++)for(int z=ZERO-1;z<=1;z++){vec3 g=vec3(float(x),float(y),float(z));d=min(d,length(g+hash3(i+g)-f));}return d;}',
      'float smax(float a,float b,float k){float h=clamp(.5+.5*(a-b)/k,0.,1.);return mix(b,a,h)+k*h*(1.-h);}',
      'mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}',
      'vec2 score(vec3 p){float dz=p.z-0.2*sin(p.x*2.1);float m=smoothstep(0.82,0.5,abs(p.x))*smoothstep(0.05,0.3,p.y);',
      ' return vec2(smoothstep(0.13,0.,abs(dz))*m,smoothstep(0.12,0.,abs(dz-0.16))*m);}',
      'float base(vec3 p){float d=(length(p/vec3(1.,0.68,0.96))-1.)*0.68;return smax(d,-(p.y+0.37),0.2);}',
      'float body(vec3 p){float d=base(p);if(d<0.16){vec2 s=score(p);d+=s.x*0.09-s.y*0.05;d-=(fbm(p*2.6)-.5)*0.07;d-=(fbm2(p*13.)-.5)*0.012;}return d;}',
      'vec3 dirObj(vec3 v){v.yz*=rot(-0.28+uMouse.y*0.12);v.xz*=rot(uRot+uMouse.x*0.25);return v;}',
      'vec3 toObj(vec3 p){p.y-=sin(uTime*0.8)*0.03;return dirObj(p);}',
      'vec3 dirB(vec3 v){v.xy*=rot(-uCut*0.32);v.xz*=rot(-uCut*0.28);return v;}',
      'vec3 pieceB(vec3 p){p.x-=uCut*0.62;p.y+=uCut*0.04;p-=vec3(CUTX,-0.37,0.);p=dirB(p);p+=vec3(CUTX,-0.37,0.);return p;}',
      'float mapO(vec3 p){if(uCut<0.002)return body(p);float a=max(body(p),p.x-CUTX);vec3 q=pieceB(p);float b=max(body(q),-(q.x-CUTX));return min(a,b);}',
      'float map(vec3 p){return mapO(toObj(p));}',
      'vec3 nrm(vec3 p){vec3 n=vec3(0.);for(int i=ZERO;i<4;i++){vec3 e=0.5773*vec3((i==0||i==3)?1.:-1.,(i>=2)?1.:-1.,(i==1||i==3)?1.:-1.);n+=e*map(p+e*0.0025);}return normalize(n);}',
      'float shadow(vec3 ro,vec3 rd){float r=1.,t=0.04;for(int i=ZERO;i<14;i++){float h=map(ro+rd*t);r=min(r,10.*h/t);t+=clamp(h,0.04,0.3);if(r<0.02||t>3.)break;}return clamp(r,0.,1.);}',
      'vec3 crumb(vec3 p){float t=-base(p);float w=worley(p*vec3(7.5,9.,7.5)+3.);float w2=worley(p*21.+9.);',
      ' float hole=max(smoothstep(0.4,0.16,w),smoothstep(0.32,0.12,w2)*0.8);hole=max(hole,smoothstep(0.62,0.8,noise(p*46.))*0.4);',
      ' vec3 c=mix(vec3(0.95,0.86,0.66),vec3(0.99,0.93,0.78),noise(p*30.));',
      ' c=mix(c,vec3(0.42,0.26,0.11),hole*0.85);c*=0.92+0.16*noise(p*60.);',
      ' float ring=smoothstep(0.075,0.015,t);c=mix(c,vec3(0.36,0.16,0.05),ring);c=mix(c,vec3(0.80,0.56,0.26),smoothstep(0.14,0.07,t)*(1.-ring)*0.6);return c;}',
      'vec3 crust(vec3 p,vec3 no){vec2 s=score(p);float n=fbm(p*4.2);',
      ' vec3 c=mix(vec3(0.17,0.06,0.018),vec3(0.60,0.30,0.075),smoothstep(0.3,0.75,n+p.y*0.3));c=mix(c,vec3(0.78,0.5,0.18),smoothstep(0.6,0.95,n+p.y*0.2)*0.5);',
      ' c=mix(c,vec3(0.16,0.06,0.02),smoothstep(0.62,0.8,fbm2(p*9.+4.))*0.6);',
      ' c=mix(c,vec3(0.86,0.60,0.27),s.x*0.95);c=mix(c,vec3(0.11,0.04,0.012),s.y*0.85);',
      ' float rings=sin(length(p.xz)*58.+noise(p*2.5)*5.);',
      ' float fl=smoothstep(0.1,0.85,rings)*smoothstep(0.15,0.75,no.y)*smoothstep(0.25,0.7,fbm2(p*5.+2.))*(1.-s.x)*(1.-s.y);',
      ' fl+=smoothstep(0.6,0.95,noise(p*26.))*0.18*smoothstep(0.1,0.7,no.y);',
      ' return mix(c,vec3(0.97,0.94,0.87),clamp(fl,0.,1.)*0.7);}',
      'void main(){',
      ' vec2 uv=(gl_FragCoord.xy-0.5*uRes)/uRes.y-uOff;',
      ' vec3 ro=vec3(0.,0.95,3.7)/uZoom;vec3 ta=vec3(0.15*uCut,-0.03,0.);',
      ' vec3 f=normalize(ta-ro),r=normalize(cross(f,vec3(0,1,0))),u=cross(r,f);vec3 rd=normalize(uv.x*r+uv.y*u+1.9*f);',
      ' float b=dot(ro,rd),c=dot(ro,ro)-4.4;float h=b*b-c;if(h<0.){outCol=vec4(0.);return;}',
      ' float t=max(0.,-b-sqrt(h)),tmax=-b+sqrt(h);bool hit=false;',
      ' for(int i=ZERO;i<110;i++){float d=map(ro+rd*t);if(d<0.0016){hit=true;break;}t+=d*0.64;if(t>tmax)break;}',
      ' if(!hit){outCol=vec4(0.);return;}',
      ' vec3 pw=ro+rd*t;vec3 n=nrm(pw);vec3 p=toObj(pw);vec3 q=pieceB(p);vec3 no=dirObj(n);',
      ' bool isB=uCut>=0.002&&max(body(q),-(q.x-CUTX))<max(body(p),p.x-CUTX);',
      ' vec3 po=isB?q:p;vec3 nb=isB?dirB(no):no;',
      ' bool face=uCut>=0.002&&abs(po.x-CUTX)<0.006&&base(po)<-0.03;',
      ' vec3 alb;if(face)alb=crumb(po);else alb=crust(po,nb);',
      ' vec3 L1=normalize(vec3(0.75,0.85,0.55)),L2=normalize(vec3(-0.8,0.25,-0.5));',
      ' float d1=max(dot(n,L1),0.)*shadow(pw+n*0.01,L1);float d2=max(dot(n,L2),0.);',
      ' float ao=clamp(0.3+0.7*map(pw+n*0.2)/0.2,0.,1.);',
      ' vec3 col=alb*(vec3(1.3,1.0,0.7)*d1*1.7+vec3(0.28,0.38,0.9)*d2*0.5+vec3(0.13,0.12,0.19)*ao*(0.6+0.4*n.y));',
      ' float fr=pow(1.-max(dot(n,-rd),0.),3.);col+=fr*vec3(1.0,0.48,0.16)*0.38*ao;',
      ' if(!face){vec3 hv=normalize(L1-rd);col+=pow(max(dot(n,hv),0.),28.)*0.12*d1;}',
      ' col=col/(1.+col*0.28);col=pow(col,vec3(0.4545));',
      ' outCol=vec4(col,1.);}'
    ].join('\n');
  }

  window.Loaf = {
    create: function (canvas, opts) {
      var o = { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!(opts && opts.keep) };
      var gl = null, gl2 = false;
      try { gl = canvas.getContext('webgl2', o); gl2 = !!gl; if (!gl) gl = canvas.getContext('webgl', o) || canvas.getContext('experimental-webgl', o); } catch (e) { gl = null; }
      if (!gl) return null;
      var state = 'pending', U = {}, scale = 1, pr, v, f;
      var par = gl.getExtension('KHR_parallel_shader_compile');
      function sh(type, s) { var x = gl.createShader(type); gl.shaderSource(x, s); gl.compileShader(x); return x; }
      try {
        v = sh(gl.VERTEX_SHADER, gl2 ? '#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}' : 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}');
        f = sh(gl.FRAGMENT_SHADER, src(gl2));
        pr = gl.createProgram(); gl.attachShader(pr, v); gl.attachShader(pr, f); gl.linkProgram(pr);
      } catch (e) { state = 'failed'; }
      canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); state = 'failed'; });
      function finish() {
        if (gl.isContextLost()) { state = 'failed'; return; }
        if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { window.__loafErr = (gl.getShaderInfoLog(f) || '') + (gl.getProgramInfoLog(pr) || ''); state = 'failed'; return; }
        gl.useProgram(pr);
        var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        var loc = gl.getAttribLocation(pr, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        ['uRes', 'uTime', 'uRot', 'uCut', 'uZoom', 'uOff', 'uMouse'].forEach(function (n) { U[n] = gl.getUniformLocation(pr, n); });
        state = 'ready';
      }
      return {
        gl2: gl2,
        /* 'pending' mientras compila, luego 'ready' o 'failed' */
        state: function () {
          if (state === 'pending') { if (par && !gl.isContextLost() && !gl.getProgramParameter(pr, par.COMPLETION_STATUS_KHR)) return state; finish(); }
          return state;
        },
        setScale: function (s) { scale = s; },
        render: function (st) {
          if (state !== 'ready') return;
          var w = Math.max(2, Math.round(canvas.clientWidth * scale)), h = Math.max(2, Math.round(canvas.clientHeight * scale));
          if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
          gl.viewport(0, 0, w, h);
          gl.uniform2f(U.uRes, w, h); gl.uniform1f(U.uTime, st.time || 0); gl.uniform1f(U.uRot, st.rot || 0);
          gl.uniform1f(U.uCut, st.cut || 0); gl.uniform1f(U.uZoom, st.zoom || 1);
          gl.uniform2f(U.uOff, st.offX || 0, st.offY || 0); gl.uniform2f(U.uMouse, st.mx || 0, st.my || 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      };
    }
  };
})();
