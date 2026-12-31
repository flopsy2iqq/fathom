// The name of the project standing in dark water, with a black pearl for its letter o. One fragment
// shader draws it all. The pearl and the letters sink as the page scrolls, the light behind the pearl
// grows while Fathom starts, and rings cross the water.
const RINGS = 6
const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}'
const FRAGMENT = `precision highp float;
uniform vec2 size;uniform float time,glow,sunk,wide;uniform vec3 word; // left edge, units across the texture, pearl's place
uniform sampler2D letters;uniform vec2 rings[${RINGS}]; // age in seconds, strength
vec3 C; // the middle of a sphere of radius 1, a little under water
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
float ink(vec2 p){vec2 u=vec2((p.x-word.x)/word.y,(p.y+.12+sunk*2.6)/word.y*4.);
 return u.x<0.||u.x>1.||u.y<.012||u.y>.99?0.:texture2D(letters,u).a;}
// Letters stand in the plane z = 0 and catch the lamp on their upper left edges.
vec4 name(vec3 o,vec3 d){
 float t=-o.z/d.z;vec3 p=o+d*t;if(wide<.5||t<=0.||p.y<0.)return vec4(0.);
 float a=ink(p.xy),edge=clamp(a-ink(p.xy+vec2(-.022,.022)),0.,1.),y=p.y+sunk*2.6,near=exp(-abs(length(p.xy-C.xy)-1.)*1.5);
 vec3 c=vec3(.80,.84,.88)*(.030+.150*smoothstep(-.1,2.2,y)+near*(.05+.30*glow))+vec3(.9)*edge*(.10+.42*smoothstep(0.,2.,y));
 return vec4(c,a);}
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
 vec2 q=(gl_FragCoord.xy-size*vec2(.5,wide>.5?.65:.68))*2./min(size.y,size.x*(wide>.5?.53:1.2));
 C=vec3(word.z,.80-sunk*2.6,0.);
 vec3 o=vec3(0.,.34,6.4),d=normalize(vec3(q,-1.98)),c;
 float t=hit(o,d);vec3 p=o+d*t;
 vec4 w=name(o,d);
 if(t>0.&&p.y>0.)c=pearl(p-C,d);
 else if(d.y>=0.)c=mix(sky(o,d),w.rgb,w.a);
 else{
  t=-o.y/d.y;p=o+d*t;
  vec2 from=p.xz-C.xz;float r=length(from),touch=sqrt(max(0.,1.-C.y*C.y)),wave=0.;
  for(int i=0;i<${RINGS};i++){float x=r-touch-rings[i].x*1.25;wave+=rings[i].y*exp(-x*x*6.)*sin(x*8.)*exp(-rings[i].x*.5);}
  vec2 tilt=from/r*wave/(1.+.30*r);
  tilt+=vec2(sin(p.x*1.7+p.z*2.3+time*.6)+.6*sin(p.x*4.1-p.z*3.1-time*.8),sin(p.z*3.3-p.x*1.1+time*.7)+.6*sin(p.z*6.1+p.x*2.7+time*.9))*.0055;
  tilt/=1.+.012*t*t;
  vec3 n=normalize(vec3(-tilt.x,1.,-tilt.y)),m=reflect(d,n);m.y=abs(m.y)+.001;
  float f=.025+.975*pow(1.-clamp(dot(-d,n),0.,1.),5.),back=hit(p,m);
  vec4 v=name(p,m);
  c=mix(vec3(.0050,.0056,.0072),back>0.?pearl(p+m*back-C,m):mix(sky(p,m),v.rgb,v.a),f);
  c=mix(c,vec3(.088,.093,.103),smoothstep(14.,70.,t)*.8);
  c*=mix(1.,mix(.55,1.,smoothstep(touch,touch+.12,r)),step(-1.,C.y)); // the shade where the pearl touches the water
  c*=mix(.30,1.,smoothstep(-1.15,-.45,q.y)); // quiet behind the text
  if(p.z<0.)c=mix(c,w.rgb,w.a); // letters in front of the far water
 }
 c*=1.-.62*smoothstep(.1,1.,sunk);
 c+=(hash(vec3(gl_FragCoord.xy,1.))-.5)*.008;
 gl_FragColor=vec4(pow(max(c,0.),vec3(.86)),1.);}`

