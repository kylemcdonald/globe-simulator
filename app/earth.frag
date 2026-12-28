// Image pass for every view, from the whole globe to the water line. Prefixed with earth.glsl.
uniform vec3 eye;
uniform mat3 axes;
uniform vec2 resolution, lens; // half extents of the image plane
uniform float height, exposure, seaTime, shift, glint, shadows, bank, detail, transition;
uniform float range;
uniform float texel; // Angular size of an image pixel.
uniform bool meter; // Returns light instead of a picture, to set the exposure.
uniform bool survey; // Returns the square root of reflectance without air, to compare with Sentinel-2.
uniform bool picture; // Shows the scan of the weather satellite itself, laid on the globe.
uniform vec3 probe; // Asks for the distance along one ray instead of an image.
uniform vec4 rect, localRect, oldRect;
uniform sampler2DArray veilMap;
uniform sampler2DArray waveMap;
uniform sampler2D windMap, oldWind;
uniform float windMix, drift;
uniform sampler2D landMap, normals, tile, localMap, oldMap;
uniform sampler2DArray oceans;
uniform vec3 subpoint;
flat in vec3 solarDisk;
flat in float solarFlux;
out vec4 frag;

const float TOP=18.5; // Include the highest retrieved clouds and their billows.
// Match the light of coarse views to that of fine ones: thick ice, and clouds within a pixel.
const float COARSE=1.85,CROWD=1.4;
const float STREAMS=.526; // The rest is light that enters from the sides.
const float REFLECT=1.06; // Reflectance of a very deep cloud, before its slope and shadows.
const float FURROW=.123; // Depth of the furrows between billows, as a share of the cloud.
const float FACING=.538; // How much the shading follows the shape of the billows.
const vec3 SUNLIGHT=vec3(20.,19.4,18.6);
float pixel, jitter, aloft;
float base=.75; // Cloud base near the current sample. It varies slowly across the globe.
bool slab; // Whether the current sample belongs to the free second slab of its column.

// ---------------------------------------------------------------- fields
float scaleOf(float foot){return clamp(log2(max(foot,1.e-6)/levels[0].w)*.5,0.,float(LEVELS-1));}
float inside(vec3 c){vec2 q=abs(c.xy-.5);return sat((.495-max(q.x,q.y))*16.);}
// One level, dissolving from the map it replaces. Returns how much it may be trusted.
float one(sampler2DArray map,int l,vec2 m,out vec4 a){
  vec3 c=place(l,m);float w=inside(c),k=fade[l];
  if(l==LEVELS-1)w=1.;
#ifndef FADING
  a=textureLod(map,c,0.);return w;
#else
  if(k>=1.){a=textureLod(map,c,0.);return w;}
  vec3 d=vec3((m-old[l].xy)/old[l].z+.5,oldLayer[l]);
  float v=oldLayer[l]<0.?0.:l==LEVELS-1?1.:inside(d);w*=k;v*=1.-k;
  a=w+v>0.?(w*textureLod(map,c,0.)+v*textureLod(map,d,0.))/(w+v):vec4(0.);
  return w+v;
#endif
}
vec4 sampleLevels(sampler2DArray map,vec2 m,float foot){
  float want=scaleOf(foot*stretch(m));
  int l=int(want);
  for(int i=0;i<LEVELS-1;i++){
    if(l>=LEVELS-1)break;
    vec4 a;float w=one(map,l,m,a)*(1.-max(0.,want-float(l)));
    if(w>0.){
      if(w<1.){vec4 b;float v=one(map,l+1,m,b);if(v<1.&&l+2<LEVELS){vec4 c;one(map,l+2,m,c);b=mix(c,b,v);}a=mix(b,a,w);}
      return a;
    }
    l++;
  }
  vec4 a;one(map,LEVELS-1,m,a);return a;
}
// Light that passes the floating clouds on the way to the Sun. The penumbra widens with the
// distance to them.
float passing(vec4 s,float h,float mu,float w){
  w+=.015*min(60.,max(0.,9.-h)/max(.05,mu));
  float half_=.5*(s.z-s.w);
  // A band thinner than its penumbra only dims the light.
  return 1.-smoothstep(-w,w,s.z-h)*smoothstep(-w,w,h-s.w)*min(1.,.35+max(0.,half_)/w)*step(s.w,s.z);
}
// Fraction of the solar disk that clears the clouds between a point and the Sun.
float sunlit(vec2 m,float h,float foot){
  if(h<base){
    // Clouds float. Below their base, ask where the ray to the Sun enters the layer.
    vec3 n=normalAt(m);float mu=dot(n,sun);
    vec3 q=n*h+vec3(n.x*R,-R*dot(m,m)/(2.*R*R)/(1.+dot(m,m)/(4.*R*R)),n.z*R)+sun*min(60.,(base-h)/max(.012,mu));
    m=ground(q);h=base;
  }
  vec4 s=sampleLevels(shadeMap,m,max(foot,.012));
  float w=.13+min(foot*.4,2.),v=w+.015*s.y;
  return mix(1.,smoothstep(-v,v,h-s.x)*passing(s,h,dot(normalAt(m),sun),w),shadows);
}

// Shadow on the ground. Coarse maps hold steep walls, so average within one of their cells.
float shaded(vec2 m,float foot){
  float s=stretch(m),want=scaleOf(max(foot,.012)*s);
  int l=min(int(want)+1,LEVELS-1);
  for(int i=0;i<2&&l<LEVELS-1;i++)if(inside(place(l,m))<=0.)l++;
  float r=max(foot*.6,levels[l].w*.45)*s;
  if(r<.05)return sunlit(m,.02,foot);
  // A rotated four-point rule over the pixel footprint.
  vec2 offset=vec2(cos(jitter*PI),sin(jitter*PI))*r;
  vec2 cross_=vec2(-offset.y,offset.x);
  return .25*(sunlit(m+offset*.5,.02,foot)+sunlit(m-offset*.5,.02,foot)
             +sunlit(m+cross_*.87,.02,foot)+sunlit(m-cross_*.87,.02,foot));
}

// A shadow map stores the envelope of all the clouds on the way to the Sun.
// At sea level, joining two separated bands into one can put long black
// strips through the glitter path. Resolve the layers along the light ray
// itself where their separation is visible. Widen the footprint with distance.
float surfaceLight(vec3 p,float mu,float foot){
  if(shadows<=0.||mu<=0.)return 1.;
  float resolved=smoothstep(.035,.13,mu)*(1.-smoothstep(.22,.85,foot));
  float mapped=resolved<1.?shaded(ground(p),foot):1.;
  if(resolved==0.)return mapped;
  float blocked=0.,last=0.;
  for(int i=0;i<24;i++){
    // Finer steps in the boundary layer. The spherical correction matters at sunrise.
    float f=float(i+1)/24.,h=.15+3.1*f+(TOP-3.25)*f*f*f;
    float t=2.*h/(mu+sqrt(mu*mu+2.*h/R));
    vec2 m=ground(p+sun*t);
    float width=max(foot,.018+t*.009);
    vec4 c=sampleLevels(fieldMap,m,width);
    float floor_=sampleLevels(veilMap,m,width).w;
    float pen=.05+.55*width+.48*(h-last);
    vec2 lo=vec2(floor_,MIDDLE-c.w),hi=c.xz+MIDDLE;
    vec2 opacity=smoothstep(vec2(.025),vec2(.5),hi-lo)
      *smoothstep(vec2(-pen),vec2(pen),min(h-lo,hi-h));
    blocked=max(blocked,max(opacity.x,opacity.y));
    if(blocked>.998)break;
    last=h;
  }
  return mix(mapped,1.-blocked*shadows,resolved);
}

