// Preparation passes. They turn the control maps into clouds, shadows, sky tables
// and waves for any place on the globe. The final image is in earth.frag.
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

// Every point of the globe has a cell in a grid through space. Cells that cross sea
// level hold one candidate cloud each, so clouds have fixed places without a list,
// a seam or crowding at the poles.
const lattice = `
vec3 rnd3(ivec3 p,uint seed){
  uvec3 v=uvec3(p+1048576)+seed*uvec3(131u,57u,241u);
  v=v*1664525u+1013904223u;
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;v^=v>>16u;
  v.x+=v.y*v.z;v.y+=v.z*v.x;v.z+=v.x*v.y;
  return vec3(v&0xffffu)/65535.;
}
// Candidate direction of a cell, or false when it belongs to no surface point.
bool resident(ivec3 cell,float size,uint seed,out vec3 n){
  vec3 q=(vec3(cell)+.5)*size;
  if(abs(length(q)-R)>size*1.4)return false;
  q=(vec3(cell)+rnd3(cell,seed))*size;
  float l=length(q);n=q/l;
  return abs(l-R)<size*.5;
}
// Each scale samples the tiling volume along its own axes, so repeats never line up.
vec3 noiseAt(vec3 n,float period,float foot){
  float a=period*2.399,c=cos(a),s=sin(a),b=period*1.37+.6,d=cos(b),e=sin(b);
  n=vec3(c*n.x-s*n.y,s*n.x+c*n.y,n.z);n=vec3(n.x,d*n.y-e*n.z,e*n.y+d*n.z);
  return textureLod(noiseMap,n*(R/period),log2(max(1.,foot*128./period))).xyz;
}
// Prevailing westerlies with slow meanders. Ice trails and anvils follow it.
vec3 windAt(vec3 n){
  vec3 east=normalize(vec3(n.z,0.,-n.x)+1.e-5),north=cross(n,east);
  float a=(textureLod(noiseMap,n*1.1+.31,0.).z-.5)*3.6+(textureLod(noiseMap,n*3.7+.77,0.).z-.5)*1.7;
  return east*cos(a)+north*sin(a);
}
// Shallow convection. Several scales compete for the moisture that the cover map
// grants. The noise is centered on its measured mean and the threshold on its spread,
// so the fraction of sky they fill equals the map. Positive inside a cloud.
float shallow(vec3 home,vec4 c,float texel,out float lobe){
  // Slow bends carry every scale along and hide the period of the volume.
  home+=((noiseAt(home+.11,410.,texel)-.5)*70.+(noiseAt(home+.67,97.,texel)-.5)*17.)/R;
  vec3 broad=noiseAt(home+.37,31.,texel),mid=noiseAt(home,14.3,texel),fine=noiseAt(home+.21,5.3,texel);
  // Rolls along the wind: noise averaged down the stream keeps only its cross-wind part.
  vec3 wind=windAt(home);float roll=0.,ripple=0.;
  for(int i=-2;i<=2;i++){
    roll+=noiseAt(home+wind*(float(i)*4.6/R),26.,texel).z*.2-.1;
    ripple+=noiseAt(home+wind*(float(i)*1.5/R),9.1,texel).z*.2-.1;
  }
  float grain=mix(1.,.55,smoothstep(.45,.95,c.r)*(1.-c.a));
  lobe=mid.x;
  float energy=(broad.z-.5)*mix(3.4,2.4,c.a)+roll*6.+ripple*mix(3.,6.,c.a)
    +grain*((mid.y-.71)*4.6+(fine.x-.703)*3.4+(fine.y-.71)*5.6+(fine.z-.5)*3.2);
  return energy-.68*mix(.75,1.,grain)*log((1.-min(c.r,.985))/max(c.r,.002));
}
`