export function scene(canvas) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' })
  const nothing = { drawn: false, light() {}, dive() {}, show() {} }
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
  const at = Object.fromEntries(['size', 'time', 'glow', 'rings', 'sunk', 'wide', 'word', 'letters'].map(name => [name, gl.getUniformLocation(program, name)]))

  // "Fath" and "m" with room for the pearl between them. EM is the letter size in texture pixels,
  // UNIT the number of those pixels per unit of the scene.
  const EM = 500, UNIT = 165, GAP = 2.34 * UNIT
  let word = null
  function write() {
    const paper = document.createElement('canvas'), pen = paper.getContext('2d')
    Object.assign(paper, { width: 2048, height: 512 })
    pen.font = `400 ${EM}px Sofia, 'Segoe UI', sans-serif`
    const start = pen.measureText('Fath').width, end = pen.measureText('m').width, all = start + GAP + end, left = (2048 - all) / 2
    pen.fillText('Fath', left, 506)
    pen.fillText('m', left + start + GAP, 506)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paper)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    for (const way of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, way, gl.CLAMP_TO_EDGE)
    word = [-1024 / UNIT, 2048 / UNIT, (left + start + GAP / 2 - 1024) / UNIT]
  }
  document.fonts.load(`400 ${EM}px Sofia`, 'Fathom').then(write, write)

  const calm = matchMedia('(prefers-reduced-motion: reduce)'), rings = Array.from({ length: RINGS }, () => ({ at: -99, strength: 0 }))
  // The pearl rises out of the water once, when the page opens.
  let on = false, next = 0, last = 0, glow = 0, level = 0, depth = 0, sunk = calm.matches ? 0 : 0.8, quality = 1, slow = 0
  const ring = (now, strength) => { rings[next++ % RINGS] = { at: now, strength } }
  function draw(ms) {
    if (!on) return
    requestAnimationFrame(draw)
    if (!word) return
    const gap = ms - last
    if (gap < (calm.matches || depth === 1 && sunk > 0.98 ? 250 : 15)) return // under the text, a few frames are enough
    last = ms
    // A weak graphics chip gets fewer pixels instead of a slow page.
    slow = gap > 26 && gap < 200 ? slow + 1 : Math.max(0, slow - 1)
    if (slow > 40 && quality > 0.5) { quality -= 0.25; slow = 0 }
    const scale = Math.min(devicePixelRatio, 1.5) * quality, w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale), now = ms / 1000
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h }
    if (!calm.matches && now - Math.max(...rings.map(r => r.at)) > (level ? 0.7 : 3.6)) ring(now, level ? 0.13 : 0.05)
    glow += (level - glow) * 0.14
    const pull = calm.matches ? depth - sunk : (depth - sunk) * (1 - Math.exp(-Math.min(gap, 50) / 260))
    sunk += pull
    if (Math.abs(pull) > 0.003 && now - Math.max(...rings.map(r => r.at)) > 0.4) ring(now, Math.min(0.3, 0.06 + 8 * Math.abs(pull)))
    gl.viewport(0, 0, w, h)
    gl.uniform2f(at.size, w, h)
    gl.uniform1f(at.time, now % 3600)
    gl.uniform1f(at.glow, glow)
    gl.uniform1f(at.sunk, sunk)
    const wide = canvas.clientWidth >= 760
    gl.uniform1f(at.wide, wide ? 1 : 0)
    gl.uniform3f(at.word, word[0], word[1], wide ? word[2] : 0)
    gl.uniform2fv(at.rings, rings.flatMap(r => [Math.min(99, now - r.at), r.strength]))
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }
  return {
    drawn: true,
    // 0: afloat, 1: under water
    dive(share) { depth = share },
    light(share) { level = share },
    show(yes) {
      if (yes && !on) { on = true; requestAnimationFrame(draw) }
      on = yes
    },
  }
}