// Deform the repeating detail volume in physical space. The two broad
// eddies have different axes and lengths. Keep the same displacement and
// local strength when switching from a volume to distant column shading.
vec3 eddies(vec3 q,float foot,float h,out float strength){
  vec4 a=textureLod(noiseMap,q.yzx/97.3+.43,log2(max(1.,foot*1.32)));
  vec4 b=textureLod(noiseMap,q.zxy/23.81+.57,log2(max(1.,foot*5.38)));
  strength=mix(.34,1.08,smoothstep(.34,.63,.62*a.z+.38*b.w));
  // Low decks have little vertical room. Strong shear folds their
  // shallow tops into long streaks. Keep the full roll in high towers.
  float shear=mix(.18,1.,smoothstep(2.6,6.,h));
  q+=shear*(vec3(a.z-.5,a.w-.5,a.y-.71)*9.8+vec3(b.w-.5,b.x-.703,b.z-.5)*2.8);
  return mat3(.36,.48,-.8,-.8,.6,0.,.48,.64,.6)*q;
}
// Signed distance into a cloud, positive inside. Billows scale with the
// parent and form a self-similar cascade, so every zoom reveals new edges.
// `crease` is negative in the furrows between billows and positive on their crowns.
float vacant; // Km of clear air around an empty column.
float cloud(vec2 m,float h,float foot,int octaves,out float size,out float crease){
  float s=stretch(m);crease=0.;
  vec3 q=world*normalAt(m)*(R+h);
  float strength;
  q=eddies(q,foot,h,strength);
  // Rolling air bends the columns so that heads overhang their stems.
  if(foot<3.){
    vec4 a=textureLod(noiseMap,q/5.3+.19,log2(max(1.,foot*24.)));
    m+=s*(a.zw-.5)*.72*min(1.,(h-base)*.35)*(1.-smoothstep(1.5,3.,foot));
    if(foot<.12){
      a=textureLod(noiseMap,q/1.45+.61,log2(max(1.,foot*88.)));
      m+=s*(a.zw-.5)*.196*min(1.,max(0.,h-base)*2.5)*(1.-smoothstep(.05,.12,foot));
    }
  }
  vec4 f=sampleLevels(fieldMap,m,foot);f.xz+=MIDDLE;f.w-=MIDDLE;
  float a=min((f.x-h)*max(f.y,.34),(h-base)*1.2);
  float b=min(f.z-h,h+f.w);
  size=a>b?f.x-base:f.z+f.w;
  float d=max(a,b),whole=d;
  vacant=0.;
  if(size<=.001){vacant=max(0.,-f.y)/s;return -1.;}
  // Anvils are smooth ice. Only water cloud boils.
  slab=b>=a;
  float boil=strength*(slab?mix(.9,.36,smoothstep(.5,1.6,size)):1.);
  // A small cloud is made of small billows.
  float amp=boil*min(1.25,.42*size*smoothstep(.2,2.4,size)),mid=boil*min(.935,1.2*size),low=boil*min(.347,.694*size);
  float deck=slab?0.:smoothstep(.14,.48,size)*(1.-smoothstep(2.,3.6,base+size));
  mid*=1.-.44*deck;
  low*=1.-.57*deck;
  float reach=max(amp,mid);
  if(d<-reach*.5)return d;
  // Billows taper off away from the dome, so none break loose from it.
  float hold=smoothstep(-reach*.26,reach*.04,d);
  if(foot<4.){
    vec4 n=textureLod(noiseMap,q/7.9,log2(max(1.,foot*16.2)));
    crease=(n.x-.70)*2.2;
    d+=hold*amp*(1.9*(n.x-.70)-.06);
    q+=(n.w-.5)*.5*amp;
  }
  if(octaves>1&&foot<1.2&&d>-reach*.42){
    float n=textureLod(noiseMap,q.zxy/3.1+.37,log2(max(1.,foot*41.))).x-.68;
    crease+=n*1.6;d+=hold*mid*n*1.9;
    if(octaves>2&&foot<.3&&abs(d)<mid+.2){
      n=textureLod(noiseMap,q.yzx/.83+.71,log2(max(1.,foot*154.))).x-.68;
      crease+=n;d+=hold*low*n*1.8;
      if(octaves>3&&foot<.07)
        d+=.5*low*(textureLod(noiseMap,q/.21+.13,log2(max(1.,foot*610.))).x-.68)*1.8*(1.-smoothstep(.03,.07,foot));
    }
  }
  // Furrows end within the cloud. Only the map opens gaps through it.
  crease*=strength;
  return max(d,whole-(FURROW+.10*deck)*size);
}
float cloud(vec2 m,float h,float foot,int octaves,out float size){float c;return cloud(m,h,foot,octaves,size,c);}
// Extinction per km. Deep clouds hold more water. Small and flat ones let some light through.
float density(float size){return 20.8*mix(.23,1.,smoothstep(.05,1.5,size));}
// Droplets thin out over some tens of meters, so edges stay soft.
float opacity(float d,float size,float foot){
  float w=max(.841*(.07+.05*min(size,3.)),foot*.55);
  // Shreds thinner than a step of the ray would only add noise. Let them evaporate.
  d-=.03*(1.-smoothstep(.02,.12,foot));
  return density(size)*sq(sat(d/w));
}

// ---------------------------------------------------------------- light
float hg(float c,float g){float m=1.+g*g-2.*g*c;return (1.-g*g)/(4.*PI*m*sqrt(m));}
vec3 skylight(float h,float mu){
  // Average radiance of the sky dome. The bounce table holds later orders.
  return lookup(bounceMap,max(h,.3),mu)*3.+solar(max(h,.2)+6.,mu)*rayleigh(0.)*vec3(.9,.95,1.)*.55;
}
// Illustrative moonlit exposure. Only the unlit part of Earth receives
// this diffuse term. Land, water, clouds and the air scatter it separately.
vec3 night(float mu){
  return vec3(.00041,.00063,.00101)*(1.-smoothstep(-.18,-.015,mu));
}

// Sunlight that wanders through the droplets leaks around billows and below the shadow
// line, so a cloud never shows the hard shading of a solid.
vec3 cloudLight(vec3 p,vec2 m,float h,float d,float size,float crease,float foot,float cosine){
  float mu=dot(zenith(p),sun);
  // Once billows are smaller than a pixel, the slope of the cloud top carries the shape.
  float coarse=smoothstep(.10,.45,foot);
  float depth_=slab?1.:sat((h-base)/max(size,.2));
  vec3 beam=mix(solar(h,mu),vec3(dot(solar(h,mu),vec3(.3,.5,.2))),.3);
  vec3 lit=vec3(0.);
  bool floating=slab;
  vec2 far=vec2(1.,0.);float hollow=1.;
  {
    vec3 q=p+sun*max(.6,foot);float a=altitude(q);vec2 g=ground(q);
    vec4 s=sampleLevels(shadeMap,g,max(foot,.05));
    float w=.30+min(foot*.4,2.),v=w+.03*s.y,free=passing(s,a,mu,w);
    far.x=mix(1.,smoothstep(-v,v,a-s.x)*free,shadows);
    // Light diffuses about a kilometer past the edge of the shadow of its own cloud.
    far.y=mix(1.,exp(-max(0.,s.x-a)/1.3)*exp(-s.y/9.)*mix(.4,1.,free),shadows);
  }
  if(coarse<1.){
    float occ=0.,s=max(.08,foot*.7),tilt=0.,last=0.,near=d;
    for(int i=0;i<3;i++){
      vec3 q=p+sun*s;float k;float f=max(foot,s*.45);
      float e=cloud(ground(q),altitude(q),f,i<1||(i<2&&foot<.1)?2:1,k);
      occ+=opacity(e,k,max(foot,s*.7))*s*.787;
      // The distance to the surface falls toward the Sun as fast as that surface faces it.
      tilt+=(i<1?.15:i<2?.35:.50)*clamp((near-e)/(s-last),-.6,1.);near=e;last=s;
      s*=3.1;
    }
    float a=1.,b=1.,g=1.;
    for(int i=0;i<4;i++){
      lit+=a*exp(-occ*b)*(.72*hg(cosine,.66*g)+.28*hg(cosine,-.25*g));
      a*=.708;b*=.322;g*=.5;
    }
    // A thick cloud reflects by the angle of its surface. In a thin one the light has no side.
    lit*=mix(1.,.45+.95*max(0.,tilt),FACING*smoothstep(.1,.9,size));
    lit=lit*far.x+.0531*far.y/(1.+.07*occ);
  }
  if(coarse>0.){
    float e=max(foot*1.3,levels[0].w);
    #define TOPS(q) (floating?max(sampleLevels(fieldMap,q,foot).z,own-.4):sampleLevels(fieldMap,q,foot).x)
    float own=floating?sampleLevels(fieldMap,m,foot).z:size+base-MIDDLE;
    float a=TOPS(m+vec2(e,0.)),b=TOPS(m-vec2(e,0.)),c=TOPS(m+vec2(0.,e)),d=TOPS(m-vec2(0.,e));
    float x=a-b,z=c-d,sum=a+b+c+d;
    vec3 n=normalize(zenith(p)-(vec3(1.,0.,0.)*clamp(x,-3.,3.)+vec3(0.,0.,1.)*clamp(z,-3.,3.))/(2.*e/stretch(m)));
    float face=max(0.,dot(n,sun)+.10)/1.10;
    lit=mix(lit,vec3((floating?COARSE*smoothstep(0.,.8,size):1.)*(.020+.225*face)+.10*hg(cosine,.55)+(floating?.08:.30)*hg(cosine,.72)*exp(-size*1.4))*far.x+.02*far.y,coarse);
    // Hollows between clouds see less of the sky and of their bright neighbors.
    hollow=clamp(1.+(4.*own-sum)*.22/e,.55,1.15);lit*=mix(1.,hollow,coarse);
  }
  // Droplets scatter forward, so a cloud must be deep to send the light back (two streams).
  // Toward the Sun the same light arrives through the cloud.
  float deep=density(size)*size,back=REFLECT*deep/(deep+13.3)/(1.-exp(-deep));
  float side=.55+.55*(1.-exp(-size*.95));
  lit*=mix(mix(side,back,STREAMS),side,smoothstep(-.35,.45,cosine));
  // The sky lights every side. Furrows and the shaded base receive only a little less.
  float open=mix(hollow,clamp(.92+.55*crease,.62,1.18),1.-coarse);
  vec3 dome=skylight(h,mu);dome=mix(dome,vec3(dot(dome,vec3(.3,.5,.2))),.87);vec3 sky=dome*(.50+.50*smoothstep(0.,.9,depth_))*open;
  // Light returned by the sea and the haze below.
  sky+=beam*max(0.,mu+.08)*.035*(1.-depth_);
  return lit*beam*1.39+sky*.261+night(mu)*open*(.35+.65*depth_)*(.55+.45*side);
}

