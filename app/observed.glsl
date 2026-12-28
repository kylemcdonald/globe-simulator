// Clouds that a satellite saw. scripts/satellite/sky.py puts its picture onto the ground in
// two layers. Here each place gets detail finer than the picture, with statistics learned
// from Sentinel-2, and its brightness becomes the depth of a cloud.
uniform sampler2DArray skyDisk,skyWide,skyNear; // whole disk at 4 km, tiles at 2 km and 500 m
uniform sampler3D grainMap;
uniform vec4 sky;    // longitude of the satellite as cosine and sine, whether it applies, detail
uniform vec3 wideCells[16],nearCells[64]; // column and row of the tile in each slot, ready
const float GRAIN=0.; // Share of the finest learned texture that is shape. The light draws the rest.
const float RAGGED=1.4; // The same for small scattered clouds.
const float LOBES=1.19; // Relief of the domes, as a share of the depth.
const float INNER=.551; // Share of the painted detail that shapes the top of a large cloud.
const float TUFT=1.; // Extra depth of small cumulus, which are as tall as they are wide.
const float HEAD=.5; // Height in km that a cloud smaller than a pixel approaches.
const float CLEAR=.148; // Brightness of open water in the calibration.

float ramp(float a,float b,float x){return smoothstep(a,b,x);}
// Smooth random field over kilometers, with unit variance.
float swell(vec3 v){
  vec3 f=fract(v);
  return (textureLod(grainMap,(floor(v)+.5+f*f*(3.-2.*f))/64.,0.).r-.5)*5.28;
}
#include <detail>

// Position in the fixed grid of the satellite, and trust, which ends before the limb.
vec3 gridAt(vec3 n){
  float g=n.z*sky.x+n.x*sky.y,e=n.x*sky.x-n.z*sky.y,a=inversesqrt(1.-.00669438*n.y*n.y);
  float x=6.61073288-g*a,y=e*a,z=.99330562*n.y*a;
  return vec3(.5+vec2(atan(y,length(vec2(x,z))),-atan(z,x))/.303744,ramp(.20,.36,g)*sky.z);
}
const float SIDE=678.,FULL=686.,EDGE=4.;
bool loaded(vec2 uv,vec3 cell,float count,out vec2 at){
  vec2 p=uv*count;at=(fract(p)*SIDE+EDGE)/FULL;
  return cell.z>0.&&all(equal(floor(p),cell.xy));
}
struct Seen{float mean,total,spread,skew,low,ice,high,weight;vec2 axis,uv;};
// `foot` is the texel of the map in km.
float brightness(vec2 uv,float foot,float coarse){
  float want=ramp(1.4,.75,foot);
  if(want<=0.)return coarse;
  ivec2 c=ivec2(uv*32.);int id=8*(c.y&7)+(c.x&7);vec2 at;
  if(!loaded(uv,nearCells[id],32.,at))return coarse;
  return mix(coarse,textureLod(skyNear,vec3(at,float(id)),0.).r,want);
}
// The red band as the satellite recorded it, on the ground.
float seenAt(vec2 uv,float foot){
  float lod=log2(max(1.,foot*float(textureSize(skyDisk,0).x)/10848.)),a=textureLod(skyDisk,vec3(uv,2.),lod).r;
  float want=ramp(1.4,.75,foot);
  ivec2 c=ivec2(uv*32.);int id=8*(c.y&7)+(c.x&7);vec2 at;
  if(want>0.&&loaded(uv,nearCells[id],32.,at))a=mix(a,textureLod(skyNear,vec3(at,float(id)),0.).g,want);
  return a;
}
vec4 plane(vec2 uv,float foot,int side){
  float lod=log2(max(1.,foot*float(textureSize(skyDisk,0).x)/10848.));
  vec4 a=textureLod(skyDisk,vec3(uv,float(side)),lod);
  float want=ramp(5.,2.6,foot);
  if(want<=0.)return a;
  ivec2 c=ivec2(uv*8.);int id=4*(c.y&3)+(c.x&3);vec2 at;
  if(loaded(uv,wideCells[id],8.,at))a=mix(a,textureLod(skyWide,vec3(at,float(2*id+side)),0.),want);
  return a;
}
// Reflected share of the sunlight, above that of the sea.
float albedo(float y){return clamp((1.05*y*y-.023)/.977,0.,.965);}
Seen look(vec3 n,float foot){
  Seen s;vec3 g=gridAt(n);s.uv=g.xy;s.weight=g.z;
  vec4 a=vec4(CLEAR,0.,.5,.28),b=vec4(0.,.58,.5,.5);
  if(g.z>0.){a=plane(g.xy,foot,0);b=plane(g.xy,foot,1);}
  s.mean=brightness(g.xy,foot,a.r);s.spread=a.g*.2;s.skew=(a.b-.5)*4.;s.low=a.a*5.;
  s.ice=b.r;s.high=b.g*18.;s.axis=2.*b.ba-1.;
  // Ice hides part of the lower cloud from the scan. What the ice does not explain of the
  // recorded light comes from below. Under opaque ice the mean already is the recorded light.
  s.total=s.mean;
  if(s.ice>.15&&g.z>0.){
    float lod=log2(max(1.,foot*float(textureSize(skyDisk,0).x)/10848.)),opaque=ramp(.62,.86,s.ice);
    s.total=mix(s.mean,textureLod(skyDisk,vec3(g.xy,2.),lod).r,ramp(.15,.4,s.ice)*(1.-opaque));
    float veil=.62*s.ice,rest=(albedo(s.total)-veil)/(1.-veil);
    s.mean=mix(s.mean,sqrt((max(0.,rest)*.977+.023)/1.05),ramp(.2,.42,s.ice)*(1.-opaque));
  }
  return s;
}

