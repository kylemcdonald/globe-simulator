// Small preparation passes for the descent. The final image is in descent.frag.
export const quad = `
void main(){
  vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  gl_Position=vec4(p,0.,1.);
}`

// Tiling cellular and gradient noise. One slice of the volume per draw.
export const noise = `
uniform float slice;
out vec4 frag;
vec3 hash(ivec3 p,int period,int seed){
  uvec3 v=uvec3((p%period+period)%period)+uint(seed)*uvec3(131u,57u,241u);
  v=v*1664525u+1013904223u;
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;
  return vec3(v&0xffffu)/65535.;
}
float cells(vec3 p,int n,int seed){
  p*=float(n);ivec3 c=ivec3(floor(p));vec3 f=fract(p);float d=0.;
  for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
    ivec3 o=ivec3(x,y,z);vec3 v=vec3(o)+hash(c+o,n,seed)-f;d+=exp(-15.*dot(v,v));
  }
  // A smooth minimum rounds the creases between neighboring billows.
  return 1.-clamp(-log(d)/15.,0.,1.);
}
float gradient(vec3 p,int n,int seed){
  p*=float(n);ivec3 c=ivec3(floor(p));vec3 f=fract(p),u=f*f*f*(f*(f*6.-15.)+10.);float s=0.;
  for(int i=0;i<8;i++){
    ivec3 o=ivec3(i&1,(i>>1)&1,i>>2);vec3 w=mix(1.-u,u,vec3(o));
    s+=w.x*w.y*w.z*dot(hash(c+o,n,seed)*2.-1.,f-vec3(o));
  }
  return s;
}
void main(){
  vec3 p=vec3(gl_FragCoord.xy,slice+.5)/128.;
  float a=cells(p,4,1),b=cells(p,8,2),c=cells(p,16,3),d=cells(p,32,4);
  float g=0.,w=.5;
  for(int i=0;i<4;i++){g+=w*gradient(p,4<<i,9+i);w*=.5;}
  frag=vec4(a*.62+b*.27+c*.11,b*.6+c*.28+d*.12,.5+g*.75,.5+.75*(.6*gradient(p,8,31)+.4*gradient(p,16,32)));
}`

export const transmittance = `
out vec4 frag;
void main(){
  vec2 uv=gl_FragCoord.xy/vec2(512.,128.);
  float x=uv.x*2.-1.,mu=sign(x)*x*x,h=max(.0005,uv.y*uv.y*AIR);
  float dip=-sqrt(h*(2.*R+h))/(R+h);
  // A partly set Sun shines along the grazing path. The visible part of its
  // disk is a separate factor.
  float path=max(mu,dip);
  vec3 o=vec3(0.,h,0.),d=vec3(sqrt(1.-path*path),path,0.);
  float end=shell(o,d,AIR).y;
  vec3 depth=vec3(0.);
  float last=0.;
  for(int i=1;i<=160;i++){
    float t=end*sq(float(i)/160.),a=max(0.,altitude(o+d*.5*(t+last)));
    depth+=(rayleigh(a)+1.1*aerosol(a)+absorb(a))*(t-last);last=t;
  }
  frag=vec4(exp(-depth*vec3(1.,.95,.72))*smoothstep(-.0047,.0047,mu-dip),1.);
}`

// Isotropic higher orders of scattering, tabulated by altitude and solar height.
export const bounce = `
out vec4 frag;
void main(){
  vec2 uv=gl_FragCoord.xy/vec2(64.,32.);
  float x=uv.x*2.-1.,mu=sign(x)*x*x,h=max(.001,uv.y*uv.y*AIR);
  vec3 o=vec3(0.,h,0.),s=vec3(sqrt(max(0.,1.-mu*mu)),mu,0.),light=vec3(0.),gain=vec3(0.);
  for(int i=0;i<64;i++){
    float z=1.-(float(i)+.5)/32.,a=float(i)*2.399963,r=sqrt(1.-z*z);
    vec3 d=vec3(r*cos(a),z,r*sin(a));
    vec2 sea=shell(o,d,0.);bool hit=sea.x>0.&&sea.y>0.&&d.y<0.;
    float end=hit?sea.x:shell(o,d,AIR).y,last=0.;vec3 tr=vec3(1.);
    for(int j=1;j<=20;j++){
      float t=end*sq(float(j)/20.),dt=t-last;vec3 p=o+d*(t-.5*dt);last=t;
      float a=max(0.,altitude(p));vec3 k=rayleigh(a)+aerosol(a),e=k+absorb(a);
      vec3 step_=exp(-e*dt),part=tr*k*(1.-step_)/e;
      light+=part*solar(a,dot(zenith(p),s))/(4.*PI);gain+=part;tr*=step_;
    }
    if(hit)light+=tr*.06*max(0.,mu)*solar(0.,mu)/PI;
  }
  light/=64.;gain/=64.;
  frag=vec4(light/(1.-min(gain,.95)),1.);
}`