// Premultiplied light and mean distance to the visible droplets.
struct Clouds{vec3 light;float trans,depth;};
// Clouds too small for a pixel keep their mean cover.
float veiled(float a,float size,float foot,float k){
  float far=smoothstep(.02,.16,foot)*(1.-smoothstep(.45,.9,a)); // A covered pixel stays solid.
  return mix(k,min(k,-log(1.-min(a,.992))/max(.2,size)),far);
}
Clouds march(vec3 ro,vec3 rd,float end){
  Clouds c=Clouds(vec3(0.),1.,0.);
  vec2 top=shell(ro,rd,TOP);
  if(top.y<0.)return c;
  float t=max(0.,top.x),stop=min(end,top.y),sum=0.;
  float cosine=dot(rd,sun),slope=max(.02,length(rd-zenith(ro)*dot(rd,zenith(ro))));
  // Close to a cloud, jitter hides the sampling. From afar it would only add grain.
  t+=jitter*max(.02,t*pixel)*(1.-smoothstep(.02,.09,t*pixel));
  float before=t,due=1.,again=-1.;bool outside=true;vec4 mean=vec4(0.);vec3 light=vec3(0.);
  for(int i=0;i<900;i++){
    if(t>=stop||c.trans<.015)break;
    vec3 p=ro+rd*t;float h=altitude(p);vec2 m=ground(p);
    float climb=dot(zenith(p),rd);
    // Large pixels still need several samples through the depth of a cloud. Rays that
    // graze the clouds may take longer steps, since they meet each surface at a slant.
    float foot=t*pixel,fine=max(.016,min(foot*mix(2.45,1.4,smoothstep(.1,.45,abs(climb))),.35/max(.04,abs(climb))));
    if(h<LOWEST-.02){
      // At a grazing angle the ground curves away from the ray. A
      // tangent-plane jump can skip the entire bank across the horizon.
      float exitLow=shell(p,rd,LOWEST).y;
      before=t;outside=true;
      t+=max(fine,exitLow);continue;
    }
    // Cross empty air in strides of the coarse peak map. It bounds every
    // cloud top within one of its cells, so nothing can be stepped over.
    float s=stretch(m),want=scaleOf(foot*s);
    int close=min(int(want)+1,LEVELS-1);
    // Through a long lens, try longer strides first where the ray is well above the clouds.
    int l=min(close+(foot<.1?1:0),LEVELS-1);
    bool skipped=false;
    for(int k=0;k<3;k++){
      vec3 q=place(l,m);
      if(inside(q)>0.||l==LEVELS-1){
        // Top of all cloud, top of low cloud, bottom of the slab above it, lowest base.
        vec4 k_=textureLod(peakMap,q,0.);
        #define JOIN(o) k_=vec4(max(k_.xy,(o).xy),min(k_.zw,(o).zw))
#ifdef FADING
        if(fade[l]<1.&&oldLayer[l]>=0.){
          // Until the old map is gone, its clouds count too.
          vec3 o=vec3((m-old[l].xy)/old[l].z+.5,oldLayer[l]);
          if(inside(o)>0.)JOIN(textureLod(peakMap,o,0.));else k_=vec4(20.,20.,0.,0.);
        }else if(fade[l]<1.&&l<LEVELS-1)JOIN(textureLod(peakMap,place(l+1,m),0.)+vec4(1.,1.,-1.,-.1));
#endif
        // A coarser map is smoother, so its tops may lie a little low.
        if(l>close)k_+=vec4(k_.x>0.?1.:0.,k_.y>0.?1.:0.,-1.,-.1);
        float room=-1.;
        if(h>k_.x)room=climb<0.&&k_.x>0.?(h-k_.x)/-climb:1e3;
        else if(h>k_.y&&h<k_.z)room=climb<0.?(k_.y>0.?(h-k_.y)/-climb:1e3):(k_.z-h)/max(1.e-4,climb);
        else if(h<k_.w)room=climb>0.?(k_.w-h)/climb:1e3;
        if(room>=0.){
          before=t;
          t+=max(fine,min(levels[l].z/256.*.95/(slope*s),room+fine*.1));
          skipped=true;outside=true;break;
        }
      }
      if(l==int(want))break;
      l--;
    }
    if(skipped)continue;
    // Close by, the mean cover and the base hardly change from step to step.
    if(t>again){mean=sampleLevels(veilMap,m,foot);base=mean.w;again=t+max(foot,.12);}
    // A thin sheet needs steps shorter than its depth.
    fine=min(fine,clamp(mean.z*.45,.06,.35)/max(.04,abs(climb)));
    if(h<base-.02){
      before=t;outside=true;
      t+=max(fine,climb>.01?min(3.,(base-h)/climb*.9):.12);continue;
    }
    float size,crease;
    float d=cloud(m,h,foot,4,size,crease);
    // Stride by the distance to the nearest cloud. Rolling air can bring it closer.
    float ds=d<0.?clamp(-d*.50,fine,6.*fine):fine;
    if(d<0.&&size<=0.)ds=max(fine*3.,vacant*.7/slope);
    if(d>0.&&outside&&(foot>.02||t-before>fine*4.2)){
      // Land on the surface itself, so neighboring pixels agree on where it is.
      float a=before,b=t;
      for(int j=0;j<3;j++){
        float c_=.5*(a+b),s_;vec3 q=ro+rd*c_;
        if(cloud(ground(q),altitude(q),foot,4,s_)>0.)b=c_;else a=c_;
      }
      t=b+min(.3*fine,.12);p=ro+rd*t;h=altitude(p);m=ground(p);
      d=cloud(m,h,foot,4,size,crease);
    }
    outside=d<=0.;before=t;
    float k=opacity(d,size,foot);
    // Middle cloud holds less water than cumulus and lets the Sun shimmer through.
    if(slab)k*=.86;
    if(k>.02)k=veiled(mean.y,size,foot,k);
    if(k>.02){
      ds=fine*mix(1.,2.2,1.-c.trans);
      float a=1.-exp(-k*ds);
      float w=c.trans*a;
      // Steps that add little share the light of the step before.
      due+=w;
      if(due>.105){light=cloudLight(p,m,h,d,size,crease,foot,cosine);due=0.;}
      c.light+=w*light;c.depth+=w*t;sum+=w;c.trans*=1.-a;
    }
    t+=ds;
  }
  c.depth=sum>0.?c.depth/sum:stop;
  if(c.trans<.015)c.trans=0.;
  return c;
}

