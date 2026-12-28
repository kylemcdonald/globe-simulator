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
  frag=vec4(exp(-depth)*smoothstep(-.0047,.0047,mu-dip),1.);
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
      float a=max(0.,altitude(p));vec3 k=rayleigh(a)+aerosol(a),e=k+.1*aerosol(a)+absorb(a);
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
uniform sampler2D coverMap,lowMap,deepMap,windMap,thermalMap;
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
// The control maps in equirectangular form. They describe the air, not single clouds.
vec4 climate(sampler2D map,vec3 n,float foot){
  vec2 uv=vec2(atan(n.x,n.z)*(.5/PI)+.5,.5-atan(n.y,length(n.xz))/PI);
  return textureLod(map,uv,log2(max(1.,foot*float(textureSize(map,0).x)/(2.*PI*R)/max(.03,length(n.xz)))));
}
vec2 infrared(vec3 n,float foot){
  float v=climate(thermalMap,n,foot).r;
  float trust=smoothstep(.04,.17,v)*(1.-smoothstep(.91,.9397,abs(n.y)));
  return vec2(sat((v-.18)/.82),trust);
}
// Wind near the ground or near the tropopause, with small meanders. Streets, waves, ice
// trails and anvils follow it.
vec3 windAt(vec3 n,bool high){
  vec3 east=normalize(vec3(n.z,0.,-n.x)+1.e-5),north=cross(n,east);
  vec4 w=climate(windMap,n,20.)-.502;
  vec2 v=(high?w.ba:w.rg)+1.e-4;
  float a=atan(v.y,v.x)+(textureLod(noiseMap,n*9.7+.77,0.).z-.5)*1.1;
  return east*cos(a)+north*sin(a);
}
// Share of the variance of each channel that survives in the mip chain.
vec3 kept(float period,float texel){
  float m=log2(max(1.,texel*128./period));
  return 1.-smoothstep(vec3(1.9,.6,1.6),vec3(6.1,5.1,6.6),vec3(m));
}
const vec3 MEAN=vec3(.703,.71,.5),VARY=vec3(.0151,.0143,.0064);
// Several scales compete for the moisture that the cover map grants. \`Energy\` sums them
// with their total spread and the part that texels average away. The threshold follows
// the spread, so the fraction of sky they fill equals the map, for every type of cloud.
struct Energy{float sum,all,lost;};
void add(inout Energy e,vec3 at,float period,float texel,vec3 weight){
  vec3 v=VARY*weight*weight;
  e.sum+=dot(noiseAt(at,period,texel)-MEAN,weight);e.all+=v.x+v.y+v.z;
  e.lost+=dot(v,1.-kept(period,texel));
}
// Noise averaged along a direction keeps only bands parallel to it.
void band(inout Energy e,vec3 at,vec3 along,float period,float texel,float weight){
  float s=0.;
  for(int i=-2;i<=2;i++)s+=noiseAt(at+along*(float(i)*.18*period/R),period,texel).z*.2-.1;
  float v=.0021*weight*weight;
  e.sum+=s*weight;e.all+=v;e.lost+=v*(1.-kept(period,texel).z);
}
float settle(Energy e,float cover,out float blur){
  float k=1.03/sqrt(e.all);
  blur=sqrt(e.lost)*k;
  return e.sum*k-.68*log((1.-min(cover,.985))/max(cover,.002));
}
// Slow bends carry every scale along and hide the period of the volume.
vec3 bent(vec3 home,float texel){
  return home+((noiseAt(home+.11,410.,texel)-.5)*26.+(noiseAt(home+.67,97.,texel)-.5)*5.)/R;
}
// Low cloud, positive inside. The air decides the pattern: scattered heaps, streets along
// the wind, closed cells with thin dark seams, open cells ringed by cloud, or a flat sheet.
float shallow(vec3 home,vec4 c,float texel,out float blur){
  float cell=climate(lowMap,home,texel).a*2.-1.,street=climate(deepMap,home,texel).a,sheet=c.a;
  vec3 at=bent(home,texel);
  float order=abs(cell),loose=(1.-.62*sheet)*(1.-.60*order);
  Energy e=Energy(0.,0.,0.);
  add(e,at+.37,31.,texel,vec3(0.,0.,mix(5.2,2.4,sheet)*(1.-.5*order)));
  // Convection cells some 25 km wide, and a second size that breaks their regularity.
  if(order>.01){
    add(e,at+.05,104.,texel,vec3(7.6*cell,0.,0.));
    add(e,at+.83,61.,texel,vec3(2.6*cell,0.,0.));
  }
  vec3 wind=windAt(home,false);
  band(e,at,wind,26.,texel,3.+3.*street);
  band(e,at+.29,wind,12.7,texel,1.+15.*street);
  add(e,at,14.3,texel,vec3(2.6,4.6,0.)*loose);
  add(e,at+.21,5.3,texel,vec3(4.2,4.4,1.4)*loose*(1.-.45*street));
  return settle(e,c.r,blur);
}
// Middle cloud: rippled flocks where it is thin, and gray sheets where air rises.
float middling(vec3 home,vec4 u,float texel,out float blur){
  vec3 at=bent(home+.4,texel),wind=windAt(home,true),crest=cross(home,wind);
  float solid=smoothstep(.3,1.3,u.b);
  float wave=smoothstep(.44,.62,noiseAt(home+.9,300.,texel).z)*(1.-.7*solid);
  Energy e=Energy(0.,0.,0.);
  add(e,at+.53,61.,texel,vec3(0.,0.,5.));
  add(e,at+.17,17.,texel,vec3(2.6,1.,2.));
  band(e,at+.31,crest,7.9,texel,3.+16.*wave);
  add(e,at+.29,3.3,texel,vec3(5.2,3.,1.)*(1.-.72*solid)*(1.-.4*wave));
  return settle(e,u.r,blur);
}
// Mean cover of a texel, from the energy it resolves and the spread it does not.
float share(float energy,float blur){return 1./(1.+exp(-clamp((energy-.56)/(.59*blur+.05),-30.,30.)));}
`

// Weather at the scale of one level: the control maps, plus what they leave open. Single
// storm towers and the breaks between groups of clouds are added here.
export const weather = lattice + `
uniform float layer,resolution,drift;
#ifndef OBSERVED
uniform float amount,relief;
#endif
layout(location=0) out vec4 low;  // cover, top (km), ice, sheet
layout(location=1) out vec4 high; // middle cover, middle base, middle depth, cloud base
struct Air{vec4 cover,low,deep;};
Air airAt(vec3 n,float foot){
  Air a=Air(climate(coverMap,n,foot),climate(lowMap,n,foot),climate(deepMap,n,foot));
  a.low.rg*=vec2(8.,4.);a.deep.rgb*=vec3(8.,4.,16.);
  a.low.g=max(LOWEST+.02,a.low.g);
  return a;
}
// Infrared sees the cold tops at night as well as by day. A few kelvins
// of contrast are ambiguous over land or a low deck, so keep more of the
// forecast there. A very cold top locates ice even between forecast storms.
void thermal(inout Air a,vec3 n,float foot){
  vec2 ir=infrared(n,foot);
  float trust=ir.y;
  if(trust==0.)return;
  float cold=95.*sq(ir.x);
  float shallow=smoothstep(1.,12.,cold),middle=smoothstep(7.,32.,cold);
  float ice=smoothstep(15.,59.,cold),storm=smoothstep(43.,85.,cold);
  vec4 c=a.cover;
  c.g=mix(c.g,c.g*(.74+.53*shallow)+.24*shallow*(1.-middle),.84);
  c.r=mix(c.r,.5*middle+.2*ice,.66);
  c.b=mix(c.b,.86*ice+.09*middle,.78);
  c.a=max(c.a*(.42+.58*middle),storm*.83);
  a.cover=mix(a.cover,clamp(c,0.,1.),trust);
  a.deep.g=mix(a.deep.g,max(a.deep.g,.48+1.8*ice),trust*middle);
  a.deep.b=mix(a.deep.b,max(a.deep.b,min(14.,cold/6.)),trust*ice);
}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float foot=w.z/resolution/stretch(m);
  vec3 n=world*normalAt(m);
  // Weather can turn around the axis of the globe.
  float turn=drift/R;n=vec3(n.x*cos(turn)-n.z*sin(turn),n.y,n.x*sin(turn)+n.z*cos(turn));
  // Winds fold the edges of the maps, which are only known every 14 km.
  vec3 fold=((noiseAt(n+.7,190.,foot)-MEAN)*44.+(noiseAt(n+.2,71.,foot)-MEAN)*22.)/R;
  Air a=airAt(normalize(n+fold),foot*.8);
  thermal(a,normalize(n+.18*fold),foot);
  float base=a.low.g;