// Weather at the scale of one level: the painted controls, plus what they leave open.
// Single storm towers and the meso-scale breaks between cells are added here.
export const weather = lattice + `
uniform sampler2D coverMap,kindMap;
uniform sampler2DArray patchMap;
const int PATCHES=16;
uniform mat3 patchFrame[PATCHES];
uniform vec2 patchForm[PATCHES]; // width, share of generated towers
uniform int patchCount,patchLayer[PATCHES];
uniform float layer,resolution,guidance,amount,relief,drift;
out vec4 frag;
// cover, height in km, ice, sheet. extra is the share of generated towers.
vec4 control(vec3 n,float foot,out float extra){
  vec2 uv=vec2(atan(n.x,n.z)*(.5/PI)+.5,.5-atan(n.y,length(n.xz))/PI);
  float thin=max(.03,length(n.xz));
  float lod=log2(max(1.,foot*8192./(2.*PI*R)/thin));
  vec4 c=vec4(textureLod(coverMap,uv,lod).r,textureLod(kindMap,uv,max(0.,lod-1.)).grb);
  extra=1.;
  if(guidance>0.)for(int i=0;i<patchCount;i++){
    vec3 q=n*patchFrame[i];
    float size=patchForm[i].x;
    if(q.y<.6)continue;
    vec2 p=project(q)/size;
    float edge=.5-max(abs(p.x),abs(p.y));
    if(edge<=0.)continue;
    vec4 s=textureLod(patchMap,vec3(p.x+.5,.5-p.y,float(patchLayer[i])),log2(max(1.,foot*1024./size)));
    s.a=(s.a-.25)/.75;
    float w=guidance*smoothstep(0.,.06,edge);
    c=mix(c,s,w);extra=mix(extra,patchForm[i].y,w);
  }
  c.g*=16.;
  return c;
}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float foot=w.z/resolution/stretch(m);
  vec3 n=world*normalAt(m);
  // The wind slider moves the weather around the axis of the globe.
  float turn=drift/R;n=vec3(n.x*cos(turn)-n.z*sin(turn),n.y,n.x*sin(turn)+n.z*cos(turn));
  float extra;vec4 c=control(n,foot*.8,extra);
  // Cells gather in patches of tens of kilometers and leave clear lanes.
  float cells=noiseAt(n,150.,foot).y,meso=noiseAt(n+.13,64.,foot).z,wide=noiseAt(n+.41,420.,foot).z;
  float uneven=(meso-.5)*1.1+(wide-.5)*.8+(cells-.71)*.5*(1.-c.a);
  float free=c.r*(1.-c.r)*4.*extra;
  c.r=sat(c.r+uneven*free*.62);
  c.b=sat(c.b*(1.+(wide-.5)*.9*extra));
  // Deep convection: a few towers per storm, each with its own crown of ice.
  if(extra>.01&&c.r+c.b>.02&&foot<14.){
    const float SIZE=17.;
    vec3 p=n*R/SIZE;ivec3 base=ivec3(floor(p));
    float fade=extra*(1.-smoothstep(5.,14.,foot)),body=0.,top=0.,crown=0.;
    vec3 wind=windAt(n);
    for(int z=-2;z<=2;z++)for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
      ivec3 id=base+ivec3(x,y,z);vec3 q;
      if(!resident(id,SIZE,7u,q))continue;
      vec3 d=(n-q)*R;if(dot(d,d)>1100.)continue;
      float e;vec4 k=control(q,8.,e);vec3 r=rnd3(id,19u);
      if(r.x>smoothstep(4.2,10.5,k.g)*smoothstep(.12,.55,k.r)*.85)continue;
      float rise=k.g*(.72+.42*r.y),radius=(1.5+3.4*r.z*r.z)*(.5+rise/16.);
      float u=length(d)/radius;
      body=max(body,1.-smoothstep(.8,1.45,u));
      top=max(top,rise*sqrt(max(0.,1.-u*u*.42)));
      if(rise>8.6){
        // Outflow streams downwind of the updraft.
        float reach=radius*(2.2+3.*fract(r.y*7.3));
        vec3 v=d-wind*reach*.45;float along=dot(v,wind);
        float s=length(v-wind*along*.42)/reach+(meso-.5)*1.1+(cells-.71)*.5;
        crown=max(crown,1.-smoothstep(.5,1.15,s));
      }
    }
    c.r=max(c.r,body*fade);c.g=max(c.g*(1.-.45*fade*smoothstep(4.,8.,c.g)),top*fade);
    c.b=max(c.b,crown*fade*.98);
  }
  c.r=sat(c.r*min(1.,amount)+max(0.,amount-1.)*.45*(.4+c.r));
  c.b*=min(1.5,amount);
  c.g=BASE+max(.3,c.g-BASE)*relief;
  frag=c;
}`