// At long range a ray crosses many columns of droplets. Integrate the chord
// through each vertical interval analytically. This also preserves the opacity
// of sheets thinner than the step. Accumulate a light-weighted depth so the
// slowly varying incident light is only evaluated once.
float chord(float h,float span,float bottom,float top) {
  return max(0.,min(h+span,top)-max(h-span,bottom))/(2.*span);
}
Clouds columns(vec3 ro,vec3 rd,float end){
  Clouds c=Clouds(vec3(0.),1.,0.);
  vec2 top=shell(ro,rd,TOP);
  if(top.y<0.)return c;
  float start=max(0.,top.x),stop=min(end,top.y);
  float length_=stop-start;
  if(length_<=0.)return c;
  float x=start*pixel;
  float mu=abs(dot(rd,zenith(ro+rd*start)));
  // The vertical projection of a footprint grows at grazing angles.
  float sideways=max(.12,sqrt(max(0.,1.-mu*mu)));
  float step_=max(.195,1.15*x)/sideways;
  step_=clamp(step_,.24/max(.06,mu),2.5/max(.06,mu));
  float ds=max(step_,length_/72.);
  float total=0.,thick=0.,alt=0.,mid=0.,crest=0.;
  // High ice is smooth, and the broken decks near the ground need
  // finer lateral samples. Integrate the actual length of every segment.
  float a=start;
  for(int i=0;i<72;i++){
    if(a>=stop||c.trans<.015)break;
    float h0=altitude(ro+rd*a);
    float dt=min(ds*(1.+1.7*smoothstep(2.,11.,h0)),stop-a);
    float t=a+dt*(.22+.56*jitter);
    a+=dt;
    vec3 p=ro+rd*t;
    float climb=dot(zenith(p),rd);
    float h=h0+.5*dt*climb,span=max(.045,.5*dt*abs(climb));
    vec2 m=ground(p);
    float foot=t*pixel;
    vec4 f=sampleLevels(fieldMap,m,foot);f.xz+=MIDDLE;f.w-=MIDDLE;
    if(h-span>f.x&&(f.z+f.w<=0.||h-span>f.z))continue;
    vec4 v=sampleLevels(veilMap,m,foot);
    float low=chord(h,span,v.w,f.x),high=chord(h,span,-f.w,f.z);
    float cover=max(low,high);
    if(cover<=0.)continue;
    bool lifted=high>low;
    float size=lifted?f.z+f.w:f.x-v.w;
    float k=mix(.22,lifted?6.:10.,smoothstep(.0,1.45,size));
    k=veiled(v.y,size,foot,k);
    float tau=k*dt*cover,tr=exp(-tau),opacity=1.-tr;
    float w=c.trans*opacity;
    // Mean distance along the chord under exponential extinction, as a
    // fraction of its length. This keeps the shadow lookup at the same
    // height when the ray steps split a dense cloud in different places.
    // Use the thin limit near zero to avoid subtracting two large numbers.
    float fraction=tau<.1?.5-tau/12.:1./tau-tr/opacity;
    float lo=lifted?-f.w:v.w,hi=lifted?f.z:f.x;
    float center=mix(max(h-span,lo),min(h+span,hi),climb>0.?fraction:1.-fraction);
    float along=(center-h)/span*sign(climb);
    total+=w;c.depth+=(a-.5*dt*(1.-along))*w;thick+=size*w;mid+=lifted?w:0.;
    alt+=v.w*w;crest+=(lifted?f.z:f.x)*w;
    c.trans*=tr;
  }
  if(total==0.)return c;
  c.depth/=total;
  float foot=c.depth*pixel;
  vec3 p=ro+rd*c.depth,n=zenith(p);
  vec2 m=ground(p);
  float size=thick/total,roof=crest/total,vertical=dot(n,sun);
  base=alt/total;
  float h=clamp(altitude(p),base,roof);
  float e=max(.145,foot*1.35);
  vec3 tangent=sun-n*vertical;
  vec2 offset=normalize(tangent.xz-m*(tangent.y/(2.*R))+vec2(1.e-6))*e*stretch(m);
  vec4 u=sampleLevels(fieldMap,m+offset,foot);
  vec4 v=sampleLevels(fieldMap,m-offset,foot);
  vec2 neighbors=mid>.5*total?vec2(u.z,v.z):vec2(u.x,v.x);
  vec2 rel=clamp(neighbors+MIDDLE-roof,-size,size)/e;
  float slope=clamp((rel.x-rel.y)*.5,-1.3,1.3);
  float face=max(0.,(vertical-slope*sqrt(max(0.,1.-vertical*vertical)))*inversesqrt(1.+slope*slope));
  float hollow=clamp(1.-(rel.x+rel.y)*.23,.55,1.12);
  float shade=sunlit(m+offset*.38,h+.28,foot);
  // The same cellular relief as the near volume, filtered at the footprint.
  float resolved=1.-smoothstep(.10,.62,foot);
  if(resolved>0.){
    float strength;
    vec3 q=eddies((world*n)*(R+h),foot,h,strength);
    vec4 billow=textureLod(noiseMap,q/7.9,log2(max(1.,foot*16.2)));
    float rim=textureLod(noiseMap,q.zxy/3.1+.37,log2(max(1.,foot*41.))).x;
    float relief=resolved*strength*(1.4*(billow.x-.70)+.8*(rim-.68));
    hollow*=max(.5,1.+relief);
    shade=clamp(shade+relief,0.,1.);
  }
  float cosine=dot(rd,sun);
  vec3 beam=solar(h,vertical);
  float lit=(.022+.225*face+.085*hg(cosine,.55)+.14*hg(cosine,.72)*exp(-size*1.4))*shade+.024;
  lit*=.33+.77*(1.-exp(-size*1.35));
  c.light=(lit*beam+skylight(h,vertical)*.43+night(vertical)*(.48+.52*sideways))*hollow*total;
  return c;
}

// Ice and unresolved low cloud are thin relative to a ray's spacing. Each is one shell.
// Where a cloud top meets the shell within `soft` km, the two orders blend.
void over(inout Clouds c,vec3 light,float a,float t,float soft){
  float front=smoothstep(-soft,soft,c.depth-t);
  // Use the same visibility weights for radiance and atmospheric depth.
  // Through a fading foreground the ice stays at its own distance, even
  // as the last trace of the foreground disappears.
  float keep=1.-a*front,w=a*mix(c.trans,1.,front);
  float total=(1.-c.trans)*keep+w;
  if(total<=0.)return;
  c.light=keep*c.light+w*light;
  c.depth=mix(c.depth,t,w/total);
  c.trans*=1.-a;
}
void ice(inout Clouds c,vec3 ro,vec3 rd,float end){
  const float H=11.2;
  vec2 s=shell(ro,rd,H);
  if(s.y<0.)return;
  float cosine=dot(rd,sun);
  for(int i=0;i<2;i++){
    float t=i==0?s.y:s.x;
    if(t<=0.||t>=end)continue;
    vec3 p=ro+rd*t;vec2 m=ground(p);
    float v=sampleLevels(veilMap,m,t*pixel).x;
    if(v<=.002)continue;
    float mu=dot(zenith(p),sun),across=max(.09,abs(dot(zenith(p),rd)));
    float a=1.-exp(-v*.42/sqrt(across));
    // Seen edge on from within, a layer is a soft band and not a line.
    a*=mix(smoothstep(0.,.07,abs(dot(zenith(p),rd))),1.,smoothstep(.2,1.6,abs(height-H)));
    // Ice has depth, so a camera passes through it gradually.
    a*=mix(smoothstep(0.,1.2,abs(height-H)),1.,smoothstep(5.,40.,t));
    // Dense trails shade themselves a little on the side away from the Sun.
    float toward=sampleLevels(veilMap,m+sun.xz*3.,t*pixel).x;
    float thick=exp(-.55*max(0.,toward)/max(.2,mu+.15));
    vec3 light=solar(H,mu)*(hg(cosine,.6)*.75+.055+.13*max(0.,mu))*mix(.55,1.,thick)*(.75+.35*a)+skylight(H,mu)*.2;
    over(c,light+night(mu)*.82,a,t,1.2/across);
  }
}
// Clouds smaller than a texel keep their mean cover and a trace of their relief.
void crowd(inout Clouds c,vec3 ro,vec3 rd,float end){
  const float H=1.5;
  vec2 s=shell(ro,rd,H);
  float t=s.x;
  if(s.y<0.||t<=0.||t>=end)return;
  vec3 p=ro+rd*t;vec2 m=ground(p);float foot=t*pixel;
  vec4 v=sampleLevels(veilMap,m,foot);
  if(v.y<=.003)return;
  float mu=dot(zenith(p),sun),across=max(.05,-dot(zenith(p),rd));
  float a=1.-pow(1.-min(.97,v.y),1./sqrt(max(.15,across)));
  float d=max(4.,foot*1.6);
  float relief=v.z-sampleLevels(veilMap,m+normalize(sun.xz+1.e-5)*d,foot).z;
  float shade=clamp(1.+relief*1.9,.45,1.35);
  vec4 f=sampleLevels(fieldMap,m,foot);
  float roof=max(v.w+v.z,max(f.x,f.z)+MIDDLE);
  float lit=mix(1.,sunlit(m,max(H+1.,roof+.4),foot),.55);
  vec3 light=solar(H,mu)*CROWD*(.035+.19*max(0.,mu)+.10*hg(dot(rd,sun),.5))*shade*lit+skylight(H,mu)*.42;
  over(c,light+night(mu)*shade,a*.96,t,.01);
}