// ---------------------------------------------------------------- detail
vec4 patches(vec3 p,vec3 w,float foot){
  return w.x*pattern(p.yz,foot,vec2(0.))+w.y*pattern(p.zx,foot,vec2(0.))+w.z*pattern(p.xy,foot,vec2(0.));
}
vec3 caps(vec3 p,vec3 w,vec3 warp,vec3 fine,float foot){
  vec3 cap=vec3(0.);const vec2 none=vec2(0.);
  if(w.x>.001)cap+=w.x*billows(p.yz,none,warp.yz,fine.yz,foot,false,none);
  if(w.y>.001)cap+=w.y*billows(p.zx,none,warp.zx,fine.zx,foot,false,none);
  if(w.z>.001)cap+=w.z*billows(p.xy,none,warp.xy,fine.xy,foot,false,none);
  return cap/max(.98,w.x+w.y+w.z);
}
// Noise averaged along a direction, so only its strands remain.
float brushed(vec2 p,vec2 dir,float km){
  float v=0.;
  for(int j=-4;j<=4;j++){float t=float(j)*.25;v+=(1.-.75*t*t)*swell(vec3((p+km*t*dir)*1.92,19.));}
  return .253*v;
}
// Brightness of low cloud at the scale of the map. Same model as weather/globe.frag, which was
// fitted to Sentinel-2, but without its painted light: here the Sun lights the real shape.
float lowBrightness(vec3 n,float foot,Seen s,out float lobes,out float tuft){
  lobes=tuft=0.;
  float mean=s.mean,sigma=s.spread,skew=s.skew,ice=ramp(.6,.86,s.ice);
  float amount=(1.-ramp(.8,5.,foot))*sky.w;
  if(amount<=0.)return mean;
  vec3 q=n*R;
  float fullness=ramp(.13,.37,mean)*(1.-ramp(.70,1.,mean));
  mean+=(.87*swell(q*.104)+.56*swell(q*.291))*.005*fullness*amount;
  float fine=(1.-ramp(.095,.51,foot))*sky.w;
  if(fine<.001)return mean;
  float cover=mix(ramp(.17,.62,mean),ramp(.165,.27,mean),.26);
  vec3 a=abs(n),w=normalize(a*a*a*a);
  vec4 f=patches(q,w,max(foot,.08)); // The billows of the image pass are finer.
  float small=weatherDetail(f,mean,sigma,ice,skew,cover);
  vec3 warp=vec3(swell(q*.67),swell(q.zxy*.57),swell(q.yzx*.62)),pos=q+.16*warp+.045*f.yzw;
  float body=.65*swell(pos*.81)+.57*swell(pos.yzx*1.53)+.39*swell(pos.zxy*3.30),cluster=body;
  // A bright pixel with sea around it is a small cloud, not the edge of a large one.
  vec2 d=vec2(3.5/21696.,0.);
  vec4 ring=vec4(brightness(s.uv+d,foot,s.mean),brightness(s.uv-d,foot,s.mean),brightness(s.uv+d.yx,foot,s.mean),brightness(s.uv-d.yx,foot,s.mean));
  float around=dot(ring,vec4(.25)),contrast=.72*localContrast(s.mean,ring);
  float sparse=(1.-ramp(.177,.32,around))*(1.-ramp(.34,.59,mean))*(1.-ice),edge=ramp(.012,.046,sigma);
  tuft=fine*sparse;
  body=mix(body,.70*body+.54*swell(pos*3.8)+.33*small,sparse);
  // Small clouds are ragged. Large ones are made of domes, and the light draws the rest.
  small*=mix(GRAIN,RAGGED,sparse);
  float height=mix(s.low,s.high,ice);
  vec4 shapes=cloudForms(mean,sigma,skew,ice,cover,height,contrast);
  shapes.x=max(shapes.x,.79*ramp(.39,.61,mean)*ramp(.015,.034,sigma)*(1.-ramp(.61,.74,around))*(1.-ice)*(1.-shapes.y));
  float cut=.075*ramp(.18,.31,mean)*sparse;
  float y=cloudLight(mean-cut,sigma,ice,cover,skew,body,small,fine,height)+cut*(1.-fine);
  // Let the broad sheet breathe. A bright, locally uniform pixel offers
  // little evidence for individual rising heads, even at full coverage.
  float sheet=ramp(.42,.74,mean)*(1.-ramp(.025,.080,min(sigma,contrast*1.3)));
  float domed=(1.-ice)*ramp(.2,.42,mean+2.*sigma)*(1.-.94*sheet);
  if(domed>.001){
    vec3 cap=caps(q,w,warp,f.yzw*GRAIN,foot);
    lobes=fine*domed*(cap.x-.74);
    if(shapes.x>.001)y=mix(y,roundedLight(mean,body,small,cap,y),fine*shapes.x);
  }
  if(shapes.y>.001){
    vec3 p=q+.072*warp+.035*f.yzw;
    float m=.56*swell(p*1.92)+.44*swell(p.yzx*3.89)+.27*swell(p.zxy*7.4),side=m-.65*swell(p*1.92);
    y=mix(y,mean-.082+(.058+1.17*sigma)*(.95*body+.60*m+.18*side+.46*small),fine*shapes.y);
  }
  if(shapes.w>.001)y=mix(y,smallCumulus(mean,sigma,cover,.88*cluster,.82*small,.715*mix(q,pos,.19),y),.925*fine*shapes.w);
  // Low isolated piles rise gradually.
  float scatter=ramp(.17,.314,mean)*(1.-ramp(.62,.83,mean))*(1.-ramp(1.,2.65,height))*(1.-ice)*(1.-ramp(.27,.51,around));
  if(scatter>.001){
    vec3 p=q+.083*warp+.018*f.yzw;
    float mass=.68*cluster+.48*swell(p*2.22)+.27*swell(p.yzx*5.67)+.28*small;
    y=mix(y,.138+.704*ramp(.165,.906,mean+(.071+.94*sigma)*mass+.039*small),.91*fine*scatter);
  }
  // Long translucent bands of low cloud keep their strands.
  float linear=ramp(.48,1.36,height)*(1.-ramp(2.72,3.83,height))*(1.-ramp(.041,.074,sigma))*(1.-ice)*ramp(.185,.34,mean)*(1.-ramp(.47,.70,mean));
  if(linear>.001){
    vec2 g=ring.xz-ring.yw,along=vec2(g.y,-g.x)/max(.031,length(g)),at=(s.uv-.5)*10848.;
    float wisp=.84*brushed(at,along,1.08)+.36*brushed(at*2.56,along,1.10);
    y=mix(y,mean-.023+(.020+.34*sigma)*wisp+.37*sigma*cluster+.43*sigma*small,.94*linear*fine);
  }
  return mix(y,mean,.85*sheet);
}
// Share of the light that high ice stops, with strands along its own axis.
float iceOpacity(vec3 n,float foot,Seen s){
  float alpha=s.ice;
  if(alpha<.004)return 0.;
  float amount=(1.-ramp(.5,2.2,foot))*sky.w;
  if(amount<=0.)return alpha;
  vec2 km=(s.uv-.5)*10848.;
  float sure=length(s.axis),angle=sure>.001?.5*atan(s.axis.y,s.axis.x):0.;
  vec2 dir=vec2(cos(angle),sin(angle));
  km+=.11*vec2(swell(vec3(.41*km,6.)),swell(vec3(.44*km,12.)));
  float thread=brushed(km,dir,1.38);
  float strand=.47*brushed(1.32*km,dir,1.49)+.32*brushed(2.55*km,dir,1.42)+.18*brushed(5.*km,dir,1.);
  float body=.69*swell(vec3(.74*km,6.))+.51*swell(vec3(1.40*km,9.)),puff=.54*swell(vec3(2.65*km,11.))+.39*swell(vec3(6.4*km,13.));
  float loose=alpha*(1.-.82*alpha);
  float clear=ramp(.12,.5,sure);
  float add=loose*((.07*thread+.10*strand)*clear+.045*body+.035*puff);
  // Edges of an outflow fray into strands.
  vec2 d=vec2(5./10848.,0.);
  float side=length(vec2(plane(s.uv+d,foot,1).r-plane(s.uv-d,foot,1).r,plane(s.uv+d.yx,foot,1).r-plane(s.uv-d.yx,foot,1).r));
  add+=min(.27,side)*(.10*body+.10*puff+(.16*thread+.10*strand)*clear);
  return sat(alpha+amount*add);
}

