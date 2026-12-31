// A black pearl in dark water, drawn by one fragment shader. The light behind the pearl follows the
// level, and every beat sends a ring over the water.
const RINGS = 6
const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'
const FRAGMENT = `precision highp float;
uniform vec2 size;uniform float time,glow;uniform vec2 rings[${RINGS}]; // age in seconds, strength
const vec3 C=vec3(0.,.80,0.); // a sphere of radius 1, a little under water
float hash(vec3 q){return fract(sin(dot(q,vec3(127.1,311.7,74.7)))*43758.5453);}
float noise(vec3 q){vec3 i=floor(q),f=fract(q);f=f*f*(3.-2.*f);
 return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
 mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float hit(vec3 o,vec3 d){o-=C;float b=dot(o,d),h=b*b-dot(o,o)+1.;return h<0.?-1.:-b-sqrt(h);}
vec3 sky(vec3 o,vec3 d){
 float y=max(d.y,0.);
 vec3 c=mix(vec3(.088,.093,.103),vec3(.022,.024,.029),smoothstep(0.,.19,y));
 c=mix(c,vec3(.0095,.0105,.0130),smoothstep(.10,.42,y));
 vec3 to=C-o;float along=dot(to,d),off=length(to-d*along);
 if(along>0.)c+=vec3(.70,.74,.78)*(exp(-max(off-1.,0.)*3.6)*(.085+.26*glow)+exp(-max(off-1.,0.)*1.05)*(.035+.05*glow));
 return c;}
vec3 pearl(vec3 n,vec3 d){
 float z=clamp(dot(n,-d),0.,1.),rim=pow(1.-z,2.5);
 float veil=noise(n*2.1+time*.03)*.6+noise(n*4.7+7.-time*.02)*.4,o=z+.32*(veil-.5);
 vec3 tint=mix(vec3(.47,.38,.44),vec3(.36,.38,.43),smoothstep(.10,.45,o)); // rose, graphite, green, silver
 tint=mix(tint,vec3(.33,.43,.41),smoothstep(.42,.80,o));
 tint=mix(tint,vec3(.47,.48,.46),smoothstep(.84,1.,o)*.6);
 vec3 lamp=normalize(vec3(-.46,.64,.62));float key=max(dot(n,lamp),0.),s=max(dot(n,normalize(lamp-d)),0.);
 vec3 c=tint*(.034+.40*pow(key,1.8))+tint*pow(s,20.)*.75+vec3(1.)*smoothstep(.9925,.9985,s)*.72+vec3(.9)*pow(s,300.)*.25;
 c+=mix(tint*1.7,vec3(.86,.89,.92),.45)*rim*(.40+.75*glow)*smoothstep(-.95,.6,n.y);
 return c*mix(.35,1.,smoothstep(-.85,.05,n.y));}
void main(){
 vec2 q=(gl_FragCoord.xy-size*vec2(.5,.575))*2./min(size.y,size.x*1.2);
 vec3 o=vec3(0.,.34,6.4),d=normalize(vec3(q,-1.98)),c;
 float t=hit(o,d);vec3 p=o+d*t;
 if(t>0.&&p.y>0.)c=pearl(p-C,d);
 else if(d.y>=0.)c=sky(o,d);
 else{
  t=-o.y/d.y;p=o+d*t;
  float r=length(p.xz),wave=0.;
  for(int i=0;i<${RINGS};i++){float x=r-.60-rings[i].x*1.25;wave+=rings[i].y*exp(-x*x*6.)*sin(x*8.)*exp(-rings[i].x*.5);}
  vec2 tilt=p.xz/r*wave/(1.+.30*r);
  tilt+=vec2(sin(p.x*1.7+p.z*2.3+time*.6)+.6*sin(p.x*4.1-p.z*3.1-time*.8),sin(p.z*3.3-p.x*1.1+time*.7)+.6*sin(p.z*6.1+p.x*2.7+time*.9))*.0055;
  tilt/=1.+.012*t*t;
  vec3 n=normalize(vec3(-tilt.x,1.,-tilt.y)),m=reflect(d,n);m.y=abs(m.y)+.001;
  float f=.025+.975*pow(1.-clamp(dot(-d,n),0.,1.),5.),back=hit(p,m);
  c=mix(vec3(.0050,.0056,.0072),back>0.?pearl(p+m*back-C,m):sky(p,m),f);
  c=mix(c,vec3(.088,.093,.103),smoothstep(14.,70.,t)*.8);
  c*=mix(.55,1.,smoothstep(.60,.72,r)); // the shade where the pearl touches the water
  c*=mix(.22,1.,smoothstep(-.60,-.30,q.y)); // quiet behind the number
 }
 c+=(hash(vec3(gl_FragCoord.xy,1.))-.5)*.008;
 gl_FragColor=vec4(pow(max(c,0.),vec3(.86)),1.);}`

export function scene(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' })
  const nothing = { feed() {}, show() {} }
  if (!gl) return nothing
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.error(gl.getShaderInfoLog(shader)); return nothing }
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const at = Object.fromEntries(['size', 'time', 'glow', 'rings'].map(name => [name, gl.getUniformLocation(program, name)]))

  const calm = matchMedia('(prefers-reduced-motion: reduce)'), rings = Array.from({ length: RINGS }, () => ({ at: -99, strength: 0 }))
  let on = false, next = 0, last = 0, glow = 0, level = 0, mean = 0, heard = -99, quality = 1, slow = 0
  const ring = (now, strength) => { rings[next++ % RINGS] = { at: now, strength } }
  function draw(ms) {
    if (!on) return
    requestAnimationFrame(draw)
    const gap = ms - last
    if (gap < (calm.matches ? 250 : 15)) return
    last = ms
    // A weak graphics chip gets fewer pixels instead of a slow page.
    slow = gap > 26 && gap < 200 ? slow + 1 : Math.max(0, slow - 1)
    if (slow > 40 && quality > 0.5) { quality -= 0.25; slow = 0 }
    const scale = Math.min(devicePixelRatio, 1.5) * quality, w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale), now = ms / 1000
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    if (now - heard > 1.5) {
      level = 0
      if (!calm.matches && now - Math.max(...rings.map(r => r.at)) > 3.6) ring(now, 0.05)
    }
    glow += (level - glow) * 0.14
    gl.viewport(0, 0, w, h)
    gl.uniform2f(at.size, w, h)
    gl.uniform1f(at.time, now % 3600)
    gl.uniform1f(at.glow, glow)
    gl.uniform2fv(at.rings, rings.flatMap(r => [Math.min(99, now - r.at), r.strength]))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  return {
    // level: 0..1, bass: the current boost as a share of the largest one
    feed(value, bass) {
      const now = performance.now() / 1000
      if (value > 0) heard = now
      if (!calm.matches && value - mean > 0.05 && now - Math.max(...rings.map(r => r.at)) > 0.28) ring(now, 0.06 + 0.16 * bass)
      mean += (value - mean) * 0.25
      level = value
    },
    show(yes) {
      if (yes && !on) { on = true; requestAnimationFrame(draw) }
      on = yes
    },
  }
}