// Cumulus domes of three sizes and continuous sheets, as height maps.
export const field = lattice + `
uniform sampler2DArray weatherMap;
uniform float layer,resolution,drift;
out vec4 frag;
vec4 near(vec2 m,float lod){vec4 w=levels[int(layer)];return textureLod(weatherMap,vec3((m-w.xy)/w.z+.5,layer),lod);}
// Height of the smooth core that carries the turrets of a deep cloud.
float core(vec4 c){return max(0.,c.g-BASE)*smoothstep(2.6,5.5,c.g)*(1.-.8*c.a)*smoothstep(.22,.92,c.r)*.86;}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float s=stretch(m),texel=w.w/s;
  vec3 local=normalAt(m),n=world*local;
  float top=-1.;
  frag=vec4(-1.,-30.,-30.,0.);
  vec4 c=near(m,0.);
  float lod=log2(max(1.,6.*s*float(textureSize(weatherMap,0).x)/w.z));
  if(max(near(m,lod).r,c.r)>.004){
    float turn=drift/R;mat3 spin=mat3(cos(turn),0.,sin(turn),0.,1.,0.,-sin(turn),0.,cos(turn));
    vec3 home=spin*n;
    float lobe,d=shallow(home,c,texel,lobe);
    if(d>0.){
      float room=max(.35,min(c.g,mix(4.5,12.,smoothstep(.25,.9,texel)))-BASE);
      float deck=max(c.a,smoothstep(.55,.95,c.r)*.7);
      // Up close, separate domes replace this continuous surface.
      top=BASE+smoothstep(.06,.4,texel)*room*(.04+pow(min(1.,d/mix(2.6,5.5,deck)),.8)*1.15)*(.75+.35*lobe)*mix(1.,.5,c.a);
    }
    // Rising heads of four sizes. In shallow cloud they stand on the common base,
    // as wide as they are tall. In deep cloud they crowd the flanks of the core.
    float body=core(c)*(1.-smoothstep(.9,4.,texel));
    if(body>.05)top=max(top,BASE+body);
    vec3 tear=(noiseAt(home,7.3,texel)-vec3(.703,.71,.5))*.42;
    vec3 torn=(noiseAt(home+.53,3.7,texel)-vec3(.703,.71,.5))*vec3(1.,1.,1.5);
    float size=.58;
    for(int o=-1;o<3;o++){
      // A size class appears once its clouds span about two texels.
      float shown=smoothstep(.30,.75,size*.46/texel)*(1.-smoothstep(.25,.9,texel));
      if(shown>0.){
        vec3 p=home*R/size;ivec3 base=ivec3(floor(p));
        for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
          ivec3 id=base+ivec3(x,y,z);vec3 q;
          if(!resident(id,size,uint(31+o),q))continue;
          vec3 r=rnd3(id,uint(47+o));
          float radius=size*(.30+.46*r.x*r.x)*sqrt(shown);
          vec3 d=(home-q)*R+tear*min(1.,size*.42)+torn*min(1.6,size*1.25)*(1.-smoothstep(.3,1.5,body));
          // Each parcel is stretched its own way.
          vec3 lean=normalize(r-.5);d+=lean*dot(d,lean)*(.7*r.y-.25);
          float u=dot(d,d)/(radius*radius);
          if(u>=1.)continue;
          // World to local: the matrix is orthogonal.
          vec4 k=near(project((q*spin)*world),max(0.,log2(size*.35/(texel*2.))));
          float deep=core(k),rise;
          if(deep>.4&&r.y<.85){
            // A small parcel cannot stand alone on a steep flank.
            if(o<0)continue;
            rise=min(deep*(.84+.16*r.z)+radius*(.5+1.0*r.z),k.g*1.12-BASE);
            // Heads grow out of the cloud beneath them, never out of clear air.
            rise=min(rise,body+radius*1.5);
          }else{
            float e,moist=shallow(q,k,max(texel,size*.2),e)-float(o)*.5+.35;
            if(r.y<k.a*1.2)continue; // Sheets have no heads.
            if(o>1||moist<0.)continue;
            rise=min(max(.4,k.g-BASE)*1.15,radius*(.95+.8*r.z)+.2)*(.45+.55*smoothstep(0.,1.3,moist));
          }
          top=max(top,BASE+rise*(.4+.6*shown)*pow(1.-u,.5));
        }
      }
      size*=2.2;
    }
    // Stratiform cloud: broad shallow cells that merge into a deck.
    float sheet=max(c.a,smoothstep(.80,.97,c.r)*.8)*(1.-smoothstep(1.2,4.,texel));
    if(sheet>.02){
      vec3 a=noiseAt(home,41.,texel),b=noiseAt(home+.27,11.,texel);
      vec3 e=noiseAt(home+.21,5.3,texel);
      float d=c.r+(a.x-.703)*.6+(b.x-.703)*.6+(e.y-.71)*.7-.36-.30*(1.-sheet);
      float body=smoothstep(0.,.42,d)*smoothstep(.02,.3,sheet);
      if(body>.01)top=max(top,BASE+.04+body*(.42+.40*b.x+.7*(a.x-.4))*min(1.6,.55+.22*c.g));
    }
    frag.x=top;
  }
  // Anvils are the thick part of the ice. They thin outward to a ragged edge.
  if(c.b>.55&&texel<9.){
    vec3 a=noiseAt(n,31.,texel),b=noiseAt(n+.6,8.,texel);
    float thick=smoothstep(.66,1.02,c.b+(a.z-.5)*.34+(b.x-.6)*.16)*smoothstep(4.5,7.5,c.g)*(1.-smoothstep(4.,9.,texel));
    if(thick>.02){
      float lid=10.7+1.1*(a.y-.5);
      frag.y=lid+.35*sqrt(thick);frag.z=-(lid-2.1*thick*(.7+.6*b.y));
    }
  }
}`

