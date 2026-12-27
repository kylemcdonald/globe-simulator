#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 frag;
uniform vec3 eye, sun, anchor;
uniform mat3 axes, anchorAxes;
uniform vec2 resolution, frame, sensor;
uniform vec2 offset;
uniform float altitude, exposure, haze, amount, glint, roughness, saturation, detail;
uniform float controls, reach, wind;
uniform vec3 balance;
uniform float contrast;
uniform vec4 weather;
uniform vec4 rect;
uniform sampler2D landMap, oceans, normals, deck, tile, field;
uniform sampler3D turbulence;
uniform int quality;

const float R=6371., PI=3.14159265;
const vec3 betaR=vec3(.0057,.0133,.0325);
const vec3 ozone=vec3(.00065,.00143,.00010);
float sat(float x){return clamp(x,0.,1.);}
float sq(float x){return x*x;}
float hash(vec2 p){
  vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
}
vec2 span(vec3 o, vec3 d,float radius){
  float b=dot(o,d);
  float q=radius*radius-dot(o+d*(-b),o+d*(-b));
  if(q<0.) return vec2(1e7,-1.);
  return -b+vec2(-1.,1.)*sqrt(q);
}
vec2 atlas(vec3 p){
  return vec2(atan(p.x,p.z)*(.5/PI)+.5,.5-asin(clamp(p.y,-1.,1.))/PI);
}
float noise3(vec3 p){ return textureLod(turbulence,p,0.).r; }
float edge(vec2 uv){
  vec2 q=min(uv,1.-uv);
  return min(q.x,q.y);
}

// Chapman-like slant optical depth. Treat the extinction below a grazing ray separately.
float mass(float mu,float h, float scale){
  float k=sqrt(.5*PI*R/scale);
  float a=abs(mu);
  float path=1./(a+.995/(k+R*a/scale));
  if(mu<0.) path=2.*k*exp(min(9.,.5*R*mu*mu/scale))-path;
  return path*scale*exp(-h/scale);
}
vec3 solar(float mu,float h){
  if(mu<-.18) return vec3(0.);
  float r=mass(mu,h,8.);
  float m=mass(mu,h,1.7);
  float o=mass(mu,max(0.,h-16.),11.);
  return exp(-betaR*r-vec3(.019,.021,.024)*haze*m-ozone*o)*
     smoothstep(-.011,.007,mu+sqrt(max(0.,2.*h/R)));
}
float hg(float c,float g){
  float m=max(.0001,1.+g*g-2.*g*c);
  return (1.-g*g)/(m*sqrt(m));
}
struct Ray {vec3 light;vec3 trans;};
float muView, phaseR, phaseM, jitter;
float farView, thick;
vec3 lightColor(float mu,float h){
  return solar(mu,h)*vec3(1.06,1.,.98);
}
void air(inout Ray ray,vec3 p,float h,float ds,float occlusion){
  float mu=dot(normalize(p),sun);
  vec3 r=betaR*exp(-h/8.);
  vec3 m=vec3(.019,.021,.024)*haze*exp(-h/1.7);
  vec3 k=r+m+ozone*max(0.,1.-abs(h-25.)/14.);
  vec3 t=exp(-k*ds);
  vec3 direct=lightColor(mu,h)*(r*phaseR+m*phaseM)*occlusion;
  // Forward-scattered light in the high haze reveals crepuscular shadows.
  float forward=hg(muView,.77)*exp(-sq((h-4.)/3.9));
  // A high aerosol layer stays sunlit after the surface goes dark. Its
  // single scattering is strongly affected by the long shadows of towers.
  float path=smoothstep(-.096,-.012,mu)*smoothstep(.002,.04,1.-muView)*(1.-smoothstep(.08,.29,mu));
  float visible=smoothstep(-.023,.032,mu+(h-3.)*.0051);
  vec3 beam=mix(vec3(.50,.54,.64),vec3(1.,.79,.54),visible);
  float lit=path*exp(-sq((h-6.4)/3.2))*haze*hg(muView,.81);
  direct+=.00024*forward*lightColor(mu,h)*occlusion*haze;
  direct+=.0012*beam*lit*sq(occlusion);
  vec3 sky=vec3(.022,.056,.104)*smoothstep(-.095,.15,mu)*(r+m)*mix(.61,1.,occlusion);
  ray.light+=ray.trans*((1.-t)/max(k,vec3(1.e-9)))*(direct+sky);
  ray.trans*=t;
}
void upper(inout Ray ray,vec3 ro,vec3 rd,float start,float end,int steps){
  if(end<=start)return;
  float ds=(end-start)/float(steps);
  for(int j=0;j<32;j++){
    if(j>=steps)break;
    vec3 p=ro+rd*(start+(float(j)+.5)*ds);
    air(ray,p,max(.01,length(p)-R),ds,1.);
  }
}