// Lighting probes for a low deck. Work at the visibility-weighted point
// along the ray, so one network evaluation covers all the occupied steps.
float deckTop(vec2 m,float foot){
  return sampleLevels(fieldMap,m,foot).x+MIDDLE;
}
void deckInputs(Clouds c,vec3 p,vec3 rd,float foot,out vec4 a,out vec4 b,out vec4 d){
  vec2 m=ground(p);
  vec3 n=zenith(p);
  float h=altitude(p),mu=dot(n,sun),roof=deckTop(m,foot);
  float floor_=sampleLevels(veilMap,m,foot).w;
  float opacity=1.-c.trans;
  float light=c.light.g/max(.001,opacity*solar(h,mu).g);
  vec3 tangent=sun-n*mu;
  vec2 along=normalize(tangent.xz-m*(tangent.y/(2.*R))+1.e-6)*stretch(m);
  vec2 side=vec2(-along.y,along.x);
  float span=max(.29,foot);
  float west=deckTop(m+along*span,foot),east=deckTop(m-along*span,foot);
  float ahead=deckTop(m+along*.86,max(.12,foot));
  float across=.5*(deckTop(m+side*.46,max(.08,foot))+deckTop(m-side*.46,max(.08,foot)));
  float shade=sampleLevels(shadeMap,m,max(.07,foot)).x;
  a=vec4(mu,.5+.5*dot(rd,sun),-dot(rd,n),opacity);
  b=vec4(.5*(roof-floor_),.5+1.45*(roof-h),light*2.5,.5+.75*(shade-h));
  d=.5+vec4(west-roof,east-roof,ahead-roof,across-roof)*vec4(.94,.94,.58,.94);
}
#include <deck>
void lightDeck(inout Clouds c,vec3 ro,vec3 rd){
  if(c.trans>=1.)return;
  vec3 p=ro+rd*c.depth,n=zenith(p);
  float h=altitude(p),mu=dot(n,sun),foot=c.depth*pixel;
  // Training covers downward daylight views of low liquid cloud. Keep
  // the full volume lighting under anvils and when flying into a cloud.
  float useNet=shadows*smoothstep(.42,.80,-dot(n,rd))*smoothstep(.09,.28,mu)
    *(1.-smoothstep(2.35,3.45,h))*(1.-smoothstep(.35,.77,foot))
    *smoothstep(.25,2.,c.depth);
  if(useNet<=0.)return;
  vec4 a,b,d;
  deckInputs(c,p,rd,foot,a,b,d);
  useNet*=smoothstep(.05,.23,b.x)*(1.-smoothstep(.86,1.24,b.x))
    *(1.-smoothstep(.94,1.42,b.w));
  vec2 light=deckLight(clamp(a,0.,1.),clamp(b,0.,1.),clamp(d,0.,1.));
  vec3 scattered=solar(h,mu)*(light.x+vec3(.81,1.,1.29)*light.y);
  c.light=mix(c.light,scattered*(1.-c.trans),.94*useNet);
}

// ---------------------------------------------------------------- air
struct Air{vec3 light,trans,near;};
void breathe(inout Air o,vec3 ro,vec3 rd,float start,float end,int count,float power,bool inward,float nearest){
  float cosine=dot(rd,sun),last=start,span=end-start;
  float pr=3./(16.*PI)*(1.+cosine*cosine);
  float pm=.80*hg(cosine,.76)+.2*hg(cosine,.05)+.10*hg(cosine,.93)+.015*hg(cosine,.988);
  for(int i=0;i<40;i++){
    if(i>=count)break;
    float x=float(i+1)/float(count);
    // Within the air, samples gather near the viewer. From above they gather toward the
    // ground or, past the limb, around the lowest point. The spacing changes gradually.
    float next=start+span*pow(x,power);
    if(inward)next=mix(next,start+span*(1.-pow(1.-x,1.7)),aloft);
    else if(nearest>0.){
      float u=2.*x-1.,k=sign(u)*pow(abs(u),2.2);
      next=mix(next,nearest+(k<0.?k*(nearest-start):k*(end-nearest)),aloft);
    }
    float ds=next-last,t=last+ds*(.39+.22*jitter);
    vec3 p=ro+rd*t;float h=max(0.,altitude(p)),mu=dot(zenith(p),sun);
    vec3 r=rayleigh(h);float a=aerosol(h);vec3 e=r+1.1*a+absorb(h);
    vec3 tr=exp(-e*ds);
    float lit=h<13.&&ds*pixel<9.?sunlit(ground(p),h,max(t*pixel,ds*.06)):1.;
    vec3 source=solar(h,mu)*(r*pr+a*pm)*lit+(lookup(bounceMap,h,mu)*(.33+.27*lit)+night(mu)*.38)*(r+a);
    o.light+=o.trans*source*(1.-tr)/e;
    o.trans*=tr;last=next;
  }
}
Air atmosphere(vec3 ro,vec3 rd,float end,Clouds c,bool sea){
  Air o=Air(vec3(0.),vec3(1.),vec3(1.));
  float start=max(0.,shell(ro,rd,AIR).x);
  if(end<=start)return o;
  float nearest=sea?0.:clamp(-(dot(ro,rd)+R*rd.y),0.,end);
  if(c.trans>.98||c.depth>=end){
    breathe(o,ro,rd,start,end,22,2.2,sea,nearest);o.near=o.trans;return o;
  }
  // End one span exactly at the cloud. Haze behind it shows only through gaps.
  breathe(o,ro,rd,start,max(start,c.depth),16,1.8,true,0.);
  o.near=o.trans;
  if(c.trans>0.){
    Air far=Air(vec3(0.),o.trans,vec3(1.));
    breathe(far,ro,rd,max(start,c.depth),end,9,1.6,false,0.);
    o.light+=far.light*c.trans;o.trans=far.trans;
  }
  return o;
}