// ---------------------------------------------------------------- depth
// Depth in km of a cloud that the renderer shows with brightness y, in steps of .1 from .15.
// Measured with the nine Sentinel-2 windows, so that light and depth agree at every level.
const float CURVE[9]=float[9](0.,.164,.271,.38,.501,.65,.851,1.17,1.89);
float knot(int i){return CURVE[i];}
float depthOf(float y){
  float x=clamp((y-.15)*10.,0.,7.999);int i=int(x);
  return mix(knot(i),knot(i+1),x-float(i));
}
uniform float amount,relief;
struct Column{float top,slabTop,slabBase,cover,ice;};
Column columnOf(vec3 n,float foot,Seen s,float base){
  Column c;
  float lobes,tuft,y=lowBrightness(n,foot,s,lobes,tuft);
  // Inside a large cloud the billows of the image pass make the detail, so its top stays smooth.
  y=mix(s.mean,y,mix(INNER,1.,max(tuft,1.-ramp(.24,.42,s.mean))));
  y=CLEAR+(y-CLEAR)*amount;
  float depth=depthOf(max(y,0.));depth*=mix(1.,TUFT,tuft);
  // The measured top limits how far the brightest parts rise.
  float room=max(.35,3.22*(s.low-base));
  // A small cumulus is no taller than it is wide, with a round head.
  room=mix(room,min(room,HEAD),tuft);
  depth=room*(1.-exp(-depth/room))*(1.+LOBES*max(-.22,lobes)); // Domes rise from a common body.
  float alpha=min(1.,iceOpacity(n,foot,s)*amount);
  // Below an opaque anvil only the core of the storm is known, by its brightness.
  float lid=ramp(.62,.86,s.ice);
  float core=ramp(.80,.95,s.mean)*ramp(.80,.95,s.ice)*ramp(6.,9.,s.high);
  float tower=max(0.,s.high-base-.4)*min(1.,amount);
  depth=mix(depth,mix(.3*min(depth,1.6),tower,core),lid);
  c.top=depth>.03?base+depth*relief:-1.;
  // Thin ice is a veil. Thick ice is a slab that swells toward the updraft. A slab hides what
  // is below, so it returns all the light that the satellite recorded there.
  // Transfer optical depth gradually from veil to volume. A binary ice
  // threshold used to extrude a cliff along an entire brightness contour.
  float body=ramp(.39,.94,alpha)*ramp(.75,2.,s.high-base);
  float light=max(0.,s.total+(y-s.mean)*(.4+.6*lid));
  float swellTop=0.;
  if(body>0.){
    vec3 q=n*R;
    float detail=sky.w*(1.-ramp(1.,5.,foot));
    swellTop=detail*(.25*swell(q*.075)+.12*swell(q.yzx*.255)+.08*swell(q.zxy*.68));
    body=sat(body+.54*swellTop*ramp(0.,.25,body));
  }
  float thick=body*body*(1.22*depthOf(light)+2.2*core)*relief;
  // Thin the edges from both sides, with rising cores and ragged outflow.
  c.slabTop=s.high+.35*(y-s.mean)*lid*4.+swellTop+.48*(body-1.);
  c.slabBase=c.slabTop-thick;
  if(thick<.015){c.slabTop=-30.;c.slabBase=30.;}
  c.ice=-log(1.-min(alpha,.97)*(1.-.65*body))/.42;
  c.cover=mix(albedo(y),albedo(light),body);
  float g=s.weight;
  // Give way to the forecast near the limb, where the satellite sees clouds from the side.
  if(g<1.){
    float k=ramp(.1,.8,g);
    if(c.top>0.)c.top=mix(base,c.top,k);
    if(c.top<base+.03)c.top=-1.;
    c.ice*=k;c.cover*=k;
    c.slabBase=mix(c.slabTop,c.slabBase,k);
    if(thick*k<.015)c.slabTop=-30.;
  }
  return c;
}