// A fixed projector converts a unit surface normal into the coordinates of a
// measured coverage field. This frame stays put when the visitor moves.
vec3 weatherMap(vec3 n,float lod){
  vec3 m=vec3(0.);
  float w=0.;
  if(controls>0.){
    vec3 v=transpose(anchorAxes)*(n*(R+weather.x+weather.y*.57)-anchor);
    vec2 uv=vec2(.5)+v.xy*frame/max(v.z,1.);
    w=controls*smoothstep(-.32,-.04,edge(uv)+.05*noise3(n*115.))*smoothstep(.015,.11,-dot(n,normalize(n*(R+weather.x+weather.y*.57)-anchor)));
    if(w>.001) m=textureLod(field,1.-abs(1.-abs(uv)),lod).rgb;
  }
  if(w<.999){
    vec2 uv=atlas(n);
    float c=textureLod(deck,uv,max(0.,lod-2.)).r;
    float g=textureLod(deck,uv,max(2.,lod)).r;
    float band=noise3(n*7.1);
    float formation=smoothstep(.21,.78,g*.89+band*.4);
    m=mix(vec3(c*.9+.14*band,g,formation),m,w);
  }
  return m;
}

float density(vec3 p, float lod, bool coarse){
  float h=length(p)-R;
  if(h<weather.x-.17 || h>thick || amount<=0.)return 0.;
  vec3 q=p+vec3(wind,0.,wind*.23);
  vec3 n=normalize(q);
  vec3 f=weatherMap(n,lod);
  float c=dot(f.xy,vec2(.79,.21))*min(1.,amount)+max(0.,amount-1.)*.37;
  // Regional ice clouds with wind shear, separate from the convective layer.
  float ice=0.;
  if(h>7. && h<12.6 && f.b>.09){
    vec3 shear=vec3(q.x*.0008,q.y*.0027,q.z*.0018);
    float veil=noise3(shear);
    vec3 streaks=q*.022;
    vec3 windAxis=normalize(vec3(n.z,.02,-n.x));
    streaks-=.93*windAxis*dot(streaks,windAxis);
    float thread=noise3(streaks+vec3(.4*veil));
    float z=(h-9.1-1.44*veil);
    float regime=smoothstep(.23,.77,veil)*smoothstep(.09,.59,f.b);
    ice=amount*.056*regime*exp(-2.4*z*z)*smoothstep(.17,.78,thread);
  }
  if(c<.018)return ice;
  float main=noise3(q*.0071);
  float updraft=.74*main+.26*noise3(q*.00125);
  float tower=f.b*smoothstep(.26,.93,f.g+.75*(updraft-.52));
  float spread=weather.z*sat((weather.z-3.)/5.);
  float depth=weather.y*(.45+.70*c)+weather.z*tower*(.14+1.22*updraft);
  // A broad cap above strong updrafts. The neighborhood term widens the
  // anvil without reproducing the same footprint at every altitude.
  if(spread>.1 && h>4. && f.b>.25){
    float cap=exp(-sq((h-4.-spread*.64-updraft*1.4)/.94));
    float outflow=smoothstep(.42,.78,f.b+.32*(noise3(q*.0033)-.55));
    ice+=amount*.139*outflow*cap*smoothstep(.23,.63,f.g+main*.23)*smoothstep(.04,.73,main);
  }
  float z=(h-weather.x)/max(depth,.18);
  float shape=smoothstep(-.05,.26,z)*(1.-smoothstep(.39,1.02,z));
  if(shape<=0.)return ice;
  float erosion=noise3(q*.024+main*.018);
  if(!coarse)erosion=erosion*.58+.42*noise3(q*.178+erosion*.015);
  float cloud=c+.51*(main-.5)+1.08*(erosion-.515)-.33*(1.-shape);
  return ice+weather.w*shape*smoothstep(.022,.73,cloud)*(.65+1.61*c);
}
float shadow(vec3 p, float h, float u, int steps,float stride){
  float ds=min(198.,(thick-h)/max(.056,u+.016));
  if(ds<=0. || amount<.001) return 1.;
  float occ=0., last=0.;
  for(int i=0;i<22;i++){
    if(i>=steps)break;
    float a=(float(i)+1.)/float(steps);
    float end=ds*mix(a*a,a,.52);
    float s=mix(last,end,stride);
    occ+=min(4.,density(p+sun*s,1.1,true)*(end-last));
    if(occ>5.2)break;
    last=end;
  }
  return exp(-occ);
}