// ---------------------------------------------------------------- sea
// A low sandbar. Coordinates are meters from the final viewpoint.
float bar(vec2 m,out float shore){
  vec2 a=vec2(115.,378.),b=vec2(-770.,-430.),q=m-a,s=b-a;
  float u=clamp(dot(q,s)/dot(s,s),0.,1.),len=length(s);
  float bend=26.*sin(u*5.2)+9.*sin(u*17.+1.);
  vec2 n=normalize(vec2(-s.y,s.x));
  float across=dot(q-s*u,n)-bend,along=length(q-s*u-n*dot(q-s*u,n));
  float wide=4.+(120.+45.*smoothstep(.3,.95,u))*pow(max(0.,sin(PI*min(1.,.06+u*.94))),.62)*smoothstep(-.02,.16,u);
  vec4 ridges=textureLod(noiseMap,vec3(m*.0041,.25),0.);
  float rough=13.*(ridges.w-.5)+2.4*sin(m.x*.025+m.y*.013)+.8*sin(m.x*.09-m.y*.07);
  shore=wide+rough*smoothstep(0.,.2,u)-length(vec2(across,along));
  // Meet mean sea level at the signed contour, even at the narrow tip.
  // The beach rises quickly at first, then levels out behind the berm.
  float h=2.65*shore/sqrt(shore*shore+560.);
  float dune=clamp(2.4*(ridges.z-.5)+1.2*(ridges.y-.7)+.14*sin(m.x*.11-m.y*.07),-.75,.78);
  return h+dune*smoothstep(4.,34.,shore);
}
vec4 wavesAt(vec2 uv,float layer,float f){
  float lod=log2(max(1.,f*float(N))),keep=1.-smoothstep(.012,.055,f);
  // Unresolved waves contribute their mean variance, never a blurry
  // repeating copy of the local slope. The mip chain holds E[slope²].
  float mean=textureLod(waveMap,vec3(.5,.5,layer),log2(float(N))).w;
  if(keep<=0.)return vec4(0.,0.,0.,mean);
  mat2 crossing=mat2(.872,.489,-.489,.872);
  vec4 a=textureLod(waveMap,vec3(uv,layer),lod);
  vec4 b=textureLod(waveMap,vec3(crossing*uv+.371,layer),lod);
  // Independent phases with weights whose squared sum is one.
  vec2 slope=(.8*a.yz+.6*(b.yz*crossing))*keep;
  float variance=.64*max(0.,a.w-dot(a.yz,a.yz))+.36*max(0.,b.w-dot(b.yz,b.yz));
  return vec4(dot(vec2(a.x,b.x),vec2(.8,.6))*keep,slope,mix(mean,variance,keep*keep));
}
vec4 swell(vec2 m,float foot,out float rough){
  // Slow refraction bends the long swells and carries the ripples with them.
  float f=foot*1000.;
  if(f>=130.){rough=.02;return vec4(0.);}
  vec2 bend=textureLod(noiseMap,vec3(m/3811.,.37),0.).zw-.5;
  vec2 q=m+64.*bend;
  mat2 wind=mat2(.9627,-.2706,.2706,.9627);
  mat2 ripple=mat2(.9768,.2143,-.2143,.9768);
  mat2 longWave=mat2(-.9962,.0872,-.0872,-.9962);
  vec4 a=wavesAt(longWave*q/tiles.z,2.,f/tiles.z);
  q+=8.*(textureLod(noiseMap,vec3(q/619.,.61),0.).zw-.5);
  vec4 b=wavesAt(wind*q/tiles.x,0.,f/tiles.x);
  vec4 c=wavesAt(ripple*q/tiles.y,1.,f/tiles.y);
  rough=a.w+b.w+c.w+.0022;
  return vec4(a.x+b.x+c.x,a.yz*longWave+b.yz*wind+c.yz*ripple,0.);
}
float shoaling(float shore){return 1.-.94*smoothstep(-52.,2.,shore);}
float relief(vec2 m,float foot,out float dry,out float shore){
  float r,water=swell(m,foot,r).x;
  dry=-10.;shore=-1.e6;
  if(bank<=0.||length(m-vec2(-330.,-30.))>950.)return water;
  float sand=bar(m,shore);
  water*=shoaling(shore);
  dry=sand-water;
  return max(water,sand);
}
vec3 skyGlow(vec3 p,vec3 d){
  // Single scattering along a reflected ray, used only below cloud base.
  float end=shell(p,d,AIR).y,last=0.,cosine=dot(d,sun);vec3 l=vec3(0.),tr=vec3(1.);
  float pr=3./(16.*PI)*(1.+cosine*cosine),pm=.8*hg(cosine,.74)+.2*hg(cosine,.05);
  for(int i=1;i<=7;i++){
    float t=end*pow(float(i)/7.,2.6),dt=t-last;vec3 q=p+d*(last+.5*dt);last=t;
    float h=max(0.,altitude(q)),mu=dot(zenith(q),sun);vec3 r=rayleigh(h);float a=aerosol(h);vec3 e=r+1.1*a+absorb(h),x=exp(-e*dt);
    l+=tr*(solar(h,mu)*(r*pr+a*pm)+lookup(bounceMap,h,mu)*(r+a))*(1.-x)/e;tr*=x;
  }
  return l;
}
const vec3 DEEP_WATER=vec3(.00045,.0036,.009);
struct Material{vec3 albedo,sea;float water;};
Material combine(Material a,Material b,float k){
  return Material(mix(a.albedo,b.albedo,k),mix(a.sea,b.sea,k),mix(a.water,b.water,k));
}
float margin(vec2 uv){vec2 q=min(uv,1.-uv);return min(q.x,q.y);}
// Both the bundled and streamed mosaics store reflectance plus a water mask. Fade
// between complete materials so shorelines and glint agree.
Material sampleTile(Material base,sampler2D source,vec2 coord,float width,float weight){
  weight*=smoothstep(0.,.086,margin(coord));
  if(weight<=0.)return base;
  vec4 s=textureLod(source,coord,log2(max(1.,width)));
  if(s.a<.001)return base;
  vec3 soil=pow(s.rgb,vec3(2.12));
  soil=mix(soil,vec3(dot(soil,vec3(.31,.55,.14))),.39);
  // The color of the water in the mosaic indicates bottom reflection
  // and suspended sediment. Chroma separates both from cloud and glare.
  float reef=smoothstep(.04,.27,s.g-s.r)*smoothstep(.15,.48,s.g);
  float silt=smoothstep(-.045,.18,s.g-s.b)*smoothstep(.08,.38,s.r);
  vec3 sea=DEEP_WATER+vec3(.002,.019,.025)*reef+vec3(.055,.040,.018)*silt;
  return combine(base,Material(soil*.54,sea,sat((1.-s.a)*1.0625)),weight);
}
Material mercator(Material base,sampler2D source,vec4 grid,vec2 uv,float foot,float cosine,inout float density){
  if(grid.z==0.)return base;
  vec2 cell=uv*grid.z-grid.xy;
  cell.x-=grid.z*round((cell.x-.5*grid.w)/grid.z);
  float scale=256.*grid.z/40030.;
  // A broader coverage request should never obscure better bundled data.
  float finer=smoothstep(.75,1.36,scale/max(.001,density)),width=foot*scale/cosine;
  float blend=finer*(1.-smoothstep(5.,18.,width));
  density=mix(density,scale/cosine,blend*smoothstep(0.,.086,margin(cell/grid.w)));
  return sampleTile(base,source,cell/grid.w,width,blend);
}
// Where a pixel covers only a fraction of one global land texel, restore
// relief and albedo contrast in nested bands. All distances are in km.
// Fade the estimate out as soon as the finest mosaic resolves the detail.
vec4 terrainBand(vec3 p,float span,float foot){
  return textureLod(noiseMap,p/span,log2(max(1.,foot*128./span)))-vec4(.703,.71,.5,.5);
}
void terrain(inout Material ground_,vec3 n,vec3 local,float foot,float density,inout vec3 props,out float lights){
  lights=1.;
  if(ground_.water>.999||foot>3.)return;
  vec3 p=n*R;
  vec4 ridge=terrainBand(p,86.5,foot);
  vec4 hill=terrainBand(p.yzx+ridge.zwx*9.2,10.73,foot);
  // These periods divide 1.28 km exactly, matching the reduced subpoint.
  vec4 patch_=terrainBand(local.zxy+hill.xyz*.86,1.28,foot);
  vec4 grain=terrainBand(local+patch_.yzw*.089,.16,foot);
  vec4 soil=terrainBand(local.yzx+grain.zwx*.011,.02,foot);
  vec4 texture_=ridge*.51+hill*.69+patch_*.67+grain*.6+soil*.47;
  if(foot<.001){
    vec4 stones=terrainBand(local.zxy+soil.yzw*.0016,.0025,foot);
    texture_+=.49*stones+.36*terrainBand(local+stones.xyz*.00021,.0003125,foot);
  }
  vec3 rgb=ground_.albedo;
  float leaf=smoothstep(-.008,.023,rgb.g-rgb.r);
  float detail=1.-smoothstep(.32,3.,foot);
  float ridges=abs(texture_.w+.17*ridge.x)-.1;
  float value=clamp(.86*texture_.z+.54*texture_.x+.62*ridges,-.55,.57);
  float fine=detail*(1.-smoothstep(.04,.42,foot*density));
  ground_.albedo*=1.+fine*(vec3(value)+vec3(-.51,.31,-.29)*texture_.y*leaf);
  props.rg+=detail*(.23+.26*length(props.rg-.5))*(texture_.zw+.46*texture_.xy);
  // Preserve broad urban footprints and let small groups of lights
  // resolve within them as the camera descends.
  float cluster=smoothstep(-.04,.24,ridge.w+.9*hill.y+.6*patch_.z+.55*grain.y+.4*soil.w);
  lights=mix(1.,.17+2.1*cluster,detail);
}
Material material(vec3 n,vec3 local,float foot,out vec3 tilted,out float cities,out float variance){
  vec2 uv=vec2(atan(n.x,n.z)*(.5/PI)+.5,.5-atan(n.y,length(n.xz))/PI);
  // Longitude texels converge at high latitudes. Filter by their physical width.
  float l=log2(max(1.,foot*float(textureSize(landMap,0).x)/40030./max(.025,length(n.xz))));
  vec3 land=textureLod(landMap,uv,l).rgb,props=textureLod(normals,uv,max(l-1.,0.)).rgb;
  Material base=Material(pow(land,vec3(2.08))*vec3(.56,.55,.54),DEEP_WATER,textureLod(oceans,vec3(uv,0.),l).r);
  float density=0.,cosine=max(.08,length(n.xz)),lat=(.5-uv.y)*PI;
  if(detail>0.){
    vec2 coord=(vec2(uv.x*360.-180.,lat*180./PI)-rect.xy)/(rect.zw-rect.xy);
    coord.y=1.-coord.y;
    float scale=float(textureSize(tile,0).x)/((rect.z-rect.x)*111.);
    base=sampleTile(base,tile,coord,foot*scale,detail);
    density=scale*detail*smoothstep(0.,.086,margin(coord));
  }
  if(localRect.z>0.&&abs(lat)<1.4844){
    vec2 xy=vec2(uv.x,.5-asinh(n.y/cosine)/(2.*PI));
    float previous=density;
    Material current=mercator(base,localMap,localRect,xy,foot,cosine,density);
    if(transition<1.){
      current=combine(mercator(base,oldMap,oldRect,xy,foot,cosine,previous),current,transition);
      density=mix(previous,density,transition);
    }
    base=current;
  }
  float lights;
  terrain(base,n,local,foot,density,props,lights);
  vec3 east=normalize(vec3(n.z,0.,-n.x)+1.e-6);
  tilted=normalize(n+(east*(props.r-.5)+cross(n,east)*(props.g-.5))*.84);
  float urban=textureLod(oceans,vec3(uv,1.),l).r;
  cities=pow(sat((urban-.022)*1.03),1.48)*lights;
  // Mean square slope of an unresolved sea (Cox-Munk). The low-level
  // wind weakens at the surface, especially over sheltered inland water.
  vec2 air=uv-vec2(drift/(2.*PI*R),0.);
  float lod=max(l-3.,0.);
  float speed=length(textureLod(windMap,air,lod).rg-.502)*80.;
  if(windMix<1.)speed=mix(length(textureLod(oldWind,air,lod).rg-.502)*80.,speed,windMix);
  float fetch=textureLod(oceans,vec3(uv,0.),max(l,1.)).r;
  variance=.003+.00512*min(20.,speed)*.75*fetch;
  return base;
}
vec3 surface(vec3 ro,vec3 rd,inout float t){
  vec3 p=ro+rd*t;vec2 m=ground(p)*1000.;float foot=t*pixel,dry=-10.,shore=-1.e6;
  vec3 tilted;float cities,variance;
  vec3 local=subpoint+world*(rd*t+height*zenith(ro));
  Material ground_=material(world*zenith(p),local,foot,tilted,cities,variance);
#ifndef DISTANT
  if(height<1.5&&t<9.&&(ground_.water>.01||bank>0.)){
    // Trace displaced water and sand near the viewer.
    float a=max(0.,shell(ro,rd,.0036).x),b=t+min(t*.25,.06);
    vec2 low=shell(ro,rd,-.0018);if(low.x>0.&&low.y>low.x)b=low.x;
    float prev=a;bool found=false;
    for(int i=1;i<=44;i++){
      float s=mix(a,b,pow(float(i)/44.,1.4));vec3 q=ro+rd*s;
      float e=altitude(q)*1000.-relief(ground(q)*1000.,s*pixel,dry,shore);
      if(e<0.){
        float lo=prev,hi=s;
        for(int k=0;k<6;k++){
          float mid=.5*(lo+hi);vec3 w=ro+rd*mid;
          if(altitude(w)*1000.<relief(ground(w)*1000.,mid*pixel,dry,shore))hi=mid;else lo=mid;
        }
        t=hi;found=true;break;
      }
      prev=s;
    }
    if(!found)t=b;
    p=ro+rd*t;m=ground(p)*1000.;foot=t*pixel;relief(m,foot,dry,shore);
  }else if(bank>0.&&length(m-vec2(-330.,-30.))<950.){
    // The island remains visible on approach before wave tracing starts.
    dry=bar(m,shore);
  }
#endif
  vec3 up=zenith(p);float mu=dot(up,sun),grazing=max(.02,-dot(rd,up));
  // The long axis of the footprint is averaged as roughness.
  float rough;vec4 s=swell(m,foot*min(3.,.55/sqrt(grazing)),rough);
  float calm=shoaling(shore);
  s.yz*=calm;rough*=mix(1.,calm,.8);
  vec3 east=normalize(vec3(up.y,-up.x,0.)),north=cross(east,up);
  vec3 n=normalize(up-east*s.y-north*s.z);
  base=sampleLevels(veilMap,ground(p),foot).w;
  float lit=surfaceLight(p,mu,foot);
  vec3 light=solar(.002,mu);
  vec3 ambient=skylight(.01,mu);
  rough=mix(rough,variance,smoothstep(.008,.13,foot));
  // Thin and unresolved clouds shade the surface by their mean opacity.
  vec4 thin=sampleLevels(veilMap,ground(p+sun*(1.5/max(.08,mu))),foot);
  float below=mix(1.,(1.-.8*thin.y)*exp(-.3*thin.x),shadows);
  lit*=below;ambient*=.55+.45*below;
  // A sunless patch under a cloud deck still receives scattered daylight.
  vec3 overcast=vec3(.024,.030,.036)*(1.-lit)*smoothstep(-.05,.45,mu);
  vec3 land=ground_.albedo*(light*lit*max(0.,dot(tilted*world,sun))/PI+ambient*.55+overcast);
  land+=night(mu)*(.095+2.9*ground_.albedo);
  land+=vec3(1.,.57,.24)*cities*.013*(1.-smoothstep(-.21,.0,mu));
  if(ground_.water<.004)return land;
  float v=max(.012,dot(n,-rd));
  vec3 half_=normalize(sun-rd);
  float nh=max(.02,dot(up,half_));
  // Beckmann slopes around the resolved wave slope.
  vec2 slope_=vec2(-dot(half_,east),-dot(half_,north))/nh-s.yz;
  float tight=.0008+rough*.15,s2=dot(slope_,slope_);
  float D=(.80*exp(-s2/rough)/rough+.20*exp(-s2/tight)/tight)/(PI*sq(sq(nh)));
  float F=.02+.98*pow(1.-sat(dot(sun,half_)),5.);
  float gv=sqrt(rough)*1.2,mask=1./((1.+gv/max(.03,grazing*2.))*(1.+gv/max(.05,mu*2.+.04)));
  vec3 glint=light*lit*D*F*mask/(4.*max(.045,grazing))*smoothstep(-.02,.01,mu)*(1.+1.6*(1.-smoothstep(4.,14.,height)))*glint;
  float fresnel=.02+.98*pow(1.-v,5.)/(1.+22.*sqrt(rough));
  vec3 mirror=reflect(rd,n);mirror=normalize(mirror-up*min(0.,dot(mirror,up)-.03)+up*sqrt(rough)*.55);
  // The traced sky matters near the sea. Ease into its average on the way up.
  vec3 sky=ambient*.9;
#ifndef DISTANT
  float high=smoothstep(12.,60.,height);
  if(high<1.)sky=mix(skyGlow(p+up*.002,mirror),sky,high);
#endif
  sky*=mix(vec3(1.),vec3(.72,.66,.62),1.-smoothstep(.02,.2,dot(mirror,up)));
  // Beneath a low deck diffuse light still penetrates the water. At short
  // range the waves resolve some of the variation in that upwelling light.
  float nearSea=1.-smoothstep(.01,.1,foot);
  float diffuse=nearSea*smoothstep(-.05,.3,mu)*clamp(.32+.105*s.x+.44*s.y,.10,.55);
  vec3 body=ground_.sea*(light*lit*max(0.,mu)*1.3+ambient*1.35+diffuse);
  vec3 result=mix(body,sky,fresnel)+glint+night(mu)*(.11+.36*fresnel+.18*abs(s.x));
  result=mix(land,result,ground_.water);
#ifndef DISTANT
  if(shore>-32.){
    // Use the same attenuated water height that the ray actually hit.
    // The filtered wave normal used for highlights has a different footprint.
    float filter_=clamp(foot*70./sqrt(grazing),.024,.64);
    float beach=smoothstep(-filter_,filter_,dry);
    float wet=1.-smoothstep(0.,9.,shore);
    // Only a fraction of the sky lights the beach at grazing sun angles.
    float twilight=smoothstep(-.05,.18,mu);
    vec3 fill=ambient*mix(.34,1.,twilight)+night(mu)*.86;
    vec3 wash=textureLod(noiseMap,vec3(m*.027,seaTime*.014),log2(max(1.,foot*3456.))).xyz;
    float waterline=shore+.65*sin(shore*.81-seaTime*1.4)+2.1*(wash.z-.5);
    float surf=smoothstep(-6.,-.3,waterline)*(.12+.77*smoothstep(.37,.63,wash.z));
    result+=smoothstep(-32.,0.,shore)*vec3(.04,.175,.16)*fill;
    result=mix(result,1.05*(fill+light*lit*max(0.,mu)/PI)+sky*.032,surf);
    float unused;
    vec2 dx=vec2(.6,0.);
    float hx=bar(m+dx,unused)-bar(m-dx,unused);
    float hz=bar(m+dx.yx,unused)-bar(m-dx.yx,unused);
    vec3 dune=normalize(up*1.2-hx*east-hz*north);
    vec4 grain=textureLod(noiseMap,vec3(m*.007,.31),log2(max(1.,foot*896.)));
    float detail=textureLod(noiseMap,vec3(m*.041,.75),log2(max(1.,foot*5248.))).w;
    float flecks=clamp(1.+1.5*(grain.z-.5)+1.3*(grain.y-.7)+1.6*(detail-.5),.43,1.45);
    vec3 sand=mix(vec3(.49,.35,.23),vec3(.23,.16,.095),wet)*flecks;
    float open=clamp(.83+1.7*hz,.33,1.25);
    vec3 beachLight=sand*(light*lit*max(0.,dot(dune,sun))/PI+fill*open);
    beachLight+=wet*wet*sky*(.032+.055*wash.z);
    result=mix(result,beachLight,beach*(1.-smoothstep(.055,.32,foot)));
  }
#endif
  return result;
}

