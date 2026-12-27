#version 300 es
precision highp float;
precision highp sampler3D;
precision highp sampler2DArray;
#ifdef OCCLUSION
layout(location=0) out vec4 slices[8];
uniform float firstSlice;
#else
out vec4 frag;
uniform sampler2DArray occlusion;
#endif
// Pixels between neighboring rays of the occlusion grid. Zero disables it.
uniform float stride;
uniform vec3 eye, sun, anchor;
uniform mat3 axes, anchorAxes;
uniform vec2 resolution, frame, sensor;
uniform vec2 offset;
uniform float altitude, exposure, haze, amount, glint, roughness, saturation, detail;
uniform float controls, reach, wind, depth;
uniform vec3 balance;
uniform float contrast;
uniform vec4 weather;
uniform vec4 rect,localRect,oldRect;
uniform sampler2D localMap,oldMap;
uniform float transition;
uniform sampler2D landMap, oceans, normals, deck, tile, field;
uniform sampler3D turbulence;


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
  return vec2(atan(p.x,p.z)*(.5/PI)+.5,.5-atan(p.y,length(p.xz))/PI);
}
// Longitude texels converge at high latitudes. Filter the equirectangular
// fields by their physical width so orbital swaths do not alias near a pole.
float globeLod(vec3 n,float foot){
  float width=float(textureSize(deck,0).x)/40030.;
  return log2(max(1.,foot*width/max(.025,length(n.xz))));
}
float weatherLod(vec3 n,float foot){
  return globeLod(n,max(foot,4.89*smoothstep(.67,.96,abs(n.y))));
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
float muView, phaseR, phaseM, pixelSize;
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

// Evaluate all scales on the sphere in kilometers. Independent rotations
// keep the repeat vectors of adjacent octaves out of alignment.
const mat3 turn=mat3(.36,.48,-.80, -.80,.60,0., .48,.64,.60);
vec3 eddies(vec3 p,float frequency,float foot){
  float lod=log2(max(1.,128.*frequency*foot));
  return textureLod(turbulence,p*frequency,lod).rgb;
}

// The projected field has finite support. Near its perimeter, use the mean
// moisture of an increasingly wide *interior* neighborhood to seed new
// cells in the surrounding air. No reflected or wrapped samples.
vec4 weatherMap(vec3 n,float foot,vec3 broad,vec3 system){
  vec3 measured=vec3(0.), fringe=vec3(0.);
  float w=0., influence=0.;
  if(controls>0.){
    vec3 path=n*(R+weather.x+weather.y*.57)-anchor;
    vec3 v=transpose(anchorAxes)*path;
    vec2 uv=vec2(.5)+v.xy*frame/max(v.z,1.);
    float facing=controls*smoothstep(.012,.105,-dot(n,normalize(path)));
    vec2 delta=uv-.5;
    float radius=length(delta)+.34*(broad.r-.5)+.21*(system.r-.5);
    influence=facing*(1.-smoothstep(.54,1.38,radius));
    if(influence>0.){
      float size=float(textureSize(field,0).x);
      float scale=size*frame.x/max(v.z,1.);
      float margin=edge(uv);
      w=smoothstep(0.,.095+.055*system.g,margin);
      if(w>0.)measured=textureLod(field,uv,log2(max(1.,foot*scale))).rgb;
      if(w<1.){
        float width=min(.49,.027+.52*max(0.,-margin));
        vec2 pos=clamp(uv+width*(system.rg-.5),vec2(width),vec2(1.-width));
        fringe=textureLod(field,pos,log2(width*size)).rgb;
      }
    }
  }
  if(w*influence>=1.)return vec4(measured,1.);
  vec2 uv=atlas(n);
  float lod=weatherLod(n,foot);
  float c=textureLod(deck,uv,lod).r;
  float g=textureLod(deck,uv,max(2.,lod)).r;
  float formation=smoothstep(.18,.79,.86*g+.55*broad.r-.095);
  float humidity=.42*(broad.g-.5)+.21*(system.r-.5);
  // Break up broad decks with dry air at synoptic and mesoscale.
  vec3 global=vec3(.81*c+.072+humidity,g,formation);
  // Newly formed cells share humidity, but have their own shapes.
  fringe.xy=fringe.xy*(.85+humidity)+(.27*c+.12+humidity)*.43;
  fringe.z*=.69+.54*system.g;
  return vec4(mix(global,mix(fringe,measured,w),influence),influence);
}

// Vertical extent of a convective column, in km, for a given updraft strength.
float column(vec4 profile,vec4 f,float c,float growth){
  float updraft=smoothstep(.27,.79,growth);
  float tower=f.b*smoothstep(.25,.88,f.g+.82*(growth-.49));
  return max(.18,profile.y*(.27+.51*c+.72*updraft)+profile.z*tower*(.055+1.1*updraft));
}

float density(vec3 p,float foot,bool coarse){
  float h=length(p)-R;
  if(h<.28 || h>thick || amount<=0.)return 0.;
  vec3 q=p+vec3(wind,0.,wind*.23);
  vec3 region=eddies(turn*q,.00083,max(foot,11.));

  // Advect smaller cells in the broad flow. A changing shear displaces
  // dense rising cores from the dry, wind-swept summits.
  vec3 flow=vec3(region.rg-.5,region.g-region.r);
  vec3 shear=vec3(.34,-.19,.18)+.88*flow;
  vec3 up=normalize(q);
  // Keep the footprint of a rising parcel coherent through its height.
  // The individual eddies still evolve vertically and lean with the wind.
  vec3 a=turn*(q+flow*30.-(shear*.48+.26*up)*(h-1.5));
  vec3 system=eddies(a.yzx,.00437,max(foot,1.75));
  vec3 n=normalize(q-(h-2.)*shear+(system.grg-.5)*.86);
  vec4 f=weatherMap(n,foot,region,system);
  float c=dot(f.xy,vec2(.77,.23))*min(1.,amount)+max(0.,amount-1.)*.37;
  c-=.16*max(0.,1.-amount);
  if(c<.002 && f.b<.08)return 0.;
  float cumulus=smoothstep(.16,.79,region.r*.69+system.g*.45-.18*abs(up.y));
  vec4 climate=vec4(1.05+.54*region.g,1.15+1.08*cumulus,1.3+5.8*cumulus,1.87);
  climate.yz*=depth;
  vec4 profile=mix(climate,weather,f.w);
  // Bound the column before sampling the finer scales. Noise lies in 0–1, so
  // a sample outside of these limits can only ever contain high ice.
  bool cirrus=h>7. && h<13. && f.b>.08;
  float spread=profile.z*smoothstep(5.8,9.,profile.z);
  bool anvil=c>0. && spread>.1 && h>4. && f.b>.23;
  float lowest=profile.x*(.68+.55*region.g);
  float growth=.36*system.g+.64;
  float limit=column(profile,f,c,growth);
  bool cumuliform=c>0. && h<=lowest+.21*profile.x+1.09*limit && h>=lowest-.09*limit;
  if(!cirrus && !anvil && !cumuliform)return 0.;
  vec3 b=turn*(a+vec3(system.rg-.5,system.g-system.r)*5.32);
  vec3 cell=eddies(b,.0187,foot);
  float ice=0.;
  if(cirrus){
    // Stretch ice crystals in the wind frame. Only the tropopause carries
    // this thin layer, so its shadow is separate from that of low cloud.
    vec3 stream=turn*(b+cell.grb*.93);
    stream.z*=.19;
    float veil=smoothstep(.26,.81,region.g)*smoothstep(.08,.62,f.b);
    float z=(h-8.2-2.7*system.r);
    float thread=eddies(stream,.039,foot).r;
    ice=amount*.082*veil*exp(-1.7*z*z)*smoothstep(.17,.82,thread);
  }
  float base=profile.x*(.68+.55*region.g+.21*cell.g);
  if(cumuliform){
    growth=.36*system.g+.42*cell.r+.22;
    limit=column(profile,f,c,growth);
    cumuliform=h<=base+1.09*limit && h>=base-.09*limit;
  }
  // Outflow is high and thin. Only strong convective regions can sustain it.
  if(anvil){
    float cap=exp(-sq((h-3.3-spread*.64-system.g*1.83-cell.g*.72)/.79));
    float outflow=smoothstep(.39,.8,f.b+.42*(region.g-.55));
    ice+=amount*.128*outflow*cap*smoothstep(.08,.32,f.g+system.r*.17)*(.23+1.2*cell.g);
  }
  if(!cumuliform)return ice;
  vec3 cells=turn*(b.zxy+1.28*(cell.grb-.5));
  vec3 structure=eddies(cells,.067,foot);
  float lump=mix(structure.r,structure.b,.24+.44*cumulus);
  growth=.36*system.g+.42*cell.r+.22*lump;
  float updraft=smoothstep(.27,.79,growth);
  float extent=column(profile,f,c,growth);
  float z=(h-base)/extent;
  if(z<-.09 || z>=1.09)return ice;
  float shape=smoothstep(-.09,.17,z)*(1.-smoothstep(.38,1.09,z));
  // The smallest elements sculpt boundaries. Keep a solid core in cloud
  // interiors while allowing broken cells in between rising columns.
  float dry=.25*(1.-smoothstep(0.,.12,c));
  float cloud=c+.29*(system.r-.5)+.48*(cell.g-.5)+.69*(lump-.5)-.36*(1.-shape)-.027-dry;
  // A convective field is a collection of opaque, sunlit cores. Marine
  // sheets carry less contrast and allow more light through the gaps.
  float broken=smoothstep(.2,.89,cumulus+.34*cell.r);
  float cellMask=.22*(cell.b-.5)+.21*(structure.g-.5)-.104;
  cloud+=(1.-f.w)*(cellMask*broken-.03);
  float threshold=mix(.05,.018,f.w);
  float fine=mix(.5,lump,.57);
  if(!coarse){
    // Even the strongest crests cannot condense cloud here.
    if(cloud+.83*(foot<.35?.905:.5)<=threshold)return ice;
    // Keep fine features coherent through part of the column and let
    // the air above the cloud base erode them at a different rate.
    vec3 column=turn*(q-up*(h-2.)*.48+.93*(cell.brg-.5)+system.grg*3.8);
    vec3 curls=eddies(turn*(column+structure.brg*.35),.233,foot);
    fine=mix(curls.g,curls.b,.62*updraft);
    if(foot<.35){
      vec3 crest=eddies(turn*(cells.yzx+curls.grb*.14),.861,foot);
      fine+=.81*(crest.r-.5)*(1.-smoothstep(.13,.35,foot));
    }
  }
  cloud+=.83*(fine-.5);
  float softness=mix(.61-.18*broken,.83,f.w);
  float extinction=smoothstep(threshold,softness,cloud)*(.66+1.26*c);
  return ice+profile.w*shape*extinction*smoothstep(0.,.065,c)*(.66+.57*sat(z*1.9));
}
float shadow(vec3 p, float h, float u, int steps,float foot){
  float ds=min(198.,(thick-h)/max(.056,u+.016));
  if(ds<=0. || amount<.001) return 1.;
  float occ=0., last=0.;
  for(int i=0;i<32;i++){
    if(i>=steps)break;
    float a=(float(i)+1.)/float(steps);
    float end=ds*mix(a*a,a,.28);
    float s=.5*(last+end);
    occ+=min(4.,density(p+sun*s,max(foot,.29*(end-last)),true)*(end-last));
    if(occ>5.2)break;
    last=end;
  }
  return exp(-occ);
}

// Sample positions through the cloud layer. The occlusion pass and the final
// image traverse identical groups of four intervals.
struct March {float count,bend,scale;};
March intervals(vec3 ro,vec3 rd,float start,float end){
  // Resolve the same density at telephoto scale. Pick the spacing from
  // projected kilometers per pixel, regardless of interaction state.
  float zoom=1.-smoothstep(.014,.16,pixelSize*altitude);
  float count=88.+168.*zoom;
  // A quadratic change of variable resolves low, shallow cloud even at
  // long focal lengths. Return to uniform path length at the limb.
  float bend=.77*smoothstep(.04,.4,-dot(rd,normalize(ro+rd*end)));
  return March(count,bend,(end-start)/count);
}
float sunlight(vec3 mid,float a,float mu,float foot){
  if(mu>-.09 && mu<.43 && a<thick && reach>0.)return shadow(mid,a,mu,30,foot);
  return 1.;
}

#ifndef OCCLUSION
// Integrate both particle populations along the same ray. Cloud shadows
// modulate low-altitude in-scattering even at points in clear air.
void lower(inout Ray ray,vec3 ro,vec3 rd,float start,float end,bool gridded){
  March m=intervals(ro,rd,start,end);
  float source=.14+.137*hg(muView,.61)+.10*hg(muView,-.32);
  vec2 grid=(gl_FragCoord.xy-.5)/stride+.5;
  grid/=vec2(textureSize(occlusion,0).xy);
  float local=1.;
  for(int g=0;g<64;g++){
    float index=float(g)*4.;
    float left=m.count-index;
    if(left<=0. || ray.trans.r<.004)break;
    float u=index/m.count;
    float begin=start+index*m.scale*(1.+m.bend*(1.-u));
    float group=min(4.,left);
    float len=group*m.scale*(1.+m.bend*(1.-2.*u-group/m.count));
    vec3 mid=ro+rd*(begin+.5*len);
    float a=max(.0,length(mid)-R);
    float mu=dot(normalize(mid),sun);
    float ambient=smoothstep(-.11,.21,mu);
    vec3 direct=lightColor(mu,a);
    float occ;
    if(gridded)occ=textureLod(occlusion,vec3(grid,float(g>>2)),0.)[g&3];
    else{
      float ds=min(1.,left)*m.scale*(1.+m.bend*(1.-2.*u-min(1.,left)/m.count));
      occ=sunlight(mid,a,mu,max(.41*ds,pixelSize*(begin+.32*ds)*.84));
    }
    air(ray,mid,a,len,mix(1.,.05+.95*occ,reach));
    for(int i=0;i<4;i++){
      float j=index+float(i);
      left=m.count-j;
      if(left<=0. || ray.trans.r<.004)break;
      u=j/m.count;
      begin=start+j*m.scale*(1.+m.bend*(1.-u));
      float portion=min(1.,left);
      float ds=portion*m.scale*(1.+m.bend*(1.-2.*u-portion/m.count));
      // A fixed low discrepancy sequence breaks up coherent slices on
      // shallow rays. Every pixel traverses the same ordered intervals.
      float t=begin+(.32+.36*fract(j*.618034))*ds;
      vec3 p=ro+rd*t;
      float foot=max(.41*ds,pixelSize*t*.84);
      float c=density(p,foot,false);
      if(c<=.0001)continue;
      float a=1.-exp(-c*ds);
      // Samples adding less than a thousandth of the pixel reuse the last
      // shading value. This is well below one 8-bit step.
      if(mu<=-.085)local=1.;
      else if(ray.trans.r*a>.001){
        float d=0.;
        float s=.16;
        for(int k=0;k<5;k++){
          d+=density(p+sun*s,max(foot,.13*s),true)*s;
          s*=2.35;
        }
        local=exp(-d*.93);
      }
      float multiple=.38+.36*sqrt(max(0.,mu))+.26*local;
      vec3 fill=vec3(.116,.169,.254)*ambient*multiple;
      float side=.29+.76*max(0.,mu)+source;
      vec3 radiance=fill+direct*side*(.058+.71*local+.232*pow(local,.22))*(.6+.4*occ);
      ray.light+=ray.trans*radiance*a;
      ray.trans*=1.-a;
    }
  }
}
#endif

// Both the bundled and streamed mosaics store reflectance plus a water
// mask. Fade between complete materials so shorelines and glint agree.
struct Material {vec3 albedo; vec3 sea; float water;};
Material combine(Material a,Material b,float amount){
  return Material(mix(a.albedo,b.albedo,amount),mix(a.sea,b.sea,amount),mix(a.water,b.water,amount));
}
Material sampleTile(Material base,sampler2D source,vec2 coord,float width,float weight){
  weight*=smoothstep(0.,.086,edge(coord));
  if(weight<=0.)return base;
  vec4 s=textureLod(source,coord,log2(max(1.,width)));
  if(s.a<.001)return base;
  vec3 sand=pow(s.rgb,vec3(1.93));
  sand=mix(sand,vec3(dot(sand,vec3(.31,.55,.14))),.24);
  float shallow=smoothstep(.16,.55,s.g)*smoothstep(.012,.19,s.g-s.r);
  vec3 sea=vec3(.0009,.013,.043)+vec3(.006,.208,.27)*shallow;
  return combine(base,Material(sand*.9,sea,sat((1.-s.a)*1.0625)),weight);
}
Material mercator(Material base,sampler2D source,vec4 grid,vec2 uv,float foot,float density){
  if(grid.z==0.)return base;
  vec2 cell=uv*grid.z-grid.xy;
  cell.x-=grid.z*round((cell.x-.5*grid.w)/grid.z);
  float scale=256.*grid.z/40030.;
  // A broader coverage request should never obscure better bundled data.
  float finer=smoothstep(.75,1.36,scale/max(.001,density));
  float width=foot*scale;
  float weight=(1.-farView)*finer*(1.-smoothstep(5.,18.,width));
  return sampleTile(base,source,cell/grid.w,width,weight);
}

vec3 surface(vec3 p,vec3 rd,float footprint){
  vec3 n=normalize(p);
  vec2 uv=atlas(n);
  float u=dot(n,sun), v=max(.025,dot(n,-rd));
  float l=globeLod(n,footprint);
  vec3 land=textureLod(landMap,uv,l).rgb;
  vec3 props=textureLod(normals,uv,max(l-1.,0.)).rgb;
  Material base=Material(pow(land,vec3(2.08))*vec3(.78,.77,.76),
                         vec3(.0009,.013,.043),textureLod(oceans,uv,l).r);
  float density=0.;
  float cosine=max(.08,length(n.xz));
  float lat=(.5-uv.y)*PI;
  if(detail>0.){
    vec2 ll=vec2(uv.x*360.-180.,lat*180./PI);
    vec2 coord=(ll-rect.xy)/(rect.zw-rect.xy);
    coord.y=1.-coord.y;
    float scale=float(textureSize(tile,0).x)/((rect.z-rect.x)*111.);
    base=sampleTile(base,tile,coord,footprint*scale,detail*(1.-farView));
    density=scale*detail*smoothstep(.0,.086,edge(coord));
  }
  if(localRect.z>0. && abs(lat)<1.4844){
    vec2 xy=vec2(uv.x,.5-asinh(n.y/cosine)/(2.*PI));
    Material current=mercator(base,localMap,localRect,xy,footprint/cosine,density);
    if(transition<1.){
      Material old=mercator(base,oldMap,oldRect,xy,footprint/cosine,density);
      current=combine(old,current,transition);
    }
    base=current;
  }
  float water=base.water;
  vec3 sea=base.sea,albedo=base.albedo;
  vec3 east=normalize(vec3(n.z,0.,-n.x));
  vec3 sn=normalize(n+(east*(props.r-.5)+cross(n,east)*(props.g-.5))*.84);
  float lit=max(0.,dot(sn,sun));
  vec3 sunlight=lightColor(u,0.);
  float ao=1.;
  if(amount>0. && u>-.01){
    if(farView<1.)ao=shadow(p,0.,u,20,footprint);
    if(farView>0.){
      vec3 q=normalize(p+sun*(4./max(.06,u)));
      float distant=exp(-textureLod(deck,atlas(q),weatherLod(q,footprint)).r*amount*3.5);
      ao=mix(ao,distant,farView);
    }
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

vec3 distantCloud(vec3 p,float cloud,float lod){
  vec3 n=normalize(p);
  float mu=dot(n,sun);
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

void prepare(float pixel){
  farView=smoothstep(980.,4000.,altitude);
  pixelSize=pixel;
  thick=max(13.,max(1.76+depth*11.8,1.46*weather.x+weather.y*1.62+weather.z*1.44));
}

#ifndef OCCLUSION
vec3 simulate(vec3 rd,float pixel){
  prepare(pixel);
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
  // A continuous crossfade of radiance AND transmission. Both paths
  // integrate the same air above the cloud tops and use the same surface.
  vec2 layer=span(eye,rd,R+thick);
  float entry=min(layer.x,stop);
  upper(ray,eye,rd,start,entry,hit?16:26);
  if(layer.y>0.){
    Ray distant=ray;
    if(farView<1.){
      // Path lengths change abruptly at the limb and at the top of the
      // layer. Pixels beside those edges trace their own shadow rays.
      float margin=1.1*stride*pixel*max(range*max(0.,-dot(eye,rd)/range),1.);
      bool gridded=stride>0. && min(abs(tangent),abs(tangent-thick))>margin;
      lower(ray,eye,rd,entry,min(layer.y,stop),gridded);
      if(!hit)upper(ray,eye,rd,layer.y,stop,14);
    }
    if(farView>0.){
      vec2 shell=span(eye,rd,R+4.);
      float top=min(shell.x,stop);
      upper(distant,eye,rd,entry,top,hit?4:14);
      if(shell.y>0.){
        vec3 p=eye+rd*top;
        float lod=weatherLod(normalize(p),pixel*top);
        float c=textureLod(deck,atlas(normalize(p)),lod).r;
        float a=1.-exp(-3.3*pow(c,1.38)*amount);
        distant.light+=distant.trans*distantCloud(p,c,lod)*a;
        distant.trans*=1.-a;
        upper(distant,eye,rd,top,stop,hit?3:14);
      }
      ray.light=mix(ray.light,distant.light,farView);
      ray.trans=mix(ray.trans,distant.trans,farView);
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

#endif

vec3 direction(vec2 pixel){
  vec2 xy=pixel/resolution-.5-offset;
  return normalize(axes*vec3(xy*sensor,1.));
}

#ifdef OCCLUSION
// Transmittance toward the Sun for each group of intervals, four to a texel.
void main(){
  prepare(sensor.x/resolution.x);
  vec3 rd=direction((gl_FragCoord.xy-.5)*stride+.5);
  float occ[32];
  for(int i=0;i<32;i++)occ[i]=1.;
  vec2 earth=span(eye,rd,R);
  vec2 layer=span(eye,rd,R+thick);
  if(layer.y>0.){
    float stop=earth.y>0.?earth.x:1e7;
    float start=min(max(0.,layer.x),stop);
    March m=intervals(eye,rd,start,min(layer.y,stop));
    for(int g=0;g<32;g++){
      float j=(float(g)+firstSlice)*4.;
      float left=m.count-j;
      if(left<=0.)break;
      float u=j/m.count;
      float begin=start+j*m.scale*(1.+m.bend*(1.-u));
      float group=min(4.,left);
      float len=group*m.scale*(1.+m.bend*(1.-2.*u-group/m.count));
      float ds=min(1.,left)*m.scale*(1.+m.bend*(1.-2.*u-min(1.,left)/m.count));
      vec3 mid=eye+rd*(begin+.5*len);
      occ[g]=sunlight(mid,max(0.,length(mid)-R),dot(normalize(mid),sun),
                      max(.41*ds,pixelSize*(begin+.32*ds)*.84));
    }
  }
  slices[0]=vec4(occ[0],occ[1],occ[2],occ[3]);
  slices[1]=vec4(occ[4],occ[5],occ[6],occ[7]);
  slices[2]=vec4(occ[8],occ[9],occ[10],occ[11]);
  slices[3]=vec4(occ[12],occ[13],occ[14],occ[15]);
  slices[4]=vec4(occ[16],occ[17],occ[18],occ[19]);
  slices[5]=vec4(occ[20],occ[21],occ[22],occ[23]);
  slices[6]=vec4(occ[24],occ[25],occ[26],occ[27]);
  slices[7]=vec4(occ[28],occ[29],occ[30],occ[31]);
}
#else
void main(){
  vec2 xy=gl_FragCoord.xy/resolution-.5-offset;
  vec3 rd=direction(gl_FragCoord.xy);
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
  frag=vec4(color,1.);
}

#endif