// Each cloud is a persistent dome in world space. Maps at every scale draw
// the same list, so a cloud keeps its place and form from orbit to the deck.
export const puffVertex = `
layout(location=0) in vec4 place; // x, z, radius, top
layout(location=1) in vec4 form;  // base, kind, strength, squash
uniform vec4 window;              // center, size, texel
uniform float grow;
out vec2 local;
flat out vec4 a;
flat out vec2 b;
void main(){
  float r=place.z,wide=max(r,.95*window.w);
  vec2 corner=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.;
  float shrink=min(1.,r/wide);
  float reach=grow>0.?r+grow*window.w+1.2:wide;
  local=corner*(grow>0.?1.:1.02);
  a=vec4(form.x,form.x+(place.w-form.x)*shrink,form.y,form.z*shrink*shrink);
  // Billows can lift a surface above its dome. Bound the full cascade so
  // that rays never skip a crown: 0.51, 0.61 and 0.58 of each amplitude.
  float size=max(0.,place.w-form.x);
  float lift=.51*min(1.25,.36*size)+.61*min(.34,.26*size)+.78*min(.11,.13*size);
  b=vec2(place.w+(grow>0.?lift*3.:0.),form.w);
  vec2 q=(place.xy+corner*reach*(grow>0.?1.:1.02)-window.xy)/window.z*2.;
  gl_Position=r<.3*window.w&&grow==0.?vec4(2.,2.,2.,1.):vec4(q,0.,1.);
}`
export const puffFragment = `
in vec2 local;
flat in vec4 a;
flat in vec2 b;
uniform float grow;
out vec4 frag;
void main(){
  frag=vec4(-1.,-30.,-30.,0.);
  if(grow>0.){frag=vec4(a.z<1.5?b.x:-1.,a.z>1.5?1.:0.,0.,0.);return;}
  float u=dot(local,local);
  if(u>=1.)discard;
  if(a.z<.5)frag.x=a.x+(a.y-a.x)*pow(1.-u,b.y);
  else if(a.z<1.5){
    // Anvils and shelves have their own base, a lens that thins outward.
    float s=sqrt(1.-u);frag.y=mix(a.x,b.x,.66+.34*s);frag.z=-mix(a.x+.66*(b.x-a.x),a.x,s);
  }else frag.w=a.w*sq(1.-u);
}`

// Slope of the cloud tops, used to turn height differences into distances.
export const slope = `
uniform sampler2DArray rawMap;
uniform float layer;
layout(location=0) out vec4 frag;
layout(location=1) out vec4 veil;
void main(){
  ivec3 p=ivec3(gl_FragCoord.xy,0);ivec2 m=textureSize(rawMap,0).xy-1;
  #define at(i,j) texelFetch(rawMap,ivec3(clamp(p.xy+ivec2(i,j),ivec2(0),m),p.z),0).x
  vec4 c=texelFetch(rawMap,p,0);
  vec2 g=vec2(at(2,0)+at(1,0)-at(-1,0)-at(-2,0),at(0,2)+at(0,1)-at(0,-1)-at(0,-2))/(6.*levels[int(layer)].w);
  frag=vec4(c.x-MIDDLE,1./sqrt(1.+dot(g,g)),c.y-MIDDLE,c.z);
  veil=vec4(c.w,0.,0.,1.);
}`