// Integrate both particle populations along the same ray. Cloud shadows
// modulate low-altitude in-scattering even at points in clear air.
void lower(inout Ray ray,vec3 ro,vec3 rd,float start,float end){
  int count=quality>1?56:(quality==1?30:13);
  float ds=(end-start)/float(count);
  float occ=1., mu=0.;
  vec3 direct=vec3(0.);
  float ambient=0.;
  float source=.14+.137*hg(muView,.61)+.10*hg(muView,-.32);
  float stepAir=min(4.,float(count));
  for(int j=0;j<56;j++){
    if(j>=count || ray.trans.r<.004)break;
    float t=start+(float(j)+mix(jitter,.5,smoothstep(.996,.9995,muView)*.96))*ds;
    vec3 p=ro+rd*t;
    float h=max(.0,length(p)-R);
    if(j%4==0){
      float len=min(stepAir,float(count-j))*ds;
      vec3 mid=ro+rd*(start+float(j)*ds+.5*len);
      float a=max(.0,length(mid)-R);
      mu=dot(normalize(mid),sun);
      ambient=smoothstep(-.11,.21,mu);
      direct=lightColor(mu,a);
      occ=1.;
      if(mu>-.09 && mu<.43 && quality>0 && a<thick && reach>0.)
        occ=shadow(mid,a,mu,quality>1?20:8,.15+.7*jitter);
      air(ray,mid,a,len,mix(1.,.05+.95*occ,reach));
    }
    float c=density(p,0.,false);
    if(c<=.0001)continue;
    float local=1.;
    if(mu>-.085){
      float d=0.;
      float s=.16;
      for(int k=0;k<5;k++){
        if(quality==0 && k>=2)break;
        d+=density(p+sun*s,.65,true)*s;
        s*=2.35;
      }
      local=exp(-d*.93);
    }
    float a=1.-exp(-c*ds);
    float multiple=.34+.42*sqrt(max(0.,mu))+.24*local;
    vec3 fill=vec3(.116,.169,.254)*ambient*multiple;
    float side=.29+.76*max(0.,mu)+source;
    vec3 radiance=fill+direct*side*(.078+.922*pow(local,.65))*(.6+.4*occ);
    ray.light+=ray.trans*radiance*a;
    ray.trans*=1.-a;
  }
}