#ifdef OBSERVED
  // Where a satellite sees the clouds, the forecast only tells the height of their base.
  Seen s=look(n,foot);
  a.cover*=1.-ramp(.1,.7,s.weight);
  base=mix(base,min(base,max(LOWEST+.02,s.low-.35)),s.weight);
  a.deep.r=mix(a.deep.r,max(base+.6,s.high-.6),ramp(.12,.78,s.weight));
#endif
  float vigor=a.cover.a;
  low=vec4(a.cover.g,a.low.r,a.cover.b,a.low.b);
  high=vec4(a.cover.r,a.deep.r,a.deep.g,base);
  // Clouds gather in groups of tens of kilometers and leave clear lanes. Each layer has its own.
  vec3 broad=noiseAt(n+.41,420.,foot),meso=noiseAt(n+.13,64.,foot);
  float cells=noiseAt(n,150.,foot).y;
  // Advection stretches moisture along the lower wind. Average over the
  // path of the air, retaining the variance of the unresolved fluctuations.
  vec2 flow=(climate(windMap,n,foot).rg-.502)*80.;
  vec3 east=normalize(vec3(n.z,0.,-n.x)+1.e-5);
  vec3 path=(east*flow.x+cross(n,east)*flow.y)*(2.4/R);
  float lanes=0.;
  for(int j=-2;j<=2;j++)lanes+=noiseAt(n+.41+path*float(j),420.,foot).z-.5;
  float broadScale=lanes*.2*sqrt(1.+.10*length(flow));
  float uneven=(meso.z-.5)*.96+broadScale*1.7+(cells-.71)*.70*(1.-low.a);
  // In open-cell convection, sinking air clears the center. Only the
  // rising walls (outer fifth of the cell radius) can retain condensate.
  float openCell=max(0.,1.-2.*a.low.a);
  low.r*=mix(1.,1.-sq(.8),openCell);
  // Shallow, unorganized cumulus occupy only the saturated cores.
  float depth=max(.2,low.g-base);
  low.r*=mix(.62,1.,max(low.a,smoothstep(.55,1.9,depth)));
  low.r=sat(low.r+uneven*low.r*(1.-low.r)*3.6);
  float other=(noiseAt(n+.57,83.,foot).z-.5)*1.4+(noiseAt(n+.92,370.,foot).z-.5)*1.3;
  high.r*=mix(.65,1.,smoothstep(.14,.62,high.b));
  high.r=sat(high.r+other*high.r*(1.-high.r)*3.6);
  if(high.r>.002)high.g*=1.+(broad.z-.5)*.35;
  low.b=sat(low.b*(1.+(broad.x-.703)*1.6));
  low.g=base+depth*clamp(1.+(meso.x-.703)*1.9+(broad.z-.5)*.8,.5,1.6);
  // Rising towers. Small ones grow from the larger cumulus of any humid day. Tall ones need
  // the energy of deep convection, and end in a crown of ice below the tropopause.
  float chance=max(vigor,.22*(1.-low.a)*smoothstep(.08,.35,low.r));
  if(chance>.004){
    vec3 wind=windAt(n,true);
    // Entrainment at the plume edge bends the rising core.
    vec3 eddy=(noiseAt(n,23.,foot)-MEAN)+.45*(noiseAt(n+.37,8.,foot)-MEAN);
    for(int kind=0;kind<2;kind++){
      float size=kind==0?17.:6.4,fade=kind==0?1.-smoothstep(5.,14.,foot):1.-smoothstep(1.6,5.,foot);
      if(fade<=0.)continue;
      float body=0.,top=0.,crown=0.;
      vec3 p=n*R/size;ivec3 cell=ivec3(floor(p));
      for(int z=-2;z<=2;z++)for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){
        ivec3 id=cell+ivec3(x,y,z);vec3 q;
        if(!resident(id,size,uint(7+kind),q))continue;
        vec3 d=(n-q)*R;if(dot(d,d)>size*size*3.8)continue;
        vec3 r=rnd3(id,uint(19+kind));
        Air k=airAt(q,8.);
        thermal(k,q,8.);
        float room=k.deep.b-k.low.g,rise,radius;
        if(kind==0){
          if(r.x>.78*pow(k.cover.a,1.2))continue;
          rise=room*mix(.38,1.06,r.y);radius=(2.+4.2*r.z*r.z)*(.35+rise/15.);
        }else{
          float humid=(1.-k.low.b)*smoothstep(.10,.36,k.cover.g);
          if(r.x>.025*humid+.33*smoothstep(.02,.5,k.cover.a))continue;
          rise=min(room,mix((k.low.r-k.low.g)*(1.3+1.5*r.y),1.6+4.*r.y*r.y,smoothstep(.02,.35,k.cover.a)));
          radius=(.55+1.1*r.z)*(.55+rise/7.);
        }
        // Tall updrafts entrain air as they rise. Widen their footprints
        // and taper the flanks to meet the surrounding low cloud smoothly.
        float width=radius+.24*max(0.,rise-radius);
        float u=length(d/width+eddy*.38);
        body=max(body,1.-smoothstep(.15,1.4,u));
        top=max(top,rise*pow(max(0.,1.-u*u*.57),1.36)*clamp(1.+eddy.y*.75,.7,1.15));
        if(kind==0&&rise>4.5&&rise>room*.74){
          // Outflow streams downwind of the updraft.
          float reach=radius*(2.+3.6*fract(r.y*7.3));
          vec3 v=d-wind*reach*.45;float along=dot(v,wind);
          float s=length(v-wind*along*.42)/reach+(meso.z-.5)*1.1+(cells-.71)*.5;
          crown=max(crown,1.-smoothstep(.1,1.2,s));
        }
      }
      low.r=max(low.r,body*fade);low.g=max(low.g,base+top*fade);
      low.a*=1.-body*fade;low.b=max(low.b,crown*fade*.98);
    }
    // Too coarse for single storms: keep the area that they and their crowns cover.
    float lost=smoothstep(5.,14.,foot)*vigor;
    low.r=max(low.r,lost*.55);low.b=max(low.b,lost*.62);low.g=max(low.g,base+(a.deep.b-base)*.5*lost);
  }
  low.r=sat(low.r*min(1.,amount)+max(0.,amount-1.)*.45*(.4+low.r));
  high.r=sat(high.r*min(1.,amount)+max(0.,amount-1.)*.4*high.r);
  low.b*=min(1.5,amount);
  low.g=base+max(.15,low.g-base)*relief;high.b*=relief;
}`

// Cumulus domes of three sizes and continuous sheets, as height maps.
export const field = lattice + `
uniform sampler2DArray weatherMap;
uniform float layer,resolution,drift;
out vec4 frag;
vec4 near(vec2 m,float lod,float side){vec4 w=levels[int(layer)];return textureLod(weatherMap,vec3((m-w.xy)/w.z+.5,side),lod);}
// Height of the smooth core that carries the turrets of a deep cloud.
float core(vec4 c,float base){float d=max(0.,c.g-base);return d*smoothstep(1.7,4.2,d)*(1.-.92*c.a)*smoothstep(.22,.92,c.r)*.86;}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float s=stretch(m),texel=w.w/s;
  vec3 local=normalAt(m),n=world*local;
  float top=-1.;
  frag=vec4(-1.,-30.,-30.,0.);
  vec4 c=near(m,0.,0.),u=near(m,0.,1.);
  float base=u.a,lod=log2(max(1.,6.*s*float(textureSize(weatherMap,0).x)/w.z));
  float turn=drift/R;mat3 spin=mat3(cos(turn),0.,sin(turn),0.,1.,0.,-sin(turn),0.,cos(turn));
  vec3 home=spin*n;
  if(max(near(m,lod,0.).r,c.r)>.004){
    float blur,d=shallow(home,c,texel,blur);
    float body=core(c,base);
    vec3 lumps=noiseAt(home+.21,5.3,texel),knobs=noiseAt(home+.43,2.1,texel);
    // Thin edges are nearly clear, so the drawn outline lies a little farther out.
    float solid=d+blur*.8+.28;
    if(solid>0.){
      // Domes stand on the common base. The wider a cloud, the taller it grows.
      // Sheets fill the whole layer and stay flat. Heaps bulge.
      float room=max(.15,min(c.g-base,mix(mix(3.2,8.,c.a),12.,smoothstep(.4,1.5,texel))));
      float dome=.40*sqrt(solid)+.34*solid;
      // Convection cells are domed in the middle and thin toward their seams.
      float order=climate(lowMap,home,texel).a*2.-1.;
      if(abs(order)>.02){
        vec3 at=bent(home,texel);
        room*=clamp(1.+order*(3.4*(noiseAt(at+.05,104.,texel).x-.703)+2.2*(noiseAt(at+.83,61.,texel).x-.703)),.3,1.5);
      }
      top=base+mix(room*(1.-exp(-dome/room))*(.72+.30*lumps.x+.12*knobs.x),
        room*(1.-exp(-.85*solid))*(.90+.30*(lumps.x-.5)+.08*knobs.x),c.a);
    }
    if(body>.05)top=max(top,base+body*(1.-smoothstep(4.,9.,texel)));
    // Deep cloud crowds with rising heads that grow out of the core.
    vec3 tear=(noiseAt(home,7.3,texel)-vec3(.703,.71,.5))*.42;
    float size=1.28;
    if(body>.4)for(int o=0;o<3;o++){
      // A size class appears once its clouds span about two texels.
      float shown=smoothstep(.30,.75,size*.46/texel);
      if(shown>0.){
        vec3 p=home*R/size;ivec3 cell=ivec3(floor(p));
        for(int z=-1;z<=1;z++)for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){
          ivec3 id=cell+ivec3(x,y,z);vec3 q;
          if(!resident(id,size,uint(31+o),q))continue;
          vec3 r=rnd3(id,uint(47+o));
          float radius=size*(.34+.44*r.x)*sqrt(shown);
          vec3 d=(home-q)*R+tear*min(1.,size*.42);
          float u=dot(d,d)/(radius*radius);
          if(u>=1.)continue;
          // World to local: the matrix is orthogonal.
          vec4 k=near(project((q*spin)*world),max(0.,log2(size*.35/(texel*2.))),0.);
          float deep=core(k,base);
          if(deep<.4)continue;
          float rise=min(deep*(.86+.16*r.z)+radius*(.3+1.1*r.z),k.g*1.12-base);
          // Heads grow out of the cloud beneath them, never out of clear air.
          rise=min(rise,body+radius*1.3);
          top=max(top,base+mix(body,rise,sqrt(1.-u)*shown));
        }
      }
      size*=2.2;
    }
    frag.x=top;
  }
  // The second slab of a column floats free of the ground: middle cloud, or an anvil.
  if(u.r>.004){
    float blur,d=middling(home,u,texel,blur),solid=d+blur*.8+.28;
    if(solid>0.){
      float thick=u.b*(1.-exp(-1.7*solid))*(.7+.45*noiseAt(home+.21,5.3,texel).x);
      float foot_=max(u.g,base+.6)+.10*(noiseAt(home+.21,23.,texel).z-.5);
      frag.y=foot_+max(.05,thick);frag.z=-(foot_-.25*thick);
    }
  }
  // Anvils are the thick part of the ice. They thin outward to a ragged edge.
  if(c.b>.55&&texel<9.){
    vec3 a=noiseAt(n,31.,texel),b=noiseAt(n+.6,8.,texel);
    vec4 air=climate(deepMap,home,20.),wet=climate(coverMap,home,20.);
    float roof=min(13.3,air.b*16.);
    float thick=smoothstep(.60,1.04,c.b+(a.z-.5)*.34+(b.x-.6)*.22)*smoothstep(4.5,7.5,roof)*smoothstep(.01,.10,wet.a)*(1.-smoothstep(4.,9.,texel));
    if(thick>.02){
      float lid=roof*.93-.3+1.1*(a.y-.5);
      // Deep near the updraft, a thin fibrous sheet far from it.
      frag.y=lid+.3*sqrt(thick);frag.z=-(lid-(.12+2.6*thick*thick*(.6+.7*b.y)));
    }
  }