// Highest cloud in each block of the field, then widened by the reach of the billows.
export const peak = `
uniform sampler2DArray rawMap;
uniform float layer,axis;
out vec4 frag;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  float best=-1.;
  if(axis<.5){
    int n=textureSize(rawMap,0).x/256;
    for(int j=0;j<n;j++)for(int i=0;i<n;i++){vec4 c=texelFetch(rawMap,ivec3(p*n+ivec2(i,j),0),0);best=max(best,max(c.x,c.y));}
    if(best>0.){
      float size=best-BASE;
      best+=1.53*min(1.25,.36*size)+1.83*min(.34,.26*size)+2.4*min(.11,.13*size);
    }
  }else{
    // Rolled billows shift the lookup by up to 1.2 km.
    float cell=levels[int(layer)].z/256.;
    int reach=int(min(16.,ceil(1.2/cell)+1.));
    ivec2 d=axis<1.5?ivec2(1,0):ivec2(0,1);
    for(int i=-16;i<=16;i++)if(abs(i)<=reach){
      ivec2 q=p+d*i;
      if(all(greaterThanEqual(q,ivec2(0)))&&all(lessThan(q,ivec2(256))))best=max(best,texelFetch(peakMap,ivec3(q,0),0).x);
    }
  }
  frag=vec4(best,0.,0.,1.);
}`

// Slope of the cloud tops, used to turn height differences into distances.
export const slope = `
uniform sampler2DArray rawMap;
uniform float layer;
layout(location=0) out vec4 frag;
void main(){
  ivec3 p=ivec3(gl_FragCoord.xy,0);ivec2 m=textureSize(rawMap,0).xy-1;
  #define at(i,j) texelFetch(rawMap,ivec3(clamp(p.xy+ivec2(i,j),ivec2(0),m),p.z),0).x
  vec4 c=texelFetch(rawMap,p,0),w=levels[int(layer)];
  float s=stretch(w.xy+(gl_FragCoord.xy/vec2(m+1)-.5)*w.z);
  vec2 g=s*vec2(at(2,0)+at(1,0)-at(-1,0)-at(-2,0),at(0,2)+at(0,1)-at(0,-1)-at(0,-2))/(6.*w.w);
  frag=vec4(c.x-MIDDLE,1./sqrt(1.+dot(g,g)),c.y-MIDDLE,c.z);
}`