vec3 surface(vec3 p,vec3 rd,float footprint){
  vec3 n=normalize(p);
  vec2 uv=atlas(n);
  float u=dot(n,sun), v=max(.025,dot(n,-rd));
  float l=max(0.,log2(footprint/4.89));
  vec3 land=textureLod(landMap,uv,l).rgb;
  vec3 props=textureLod(normals,uv,max(l-1.,0.)).rgb;
  float water=textureLod(oceans,uv,l).r;
  vec3 sea=vec3(.0009,.013,.043);
  vec3 albedo=pow(land,vec3(2.08))*vec3(.78,.77,.76);
  // High-resolution Sentinel-2 mosaic with JRC surface water in alpha.
  if(detail>0.){
    vec2 ll=vec2(uv.x*360.-180.,90.-uv.y*180.);
    vec2 coord=(ll-rect.xy)/(rect.zw-rect.xy);
    coord.y=1.-coord.y;
    if(detail>1.5){
      float north=asinh(tan(clamp(ll.y,-84.9,84.9)*PI/180.));
      vec2 cell=vec2(uv.x,.5-north/(2.*PI))*rect.z-rect.xy;
      cell.x-=rect.z*round((cell.x-2.)/rect.z);
      coord=cell/rect.w;
    }
    float blend=smoothstep(.0,.078,edge(coord));
    if(blend>0.){
      float scale=float(textureSize(tile,0).x)/((rect.z-rect.x)*111.);
      if(detail>1.5)scale=256.*rect.z/(40030.*max(.1,cos(ll.y*PI/180.)));
      vec4 s=textureLod(tile,coord,max(0.,log2(footprint*scale)));
      water=mix(water,sat((1.-s.a)*1.0625),blend);
      if(s.a<.001)blend=0.;
      vec3 sand=pow(s.rgb,vec3(1.93));
      sand=mix(sand,vec3(dot(sand,vec3(.31,.55,.14))),.24);
      albedo=mix(albedo,sand*.9,blend);
      float shallow=smoothstep(.16,.55,s.g)*smoothstep(.012,.19,s.g-s.r);
      sea+=blend*vec3(.006,.208,.27)*shallow;
    }
  }
  vec3 east=normalize(vec3(n.z,0.,-n.x));
  vec3 sn=normalize(n+(east*(props.r-.5)+cross(n,east)*(props.g-.5))*.84);
  float lit=max(0.,dot(sn,sun));
  vec3 sunlight=lightColor(u,0.);
  float ao=1.;
  if(amount>0. && u>-.01){
    if(farView>.5){
      vec3 q=normalize(p+sun*(4./max(.06,u)));
      ao=exp(-textureLod(deck,atlas(q),l).r*amount*3.5);
    }else ao=shadow(p,0.,u,quality>1?13:(quality==1?9:5),.48+.06*jitter);
  }
  ao=mix(1.,ao,reach);
  vec3 diffuse=(albedo*(.97*lit+.03)*sunlight);
  vec3 sky=vec3(.032,.055,.099)*smoothstep(-.076,.3,u);
  // Isotropic slope distribution, Fresnel and masking. No resolved water waves.
  vec3 halfV=normalize(sun-rd);
  float h=max(.001,dot(n,halfV));
  float slope2=max(0.,1.-h*h)/(h*h);
  float D=exp(-slope2/sq(roughness))/(sq(roughness)*sq(sq(h)));
  float F=.0204+.9796*pow(1.-sat(dot(sun,halfV)),5.);
  float mask=smoothstep(-.02,.12,u)*(.37+.63*smoothstep(.0,.2,v));
  float highlight=D*F*mask/(4.*v)*glint;
  vec3 ocean=sea*(.26+.67*sat(u))*smoothstep(-.06,.25,u);
  ocean+=vec3(.022,.054,.105)*pow(1.-v,3.)*smoothstep(-.04,.34,u);
  vec3 result=mix(diffuse,highlight*sunlight,water)*ao;
  result+=mix(albedo*sky,ocean,water)*(.27+.73*ao);
  float cities=pow(sat((props.b-.073)*1.33),1.67);
  result+=vec3(1.,.55,.2)*cities*1.64*(1.-smoothstep(-.21,.035,u))*(1.-water);
  return result;
}