#ifdef OBSERVED
  Seen o=look(home,texel);
  if(o.weight>0.){
    Column k=columnOf(home,texel,o,base);
    frag.x=max(frag.x,k.top);
    if(k.slabTop>frag.y){frag.y=k.slabTop;frag.z=-k.slabBase;}
  }
#endif
  // A marine deck rises in groups of thermals. Give neighboring billows
  // a common shoulder and vary how much the deck thins in the gaps.
  // Work in the field so the peak bounds and the shadows see the same tops.
  float depth=frag.x-base;
  float deck=smoothstep(.17,.6,depth)*(1.-smoothstep(1.9,3.6,frag.x));
  if(deck>0.&&texel<3.){
    vec3 area=noiseAt(home,48.7,texel),cap=noiseAt(home,16.4,texel);
    vec3 q=home+vec3(area.z-.5,cap.z-.5,area.y-.71)*1.5/R;
    vec3 head=noiseAt(q,6.35,texel);
    float group=1.12*(area.x-.703)+.62*(area.z-.5);
    float rise=.98*(cap.x-.703)+1.08*(head.x-.703)+.48*(head.z-.5);
    float shape=group+rise*(1.-smoothstep(.32,1.8,texel));
    frag.x+=deck*min(1.,depth)*clamp(shape,-.64,.53)*(1.-smoothstep(1.,3.,texel));
  }
}`

// Limits of the cloud in each block of the field, widened by the reach of the billows: top
// of anything, top of low cloud, bottom of the free slab, and lowest base. Rays stride
// through the clear air above, between and below.
export const peak = `
uniform sampler2DArray rawMap,weatherMap;
uniform float layer,axis;
out vec4 frag;
// cloud() fades its displacement to zero .26 amplitudes outside the core.
float reachOf(float size){return .26*max(min(1.25,.42*size),min(.935,1.2*size));}
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec4 best=vec4(-1.,-1.,50.,50.);
  if(axis<.5){
    int n=textureSize(rawMap,0).x/256;
    for(int j=0;j<n;j++)for(int i=0;i<n;i++){
      vec4 c=texelFetch(rawMap,ivec3(p*n+ivec2(i,j),0),0);
      best.y=max(best.y,c.x);
      if(c.y>0.){best.x=max(best.x,c.y);best.z=min(best.z,-c.z);}
    }
    // The base varies slowly. Its map is coarser than a block or close to it.
    best.w=textureLod(weatherMap,vec3((vec2(p)+.5)/256.,1.),2.).a-.06;
    if(best.y>0.)best.y+=reachOf(best.y-LOWEST)/.34; // minimum slope factor
    if(best.x>0.){float e=reachOf(best.x-best.z);best.x+=e;best.z-=e;}
    best.x=max(best.x,best.y);
  }else{
    // Rolled billows shift the lookup by up to 1.2 km.
    float cell=levels[int(layer)].z/256.;
    int reach=int(min(16.,ceil(1.2/cell)+1.));
    ivec2 d=axis<1.5?ivec2(1,0):ivec2(0,1);
    for(int i=-16;i<=16;i++)if(abs(i)<=reach){
      ivec2 q=p+d*i;
      if(all(greaterThanEqual(q,ivec2(0)))&&all(lessThan(q,ivec2(256)))){
        vec4 c=texelFetch(peakMap,ivec3(q,0),0);
        best=vec4(max(best.xy,c.xy),min(best.zw,c.zw));
      }
    }
  }
  frag=best;
}`

// Distance from empty air to the nearest cloud in the map, in cells of 1/512 of its width.
// The edge of the map counts as cloud, since nothing is known beyond it.
export const clear = `
uniform sampler2DArray rawMap,clearMap;
uniform float axis;
out vec4 frag;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  float best=axis<.5?0.:20.;
  if(axis<.5){
    int n=textureSize(rawMap,0).x/512;best=20.;
    for(int j=0;j<n;j++)for(int i=0;i<n;i++){
      vec4 c=texelFetch(rawMap,ivec3(p*n+ivec2(i,j),0),0);
      if(c.x>0.||c.y>0.)best=0.;
    }
  }else for(int i=-19;i<=19;i++){
    ivec2 q=p+(axis<1.5?ivec2(i,0):ivec2(0,i));
    bool within=all(greaterThanEqual(q,ivec2(0)))&&all(lessThan(q,ivec2(512)));
    best=min(best,length(vec2(i,within?texelFetch(clearMap,ivec3(q,0),0).x:0.)));
  }
  frag=vec4(best);
}`

// Slope of the cloud tops, used to turn height differences into distances.
// Interpolation should conserve thickness. Give a missing layer zero
// thickness at its local base, never a far-away, fictitious cloud top.
// Where both layers vanish the unused slope stores negative clear distance.
export const slope = `
uniform sampler2DArray rawMap,clearMap,weatherMap;
uniform float layer;
layout(location=0) out vec4 frag;
void main(){
  ivec3 p=ivec3(gl_FragCoord.xy,0);ivec2 m=textureSize(rawMap,0).xy-1;
  #define at(i,j) texelFetch(rawMap,ivec3(clamp(p.xy+ivec2(i,j),ivec2(0),m),p.z),0).x
  vec4 c=texelFetch(rawMap,p,0),w=levels[int(layer)];
  float s=stretch(w.xy+(gl_FragCoord.xy/vec2(m+1)-.5)*w.z);
  vec2 g=s*vec2(at(2,0)+at(1,0)-at(-1,0)-at(-2,0),at(0,2)+at(0,1)-at(0,-1)-at(0,-2))/(6.*w.w);
  // Steep walls still count as solid, or they would dissolve into shreds.
  vec4 air=textureLod(weatherMap,vec3(gl_FragCoord.xy/vec2(m+1),1.),0.);
  float slope=max(.34,inversesqrt(1.+dot(g,g)));
  if(c.x<=0.&&c.y<=0.){
    float away=texelFetch(clearMap,ivec3(p.xy*512/(m+1),0),0).x;
    slope=-max(0.,away-1.5)*w.z/512.;
  }
  float floor_=c.y>0.?-c.z:max(air.g,air.a+.6);
  frag=vec4(max(c.x,air.a)-MIDDLE,slope,max(c.y,floor_)-MIDDLE,MIDDLE-floor_);
}`

// Thin cloud: optical depth of the ice, and of low cloud too small to draw at this
// level. The atlas holds separate trails of falling ice. Each cell of the lattice
// places one at its own size and strength, turned along the wind.
export const veil = lattice + `
uniform sampler2DArray weatherMap;
uniform sampler2D cirrusMap;
uniform float layer,resolution,drift,picture;
out vec4 frag;
vec4 near(vec2 m,float lod,float side){vec4 w=levels[int(layer)];return textureLod(weatherMap,vec3((m-w.xy)/w.z+.5,side),lod);}
void main(){
  vec4 w=levels[int(layer)];
  vec2 m=w.xy+(gl_FragCoord.xy/resolution-.5)*w.z;
  float s=stretch(m),texel=w.z/resolution/s;
  vec3 n=world*normalAt(m);
  float turn=drift/R;mat3 spin=mat3(cos(turn),0.,sin(turn),0.,1.,0.,-sin(turn),0.,cos(turn));
  vec3 home=spin*n;
  vec4 c=near(m,0.,0.),u=near(m,0.,1.);
  float ice=0.;
  if(max(c.b,near(m,log2(max(1.,120.*s*resolution/w.z)),0.).b)>.004){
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
        float k=near(project((q*spin)*world),max(0.,log2(size*.35/texel)),0.).b;
        if(k<.01||r.y>.25+k*1.7)continue;
        vec3 ahead=windAt(q,true);float a=(r.z-.5)*.7;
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
    // Shallow convection curdles some of it into fine ripples.
    float curd=smoothstep(.53,.66,noiseAt(home+.35,140.,texel).z);
    if(curd>0.&&texel<.9){
      vec3 at=home+((noiseAt(home,11.7,texel)-.5)*3.+bend*.3)/R;
      float grain=(noiseAt(at,7.1,texel).x+noiseAt(at+.4,4.3,texel).x-1.406)*(.4+noiseAt(home+.8,29.,texel).x);
      ice*=max(.3,1.+curd*grain*2.6*(1.-smoothstep(.3,.9,texel)));
    }
    ice*=smoothstep(0.,.12,c.b+.04);
  }
  // Mean cover of the texel. It equals the clouds that a finer level would draw there.
  float cover=0.,middle=0.,blur;
  if(c.r>.003){float d=shallow(home,c,texel,blur);cover=share(d,blur);}
  if(u.r>.003){float d=middling(home,u,texel,blur);middle=share(d,blur);}
  float deep=max(0.,c.g-u.a);deep*=smoothstep(1.7,4.2,deep)*(1.-.92*c.a)*smoothstep(.22,.92,c.r)*.86;
  float height=max(deep,min(c.g-u.a,3.5)*(.25+.75*cover)*step(.003,c.r));
  height=mix(height,max(height,u.g+u.b-u.a),middle);
  frag=vec4(ice,1.-(1.-cover)*(1.-middle*.93),height,u.a);
  if(picture>0.){
    vec2 ir=infrared(home,texel);
    frag.y=mix(frag.y,.14+.86*ir.x,ir.y);
  }
#ifdef OBSERVED
  Seen o=look(home,texel);
  if(o.weight>0.){
    Column k=columnOf(home,texel,o,u.a);
    frag.x+=k.ice;
    if(picture>0.)frag.y=mix(frag.y,seenAt(o.uv,texel),o.weight);
    else frag.y=1.-(1.-frag.y)*(1.-k.cover);
    // The step up to a tall cloud would draw an outline from afar. Brightness varies gradually.
    frag.z=max(frag.z,1.6*k.cover);
  }
#endif
}`

// Shadows above each point. Every pass doubles the distance searched. Clouds that stand on
// their base darken everything up to the altitude in x, cast from the distance in y. Clouds
// that float, such as anvils and middle cloud, darken only the band from w up to z.
export const shade = `
uniform sampler2DArray previous,veilMap;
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
const vec2 NONE=vec2(-1.,30.);
vec4 shift(vec2 m,vec4 s,float d){
  float r=rise(m,d);vec2 band=s.zw-r;
  // The fall of the band tells how far it has come.
  float gone=max(0.,10.-s.z)*d/max(r,1.e-3);
  band.x-=loss(gone+d)-loss(gone);
  return vec4(s.x-r-loss(s.y+d)+loss(s.y),s.y+d,band.x>0.&&band.x>band.y?band:NONE);
}
// Keep the higher shadow. Its distance blends while two occluders trade places,
// so the penumbra and the haze never jump as the Sun moves.
vec4 farther(vec4 a,vec4 b){return vec4(max(a.x,b.x),mix(a.y,b.y,smoothstep(-.7,.7,b.x-a.x)),max(a.z,b.z),min(a.w,b.w));}
void main(){
  vec4 w=levels[int(layer)];
  float n=float(textureSize(previous,0).x);
  vec2 uv=gl_FragCoord.xy/n,m=w.xy+(uv-.5)*w.z;
  if(first>.5){
    // Shallow, translucent cloud casts no hard shadow.
    vec4 f=textureLod(fieldMap,vec3(uv,layers[int(layer)]),0.);
    
    float base=textureLod(veilMap,vec3(uv,layers[int(layer)]),0.).w;vec2 top=f.xz+MIDDLE;f.w-=MIDDLE;
    vec2 k=smoothstep(.06,.4,vec2(top.x-base,top.y+f.w));
    // An updraft reaches into its anvil.
    if(k.y>.02)top.x=mix(top.x,max(top.x,top.y),smoothstep(-4.5,-2.5,top.x+f.w));
    frag=vec4(mix(-1.,top.x,k.x),0.,k.y>.02?vec2(mix(-f.w,top.y,k.y),-f.w):NONE);return;
  }
  vec4 here=texelFetch(previous,ivec3(gl_FragCoord.xy,layers[int(layer)]),0);
  if(final>.5){
    // Occluders outside of this window come from the next larger one.
    if(int(layer)<LEVELS-1){
      float k=stretch(m);vec2 course=normalize(toward(m,4.)-m);
      vec2 q=(sign(course)*.5-(uv-.5))/(abs(course)+1.e-5)*sign(course);
      float d=min(q.x,q.y)*w.z/k;vec4 next=levels[int(layer)+1];
      vec2 far=(toward(m,d)-next.xy)/next.z+.5;
      if(max(abs(far.x-.5),abs(far.y-.5))<.5){
        vec4 s=textureLod(shadeMap,vec3(far,layers[int(layer)+1]),0.);s=shift(m,s,d);
        here=farther(here,s);
      }
    }
  }else{
    float d=stride*w.z/n/stretch(m);vec2 at_=(toward(m,d)-w.xy)/w.z+.5;
    if(max(abs(at_.x-.5),abs(at_.y-.5))<.5){
      vec4 s=textureLod(previous,vec3(at_,layers[int(layer)]),0.);s=shift(m,s,d);
      here=farther(here,s);
    }
  }
  frag=here;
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