// ---------------------------------------------------------------- film
vec3 film(vec3 x){
  // Saturated highlights roll toward white as they do on a sensor.
  // Compress by the brightest channel to keep the hue of the glitter path,
  // then blend in a little per-channel response.
  // Broad, overlapping sensor bands integrate the spectrum before development.
  x=mat3(.925,.05,.021, .055,.934,.034, .006,.090,1.052)*max(x,vec3(0.));
  float peak=max(1.e-5,max(x.r,max(x.g,x.b)));
  #define SHOULDER(v) (v*(2.35*v+.05))/(v*(2.2*v+.62)+.13)
  vec3 hue=mix(x/peak,vec3(1.),smoothstep(10.,50.,peak))*min(1.,SHOULDER(peak));
  vec3 each=clamp(SHOULDER(x),0.,1.);
  // A little contrast in the shadows, as in a developed photograph.
  return pow(mix(hue,each,.78),vec3(1.34/2.2));
}
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973));q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
vec3 stars(vec3 d){
  if(height<1200.)return vec3(0.);
  vec2 pos=vec2(atan(d.x,d.z)*(.5/PI)+.5,.5-atan(d.y,length(d.xz))/PI)*vec2(4100.,2050.),cell=floor(pos);
  vec2 delta=fract(pos)-.17-.66*vec2(hash(cell+1.2),hash(cell+2.3));
  return smoothstep(.977,1.,hash(cell))*exp(-dot(delta,delta)*68.)*smoothstep(1200.,2600.,height)*vec3(.5,.6,.85);
}
// Each representation stores premultiplied light. Blend depth with
// the same opacity weights, including when one representation is empty.
Clouds blend(Clouds a,Clouds b,float k){
  float u=(1.-a.trans)*(1.-k),v=(1.-b.trans)*k;
  float z=u+v>0.?(u*a.depth+v*b.depth)/(u+v):0.;
  return Clouds(mix(a.light,b.light,k),mix(a.trans,b.trans,k),z);
}
Clouds waterClouds(vec3 ro,vec3 rd,float end){
  Clouds c=Clouds(vec3(0.),1.,0.);
  vec2 top=shell(ro,rd,TOP);
  if(top.y<0.)return c;
  float distance=max(0.,top.x);
  float flat_=smoothstep(.35,1.2,distance*pixel);
  if(flat_<1.){
#ifdef DISTANT
    c=columns(ro,rd,end);
#else
    float distant=smoothstep(.38*range,range,distance);
    if(distant<1.)c=march(ro,rd,end);
    if(distant>0.)c=blend(c,columns(ro,rd,end),distant);
#endif
  }
  if(flat_>0.){
    Clouds b=Clouds(vec3(0.),1.,0.);
    crowd(b,ro,rd,end);
    c=blend(c,b,flat_);
  }
  return c;
}
void main(){
  vec2 xy=(mix(gl_FragCoord.xy/resolution*2.-1.,probe.xy,probe.z)-vec2(0.,shift))*lens;
  vec3 rd=normalize(axes*vec3(xy,1.));
  pixel=texel;aloft=smoothstep(15.,80.,height);
  jitter=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
  vec2 globe=shell(eye,rd,0.),air=shell(eye,rd,AIR);
  bool hit=globe.x>0.&&globe.y>=globe.x&&dot(rd,zenith(eye))<0.;
  float end=hit?globe.x:max(0.,air.y);
#ifdef PROBE
  Clouds c=waterClouds(eye,rd,end);
  frag=vec4(c.trans<.6?c.depth:hit?end:-1.);
#else
  if(picture){
    // The veil holds the brightness that the satellite recorded.
    float y=hit?sampleLevels(veilMap,ground(eye+rd*end),end*pixel).y:0.;
    frag=vec4(vec3(y*smoothstep(0.,.05,hit?-dot(rd,zenith(eye+rd*end)):0.)),1.);return;
  }
  vec3 color=vec3(0.);bool lit=hit||(air.x<=0.&&air.y>0.);
  if(hit)color=surface(eye,rd,end);
  float edge=length(rd-sun);
  if(!hit)color+=stars(world*rd)+(meter?0.:1.)*SUNLIGHT/(PI*sq(SUN_RADIUS))*(1.-smoothstep(SUN_RADIUS-.5*pixel,SUN_RADIUS+.5*pixel,edge));
  if(air.y>0.||hit){
    Clouds c=waterClouds(eye,rd,end);
    lightDeck(c,eye,rd);
    ice(c,eye,rd,end);
    Air a=atmosphere(eye,rd,end,c,hit);
    if(survey){
      float mu=max(.05,dot(zenith(eye+rd*end),sun)),h=mix(max(1.,altitude(eye+rd*c.depth)),1.,c.trans);
      frag=vec4(sqrt(max(vec3(0.),(color*c.trans+c.light)*PI/(1.05*mu*solar(h,mu)))),1.);return;
    }
    if(!hit)color*=a.trans;else color*=a.trans*SUNLIGHT;
    color=color*c.trans+(c.light*a.near+a.light)*SUNLIGHT;
  }
  if(meter){frag=vec4(color,(lit?1.:-1.)*(1.+solarFlux));return;}
  // Scatter within the lens. It follows the visible part of the solar disk.
  vec3 tint=mix(vec3(1.,.93,.86),vec3(.92,.95,1.12),smoothstep(0.,20.,height));
  vec3 beam=sqrt(solarDisk)*SUNLIGHT*tint;
  edge/=clamp(lens.y/.16,.20,1.);
  // Scatter spreads in angle around the direct beam.
  color+=beam*(4.2*exp(-sq(edge/.008))+.79*exp(-sq(edge/.034))+.055*exp(-edge/.065));
  color*=exp2(exposure);
  color=film(color);
  // Break up 8-bit contours in the smooth upper sky.
  color+=(jitter-.5)/255.;
  frag=vec4(color,1.);
#endif
}