vec3 distantCloud(vec3 p,vec3 rd,float footprint){
  vec3 n=normalize(p);
  float mu=dot(n,sun);
  vec2 uv=atlas(n);
  float lod=max(0.,log2(footprint/4.89));
  float cloud=textureLod(deck,uv,lod).r;
  float neighbor=textureLod(deck,atlas(normalize(p+sun*11.)),lod).r;
  float shape=clamp(.95+(cloud-neighbor)*1.25,.48,1.35);
  return (vec3(.111,.15,.205)*smoothstep(-.11,.29,mu)
          +lightColor(mu,5.)*(.34+1.15*max(mu,0.))*shape);
}

vec3 space(vec3 rd,float viewHeight,float visibility){
  float sep=length(rd-sun);
  float stars=0.;
  if(altitude>1200.){
    vec2 pos=atlas(rd)*vec2(4100.,2050.);
    vec2 cell=floor(pos);
    vec2 delta=fract(pos)-.17-.66*vec2(hash(cell+1.2),hash(cell+2.3));
    float seed=hash(cell);
    stars=smoothstep(.977,1.,seed)*exp(-dot(delta,delta)*68.)*smoothstep(1200.,2600.,altitude);
  }
  vec3 color=vec3(.000018,.000026,.000056)+stars*vec3(.21,.26,.37);
  float limb=1.-smoothstep(50.,130.,viewHeight);
  float halo=exp(-sep*143.)*.145+exp(-sep*24.)*.006;
  color+=visibility*halo*mix(vec3(.41,.56,1.),vec3(.58,.31,1.),limb);
  color+=vec3(1200.,1200.,1350.)*(1.-smoothstep(.00452,.00484,sep));
  return color;
}

