function createLiquidEther(container, opts) {
  opts = Object.assign(
    {
      mouseForce: 20,
      cursorSize: 100,
      isViscous: false,
      viscous: 30,
      iterationsViscous: 32,
      iterationsPoisson: 32,
      dt: 0.014,
      BFECC: true,
      resolution: 0.5,
      isBounce: false,
      colors: ["#5227FF", "#FF9FFC", "#B19EEF"],
      autoDemo: true,
      autoSpeed: 0.5,
      autoIntensity: 2.2,
      takeoverDuration: 0.25,
      autoResumeDelay: 1000,
      autoRampDuration: 0.6,
    },
    opts,
  );

  function makePaletteTexture(stops) {
    let arr =
      stops && stops.length > 0
        ? stops.length === 1
          ? [stops[0], stops[0]]
          : stops
        : ["#ffffff", "#ffffff"];
    const w = arr.length;
    const data = new Uint8Array(w * 4);
    for (let i = 0; i < w; i++) {
      const c = new THREE.Color(arr[i]);
      data[i * 4 + 0] = Math.round(c.r * 255);
      data[i * 4 + 1] = Math.round(c.g * 255);
      data[i * 4 + 2] = Math.round(c.b * 255);
      data[i * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, w, 1, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  const paletteTex = makePaletteTexture(opts.colors);
  const bgVec4 = new THREE.Vector4(0, 0, 0, 0);

  // ── SHADERS ──
  const face_vert = `
    attribute vec3 position; uniform vec2 px; uniform vec2 boundarySpace;
    varying vec2 uv; precision highp float;
    void main(){
      vec3 pos=position; vec2 scale=1.0-boundarySpace*2.0;
      pos.xy=pos.xy*scale; uv=vec2(0.5)+(pos.xy)*0.5;
      gl_Position=vec4(pos,1.0);
    }`;
  const line_vert = `
    attribute vec3 position; uniform vec2 px; precision highp float; varying vec2 uv;
    void main(){ vec3 pos=position; uv=0.5+pos.xy*0.5; vec2 n=sign(pos.xy);
      pos.xy=abs(pos.xy)-px*1.0; pos.xy*=n; gl_Position=vec4(pos,1.0); }`;
  const mouse_vert = `
    precision highp float; attribute vec3 position; attribute vec2 uv;
    uniform vec2 center; uniform vec2 scale; uniform vec2 px; varying vec2 vUv;
    void main(){ vec2 pos=position.xy*scale*2.0*px+center; vUv=uv; gl_Position=vec4(pos,0.0,1.0); }`;
  const advection_frag = `
    precision highp float; uniform sampler2D velocity; uniform float dt; uniform bool isBFECC;
    uniform vec2 fboSize; uniform vec2 px; varying vec2 uv;
    void main(){
      vec2 ratio=max(fboSize.x,fboSize.y)/fboSize;
      if(!isBFECC){ vec2 vel=texture2D(velocity,uv).xy; vec2 uv2=uv-vel*dt*ratio; gl_FragColor=vec4(texture2D(velocity,uv2).xy,0.0,0.0); }
      else {
        vec2 vel_old=texture2D(velocity,uv).xy; vec2 spot_old=uv-vel_old*dt*ratio;
        vec2 vel_new1=texture2D(velocity,spot_old).xy; vec2 spot_new2=spot_old+vel_new1*dt*ratio;
        vec2 error=spot_new2-uv; vec2 spot_new3=uv-error/2.0;
        vec2 vel_2=texture2D(velocity,spot_new3).xy; vec2 spot_old2=spot_new3-vel_2*dt*ratio;
        gl_FragColor=vec4(texture2D(velocity,spot_old2).xy,0.0,0.0);
      }
    }`;
  const color_frag = `
    precision highp float; uniform sampler2D velocity; uniform sampler2D palette;
    uniform vec4 bgColor; varying vec2 uv;
    void main(){
      vec2 vel=texture2D(velocity,uv).xy; float lenv=clamp(length(vel),0.0,1.0);
      vec3 c=texture2D(palette,vec2(lenv,0.5)).rgb;
      vec3 outRGB=mix(bgColor.rgb,c,lenv); float outA=mix(bgColor.a,1.0,lenv);
      gl_FragColor=vec4(outRGB,outA);
    }`;
  const divergence_frag = `
    precision highp float; uniform sampler2D velocity; uniform float dt; uniform vec2 px; varying vec2 uv;
    void main(){
      float x0=texture2D(velocity,uv-vec2(px.x,0.0)).x; float x1=texture2D(velocity,uv+vec2(px.x,0.0)).x;
      float y0=texture2D(velocity,uv-vec2(0.0,px.y)).y; float y1=texture2D(velocity,uv+vec2(0.0,px.y)).y;
      gl_FragColor=vec4((x1-x0+y1-y0)/2.0/dt);
    }`;
  const externalForce_frag = `
    precision highp float; uniform vec2 force; uniform vec2 center; uniform vec2 scale; uniform vec2 px; varying vec2 vUv;
    void main(){
      vec2 circle=(vUv-0.5)*2.0; float d=1.0-min(length(circle),1.0); d*=d;
      gl_FragColor=vec4(force*d,0.0,1.0);
    }`;
  const poisson_frag = `
    precision highp float; uniform sampler2D pressure; uniform sampler2D divergence; uniform vec2 px; varying vec2 uv;
    void main(){
      float p0=texture2D(pressure,uv+vec2(px.x*2.0,0.0)).r; float p1=texture2D(pressure,uv-vec2(px.x*2.0,0.0)).r;
      float p2=texture2D(pressure,uv+vec2(0.0,px.y*2.0)).r; float p3=texture2D(pressure,uv-vec2(0.0,px.y*2.0)).r;
      gl_FragColor=vec4((p0+p1+p2+p3)/4.0-texture2D(divergence,uv).r);
    }`;
  const pressure_frag = `
    precision highp float; uniform sampler2D pressure; uniform sampler2D velocity; uniform vec2 px; uniform float dt; varying vec2 uv;
    void main(){
      float p0=texture2D(pressure,uv+vec2(px.x,0.0)).r; float p1=texture2D(pressure,uv-vec2(px.x,0.0)).r;
      float p2=texture2D(pressure,uv+vec2(0.0,px.y)).r; float p3=texture2D(pressure,uv-vec2(0.0,px.y)).r;
      vec2 v=texture2D(velocity,uv).xy-vec2(p0-p1,p2-p3)*0.5*dt;
      gl_FragColor=vec4(v,0.0,1.0);
    }`;
  const viscous_frag = `
    precision highp float; uniform sampler2D velocity; uniform sampler2D velocity_new;
    uniform float v; uniform vec2 px; uniform float dt; varying vec2 uv;
    void main(){
      vec2 old=texture2D(velocity,uv).xy;
      vec2 n0=texture2D(velocity_new,uv+vec2(px.x*2.0,0.0)).xy;
      vec2 n1=texture2D(velocity_new,uv-vec2(px.x*2.0,0.0)).xy;
      vec2 n2=texture2D(velocity_new,uv+vec2(0.0,px.y*2.0)).xy;
      vec2 n3=texture2D(velocity_new,uv-vec2(0.0,px.y*2.0)).xy;
      gl_FragColor=vec4((4.0*old+v*dt*(n0+n1+n2+n3))/(4.0*(1.0+v*dt)),0.0,0.0);
    }`;

  // ── COMMON ──
  const Common = {
    width: 1,
    height: 1,
    aspect: 1,
    pixelRatio: 1,
    time: 0,
    delta: 0,
    container: null,
    renderer: null,
    clock: null,
    fboWidth: null,
    fboHeight: null,
    init(c) {
      this.container = c;
      this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
      this.resize();
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      this.renderer.autoClear = false;
      this.renderer.setClearColor(new THREE.Color(0x000000), 0);
      this.renderer.setPixelRatio(this.pixelRatio);
      this.renderer.setSize(this.width, this.height);
      this.renderer.domElement.style.cssText =
        "width:100%;height:100%;display:block;";
      this.clock = new THREE.Clock();
      this.clock.start();
    },
    resize() {
      if (!this.container) return;
      const r = this.container.getBoundingClientRect();
      this.width = Math.max(1, Math.floor(r.width));
      this.height = Math.max(1, Math.floor(r.height));
      this.aspect = this.width / this.height;
      if (this.renderer) this.renderer.setSize(this.width, this.height, false);
    },
    update() {
      this.delta = this.clock.getDelta();
      this.time += this.delta;
    },
  };

  // ── MOUSE ──
  const Mouse = {
    mouseMoved: false,
    coords: new THREE.Vector2(),
    coords_old: new THREE.Vector2(),
    diff: new THREE.Vector2(),
    timer: null,
    container: null,
    isHoverInside: false,
    hasUserControl: false,
    isAutoActive: false,
    autoIntensity: 2.0,
    takeoverActive: false,
    takeoverStartTime: 0,
    takeoverDuration: 0.25,
    takeoverFrom: new THREE.Vector2(),
    takeoverTo: new THREE.Vector2(),
    onInteract: null,
    init(c) {
      this.container = c;
      window.addEventListener(
        "mousemove",
        (this._mm = this._onMove.bind(this)),
      );
      window.addEventListener(
        "touchstart",
        (this._ts = this._onTS.bind(this)),
        { passive: true },
      );
      window.addEventListener("touchmove", (this._tm = this._onTM.bind(this)), {
        passive: true,
      });
      document.addEventListener(
        "mouseleave",
        (this._ml = () => {
          this.isHoverInside = false;
        }),
      );
    },
    dispose() {
      window.removeEventListener("mousemove", this._mm);
      window.removeEventListener("touchstart", this._ts);
      window.removeEventListener("touchmove", this._tm);
      document.removeEventListener("mouseleave", this._ml);
    },
    _inside(x, y) {
      if (!this.container) return false;
      const r = this.container.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    },
    setCoords(x, y) {
      if (!this.container) return;
      if (this.timer) clearTimeout(this.timer);
      const r = this.container.getBoundingClientRect();
      if (!r.width || !r.height) return;
      this.coords.set(
        ((x - r.left) / r.width) * 2 - 1,
        -(((y - r.top) / r.height) * 2 - 1),
      );
      this.mouseMoved = true;
      this.timer = setTimeout(() => {
        this.mouseMoved = false;
      }, 100);
    },
    setNormalized(nx, ny) {
      this.coords.set(nx, ny);
      this.mouseMoved = true;
    },
    _onMove(e) {
      this.isHoverInside = this._inside(e.clientX, e.clientY);
      if (!this.isHoverInside) return;
      if (this.onInteract) this.onInteract();
      if (this.isAutoActive && !this.hasUserControl && !this.takeoverActive) {
        const r = this.container.getBoundingClientRect();
        this.takeoverFrom.copy(this.coords);
        this.takeoverTo.set(
          ((e.clientX - r.left) / r.width) * 2 - 1,
          -(((e.clientY - r.top) / r.height) * 2 - 1),
        );
        this.takeoverStartTime = performance.now();
        this.takeoverActive = true;
        this.hasUserControl = true;
        this.isAutoActive = false;
        return;
      }
      this.setCoords(e.clientX, e.clientY);
      this.hasUserControl = true;
    },
    _onTS(e) {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      this.isHoverInside = this._inside(t.clientX, t.clientY);
      if (!this.isHoverInside) return;
      if (this.onInteract) this.onInteract();
      this.setCoords(t.clientX, t.clientY);
      this.hasUserControl = true;
    },
    _onTM(e) {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      this.isHoverInside = this._inside(t.clientX, t.clientY);
      if (!this.isHoverInside) return;
      this.setCoords(t.clientX, t.clientY);
    },
    update() {
      if (this.takeoverActive) {
        const t =
          (performance.now() - this.takeoverStartTime) /
          (this.takeoverDuration * 1000);
        if (t >= 1) {
          this.takeoverActive = false;
          this.coords.copy(this.takeoverTo);
          this.coords_old.copy(this.coords);
          this.diff.set(0, 0);
        } else {
          const k = t * t * (3 - 2 * t);
          this.coords.copy(this.takeoverFrom).lerp(this.takeoverTo, k);
        }
      }
      this.diff.subVectors(this.coords, this.coords_old);
      this.coords_old.copy(this.coords);
      if (this.coords_old.x === 0 && this.coords_old.y === 0)
        this.diff.set(0, 0);
      if (this.isAutoActive && !this.takeoverActive)
        this.diff.multiplyScalar(this.autoIntensity);
    },
  };

  // ── AUTO DRIVER ──
  function AutoDriver(mouse, manager, o) {
    this.mouse = mouse;
    this.manager = manager;
    this.enabled = o.enabled;
    this.speed = o.speed;
    this.resumeDelay = o.resumeDelay || 3000;
    this.rampDurationMs = (o.rampDuration || 0) * 1000;
    this.active = false;
    this.current = new THREE.Vector2(0, 0);
    this.target = new THREE.Vector2();
    this.lastTime = performance.now();
    this.activationTime = 0;
    this.margin = 0.2;
    this._tmpDir = new THREE.Vector2();
    this._pickTarget();
  }
  AutoDriver.prototype._pickTarget = function () {
    this.target.set(
      (Math.random() * 2 - 1) * (1 - this.margin),
      (Math.random() * 2 - 1) * (1 - this.margin),
    );
  };
  AutoDriver.prototype.forceStop = function () {
    this.active = false;
    this.mouse.isAutoActive = false;
  };
  AutoDriver.prototype.update = function () {
    if (!this.enabled) return;
    const now = performance.now();
    if (now - this.manager.lastUserInteraction < this.resumeDelay) {
      if (this.active) this.forceStop();
      return;
    }
    if (this.mouse.isHoverInside) {
      if (this.active) this.forceStop();
      return;
    }
    if (!this.active) {
      this.active = true;
      this.current.copy(this.mouse.coords);
      this.lastTime = now;
      this.activationTime = now;
    }
    this.mouse.isAutoActive = true;
    let dt = Math.min((now - this.lastTime) / 1000, 0.05);
    this.lastTime = now;
    const dir = this._tmpDir.subVectors(this.target, this.current);
    const dist = dir.length();
    if (dist < 0.01) {
      this._pickTarget();
      return;
    }
    dir.normalize();
    let ramp = 1;
    if (this.rampDurationMs > 0) {
      const t = Math.min(1, (now - this.activationTime) / this.rampDurationMs);
      ramp = t * t * (3 - 2 * t);
    }
    this.current.addScaledVector(dir, Math.min(this.speed * dt * ramp, dist));
    this.mouse.setNormalized(this.current.x, this.current.y);
  };

  // ── SHADER PASS ──
  class ShaderPass {
    constructor(p) {
      this.props = p || {};
      this.uniforms = this.props.material?.uniforms;
      this.scene = null;
      this.camera = null;
    }
    init() {
      this.scene = new THREE.Scene();
      this.camera = new THREE.Camera();
      if (this.uniforms) {
        this.material = new THREE.RawShaderMaterial(this.props.material);
        this.plane = new THREE.Mesh(
          new THREE.PlaneGeometry(2, 2),
          this.material,
        );
        this.scene.add(this.plane);
      }
    }
    update() {
      Common.renderer.setRenderTarget(this.props.output || null);
      Common.renderer.render(this.scene, this.camera);
      Common.renderer.setRenderTarget(null);
    }
  }

  class Advection extends ShaderPass {
    constructor(p) {
      super({
        material: {
          vertexShader: face_vert,
          fragmentShader: advection_frag,
          uniforms: {
            boundarySpace: { value: p.cellScale },
            px: { value: p.cellScale },
            fboSize: { value: p.fboSize },
            velocity: { value: p.src.texture },
            dt: { value: p.dt },
            isBFECC: { value: true },
          },
        },
        output: p.dst,
      });
      this.uniforms = this.props.material.uniforms;
      this.init();
      const bg = new THREE.BufferGeometry();
      bg.setAttribute(
        "position",
        new THREE.BufferAttribute(
          new Float32Array([
            -1, -1, 0, -1, 1, 0, -1, 1, 0, 1, 1, 0, 1, 1, 0, 1, -1, 0, 1, -1, 0,
            -1, -1, 0,
          ]),
          3,
        ),
      );
      this.line = new THREE.LineSegments(
        bg,
        new THREE.RawShaderMaterial({
          vertexShader: line_vert,
          fragmentShader: advection_frag,
          uniforms: this.uniforms,
        }),
      );
      this.scene.add(this.line);
    }
    update({ dt, isBounce, BFECC }) {
      this.uniforms.dt.value = dt;
      this.line.visible = isBounce;
      this.uniforms.isBFECC.value = BFECC;
      super.update();
    }
  }

  class ExternalForce extends ShaderPass {
    constructor(p) {
      super({ output: p.dst });
      this.init();
      const m = new THREE.RawShaderMaterial({
        vertexShader: mouse_vert,
        fragmentShader: externalForce_frag,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        uniforms: {
          px: { value: p.cellScale },
          force: { value: new THREE.Vector2() },
          center: { value: new THREE.Vector2() },
          scale: { value: new THREE.Vector2(p.cursor_size, p.cursor_size) },
        },
      });
      this.mouse = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m);
      this.scene.add(this.mouse);
    }
    update(p) {
      const u = this.mouse.material.uniforms,
        cs = p.cursor_size * p.cellScale.x,
        csy = p.cursor_size * p.cellScale.y;
      u.force.value.set(
        (Mouse.diff.x / 2) * p.mouse_force,
        (Mouse.diff.y / 2) * p.mouse_force,
      );
      u.center.value.set(
        Math.min(
          Math.max(Mouse.coords.x, -1 + cs + p.cellScale.x * 2),
          1 - cs - p.cellScale.x * 2,
        ),
        Math.min(
          Math.max(Mouse.coords.y, -1 + csy + p.cellScale.y * 2),
          1 - csy - p.cellScale.y * 2,
        ),
      );
      u.scale.value.set(p.cursor_size, p.cursor_size);
      super.update();
    }
  }

  class Viscous extends ShaderPass {
    constructor(p) {
      super({
        material: {
          vertexShader: face_vert,
          fragmentShader: viscous_frag,
          uniforms: {
            boundarySpace: { value: p.boundarySpace },
            velocity: { value: p.src.texture },
            velocity_new: { value: p.dst_.texture },
            v: { value: p.viscous },
            px: { value: p.cellScale },
            dt: { value: p.dt },
          },
        },
        output: p.dst,
        output0: p.dst_,
        output1: p.dst,
      });
      this.init();
    }
    update({ viscous, iterations, dt }) {
      this.uniforms.v.value = viscous;
      let fi, fo;
      for (let i = 0; i < iterations; i++) {
        fi = i % 2 === 0 ? this.props.output0 : this.props.output1;
        fo = i % 2 === 0 ? this.props.output1 : this.props.output0;
        this.uniforms.velocity_new.value = fi.texture;
        this.props.output = fo;
        this.uniforms.dt.value = dt;
        super.update();
      }
      return fo;
    }
  }

  class Divergence extends ShaderPass {
    constructor(p) {
      super({
        material: {
          vertexShader: face_vert,
          fragmentShader: divergence_frag,
          uniforms: {
            boundarySpace: { value: p.boundarySpace },
            velocity: { value: p.src.texture },
            px: { value: p.cellScale },
            dt: { value: p.dt },
          },
        },
        output: p.dst,
      });
      this.init();
    }
    update({ vel }) {
      this.uniforms.velocity.value = vel.texture;
      super.update();
    }
  }

  class Poisson extends ShaderPass {
    constructor(p) {
      super({
        material: {
          vertexShader: face_vert,
          fragmentShader: poisson_frag,
          uniforms: {
            boundarySpace: { value: p.boundarySpace },
            pressure: { value: p.dst_.texture },
            divergence: { value: p.src.texture },
            px: { value: p.cellScale },
          },
        },
        output: p.dst,
        output0: p.dst_,
        output1: p.dst,
      });
      this.init();
    }
    update({ iterations }) {
      let pi, po;
      for (let i = 0; i < iterations; i++) {
        pi = i % 2 === 0 ? this.props.output0 : this.props.output1;
        po = i % 2 === 0 ? this.props.output1 : this.props.output0;
        this.uniforms.pressure.value = pi.texture;
        this.props.output = po;
        super.update();
      }
      return po;
    }
  }

  class Pressure extends ShaderPass {
    constructor(p) {
      super({
        material: {
          vertexShader: face_vert,
          fragmentShader: pressure_frag,
          uniforms: {
            boundarySpace: { value: p.boundarySpace },
            pressure: { value: p.src_p.texture },
            velocity: { value: p.src_v.texture },
            px: { value: p.cellScale },
            dt: { value: p.dt },
          },
        },
        output: p.dst,
      });
      this.init();
    }
    update({ vel, pressure }) {
      this.uniforms.velocity.value = vel.texture;
      this.uniforms.pressure.value = pressure.texture;
      super.update();
    }
  }

  class Simulation {
    constructor(o) {
      this.options = {
        iterations_poisson: 32,
        iterations_viscous: 32,
        mouse_force: 20,
        resolution: 0.5,
        cursor_size: 100,
        viscous: 30,
        isBounce: false,
        dt: 0.014,
        isViscous: false,
        BFECC: true,
        ...o,
      };
      this.fbos = {
        vel_0: null,
        vel_1: null,
        vel_viscous0: null,
        vel_viscous1: null,
        div: null,
        pressure_0: null,
        pressure_1: null,
      };
      this.fboSize = new THREE.Vector2();
      this.cellScale = new THREE.Vector2();
      this.boundarySpace = new THREE.Vector2();
      this._init();
    }
    _fboType() {
      return /(iPad|iPhone|iPod)/i.test(navigator.userAgent)
        ? THREE.HalfFloatType
        : THREE.FloatType;
    }
    _createFBOs() {
      const t = this._fboType(),
        o = {
          type: t,
          depthBuffer: false,
          stencilBuffer: false,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          wrapS: THREE.ClampToEdgeWrapping,
          wrapT: THREE.ClampToEdgeWrapping,
        };
      for (const k in this.fbos)
        this.fbos[k] = new THREE.WebGLRenderTarget(
          this.fboSize.x,
          this.fboSize.y,
          o,
        );
    }
    _calcSize() {
      const w = Math.max(1, Math.round(this.options.resolution * Common.width));
      const h = Math.max(
        1,
        Math.round(this.options.resolution * Common.height),
      );
      this.cellScale.set(1 / w, 1 / h);
      this.fboSize.set(w, h);
    }
    _init() {
      this._calcSize();
      this._createFBOs();
      this.advection = new Advection({
        cellScale: this.cellScale,
        fboSize: this.fboSize,
        dt: this.options.dt,
        src: this.fbos.vel_0,
        dst: this.fbos.vel_1,
      });
      this.externalForce = new ExternalForce({
        cellScale: this.cellScale,
        cursor_size: this.options.cursor_size,
        dst: this.fbos.vel_1,
      });
      this.viscous = new Viscous({
        cellScale: this.cellScale,
        boundarySpace: this.boundarySpace,
        viscous: this.options.viscous,
        src: this.fbos.vel_1,
        dst: this.fbos.vel_viscous1,
        dst_: this.fbos.vel_viscous0,
        dt: this.options.dt,
      });
      this.divergence = new Divergence({
        cellScale: this.cellScale,
        boundarySpace: this.boundarySpace,
        src: this.fbos.vel_viscous0,
        dst: this.fbos.div,
        dt: this.options.dt,
      });
      this.poisson = new Poisson({
        cellScale: this.cellScale,
        boundarySpace: this.boundarySpace,
        src: this.fbos.div,
        dst: this.fbos.pressure_1,
        dst_: this.fbos.pressure_0,
      });
      this.pressure = new Pressure({
        cellScale: this.cellScale,
        boundarySpace: this.boundarySpace,
        src_p: this.fbos.pressure_0,
        src_v: this.fbos.vel_viscous0,
        dst: this.fbos.vel_0,
        dt: this.options.dt,
      });
    }
    resize() {
      this._calcSize();
      for (const k in this.fbos)
        this.fbos[k].setSize(this.fboSize.x, this.fboSize.y);
    }
    update() {
      this.boundarySpace[this.options.isBounce ? "set" : "copy"](
        this.options.isBounce ? new THREE.Vector2() : this.cellScale,
      );
      this.advection.update({
        dt: this.options.dt,
        isBounce: this.options.isBounce,
        BFECC: this.options.BFECC,
      });
      this.externalForce.update({
        cursor_size: this.options.cursor_size,
        mouse_force: this.options.mouse_force,
        cellScale: this.cellScale,
      });
      let vel = this.fbos.vel_1;
      if (this.options.isViscous)
        vel = this.viscous.update({
          viscous: this.options.viscous,
          iterations: this.options.iterations_viscous,
          dt: this.options.dt,
        });
      this.divergence.update({ vel });
      const pressure = this.poisson.update({
        iterations: this.options.iterations_poisson,
      });
      this.pressure.update({ vel, pressure });
    }
  }

  class Output {
    constructor() {
      this.sim = new Simulation(opts);
      this.scene = new THREE.Scene();
      this.camera = new THREE.Camera();
      this.mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.RawShaderMaterial({
          vertexShader: face_vert,
          fragmentShader: color_frag,
          transparent: true,
          depthWrite: false,
          uniforms: {
            velocity: { value: this.sim.fbos.vel_0.texture },
            boundarySpace: { value: new THREE.Vector2() },
            palette: { value: paletteTex },
            bgColor: { value: bgVec4 },
          },
        }),
      );
      this.scene.add(this.mesh);
    }
    resize() {
      this.sim.resize();
    }
    update() {
      this.sim.update();
      Common.renderer.setRenderTarget(null);
      Common.renderer.render(this.scene, this.camera);
    }
  }

  // ── MANAGER ──
  Common.init(container);
  Mouse.init(container);
  Mouse.autoIntensity = opts.autoIntensity;
  Mouse.takeoverDuration = opts.takeoverDuration;

  const manager = { lastUserInteraction: performance.now() };
  Mouse.onInteract = () => {
    manager.lastUserInteraction = performance.now();
    if (auto) auto.forceStop();
  };

  const auto = new AutoDriver(Mouse, manager, {
    enabled: opts.autoDemo,
    speed: opts.autoSpeed,
    resumeDelay: opts.autoResumeDelay,
    rampDuration: opts.autoRampDuration,
  });

  container.prepend(Common.renderer.domElement);
  const out = new Output();

  let rafId = null,
    running = false;
  function loop() {
    if (!running) return;
    if (auto) auto.update();
    Mouse.update();
    Common.update();
    out.update();
    rafId = requestAnimationFrame(loop);
  }
  function start() {
    if (running) return;
    running = true;
    loop();
  }
  function pause() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  const ro = new ResizeObserver(() => {
    Common.resize();
    out.resize();
  });
  ro.observe(container);

  const io = new IntersectionObserver(
    (entries) => {
      const v = entries[0].isIntersecting && entries[0].intersectionRatio > 0;
      v && !document.hidden ? start() : pause();
    },
    { threshold: [0, 0.01, 0.1] },
  );
  io.observe(container);

  document.addEventListener("visibilitychange", () => {
    document.hidden ? pause() : running || start();
  });

  start();

  return {
    start,
    pause,
    dispose() {
      pause();
      ro.disconnect();
      io.disconnect();
      Mouse.dispose();
      if (Common.renderer) {
        Common.renderer.domElement?.remove();
        Common.renderer.dispose();
      }
    },
  };
}

// ── Launch LiquidEther instances ───────────────────────────────────────────

// Hero — editorial red/coral/gold palette
const heroLE = createLiquidEther(document.getElementById("liquidCanvas"), {
  colors: ["#c8180a", "#f5793a", "#f0b429", "#fff0e0"],
  mouseForce: 28,
  cursorSize: 120,
  autoDemo: true,
  autoSpeed: 0.45,
  autoIntensity: 2.8,
  autoRampDuration: 1.2,
  autoResumeDelay: 1200,
  resolution: 0.5,
  BFECC: true,
});

// Play banner — purple/pink/cyan
let playLE = null;
function initPlayLE() {
  if (playLE) return;
  const el = document.getElementById("liquidPlay");
  if (!el) return;
  playLE = createLiquidEther(el, {
    colors: ["#7c3aed", "#ff6bfc", "#00f0ff", "#1a0528"],
    mouseForce: 22,
    cursorSize: 90,
    autoDemo: true,
    autoSpeed: 0.6,
    autoIntensity: 3.0,
    autoRampDuration: 0.8,
    autoResumeDelay: 800,
    resolution: 0.4,
    BFECC: true,
  });
}

// ── HELPERS ──
function scoreBox(num, cls, verdict) {
  return `<div class="article-score-box">
    <div class="asc-num ${cls}">${num}</div>
    <div><div class="asc-label">NEXUS.GG SCORE</div><div class="asc-verdict">${verdict}</div></div>
  </div>`;
}

// ── DATA ──────────────────────────────────────────────
const ARTICLES = [
  {
    id: 1,
    cat: "reviews",
    art: "a2",
    emoji: "⚔️",
    title: "Dragon Age: The Veilguard — A Triumphant Return to Form",
    dek: "BioWare delivers an RPG that dares to be earnest, operatic, and endlessly playable.",
    author: "Maria Santos",
    authorEmoji: "✍️",
    time: "4h ago",
    read: "12 min",
    score: "9.2",
    scoreClass: "great",
    tags: ["RPG", "BioWare", "PS5", "Xbox", "PC"],
    body: `<p class="lead">After years of uncertainty and a troubled development cycle that saw the game pivot dramatically in scope, Dragon Age: The Veilguard arrives not as the massive open-world epic fans feared, but as something far more interesting: a focused, character-driven RPG that puts relationships and narrative momentum above all else.</p>
<p>From the moment you step into the shoes of Rook — the most customisable protagonist BioWare has ever shipped — the game announces its intentions clearly. This is a story about found family, about sacrifice, and about what it means to stand against ancient gods with nothing but your companions and your convictions. It is, in a word, earnest. And that earnestness is exactly what makes it sing.</p>
<h2>The Companions Make the Game</h2>
<p>BioWare lives or dies on its companion writing, and The Veilguard represents some of the studio's finest work in years. Each of the seven party members feels distinct not just in combat style but in worldview, history, and the way they respond to your choices. Lucanis, the brooding Antivan Crow, and Emmrich, the elderly necromancer with a skeleton companion named Manfred, were personal highlights — but honestly there isn't a weak link in the roster.</p>
<p>The approval system has been overhauled. Rather than tracking a simple approval/disapproval score, the game now tracks specific relationship dimensions: trust, respect, and what the game calls "connection." A companion might trust you completely but still disagree with your methods — and that tension plays out in genuinely surprising dialogue scenes.</p>
<blockquote>"This is the game that proves BioWare hasn't lost its voice — just its nerve. The Veilguard finds both."</blockquote>
<h2>Combat Has Never Felt Better</h2>
<p>The shift to real-time action combat was the most controversial design decision announced during development. Having now spent 60 hours with the final product, I'm convinced it was the right call. Combat in The Veilguard is fast, responsive, and — crucially — tactically deep once you understand its systems.</p>
<p>Each class plays fundamentally differently. The Mage riffs on the classic staff-and-barrier setup but adds a new "resonance" mechanic that rewards precise timing with explosive burst damage. The Warrior feels like a satisfying mix of Souls-style stamina management and Dragon Age's classic tactical positioning. The Rogue, meanwhile, is pure chaos in the best possible way.</p>
<h2>A World Worth Exploring</h2>
<p>The Veilguard trades the open-world excess of Inquisition for six distinct hub regions, each with their own biome, faction politics, and visual identity. Treviso and Minrathous — the twin cities at the heart of the Antivan Crows and Tevinter Imperium storylines — are the clear standouts, dense with side content that actually feeds back into the main narrative in meaningful ways.</p>
${scoreBox("9.2", "mid", "Essential — BioWare is back, and The Veilguard is their best game in over a decade.")}
<p>The Veilguard isn't a perfect game. Some of its late-game pacing stumbles, and a handful of side quests feel like checklist items rather than genuine stories. But when it's firing on all cylinders — which is most of the time — it delivers the kind of emotionally resonant, mechanically satisfying RPG experience that only BioWare can provide. Welcome back.</p>`,
  },

  {
    id: 2,
    cat: "esports",
    art: "a3",
    emoji: "🏆",
    title: "Team Vitality Secures $50M Investment for Global Expansion",
    dek: "The European esports giant announces an aggressive push into Asian and North American markets.",
    author: "Lee Min-jun",
    authorEmoji: "🎙️",
    time: "6h ago",
    read: "6 min",
    tags: ["Esports", "Team Vitality", "Business", "LoL", "CS2"],
    body: `<p class="lead">Team Vitality, one of Europe's most recognisable esports organisations, has closed a €47 million (approximately $50M USD) Series C funding round, the organisation announced this morning. The round was led by existing investor Rewired.gg, with participation from new strategic backers including two undisclosed media conglomerates.</p>
<p>The funding will primarily be used to accelerate Vitality's expansion into the Asia-Pacific and North American markets — two regions where the organisation currently has minimal competitive presence despite strong brand recognition.</p>
<h2>What the Money Will Fund</h2>
<p>According to CEO Nicolas Maurer, the capital is earmarked across three key areas: talent acquisition, regional office infrastructure, and what he described as a "content and creator ecosystem" that will sit alongside the competitive rosters.</p>
<p>"We have always believed that sustainable growth in esports requires more than just fielding winning teams," Maurer said in a press briefing. "The creator side of our business has grown 340% in the last 18 months, and we see enormous runway to scale that globally."</p>
<h2>Strategic Targets: Korea and North America</h2>
<p>Sources close to the organisation suggest that Vitality is in active discussions to acquire or partner with at least two established teams in the LCK (League of Legends Champions Korea) circuit, though no deals have been confirmed. A North American presence is also reportedly being scoped, with Los Angeles identified as a likely base of operations.</p>
<blockquote>"Europe gave us our foundation. Now we build something that competes everywhere." — Nicolas Maurer, CEO, Team Vitality</blockquote>
<p>The announcement comes at an interesting moment for the esports industry, which has seen significant contraction across several organisations over the past 18 months amid broader economic headwinds. Vitality's ability to close a funding round of this size signals that institutional confidence in top-tier esports brands remains intact for organisations with diversified revenue streams.</p>
<h2>Competitive Roster Implications</h2>
<p>Fans will be most immediately curious about what this means for Vitality's competitive rosters. The organisation currently fields teams in League of Legends (LEC), CS2, Valorant, and Rocket League. A source with knowledge of the negotiations suggested that at least a portion of the funds will go toward retaining key players whose contracts expire at the end of the current competitive season.</p>`,
  },

  {
    id: 3,
    cat: "updates",
    art: "a4",
    emoji: "🚀",
    title:
      "Fortnite Chapter 6 Drops Massive New Island and Traversal Mechanics",
    dek: "Epic revamps the battle royale with new biomes, zip lines, and a sweeping crossover event.",
    author: "Jake Rivera",
    authorEmoji: "🕹️",
    time: "8h ago",
    read: "4 min",
    tags: ["Fortnite", "Epic Games", "Battle Royale", "Update"],
    body: `<p class="lead">Epic Games has officially launched Fortnite Chapter 6, and the new season represents one of the most substantial redesigns the battle royale map has ever seen. Gone is the familiar patchwork of the Chapter 5 island — in its place is a sprawling new landmass with six distinct biomes and a traversal system that fundamentally changes how players move across the map.</p>
<h2>The New Island</h2>
<p>The Chapter 6 island is organised around a central volcanic mountain called the Shattered Peak, which dominates the skyline and serves as a visible landmark from nearly every point on the map. Radiating outward are six named biomes: the Neon District (an urban sprawl with strong cyberpunk energy), the Verdant Reaches (dense jungle), the Frostfield (a snow-covered tundra), the Ashen Wastes (a scorched, post-apocalyptic zone), the Coral Expanse (coastal wetlands), and the Skyward Spires (floating rock formations connected by bridges).</p>
<p>Each biome has unique environmental mechanics. The Verdant Reaches features destructible tree canopies that can be used for vertical cover. The Frostfield introduces ice physics on certain surfaces. The Ashen Wastes has visibility-reducing ash storms that cycle every few minutes.</p>
<h2>The Traversal System</h2>
<p>The headline new feature is the Slipstream Network — a map-wide system of interconnected zip lines, grapple anchors, and momentum boosts that Epic is calling "the most mobile Fortnite has ever felt." Players can chain traversal moves together to cover large distances quickly, and skilled players will be able to use the network to escape the storm in situations that would previously have been unwinnable.</p>
<blockquote>"We wanted players to feel like the island is alive and dynamic — not just a backdrop for the shooting." — Epic Games Lead Designer</blockquote>
<h2>The Crossover Event</h2>
<p>Chapter 6 launches alongside a major crossover with an unannounced IP (which dataminers have already identified from the game files as a major anime franchise, though Epic has yet to confirm). The crossover Battle Pass includes 8 new character skins, 3 harvesting tools, and a limited-time game mode exclusive to the first three weeks of the season.</p>`,
  },

  {
    id: 4,
    cat: "trending",
    art: "a5",
    emoji: "📊",
    title: "Steam Shatters Concurrent User Record: 40 Million Online at Once",
    dek: "PC gaming's biggest platform hit a new peak during the Winter Sale weekend.",
    author: "NEXUS Staff",
    authorEmoji: "📰",
    time: "10h ago",
    read: "3 min",
    tags: ["Steam", "Valve", "PC Gaming", "Record"],
    body: `<p class="lead">Valve's Steam platform hit a staggering 40.3 million concurrent users over the Winter Sale weekend, smashing its own previous record of 37.1 million set in January 2024. The milestone was confirmed via Steam's official stats page and subsequently shared by Valve's communications team.</p>
<p>The record was set on Saturday evening (UTC), which historically represents the peak window for global Steam activity as European afternoon sessions overlap with North American morning logins. This year's Winter Sale, which offered discounts on over 14,000 titles, appears to have driven exceptional engagement beyond just purchasing activity.</p>
<h2>What Drove the Spike?</h2>
<p>Several factors likely contributed to the record-breaking numbers. The Winter Sale launched alongside a major update to one of Steam's most-played games, and a new free-to-play title from a major publisher debuted the same weekend, generating significant organic traffic. Steam's updated Discovery Queue, which received a significant algorithm overhaul in November, may also be keeping users on the platform longer.</p>
<blockquote>40.3 million concurrent users — nearly the population of California, all playing games at the same time.</blockquote>
<p>For context, 40 million concurrent users is roughly the population of California, or the entire combined population of the three largest cities in the world. It represents an almost incomprehensible scale of digital engagement, and underscores Steam's continued dominance of the PC gaming distribution landscape despite competition from Epic Games Store, GOG, and direct publisher platforms.</p>
<h2>What This Means for PC Gaming</h2>
<p>The record is significant not just as a number but as a signal. Despite recurring narratives about console gaming's resurgence and mobile gaming's dominance, PC gaming continues to grow in both absolute and relative terms. Steam's numbers suggest a healthy, expanding market — and one that remains deeply loyal to Valve's platform despite years of attempted disruption.</p>`,
  },

  {
    id: 5,
    cat: "reviews",
    art: "a6",
    emoji: "🌌",
    title: "Starfield: Shattered Space — Worth the Wait?",
    dek: "The long-awaited DLC finally delivers on the atmospheric, story-driven promise of the base game.",
    author: "Priya Patel",
    authorEmoji: "🌟",
    time: "1d ago",
    read: "15 min",
    score: "7.8",
    tags: ["Starfield", "Bethesda", "RPG", "Xbox", "PC"],
    premium: true,
    body: `<p class="lead">Shattered Space, the first major story expansion for Starfield, arrives roughly a year after the base game's mixed but commercially successful launch. In that time, Bethesda has shipped dozens of patches, added new content through free updates, and — perhaps most importantly — listened to the loudest criticisms of the original experience. The result is a DLC that feels meaningfully different from what preceded it, even when it occasionally stumbles.</p>
<p>The expansion takes place entirely on Va'ruun'kai, the homeworld of the religious zealot faction that was one of the base game's most intriguing but underexplored elements. Arriving via a mysterious distress signal, the player finds the planet's surface in chaos following a catastrophic event involving the entity the Va'ruun worship — the Great Serpent.</p>
<h2>A More Focused Experience</h2>
<p>The single biggest improvement in Shattered Space is its scope. Where the base game spread itself thin across 1,000 procedurally generated planets, the DLC concentrates everything on a single, hand-crafted world. Va'ruun'kai is dense, layered, and — crucially — interesting to explore. Every area has been deliberately designed, and the absence of procedural filler makes an enormous difference to the pacing.</p>
<p>The main quest runs approximately 12-15 hours, with another 8-10 hours of side content for completionists. It's a tight, well-edited experience that doesn't overstay its welcome — a lesson that feels directly learned from the base game's tendency toward bloat.</p>
<h2>The Va'ruun Are Finally Interesting</h2>
<p>The expansion rehabilitates the Va'ruun as a faction in ways the base game never managed. Shattered Space gives them interiority — genuine believers grappling with doubt, fanatics confronting the gap between dogma and reality, pragmatists trying to preserve their civilisation in the aftermath of catastrophe. The writing is consistently stronger than anything in the base game's main quest.</p>
<blockquote>"The DLC Bethesda needed to make to prove Starfield could be something worth caring about. It largely succeeds."</blockquote>
${scoreBox("7.8", "mid", "Good — Shattered Space delivers what the base game promised, even if some old Bethesda habits die hard.")}
<p>Shattered Space is not a perfect piece of DLC. Some of Starfield's systemic weaknesses — particularly its dialogue system and companion AI — remain unchanged. But as a self-contained narrative experience set in one of the most atmospheric environments Bethesda has ever created, it makes a compelling case that Starfield's universe has more worth exploring. Whether Bethesda will capitalise on that potential remains to be seen.</p>`,
  },

  {
    id: 6,
    cat: "updates",
    art: "a7",
    emoji: "🛡️",
    title: "Palworld v2.0 Overhauled with Raid Battles and 40 New Pals",
    dek: "Pocketpair continues its relentless post-launch support cadence.",
    author: "Tom Walker",
    authorEmoji: "🎮",
    time: "2d ago",
    read: "5 min",
    tags: ["Palworld", "Pocketpair", "Update", "Survival"],
    body: `<p class="lead">Pocketpair has released Palworld's version 2.0 update — the most substantial content patch since the game's explosive early access launch — introducing Raid Battles, 40 new Pals, a revamped breeding system, and a new endgame progression track that the developer is calling the Pal Tower Challenge.</p>
<h2>Raid Battles</h2>
<p>The headline feature is Raid Battles, a cooperative multiplayer mode for up to 4 players that pits teams against massively powerful "Alpha Variant" Pals in timed encounters. Raids come in three difficulty tiers, with the hardest tier requiring coordinated team compositions and specifically bred Pals with optimised stat spreads.</p>
<p>Raid rewards include exclusive cosmetic items, rare crafting materials not available through any other method, and — most significantly — the only way to obtain three of the 40 new Pals introduced in this update. The new Pals are distributed across a range of biomes, with several specifically designed to fill gaps in team compositions that the community has flagged since launch.</p>
<h2>The Breeding Overhaul</h2>
<p>The breeding system, which was functional but limited in the base game, has been substantially expanded. Players can now target specific passive traits during breeding, view probability breakdowns for offspring stats, and — with enough patience — breed Pals that would have been effectively impossible to obtain through capture alone.</p>
<blockquote>"Pocketpair's support cadence continues to put much larger studios to shame. This is what post-launch commitment looks like."</blockquote>
<p>Version 2.0 also introduces a raft of quality-of-life improvements based directly on community feedback: a redesigned base management UI, improved Pal pathfinding, new fast travel shortcuts, and a photo mode that the community had been requesting for months. The update is free for all existing players and is available now.</p>`,
  },

  {
    id: 7,
    cat: "trending",
    art: "a8",
    emoji: "💎",
    title: "GTA VI Pre-Orders Break Every Record on Day One",
    dek: "Rockstar's most anticipated title obliterates previous first-day records.",
    author: "NEXUS Staff",
    authorEmoji: "📰",
    time: "2d ago",
    read: "4 min",
    tags: ["GTA VI", "Rockstar", "PS5", "Xbox", "Trending"],
    premium: true,
    body: `<p class="lead">Grand Theft Auto VI has officially broken every pre-order record in gaming history, with Rockstar Games and Take-Two Interactive confirming that the title surpassed 10 million pre-orders within 24 hours of the listing going live — a figure that eclipses the previous record holder, Call of Duty: Modern Warfare 3, by more than three times.</p>
<p>The pre-order opened without prior announcement at 9am Eastern Time, following a brief social media post from the official Rockstar account that simply read: "It's time." Within minutes, GTA VI had climbed to the top of the PlayStation Store, Microsoft Store, and Steam charts simultaneously — a feat achieved by no previous title.</p>
<h2>The Numbers in Context</h2>
<p>10 million pre-orders in 24 hours represents, at an estimated average price point of $70 USD, approximately $700 million in pre-order revenue alone — before the game has shipped a single copy. For context, the total global box office for a major Hollywood blockbuster typically ranges between $500-800 million over its entire theatrical run.</p>
<p>Take-Two Interactive's stock opened up 8.4% the following morning, adding roughly $1.2 billion to the company's market capitalisation on the strength of the announcement.</p>
<blockquote>"These numbers don't just set a new record. They establish a category that no other entertainment property has occupied before."</blockquote>
<h2>What We Know About the Game</h2>
<p>GTA VI is set in a fictionalised version of Miami and the surrounding Florida Keys, with Rockstar confirming a dual-protagonist structure featuring Lucia and an as-yet unnamed male character. The game's three trailers have emphasised its dynamic weather systems, AI crowd behaviour, and what Rockstar is describing as "the most reactive open world ever created."</p>
<p>A firm release date has been confirmed as October 2025 for PlayStation 5 and Xbox Series X/S, with a PC version following in early 2026.</p>`,
  },

  {
    id: 8,
    cat: "reviews",
    art: "a9",
    emoji: "🤖",
    title: "Astro Bot Review: Pure, Distilled Joy — 10/10",
    dek: "Sony's platformer masterpiece reminds the industry what games can feel like.",
    author: "Sarah Kim",
    authorEmoji: "⭐",
    time: "3d ago",
    read: "10 min",
    score: "10",
    scoreClass: "great",
    tags: ["Astro Bot", "PlayStation", "PS5", "Platformer", "Review"],
    body: `<p class="lead">I've been playing video games for over 25 years. In that time, I have experienced awe, frustration, boredom, sadness, excitement, and everything in between. What I hadn't felt in a very long time — not until Astro Bot — was pure, uncomplicated, bubbling-over joy. The kind that makes you laugh out loud alone in a room. The kind that makes you want to call someone just to tell them to play this game immediately.</p>
<p>Astro Bot is a miracle. Not because it does anything revolutionary on a technical level — though its use of the DualSense controller is the most creative and consistent haptics implementation I've ever experienced — but because it executes its vision with such complete, uncompromising commitment to delight that it becomes something greater than the sum of its parts.</p>
<h2>The Design Philosophy</h2>
<p>Every single level in Astro Bot is built around a central mechanic or gimmick that exists nowhere else in the game. One level gives you a giant robot hand you can use to punch through walls and grab enemies. Another transforms the platforming into a rhythm game. A third plays with perspective in ways that recall the best moments of Super Mario Galaxy. None of these ideas are reused or diluted across the game's 80-plus stages — Team Asobi generates new concepts at a rate that should be studied in game design schools.</p>
<p>The game's structure — a hub world with galaxies of levels branching off a central planet — is generous and well-paced. The difficulty curve is close to perfect, introducing new challenges at exactly the right pace without ever feeling punishing or padded.</p>
<blockquote>"There is not a single bad level in Astro Bot. Not one. I went looking for one. I couldn't find it."</blockquote>
<h2>The PlayStation Love Letter</h2>
<p>Running alongside the core platforming is an extended, deeply affectionate tribute to PlayStation's history. Across the game's worlds, you'll rescue 150 bot characters styled after iconic PlayStation characters — from Kratos to Aloy to the Demon from Demon's Souls. Several of these characters have dedicated mini-levels that replicate the mechanics and aesthetic of their source games in miniature. The Bloodborne level alone is worth the price of admission.</p>
<h2>The DualSense Integration</h2>
<p>Team Asobi built Astro Bot from the ground up to exploit every capability of the DualSense, and the results are extraordinary. Different surfaces produce different haptic textures underfoot. Pulling back a bow is rendered in adaptive trigger resistance. Rain on your controller feels different from snow. It sounds gimmicky described in words; in practice, it's one of the most profound examples of input device integration in the medium's history.</p>
${scoreBox("10", "great", "Masterpiece — The best platformer in a decade. One of the best games ever made.")}
<p>Astro Bot is the best PlayStation game since The Last of Us Part II. It is also, I would argue, the best pure platformer since Super Mario Odyssey. It is the kind of game that reminds everyone — developers, critics, players — why we do this. Play it.</p>`,
  },

  {
    id: 9,
    cat: "updates",
    art: "a10",
    emoji: "🔫",
    title: "Call of Duty: Black Ops 6 Season 4 — New Maps & a Surprise",
    dek: "Activision's biggest seasonal update includes three maps and a beloved returning mode.",
    author: "Marcus Johnson",
    authorEmoji: "🎮",
    time: "3d ago",
    read: "6 min",
    tags: ["Call of Duty", "Black Ops 6", "Activision", "FPS", "Update"],
    body: `<p class="lead">Call of Duty: Black Ops 6 Season 4 has gone live, bringing three new multiplayer maps, two new operators, a returning fan-favourite weapon, and — the genuine surprise of the update — the return of the beloved Zombies map "Kino der Toten" in a fully remastered form.</p>
<h2>New Multiplayer Maps</h2>
<p>The three new maps are Refinery (a tight, industrial three-lane map designed for aggressive play), Shoreline (a coastal setting with long sightlines that rewards precision weapons), and the mid-season drop Compound, which will arrive in week six and has been described by the development team as a "spiritual successor" to the beloved Raid map from Black Ops II.</p>
<p>Refinery and Shoreline both feel like confident, competent additions to the rotation — not instant classics, but well-designed spaces that should maintain their place in the map pool for the duration of the season. Neither reaches the heights of the base game's best maps, but neither embarrasses itself either.</p>
<h2>Kino der Toten Remastered</h2>
<p>The headline announcement — kept secret until launch day despite the best efforts of the datamining community — is the full remaster of Kino der Toten, the iconic Zombies map that first appeared in the original Black Ops in 2010. The remaster preserves the layout and progression of the original while updating the visual fidelity to current standards and adding new Easter egg steps and a reworked final boss encounter.</p>
<blockquote>"Kino is back. That's all I needed to hear." — Zombies community reaction, summarised.</blockquote>
<p>The Zombies community has reacted with enormous enthusiasm, and the early hours of the remaster's availability saw it eclipse multiplayer in terms of active player counts — a remarkable statistic that speaks to the enduring appeal of the original map.</p>
<h2>New Operators and Weapon</h2>
<p>Season 4 also introduces two new operators (one available through the Battle Pass, one through a limited-time event), plus the return of the Peacekeeper MK2 assault rifle — a weapon with a devoted following from its original appearance in Black Ops II that has been faithfully recreated with new attachments and customisation options.</p>`,
  },

  {
    id: 10,
    cat: "esports",
    art: "a11",
    emoji: "🎯",
    title: "Worlds 2025: T1 Enters as Overwhelming Favourites",
    dek: "Faker and company have not lost a single series all season. Can anyone stop them in Seoul?",
    author: "Lee Min-jun",
    authorEmoji: "🎙️",
    time: "4d ago",
    read: "8 min",
    tags: ["Esports", "League of Legends", "T1", "Worlds", "LCK"],
    body: `<p class="lead">The 2025 League of Legends World Championship begins in three weeks, and if the Summer Split results are any indication, we may already know how the story ends. T1's run through the LCK Summer Season was historically dominant — 18 wins, zero losses in series, with a peak performance level that had analysts reaching for superlatives they'd previously reserved for the 2016 SKT T1 squad.</p>
<p>At the centre of it all is Lee "Faker" Sang-hyeok, who, at 29 years old, is playing some of the best League of Legends of his career. It is a genuinely remarkable thing to witness — the greatest player in the history of any esport, still at his peak, still finding new ways to be better than everyone else.</p>
<h2>The T1 Machine</h2>
<p>What makes this T1 squad particularly formidable is not just Faker's individual brilliance but the systematic depth across all five positions. Bot laner Gumayusi has elevated his play to match his mid lane partner's level. Jungler Oner has developed into arguably the best macro player in the world. Top laner Zeus has solved the aggression-versus-stability equation that has defined his career. And support Keria remains, simply, the best support on the planet.</p>
<blockquote>"We don't approach Worlds as a place we're trying to win. We approach it as a place we're expected to win. That's a different mindset entirely." — Faker, in a pre-Worlds press conference</blockquote>
<h2>The Challengers</h2>
<p>Identifying a credible challenger to T1 is not a simple exercise. On paper, the strongest threats come from China's LPL, where JDG and BLG have both demonstrated the macro depth and individual skill to compete at the highest level. From Europe, G2 Esports arrives with what may be the best roster in the LEC's history, anchored by Caps' continued dominance in the mid lane.</p>
<p>The wildcard is the potential for a meta shift. The patch that Worlds will be played on (13.19 modified) includes significant changes to jungle itemisation that could theoretically disrupt T1's systems. Whether those changes are enough to level the playing field remains an open question — one that will be answered over the next four weeks in Seoul.</p>
<h2>Prediction</h2>
<p>T1 wins Worlds 2025. I say this not as a fan (I'm not), but as someone who has watched enough competitive League to recognise when a team is genuinely operating on a different level than their peers. Barring catastrophic injury or an unexpected meta implosion, they are simply the best team in the world by a margin that the rest of the field has not closed. Faker gets his fifth Summoner's Cup. The question is who loses in the final.</p>`,
  },

  {
    id: 11,
    cat: "trending",
    art: "a12",
    emoji: "🌟",
    title: "Nintendo Direct Reveals 8 Major Switch 2 Launch Titles",
    dek: "Nintendo's bombshell showcase was the biggest game reveal event in years.",
    author: "NEXUS Staff",
    authorEmoji: "📰",
    time: "4d ago",
    read: "7 min",
    tags: ["Nintendo", "Switch 2", "Direct", "Reveal"],
    premium: true,
    body: `<p class="lead">Nintendo's surprise Nintendo Direct — announced just 48 hours in advance and broadcast simultaneously to 140 countries — delivered the gaming world's most-anticipated hardware reveal in years. The 52-minute presentation confirmed the Nintendo Switch 2 and unveiled eight launch window titles, including two entirely new IPs, three sequels to beloved franchises, and one announcement that caused the internet to briefly malfunction.</p>
<h2>The Hardware</h2>
<p>Nintendo confirmed the Switch 2 features a larger 7.9-inch OLED display (up from the original Switch OLED's 7-inch panel), an upgraded processor delivering what the company described as "significantly enhanced performance," and a redesigned Joy-Con system with magnetic attachment and a new "C Button" whose function was demonstrated but not fully explained during the presentation.</p>
<p>Battery life is rated at 4-8 hours depending on the game, a range comparable to the current Switch OLED. The dock now supports 4K output at 60fps for supported titles, with 1080p at 120fps as an alternative for games optimised for high frame rate play.</p>
<h2>The Launch Titles</h2>
<p>The eight confirmed launch window titles span a remarkable range: a new 3D Mario (titled Super Mario Odyssey 2: Stellar Voyage), a new Zelda (a standalone title set between Ocarina of Time and Majora's Mask), a new Metroid Prime 4 (which had been in development for over six years), and — the announcement that broke the internet — a new IP from the team behind Splatoon, described as "a competitive action game unlike anything we've made before."</p>
<blockquote>"We've been working on things we've never been able to show before. Today, we show them." — Shigeru Miyamoto, Nintendo Direct</blockquote>
<p>Rounding out the lineup are ports of three major third-party titles (including one western AAA game that will launch simultaneously on Switch 2 and other platforms), and a first-party sports title designed to showcase the console's new motion controls.</p>
<h2>Release Date and Pricing</h2>
<p>The Nintendo Switch 2 launches globally on March 20, 2026, priced at $399 USD / ₹32,999 INR for the standard bundle. A bundle including Super Mario Odyssey 2 will be available at launch for $449 USD.</p>`,
  },

  {
    id: 12,
    cat: "reviews",
    art: "a1",
    emoji: "🎮",
    title: "Silent Hill 2 Remake: Bloober Team Pulls Off the Impossible",
    dek: "Against all odds, the remake honours the original while standing alone.",
    author: "Alex Chen",
    authorEmoji: "✍️",
    time: "5d ago",
    read: "11 min",
    score: "9.0",
    scoreClass: "great",
    tags: ["Silent Hill 2", "Bloober Team", "Horror", "PS5", "Remake"],
    body: `<p class="lead">Let me be honest about where I started: I did not believe Bloober Team could do this. The Polish studio had built a respectable horror portfolio — The Medium, Observer, Layers of Fear — but Silent Hill 2 is not just a great horror game. It is arguably the most psychologically sophisticated game ever made, a work of interactive art that has lost none of its power in 23 years. The idea that the team behind The Medium could remake it without destroying what made it essential seemed, frankly, optimistic.</p>
<p>I was wrong. Bloober Team has not just made a competent remake. They have made something genuinely worthy of the source material — a game that understands what Silent Hill 2 is about on a thematic level, that honours its ambiguity and its specific, irreducible sadness, while also making intelligent decisions about what to update, expand, and reimagine for a contemporary audience.</p>
<h2>What They Got Right</h2>
<p>The most important decision Bloober Team made was to resist the temptation to explain things. The original Silent Hill 2 works because it trusts the player to sit with ambiguity, to construct meaning from incomplete information, to draw conclusions that the game itself never confirms. A lesser remake would have added cutscenes, expanded backstory, clarified the ending. The Silent Hill 2 Remake does none of these things. The fog remains. The questions remain. The ache remains.</p>
<p>The combat — the original's most criticised element — has been overhauled into a surprisingly satisfying third-person action system that is intentionally awkward in ways that feel purposeful rather than clumsy. Fighting in Silent Hill 2 Remake is never comfortable, never empowering, always slightly wrong. That's exactly right.</p>
<blockquote>"Playing Silent Hill 2 Remake in the dark, alone, at midnight, I was afraid. That is the highest compliment I can pay it."</blockquote>
<h2>James Sunderland, Reinterpreted</h2>
<p>The performance capture work on James Sunderland deserves special mention. The original James was deliberately affectless — a blank onto which players could project. The remake's James, portrayed with extraordinary nuance by Luke Roberts, finds a different and equally valid interpretation: a man whose blankness is a performance, and whose performance is cracking. Every micro-expression in close-up cutscenes is doing work. It's the best performance in a game this year.</p>
${scoreBox("9.0", "great", "Essential — The remake Silent Hill deserved. Bloober Team has earned something rare: our trust.")}
<p>Silent Hill 2 Remake is not perfect. Some of the new puzzle designs are weaker than the originals, and the expanded runtime — roughly 20 hours versus the original's 8 — contains some sections that feel padded. But these are minor complaints against a backdrop of consistent excellence. This is the horror game of the year, and one of the most thoughtful remakes in gaming history.</p>`,
  },
];

const FORUM_POSTS = [
  {
    title: "What's your GOTY pick so far?",
    body: "Torn between Astro Bot and Black Myth — drop your picks!",
    author: "GamerX99",
    time: "1h ago",
    replies: 47,
    likes: 231,
    cat: "General",
  },
  {
    title: "Are battle passes still worth it in 2025?",
    body: "With so many games running premium content tracks, I'm genuinely questioning whether the model benefits players at all.",
    author: "SkepticalGamer",
    time: "3h ago",
    replies: 89,
    likes: 445,
    cat: "Industry",
  },
  {
    title: "Best gaming headset under ₹5,000?",
    body: "Looking to upgrade. Any solid recommendations for the Indian market?",
    author: "Mumbai_Gamer",
    time: "6h ago",
    replies: 34,
    likes: 112,
    cat: "Hardware",
  },
  {
    title: "T1 vs Vitality — who wins Worlds 2025?",
    body: "I think Faker still has the hunger but the European meta has genuinely improved.",
    author: "EsportsFan",
    time: "12h ago",
    replies: 156,
    likes: 892,
    cat: "Esports",
  },
  {
    title: "Why does GTA VI keep getting pushed back?",
    body: "At this point I'll believe it when I see it. Rockstar needs to show something concrete.",
    author: "WaitingForGTA",
    time: "1d ago",
    replies: 203,
    likes: 1247,
    cat: "Industry",
  },
];

const TICKER = [
  ["BREAKING", "GTA VI confirmed for October 2025 release"],
  ["ESPORTS", "T1 defeats G2 3-0 in Worlds Semifinals"],
  ["UPDATE", "Fortnite x Marvel crossover is now live"],
  ["REVIEW", "Astro Bot scores 98 on Metacritic"],
  ["RECORD", "Steam hits 40M concurrent users"],
  ["REVEAL", "Nintendo Switch 2 pre-orders open globally"],
  ["PATCH", "Valorant 8.0 introduces new agent: Ember"],
  ["DEAL", "PS Plus adds 12 new games this month"],
];

const AVATARS = [
  "🦊",
  "🐺",
  "🦁",
  "🐯",
  "🦅",
  "🐉",
  "🤖",
  "👾",
  "🎭",
  "🌟",
  "⚡",
  "🔥",
];

// ── NAV ──
function goPage(id, btn) {
  document
    .querySelectorAll(".page")
    .forEach((p) => p.classList.remove("active"));
  document
    .querySelectorAll(".nav-link")
    .forEach((b) => b.classList.remove("active"));
  document.getElementById("page-" + id).classList.add("active");
  // Don't highlight any nav btn for article page — keep the source page highlighted
  if (btn) btn.classList.add("active");
  if (id === "play") setTimeout(initPlayLE, 100);
  if (id !== "article") window.scrollTo({ top: 0, behavior: "smooth" });
}

// ── TICKER ──
document.getElementById("ticker").innerHTML = [...TICKER, ...TICKER]
  .map(([t, m]) => `<span><b>${t}:</b> ${m}</span>`)
  .join("");

// ── CARDS ──
function pill(cat) {
  return `<span class="cat-pill ${cat}">${cat}</span>`;
}

function articleCard(a) {
  return `<div class="article-card" data-cat="${a.cat}" onclick="openArticle(${a.id})">
    <div>
      <div class="ac-meta">${pill(a.cat)}${a.premium ? pill("premium") : ""}</div>
      <div class="ac-title">${a.title}</div>
      <div class="ac-dek">${a.dek}</div>
      <div class="byline" style="margin-top:0.35rem"><strong>${a.author}</strong> · ${a.time} · ${a.read}</div>
    </div>
    <div class="ac-thumb"><div class="art-cover ${a.art}"><span class="art-cover-emoji">${a.emoji}</span></div></div>
  </div>`;
}

function wideCard(a) {
  return `<div class="wide-card" onclick="openArticle(${a.id})">
    <div class="wc-thumb"><div class="art-cover ${a.art}"><span class="art-cover-emoji lg">${a.emoji}</span></div></div>
    <div class="wc-body">${pill(a.cat)}<div class="wc-title">${a.title}</div><div class="wc-dek">${a.dek}</div><div class="byline" style="margin-top:0.5rem">${a.author} · ${a.time}</div></div>
  </div>`;
}

// ── OPEN ARTICLE ──
let _prevPage = "home";

function openArticle(id) {
  const a = ARTICLES.find((x) => x.id === id);
  if (!a) return;

  // Track which page we came from
  const activePage = document.querySelector(".page.active");
  _prevPage = activePage ? activePage.id.replace("page-", "") : "home";

  // Banner
  document.getElementById("articleHeroBanner").innerHTML =
    `<div class="art-cover ${a.art}" style="width:100%;height:100%"><span class="art-cover-emoji" style="font-size:8rem">${a.emoji}</span></div>`;

  // Header
  document.getElementById("articleCats").innerHTML =
    pill(a.cat) +
    (a.premium ? pill("premium") : "") +
    (a.score ? `<span class="cat-pill reviews">Score: ${a.score}</span>` : "");
  document.getElementById("articleTitle").textContent = a.title;
  document.getElementById("articleDek").textContent = a.dek;
  document.getElementById("articleAvatar").textContent = a.authorEmoji || "✍️";
  document.getElementById("articleAuthor").textContent = a.author;
  document.getElementById("articleMeta").textContent =
    `${a.time} · ${a.read} · ${a.cat.charAt(0).toUpperCase() + a.cat.slice(1)}`;

  // Body
  document.getElementById("articleBody").innerHTML = a.body;

  // Tags
  document.getElementById("articleTags").innerHTML = (a.tags || [])
    .map((t) => `<span class="tag-chip">${t}</span>`)
    .join("");

  // Related
  const related = ARTICLES.filter(
    (x) => x.id !== id && (x.cat === a.cat || Math.random() > 0.5),
  ).slice(0, 4);
  document.getElementById("relatedGrid").innerHTML = related
    .map(
      (r) => `
    <div class="related-card" onclick="openArticle(${r.id})">
      <div class="rc-thumb"><div class="art-cover ${r.art}" style="height:100%"><span class="art-cover-emoji" style="font-size:1.6rem">${r.emoji}</span></div></div>
      <div class="rc-body"><div class="rc-title">${r.title}</div><div class="rc-meta">${r.author} · ${r.time}</div></div>
    </div>`,
    )
    .join("");

  // Back button
  document.getElementById("articleBackBtn").onclick = () =>
    goPage(_prevPage, document.querySelector(`[onclick*="${_prevPage}"]`));

  // Navigate
  goPage("article", null);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ── HOME ──
document.getElementById("homeArticles").innerHTML = ARTICLES.slice(0, 6)
  .map(articleCard)
  .join("");
const trend = ARTICLES.filter((a) => a.cat === "trending").concat(
  ARTICLES.slice(0, 3),
);
document.getElementById("trendingList").innerHTML = trend
  .slice(0, 5)
  .map(
    (a, i) => `
  <div class="sli" onclick="openArticle(${a.id})"><span class="sli-num">${i + 1}</span><span class="sli-title">${a.title}</span></div>`,
  )
  .join("");
const revs = ARTICLES.filter((a) => a.score);
document.getElementById("reviewScores").innerHTML = revs
  .slice(0, 4)
  .map(
    (a) => `
  <div class="sli" style="align-items:center" onclick="openArticle(${a.id})">
    <div class="review-score ${a.scoreClass || ""}">${a.score}</div>
    <span class="sli-title" style="margin:0">${a.title}</span>
  </div>`,
  )
  .join("");
document.getElementById("esportsGrid").innerHTML = ARTICLES.filter(
  (a) => a.cat === "esports",
)
  .concat(ARTICLES.slice(4, 6))
  .slice(0, 3)
  .map(wideCard)
  .join("");
document.getElementById("reviewsGrid").innerHTML = ARTICLES.filter(
  (a) => a.cat === "reviews",
)
  .slice(0, 3)
  .map(wideCard)
  .join("");

// ── NEWS ──
function renderNews(cat = "all") {
  const data = cat === "all" ? ARTICLES : ARTICLES.filter((a) => a.cat === cat);
  document.getElementById("newsFeed").innerHTML = data
    .map(articleCard)
    .join("");
  const shuffled = [...ARTICLES].sort(() => Math.random() - 0.5).slice(0, 5);
  document.getElementById("mostRead").innerHTML = shuffled
    .map(
      (a, i) => `
    <div class="sli" onclick="openArticle(${a.id})"><span class="sli-num">${i + 1}</span><span class="sli-title">${a.title}</span></div>`,
    )
    .join("");
}
renderNews();
function filterNews(cat, btn) {
  document
    .querySelectorAll(".cfb")
    .forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  renderNews(cat);
}

// ── FORUM ──
document.getElementById("forumThreads").innerHTML = FORUM_POSTS.map(
  (p) => `
  <div class="fthread" onclick="showToast('FORUM','${esc(p.title)}')">
    <div class="ft-header"><span class="cat-pill default">${p.cat}</span><div class="ft-meta">${p.author} · ${p.time}</div></div>
    <div class="ft-title">${p.title}</div>
    <div class="ft-body">${p.body}</div>
    <div class="ft-foot"><span class="ft-stat"><strong>${p.replies}</strong> replies</span><span class="ft-stat"><strong>${p.likes}</strong> likes</span></div>
  </div>`,
).join("");
document.getElementById("activeTopics").innerHTML = FORUM_POSTS.map(
  (p) => `
  <div class="sli" onclick="showToast('FORUM','${esc(p.title)}')"><span class="sli-title">${p.title}</span></div>`,
).join("");

// ═══════════════
// GAMES
// ═══════════════
function switchGame(id, el) {
  document
    .querySelectorAll(".game-panel")
    .forEach((p) => p.classList.remove("active"));
  document
    .querySelectorAll(".gsc")
    .forEach((c) => c.classList.remove("active"));
  document.getElementById("panel-" + id).classList.add("active");
  el.classList.add("active");
}

// TTT
let tttState = Array(9).fill(""),
  tttTurn = "X",
  tttOn = true,
  tttSc = { X: 0, O: 0, D: 0 };
const WINS = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function initTTT() {
  document.getElementById("tttGrid").innerHTML = "";
  tttState = Array(9).fill("");
  tttTurn = "X";
  tttOn = true;
  setTTTSt("Player X's Turn");
  for (let i = 0; i < 9; i++) {
    const c = document.createElement("div");
    c.className = "ttt-cell";
    c.onclick = () => tttClick(i);
    document.getElementById("tttGrid").appendChild(c);
  }
}
function setTTTSt(msg, col) {
  document.getElementById("tttStatus").textContent = msg;
  document.getElementById("tttDot").style.background = col || "var(--red)";
}
function tttClick(i) {
  if (!tttOn || tttState[i]) return;
  tttState[i] = tttTurn;
  const cells = document.querySelectorAll(".ttt-cell");
  cells[i].textContent = tttTurn;
  cells[i].classList.add(tttTurn, "taken");
  const win = WINS.find(
    ([a, b, c]) =>
      tttState[a] && tttState[a] === tttState[b] && tttState[b] === tttState[c],
  );
  if (win) {
    tttOn = false;
    win.forEach((idx) => cells[idx].classList.add("win-cell"));
    tttSc[tttTurn]++;
    updateTTTSc();
    setTTTSt(
      `Player ${tttTurn} wins! 🎉`,
      tttTurn === "X" ? "var(--red)" : "#1a4a8a",
    );
    showToast("GAME OVER", `Player ${tttTurn} wins this round!`);
  } else if (tttState.every((v) => v)) {
    tttOn = false;
    tttSc.D++;
    updateTTTSc();
    setTTTSt("Draw!", "var(--gold)");
  } else {
    tttTurn = tttTurn === "X" ? "O" : "X";
    setTTTSt(
      `Player ${tttTurn}'s Turn`,
      tttTurn === "X" ? "var(--red)" : "#1a4a8a",
    );
  }
}
function updateTTTSc() {
  document.getElementById("sX").textContent = tttSc.X;
  document.getElementById("sO").textContent = tttSc.O;
  document.getElementById("sD").textContent = tttSc.D;
}
function resetTTT() {
  initTTT();
}

// Reaction
let rState = "idle",
  rTimer = null,
  rStart = 0,
  rTimes = [];
function handleReaction() {
  if (rState === "idle" || rState === "result" || rState === "toosoon")
    startR();
  else if (rState === "waiting") tooSoon();
  else if (rState === "go") recordR();
}
function startR() {
  clearTimeout(rTimer);
  rState = "waiting";
  setRPad("waiting", "🔴", "Wait for green...", "Get ready");
  document.getElementById("rTime").style.display = "none";
  rTimer = setTimeout(
    () => {
      rState = "go";
      setRPad("go", "🟢", "CLICK NOW!", "");
      rStart = performance.now();
    },
    1500 + Math.random() * 3500,
  );
}
function tooSoon() {
  clearTimeout(rTimer);
  rState = "toosoon";
  setRPad("toosoon", "⚠️", "Too early!", "Click to try again");
}
function recordR() {
  const ms = Math.round(performance.now() - rStart);
  rState = "result";
  const el = document.getElementById("rTime");
  el.style.display = "block";
  el.textContent = ms + "ms";
  setRPad("result", "⚡", "Your time:", "Click to go again");
  rTimes.push(ms);
  updateRStats();
  const pill = document.createElement("div");
  pill.className = "rpill" + (ms === Math.min(...rTimes) ? " best" : "");
  pill.textContent = ms + "ms";
  document.getElementById("rHist").prepend(pill);
  if (document.getElementById("rHist").children.length > 8)
    document.getElementById("rHist").lastChild.remove();
}
function setRPad(cls, icon, msg, sub) {
  document.getElementById("rPad").className = "rpad " + cls;
  document.getElementById("rIcon").textContent = icon;
  document.getElementById("rMsg").textContent = msg;
  document.getElementById("rSub").textContent = sub;
}
function updateRStats() {
  document.getElementById("rBest").textContent = Math.min(...rTimes);
  document.getElementById("rAvg").textContent = Math.round(
    rTimes.reduce((a, b) => a + b, 0) / rTimes.length,
  );
  document.getElementById("rAtt").textContent = rTimes.length;
}
function submitReactionScore() {
  if (!rTimes.length) {
    showToast("NOT YET", "Complete a reaction test first!");
    return;
  }
  submitScore("Reaction Test", Math.max(0, 1000 - Math.min(...rTimes)));
}

// Memory
const MEM_EMOJIS = ["🎮", "🕹️", "👾", "🎯", "⚔️", "🏆", "🚀", "💎"];
let mF = [],
  mM = 0,
  mMv = 0,
  mSec = 0,
  mLock = false,
  mDone = false,
  mInt = null;
function initMemory() {
  clearInterval(mInt);
  mF = [];
  mM = 0;
  mMv = 0;
  mSec = 0;
  mLock = false;
  mDone = false;
  document.getElementById("mMoves").textContent = "0";
  document.getElementById("mMatches").textContent = "0";
  document.getElementById("mTime").textContent = "0s";
  const pairs = [...MEM_EMOJIS, ...MEM_EMOJIS];
  for (let i = pairs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
  }
  const board = document.getElementById("mBoard");
  board.innerHTML = "";
  pairs.forEach((em) => {
    const c = document.createElement("div");
    c.className = "mem-card";
    c.innerHTML = `<div class="back">❓</div><div class="front">${em}</div>`;
    c.dataset.em = em;
    c.onclick = () => flipMem(c, em);
    board.appendChild(c);
  });
  mInt = setInterval(() => {
    if (!mDone) {
      mSec++;
      document.getElementById("mTime").textContent = mSec + "s";
    }
  }, 1000);
}
function flipMem(card, em) {
  if (
    mLock ||
    card.classList.contains("flipped") ||
    card.classList.contains("matched")
  )
    return;
  card.classList.add("flipped");
  mF.push({ card, em });
  if (mF.length === 2) {
    mMv++;
    document.getElementById("mMoves").textContent = mMv;
    mLock = true;
    const [a, b] = mF;
    if (a.em === b.em) {
      a.card.classList.replace("flipped", "matched");
      b.card.classList.replace("flipped", "matched");
      mM++;
      document.getElementById("mMatches").textContent = mM;
      mF = [];
      mLock = false;
      if (mM === 8) {
        mDone = true;
        clearInterval(mInt);
        showToast("COMPLETE!", `Done in ${mMv} moves & ${mSec}s!`);
      }
    } else {
      setTimeout(() => {
        a.card.classList.remove("flipped");
        b.card.classList.remove("flipped");
        mF = [];
        mLock = false;
      }, 900);
    }
  }
}
function submitMemoryScore() {
  if (!mDone) {
    showToast("NOT YET", "Complete the board first!");
    return;
  }
  submitScore("Memory Match", Math.max(0, 10000 - mMv * 100 - mSec * 20));
}

// ═══════════════
// LEADERBOARD
// ═══════════════
let lbData = [],
  lbF = "all";
function loadLB() {
  try {
    lbData = JSON.parse(localStorage.getItem("nexusgg_lb3") || "[]");
  } catch {
    lbData = [];
  }
  if (!lbData.length) {
    lbData = [
      {
        name: "DragonSlayer",
        game: "Tic Tac Toe",
        score: 500,
        date: "2025-03-01",
        avatar: "🐉",
      },
      {
        name: "NightOwl99",
        game: "Reaction Test",
        score: 847,
        date: "2025-03-02",
        avatar: "🦅",
      },
      {
        name: "PixelWizard",
        game: "Memory Match",
        score: 9200,
        date: "2025-03-03",
        avatar: "🤖",
      },
      {
        name: "ProGamer_IN",
        game: "Tic Tac Toe",
        score: 400,
        date: "2025-03-04",
        avatar: "🦁",
      },
      {
        name: "QuickFingers",
        game: "Reaction Test",
        score: 791,
        date: "2025-03-01",
        avatar: "🔥",
      },
      {
        name: "MemoryMaster",
        game: "Memory Match",
        score: 8750,
        date: "2025-03-02",
        avatar: "🌟",
      },
    ];
    saveLB();
  }
  renderLB();
}
function saveLB() {
  try {
    localStorage.setItem("nexusgg_lb3", JSON.stringify(lbData));
  } catch {}
}
function renderLB() {
  let data = lbF === "all" ? [...lbData] : lbData.filter((e) => e.game === lbF);
  data.sort((a, b) => b.score - a.score);
  const body = document.getElementById("lbBody");
  if (!data.length) {
    body.innerHTML =
      '<tr><td colspan="5" class="lb-empty">No scores yet.</td></tr>';
    return;
  }
  body.innerHTML = data
    .map((e, i) => {
      const rc = i === 0 ? "r1" : i === 1 ? "r2" : i === 2 ? "r3" : "rx";
      const rs = i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`;
      return `<tr><td class="lbr ${rc}">${rs}</td>
      <td><div class="lbp"><div class="lbav">${e.avatar}</div><div class="lbpname">${esc(e.name)}</div></div></td>
      <td><span class="lbchip">${esc(e.game)}</span></td>
      <td><span class="lbscore">${e.score.toLocaleString()}</span></td>
      <td style="color:var(--muted);font-size:0.78rem">${e.date}</td></tr>`;
    })
    .join("");
}
function filterLB(game, btn) {
  lbF = game;
  document
    .querySelectorAll(".lbt")
    .forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  renderLB();
}
function addManualScore() {
  const name = document.getElementById("lbName").value.trim(),
    game = document.getElementById("lbGame").value,
    score = parseInt(document.getElementById("lbScoreInput").value);
  if (!name) {
    showToast("ERROR", "Please enter your name.");
    return;
  }
  if (isNaN(score) || score < 0) {
    showToast("ERROR", "Enter a valid score.");
    return;
  }
  lbData.push({
    name,
    game,
    score,
    date: new Date().toISOString().split("T")[0],
    avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],
  });
  saveLB();
  renderLB();
  document.getElementById("lbName").value = "";
  document.getElementById("lbScoreInput").value = "";
  showToast("SAVED", `${name} added with ${score.toLocaleString()} pts`);
}
function submitScore(game, score) {
  const name = (prompt("Enter your name for the leaderboard:") || "").trim();
  if (!name) return;
  lbData.push({
    name,
    game,
    score,
    date: new Date().toISOString().split("T")[0],
    avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)],
  });
  saveLB();
  showToast(
    "SCORE SAVED",
    `${name}: ${score.toLocaleString()} pts — check the leaderboard!`,
  );
}

// ── TOAST ──
let _tt;
function showToast(title, msg) {
  clearTimeout(_tt);
  document.getElementById("toastTitle").textContent = title;
  document.getElementById("toastMsg").textContent = msg;
  document.getElementById("toast").classList.add("show");
  _tt = setTimeout(
    () => document.getElementById("toast").classList.remove("show"),
    3200,
  );
}

function esc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── INIT ──
initTTT();
initMemory();
loadLB();