// Thin cloud: optical depth of the ice, and of low cloud too small to draw at this
// level. The atlas holds separate trails of falling ice. Each cell of the lattice
// places one at its own size and strength, turned along the wind.
export const veil = lattice + `
uniform sampler2DArray weatherMap;
uniform sampler2D cirrusMap;
uniform float layer,resolution,drift;
out vec4 frag;
vec4 near(vec2 m,float lod){vec4 w=levels[int(layer)];return textureLod(weatherMap,vec3((m-w.xy)/w.z+.5,layer),lod);}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float s=stretch(m),texel=w.z/resolution/s;
  vec3 n=world*normalAt(m);
  float turn=drift/R;mat3 spin=mat3(cos(turn),0.,sin(turn),0.,1.,0.,-sin(turn),0.,cos(turn));
  vec3 home=spin*n;
  vec4 c=near(m,0.);
  float ice=0.;
  if(max(c.b,near(m,log2(max(1.,120.*s*resolution/w.z))).b)>.004){
    float size=92.;
    // Gusts bend every trail in a neighborhood together.
    vec3 bend=(noiseAt(home,260.,texel)-.5)*26.+(noiseAt(home+.2,70.,texel)-.5)*5.;
    for(int o=0;o<3;o++){
      vec3 p=home*R/size;ivec3 base=ivec3(floor(p));
      for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
        ivec3 id=base+ivec3(x,y,z);vec3 q;
        if(!resident(id,size,uint(61+o),q))continue;
        vec3 r=rnd3(id,uint(71+o)),t=rnd3(id,uint(83+o));
        float width=size*(1.05+.75*r.x);
        vec3 d=(home-q)*R+bend*(size/92.);
        if(dot(d,d)>width*width*.36)continue;
        float k=near(project((q*spin)*world),max(0.,log2(size*.35/texel))).b;
        if(k<.01||r.y>.25+k*1.7)continue;
        vec3 ahead=windAt(q);float a=(r.z-.5)*.7;
        vec3 side=cross(q,ahead);vec3 u=ahead*cos(a)+side*sin(a);side=cross(q,u);
        vec2 uv=vec2(dot(d,u),dot(d,side)*(t.x<.5?-1.:1.)*(.85+.7*t.y))/width+.5;
        if(any(lessThan(uv,vec2(.004)))||any(greaterThan(uv,vec2(.996))))continue;
        // Thin ice forms hooks and tangles. Thick ice forms plumes and torn sheets.
        float kind=k+(t.z-.5)*.55;
        float row=kind<.16?0.:kind<.24?3.:kind<.62?1.:2.;
        vec2 tile=vec2(floor(r.x*3.999),row);
        float e=textureLod(cirrusMap,(tile+uv)/4.,log2(max(1.,texel*512./width))).r;
        ice+=e*(.35+1.1*t.y)*(.3+1.15*k)*(o==0?1.:o==1?.62:.4);
      }
      size*=.45;
    }
    // A faint uneven haze of crystals fills the spaces inside a thick bank.
    vec3 a=noiseAt(home+bend/R,330.,texel),b=noiseAt(home+bend*2./R,90.,texel);
    ice+=1.25*smoothstep(.10,.9,c.b+(a.z-.5)*1.4+(b.z-.5)*1.1)*(.12+.75*b.x*b.x);
    ice*=smoothstep(0.,.12,c.b+.04);
  }
  // Share of the clouds that the height map of this level leaves out. While it still
  // resolves them, only a torn fringe remains, and it hugs the clouds it came from.
  float missing=smoothstep(.8,5.,w.w/s),low=0.;
  if(c.r>.003){
    float lobe,d=shallow(home,c,texel,lobe);
    vec3 a=noiseAt(home,17.,texel),b=noiseAt(home+.21,5.9,texel);
    low=c.r*missing*clamp(1.+(a.y-.71)*4.5+(b.z-.5)*4.5,.1,1.7);
    low=max(low,mix(.30,.45,c.a)*smoothstep(-.5,.35,d)*smoothstep(.08,.5,texel)*(1.-missing));
  }
  float relief=(c.r*(.6+.4*min(1.,c.g*.2)))*(.2+.8*missing);
  frag=vec4(ice,low,relief,1.);
}`

// Lowest sunlit altitude above each point. Every pass doubles the distance searched.
export const shade = `
uniform sampler2DArray previous;
uniform float layer,stride,first,final,reach;
out vec4 frag;
// Follow the great circle toward the Sun for d km.
vec2 toward(vec2 m,float d){
  vec3 n=normalAt(m),t=normalize(sun-n*dot(n,sun)+1.e-6);
  return project(n*cos(d/R)+t*sin(d/R));
}
float rise(vec2 m,float d){
  // Solar elevation grows toward the subsolar point on a sphere.
  float e=asin(clamp(dot(sun,normalAt(m)),-1.,1.));
  return d*tan(clamp(e+.5*d/R,-1.2,1.2));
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
  if(first>.5){vec4 f=textureLod(fieldMap,vec3(uv,layer),0.);// Shallow, translucent cloud casts no hard shadow.
    float top=max(f.x,f.z)+MIDDLE;frag=vec4(mix(-1.,top,smoothstep(.2,.8,top-BASE)),0.,0.,1.);return;}
  vec2 here=texelFetch(previous,ivec3(gl_FragCoord.xy,layer),0).xy;
  if(final>.5){
    // Occluders outside of this window come from the next larger one.
    if(int(layer)<LEVELS-1){
      float k=stretch(m);vec2 course=normalize(toward(m,4.)-m);
      vec2 q=(sign(course)*.5-(uv-.5))/(abs(course)+1.e-5)*sign(course);
      float d=min(q.x,q.y)*w.z/k;vec4 next=levels[int(layer)+1];
      vec2 far=(toward(m,d)-next.xy)/next.z+.5;
      if(max(abs(far.x-.5),abs(far.y-.5))<.5){
        vec2 s=textureLod(shadeMap,vec3(far,layer+1.),0.).xy;s=shift(m,s,d);
        here=farther(here,s);
      }
    }
  }else{
    float d=stride*w.z/n/stretch(m);vec2 at_=(toward(m,d)-w.xy)/w.z+.5;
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