vec3 simulate(vec3 rd,float pixel){
  muView=dot(rd,sun);
  phaseR=.1875*(1.+sq(muView));
  phaseM=.212*hg(muView,.77)+.038*hg(muView,.93);
  vec2 earth=span(eye,rd,R);
  vec2 atm=span(eye,rd,R+98.);
  float tangent=length(cross(eye,rd))-R;
  // Angular clearance of the Sun's center from the solid limb. The disk
  // itself is clipped per ray. Fade its scattered halo over one diameter.
  float range=length(eye);
  float clearance=(sqrt(altitude*(2.*R+altitude))+dot(eye,sun))/R;
  float visibility=smoothstep(-.00465,.00465,clearance);
  float sunUp=dot(eye,sun)<0.?length(cross(eye,sun))-R:range-R;
  bool hit=earth.y>0.;
  float sep=length(rd-sun);
  float grazing=visibility*(1.-smoothstep(25.,170.,sunUp))*(1.-smoothstep(.04,.125,sep));
  vec3 halo=vec3(.52,.39,.96)*(.44*exp(-sq(sep/.009))+.026*exp(-sq(sep/.016)))*grazing;
  halo+=vec3(.8,.77,1.)*(.74*exp(-sq(sep/.067))+.096*exp(-sq(sep/.11)))*
         (1.-grazing)*smoothstep(20.,130.,sunUp);
  vec3 background=space(rd,tangent,visibility);
  if(atm.y<0.)return background+halo;
  float stop=hit?earth.x:atm.y;
  float start=max(0.,atm.x);
  Ray ray=Ray(vec3(0.),vec3(1.));
  farView=step(1350.,altitude);
  thick=max(12.6,weather.x+weather.y*1.55+weather.z*1.34);
  float height=farView>.5?4.:max(13.,thick);
  vec2 layer=span(eye,rd,R+height);
  float entry=min(layer.x,stop);
  upper(ray,eye,rd,start,entry,quality==0?9:(hit?16:26));
  if(layer.y>0.){
    if(farView>.5){
      vec3 p=eye+rd*entry;
      float lod=max(0.,log2(pixel*entry/4.89));
      float c=textureLod(deck,atlas(normalize(p)),lod).r;
      float a=1.-exp(-3.3*pow(c,1.38)*amount);
      ray.light+=ray.trans*distantCloud(p,rd,pixel*entry)*a;
      ray.trans*=1.-a;
      upper(ray,eye,rd,entry,stop,hit?3:12);
    }else{
      lower(ray,eye,rd,entry,min(layer.y,stop));
      if(!hit)upper(ray,eye,rd,layer.y,stop,14);
    }
  }
  vec3 ground=hit?surface(eye+rd*stop,rd,pixel*stop):background;
  // Extra multiple scattering along grazing paths, with a blue stratospheric limb.
  vec3 edgePoint=normalize(eye+rd*(hit?stop:-dot(eye,rd)));
  float day=smoothstep(-.085,.23,dot(edgePoint,sun));
  float rim=hit?exp(-max(0.,-tangent)*.0024):exp(-abs(tangent-10.)*.047);
  vec3 extra=vec3(.005,.058,.137)*rim*day*(1.-smoothstep(44.,97.,tangent))*mix(.5,1.,farView);
  extra+=farView*(vec3(.0026,.0041,.0088)*float(hit)+
            rim*vec3(.00092,.009,.032)*(1.-smoothstep(30.,90.,tangent)));
  vec3 result=ray.light*vec3(.8,.974,1.06)+ray.trans*ground+extra;
  // At sunrise the light is filtered through a long tangent path. The
  // strongest forward scattering comes from a narrow band above the cloud deck.
  float illum=exp(-sq((sunUp-13.)/26.));
  float band=exp(-sq((tangent-13.)/1.83));
  float fringe=exp(-sq((tangent-8.)/4.7));
  vec3 heightColor=vec3(.76,.094,.007)*fringe+vec3(1.1,.74,.245)*band;
  float filaments=noise3(edgePoint*63.+vec3(tangent*.31,0.,0.));
  filaments*=noise3(edgePoint*130.+vec3(tangent*.14));
  filaments=smoothstep(.01,.52,filaments);
  vec3 transmission=sqrt(ray.trans);
  vec3 strip=heightColor*pow(transmission,vec3(.43))*illum*grazing*
             (.08+21.*exp(-sep*96.))*(.095+1.4*filaments);
  result*=mix(vec3(1.),vec3(.062,.04,.039),grazing*(1.-smoothstep(45.,96.,tangent)));
  if(!hit)result+=(strip+halo)*smoothstep(0.,5.,tangent);
  return result;
}

void main(){
  vec2 xy=gl_FragCoord.xy/resolution-.5-offset;
  vec3 rd=normalize(axes*vec3(xy*sensor,1.));
  jitter=.1+.8*hash(gl_FragCoord.xy);
  vec3 color=simulate(rd,sensor.x/resolution.x);
  color*=exp2(exposure)*(1.-.21*dot(xy,xy));
  color=max(vec3(0.),mix(vec3(dot(color,vec3(.21,.72,.07))),color,saturation));
  // A soft shoulder preserves structure in sunlit clouds.
  color=color/(.92+color*.66);
  color=pow(min(color,vec3(1.)),vec3(.5));
  color*=vec3(.988,1.,.987);
  color=clamp(1.115*color-.039,0.,1.);
  // Per-capture white balance, preserving neutral highlights.
  color=pow(color,vec3(contrast));
  color*=mix(balance,vec3(1.),smoothstep(.64,1.,min(color.r,min(color.g,color.b))));
  frag=vec4(color+(jitter-.5)*.018,1.);
}