// Lowest sunlit altitude above each point. Every pass doubles the distance searched.
export const shade = `
uniform sampler2DArray previous;
uniform float layer,stride,first,final,reach;
uniform vec2 course;
out vec4 frag;
float rise(vec2 m,float d){
  // Solar elevation grows toward the subsolar point on a sphere.
  float e=asin(clamp(dot(sun,normalize(vec3(sin(m.x/R),cos(m.x/R)*cos(m.y/R),cos(m.x/R)*sin(m.y/R)))),-1.,1.));
  return d*tan(e+.5*d/R);
}
// Haze refills the shadows of distant banks once the viewer is among the clouds.
// The loss depends on distance alone, so near clouds keep their own shadows.
float loss(float d){return 14.*smoothstep(.45*reach,reach,d);}
vec2 shift(vec2 m,vec2 s,float d){return vec2(s.x-rise(m,d)-loss(s.y+d)+loss(s.y),s.y+d);}
// Keep the higher shadow. Its distance blends while two occluders trade places,
// so the penumbra and the haze never jump as the Sun moves.
vec2 farther(vec2 a,vec2 b){return vec2(max(a.x,b.x),mix(a.y,b.y,smoothstep(-.7,.7,b.x-a.x)));}
void main(){
  vec4 w=levels[int(layer)];
  float n=float(textureSize(previous,0).x);
  vec2 uv=gl_FragCoord.xy/n,m=w.xy+(uv-.5)*w.z;
  if(first>.5){vec4 f=textureLod(fieldMap,vec3(uv,layer),0.);frag=vec4(max(f.x,f.z)+MIDDLE,0.,0.,1.);return;}
  vec2 here=texelFetch(previous,ivec3(gl_FragCoord.xy,layer),0).xy;
  if(final>.5){
    // Occluders outside of this window come from the next larger one.
    if(int(layer)<LEVELS-1){
      vec2 q=(sign(course)*.5-(uv-.5))/(abs(course)+1.e-5)*sign(course);
      float d=min(q.x,q.y)*w.z;vec4 next=levels[int(layer)+1];
      vec2 far=(m+course*d-next.xy)/next.z+.5;
      if(max(abs(far.x-.5),abs(far.y-.5))<.5){
        vec2 s=textureLod(shadeMap,vec3(far,layer+1.),0.).xy;s=shift(m,s,d);
        here=farther(here,s);
      }
    }
  }else{
    float d=stride*w.z/n;vec2 at_=uv+course*stride/n;
    if(max(abs(at_.x-.5),abs(at_.y-.5))<.5){
      vec2 s=textureLod(previous,vec3(at_,layer),0.).xy;s=shift(m,s,d);
      here=farther(here,s);
    }
  }
  frag=vec4(here,0.,1.);
}`

// Three tiling wave patches. Alpha keeps the second moment of slope so waves
// smaller than a pixel become roughness as the mip chain averages them.
export const waves = `
uniform float time;
layout(location=0) out vec4 o0;
layout(location=1) out vec4 o1;
layout(location=2) out vec4 o2;
float rnd(float n){return fract(sin(n*91.345)*47453.5453);}
vec4 patch_(float size,float low,float high,float steep,float seed,float spread){
  vec2 p=gl_FragCoord.xy/512.*size;vec4 s=vec4(0.);
  for(int i=0;i<44;i++){
    float f=float(i),a=rnd(f+seed),c=rnd(f*1.7+seed+3.1),d=rnd(f*2.3+seed+7.7);
    float k=low*pow(high/low,(f+a)/44.),angle=-1.18+spread*(c+d-1.)*1.5;
    vec2 q=round(vec2(cos(angle),sin(angle))*k*size/(2.*PI));
    if(dot(q,q)<.5)q=vec2(1.,-1.);
    q*=2.*PI/size;k=length(q);
    float amp=steep/k,phase=dot(q,p)-sqrt(9.81*k)*time+a*40.;
    // Crests are narrower than troughs.
    float e=exp(1.3*(sin(phase)-1.));
    s.x+=amp*(e-.42);s.yz+=q*amp*1.3*e*cos(phase);
  }
  s.w=dot(s.yz,s.yz);return s;
}
void main(){
  o0=patch_(1024.,.028,.2,.019,1.,.62);
  o1=patch_(149.,.2,1.7,.030,20.,.95);
  o2=patch_(19.7,1.7,15.,.030,50.,1.5);
}`
