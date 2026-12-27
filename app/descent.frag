// Image pass of the descent. Prefixed with descent.glsl.
uniform vec3 eye;
uniform mat3 axes;
uniform vec2 resolution, lens; // half extents of the image plane
uniform float height, exposure, seaTime;
uniform mat3 response;
uniform sampler2DArray veilMap;
uniform sampler2D wave0, wave1, wave2;
flat in float solarDisk;
out vec4 frag;

const float TOP=14.2;
const vec3 SUNLIGHT=vec3(20.,19.4,18.6);
float pixel, jitter;

// ---------------------------------------------------------------- fields
float scaleOf(float foot){return clamp(log2(max(foot,1.e-6)/levels[0].w)*.5+.25,0.,float(LEVELS-1));}
vec3 place(int l,vec2 m){return vec3((m-levels[l].xy)/levels[l].z+.5,float(l));}
float inside(vec3 c){vec2 q=abs(c.xy-.5);return sat((.495-max(q.x,q.y))*16.);}
vec4 sampleLevels(sampler2DArray map,vec2 m,float foot){
  float want=scaleOf(foot);
  int l=int(want);
  for(int i=0;i<LEVELS-1;i++){
    if(l>=LEVELS-1)break;
    vec3 c=place(l,m);float w=inside(c)*(1.-max(0.,want-float(l)));
    if(w>0.){
      vec4 a=textureLod(map,c,0.);
      return w<1.?mix(textureLod(map,place(l+1,m),0.),a,w):a;
    }
    l++;
  }
  return textureLod(map,place(LEVELS-1,m),0.);
}
// Fraction of the solar disk that clears the clouds between a point and the Sun.
float sunlit(vec2 m,float h,float foot){
  vec2 s=sampleLevels(shadeMap,m,max(foot,.012)).xy;
  float w=.05+.006*s.y+foot*.4;
  return smoothstep(-w,w,h-s.x);
}

// Signed distance into a cloud, positive inside. Billows scale with the
// parent and form a self-similar cascade, so every zoom reveals new edges.
float cloud(vec2 m,float h,float foot,int octaves,out float size){
  vec3 q=vec3(m.x,h,m.y);
  // Rolling air bends the columns so that heads overhang their stems.
  if(foot<3.){
    vec4 a=textureLod(noiseMap,q/5.3+.19,log2(max(1.,foot*24.)));
    m+=(a.zw-.5)*1.9*min(1.,h*.3)*(1.-smoothstep(1.5,3.,foot));
  }
  vec4 f=sampleLevels(fieldMap,m,foot);f.xz+=MIDDLE;
  float a=min((f.x-h)*f.y,(h-BASE)*1.2);
  float b=min(f.z-h,h+f.w);
  size=a>b?f.x-BASE:f.z+f.w;
  float d=max(a,b);
  if(size<=0.)return -1.;
  float amp=min(1.25,.36*size),mid=min(.34,.26*size),low=min(.11,.13*size);
  if(d<-amp*.5)return d;
  // Billows taper off away from the dome, so none break loose from it.
  float hold=smoothstep(-amp*.5,-amp*.12,d);
  if(foot<4.){
    vec4 n=textureLod(noiseMap,q/7.9,log2(max(1.,foot*16.2)));
    d+=hold*amp*(1.9*(n.x-.70)-.06);
    q+=(n.w-.5)*.5*amp;
  }
  if(octaves>1&&foot<1.2&&d>-amp*.42){
    d+=hold*mid*(textureLod(noiseMap,q.zxy/3.1+.37,log2(max(1.,foot*41.))).x-.68)*1.9;
    if(octaves>2&&foot<.3&&abs(d)<mid+.06){
      d+=hold*low*(textureLod(noiseMap,q.yzx/.83+.71,log2(max(1.,foot*154.))).x-.68)*1.8;
      if(octaves>3&&foot<.07)
        d+=.34*low*(textureLod(noiseMap,q/.21+.13,log2(max(1.,foot*610.))).x-.68)*1.8*(1.-smoothstep(.03,.07,foot));
    }
  }
  return d;
}
float opacity(float d,float size,float foot){
  float w=max(.05+.05*min(size,3.),foot*.55);
  return 21.*sq(sat(d/w));
}

// ---------------------------------------------------------------- light
float hg(float c,float g){float m=1.+g*g-2.*g*c;return (1.-g*g)/(4.*PI*m*sqrt(m));}
vec3 skylight(float h,float mu){
  // Average radiance of the sky dome. The bounce table holds later orders.
  return lookup(bounceMap,max(h,.3),mu)*3.+solar(max(h,.2)+6.,mu)*rayleigh(0.)*vec3(.9,.95,1.)*.55;
}

vec3 cloudLight(vec3 p,vec2 m,float h,float d,float size,float foot,float cosine){
  float mu=dot(zenith(p),sun);
  float occ=0.,s=max(.035,foot*.5);
  for(int i=0;i<5;i++){
    vec3 q=p+sun*s;float k;float a=altitude(q);
    float e=cloud(ground(q),a,max(foot,s*.35),2,k);
    occ+=opacity(e,k,max(foot,s*.6))*s*.85;
    s*=2.3;
  }
  float far=sunlit(ground(p+sun*s*.55),altitude(p+sun*s*.55),max(foot,.3));
  vec3 lit=vec3(0.);float a=1.,b=1.,g=1.;
  for(int i=0;i<4;i++){
    lit+=a*exp(-occ*b)*(.72*hg(cosine,.66*g)+.28*hg(cosine,-.25*g));
    a*=.55;b*=.33;g*=.5;
  }
  float depth_=sat((h-BASE)/max(size,.2));
  // Light reaching a crevice falls with the depth below the smooth surface.
  float open=exp(-max(0.,d)*3.5);
  // Overhangs and the undersides of heads see less of the sky.
  float k;float rise=.22+.14*size;
  float over=cloud(m,h+rise,max(foot,.12),2,k)/rise;
  open*=1.-.8*smoothstep(-.55,.75,over);
  vec3 sky=skylight(h,mu)*(.25+.75*depth_)*(.22+.78*open);
  return lit*far*mix(solar(h,mu),vec3(dot(solar(h,mu),vec3(.3,.5,.2))),.3)*1.25+sky*.46;
}

struct Clouds{vec3 light;float trans,depth;};
Clouds march(vec3 ro,vec3 rd,float end){
  Clouds c=Clouds(vec3(0.),1.,0.);
  vec2 top=shell(ro,rd,TOP);
  if(top.y<0.)return c;
  float t=max(0.,top.x),stop=min(end,top.y),sum=0.;
  float cosine=dot(rd,sun),slope=max(.02,length(rd-zenith(ro)*dot(rd,zenith(ro))));
  t+=jitter*max(.02,t*pixel);
  for(int i=0;i<900;i++){
    if(t>=stop||c.trans<.006)break;
    vec3 p=ro+rd*t;float h=altitude(p);vec2 m=ground(p);
    float foot=t*pixel,fine=max(.012,foot*1.25);
    float climb=dot(zenith(p),rd);
    if(h<BASE-.02){
      if(climb<=0.)break;
      t+=max(fine,(BASE-h)/climb*.98);continue;
    }
    // Cross empty air in strides of the coarse peak map. It bounds every
    // cloud top within one of its cells, so nothing can be stepped over.
    float want=scaleOf(foot);
    int l=min(int(want)+1,LEVELS-1);
    bool skipped=false;
    for(int k=0;k<2;k++){
      vec3 q=place(l,m);
      if(inside(q)>0.||l==LEVELS-1){
        vec2 peak=textureLod(peakMap,q,0.).xy;
        if(h>peak.x){
          float across=levels[l].z/256.*.95/slope;
          t+=max(fine,climb<0.&&peak.x>0.?min(across,(h-peak.x)/-climb+fine*.1):across);
          skipped=true;break;
        }
      }
      l=max(0,int(want));
    }
    if(skipped)continue;
    float size;
    float d=cloud(m,h,foot,4,size);
    float ds=fine*(d<0.?clamp(-d/fine*.35,1.,4.):1.);
    if(d<0.&&size<=0.)ds=fine*3.;
    float k=opacity(d,size,foot);
    if(k>.02){
      ds=fine*mix(1.,2.2,1.-c.trans);
      float a=1.-exp(-k*ds);
      vec3 light=cloudLight(p,m,h,d,size,foot,cosine);
      float w=c.trans*a;
      c.light+=w*light;c.depth+=w*t;sum+=w;c.trans*=1.-a;
    }
    t+=ds;
  }
  c.depth=sum>0.?c.depth/sum:stop;
  if(c.trans<.006)c.trans=0.;
  return c;
}

// Ice sheets are thin relative to a ray's spacing. Integrate them as a shell.
void ice(inout Clouds c,vec3 ro,vec3 rd,float end){
  const float H=10.4;
  vec2 s=shell(ro,rd,H);
  if(s.y<0.)return;
  for(int i=0;i<2;i++){
    float t=i==0?s.x:s.y;
    if(t<=0.||t>=end)continue;
    vec3 p=ro+rd*t;vec2 m=ground(p);float foot=t*pixel;
    float v=sampleLevels(veilMap,m,foot).x;
    if(v<=.002)continue;
    vec3 q=vec3(m.x*.8+m.y*.35,0.,m.y*.8-m.x*.35);
    vec4 n=textureLod(noiseMap,q*vec3(.012,1.,.034)+.2,log2(max(1.,foot*3.)));
    vec4 f=textureLod(noiseMap,(q+n.xyz*7.)*vec3(.05,1.,.17),log2(max(1.,foot*14.)));
    float streak=smoothstep(.25,.85,n.z*.55+f.z*.6);
    float mu=dot(zenith(p),sun),cross_=max(.09,abs(dot(zenith(p),rd)));
    float a=1.-exp(-v*(.12+1.5*streak*streak)*.55/cross_);
    vec3 light=solar(H,mu)*(hg(dot(rd,sun),.6)*.75+.055)+skylight(H,mu)*.16;
    float front=c.depth>t||c.trans>=1.?1.:c.trans;
    c.light=mix(c.light+c.trans*a*light,a*light+(1.-a)*c.light,step(1.,front));
    c.trans*=1.-a;
  }
}

// ---------------------------------------------------------------- air
struct Air{vec3 light,trans,near;};
void breathe(inout Air o,vec3 ro,vec3 rd,float start,float end,int count,float power,bool inward){
  float cosine=dot(rd,sun),last=start,span=end-start;
  float pr=3./(16.*PI)*(1.+cosine*cosine);
  float pm=.80*hg(cosine,.76)+.2*hg(cosine,.05)+.10*hg(cosine,.93);
  for(int i=0;i<40;i++){
    if(i>=count)break;
    float x=float(i+1)/float(count);
    float next=start+span*(inward?1.-pow(1.-x,1.7):pow(x,power));
    float ds=next-last,t=last+ds*(.3+.4*jitter);
    vec3 p=ro+rd*t;float h=max(0.,altitude(p)),mu=dot(zenith(p),sun);
    vec3 r=rayleigh(h);float a=aerosol(h);vec3 e=r+1.1*a+absorb(h);
    vec3 tr=exp(-e*ds);
    float lit=h<13.?sunlit(ground(p),h,max(t*pixel,ds*.06)):1.;
    vec3 source=solar(h,mu)*(r*pr+a*pm)*lit+lookup(bounceMap,h,mu)*(r+a)*(.33+.27*lit);
    o.light+=o.trans*source*(1.-tr)/e;
    o.trans*=tr;last=next;
  }
}
Air atmosphere(vec3 ro,vec3 rd,float end,Clouds c,bool sea){
  Air o=Air(vec3(0.),vec3(1.),vec3(1.));
  float start=max(0.,shell(ro,rd,AIR).x);
  if(end<=start)return o;
  // Rays from space gather samples toward the dense lower air.
  bool inward=start>0.&&sea;
  float power=start>0.?1.:2.2;
  if(c.trans>.98||c.depth>=end){
    breathe(o,ro,rd,start,end,36,power,inward);o.near=o.trans;return o;
  }
  // End one span exactly at the cloud. Haze behind it shows only through gaps.
  breathe(o,ro,rd,start,max(start,c.depth),26,start>0.?1.:1.8,start>0.);
  o.near=o.trans;
  if(c.trans>0.){
    Air far=Air(vec3(0.),o.trans,vec3(1.));
    breathe(far,ro,rd,max(start,c.depth),end,16,1.6,false);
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
  float wide=4.+(120.+45.*smoothstep(.3,.95,u))*pow(sin(PI*min(1.,.06+u*.94)),.62)*smoothstep(-.02,.16,u);
  float rough=2.4*sin(m.x*.025+m.y*.013)+.8*sin(m.x*.09-m.y*.07);
  shore=wide+rough*smoothstep(0.,.2,u)-length(vec2(across,along));
  return -.9+2.7*smoothstep(-9.,46.,shore)+.12*sin(m.x*.11+m.y*.07)*smoothstep(0.,20.,shore);
}
vec4 swell(vec2 m,float foot,out float rough){
  // Meters in, height and slope out.
  mat2 turn=mat2(.809,.588,-.588,.809);
  float f=foot*1000.;
  vec4 a=textureLod(wave0,m/1024.,log2(max(1.,f*.5)));
  vec4 b=textureLod(wave1,turn*m/149.,log2(max(1.,f*3.44)));
  vec4 c=textureLod(wave2,m.yx/19.7,log2(max(1.,f*26.)));
  // Remove the visible repeat by fading each patch into its statistics.
  float ka=1.-smoothstep(20.,90.,f),kb=1.-smoothstep(3.5,16.,f),kc=1.-smoothstep(.5,2.4,f);
  vec2 g=a.yz*ka+(b.yz*turn)*kb+c.zy*kc;
  rough=max(0.,a.w-ka*ka*dot(a.yz,a.yz))+max(0.,b.w-kb*kb*dot(b.yz,b.yz))+max(0.,c.w-kc*kc*dot(c.yz,c.yz))+.0022+.03*smoothstep(8.,150.,f);
  return vec4(a.x*ka+b.x*kb+c.x*kc,g,0.);
}
float relief(vec2 m,float foot,out float sand,out float shore){
  float r;float h=swell(m,foot,r).x;
  sand=length(m-vec2(-330.,-30.))<950.?bar(m,shore):(shore=-99.,-9.);
  return max(h*(1.-.85*smoothstep(-45.,0.,shore)),sand);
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
vec3 sea(vec3 ro,vec3 rd,inout float t){
  vec3 p=ro+rd*t;vec2 m=ground(p)*1000.;float foot=t*pixel,sand=-9.,shore=-99.;
  if(height<1.5&&t<9.){
    // Trace displaced water and sand near the viewer.
    float a=max(0.,shell(ro,rd,.0036).x),b=t+min(t*.25,.06);
    vec2 low=shell(ro,rd,-.0018);if(low.x>0.&&low.y>low.x)b=low.x;
    float prev=a,gap=1.;bool found=false;
    for(int i=1;i<=44;i++){
      float s=mix(a,b,pow(float(i)/44.,1.4));vec3 q=ro+rd*s;
      float e=altitude(q)*1000.-relief(ground(q)*1000.,s*pixel,sand,shore);
      if(e<0.){
        float lo=prev,hi=s;
        for(int k=0;k<6;k++){
          float mid=.5*(lo+hi);vec3 w=ro+rd*mid;
          if(altitude(w)*1000.<relief(ground(w)*1000.,mid*pixel,sand,shore))hi=mid;else lo=mid;
        }
        t=hi;found=true;break;
      }
      prev=s;gap=e;
    }
    if(!found)t=b;
    p=ro+rd*t;m=ground(p)*1000.;foot=t*pixel;relief(m,foot,sand,shore);
  }
  vec3 up=zenith(p);float mu=dot(up,sun),grazing=max(.02,-dot(rd,up));
  // The long axis of the footprint is averaged as roughness.
  float rough;vec4 s=swell(m,foot*min(3.,.55/sqrt(grazing)),rough);
  float calm=1.-.8*smoothstep(-60.,0.,shore);
  s.yz*=calm;rough*=mix(1.,calm,.8);
  vec3 east=normalize(vec3(up.y,-up.x,0.)),north=cross(east,up);
  vec3 n=normalize(up-east*s.y-north*s.z);
  float lit=sunlit(ground(p),.02,foot)*1.;
  vec3 light=solar(.002,mu);
  vec3 ambient=skylight(.01,mu);
  if(sand>s.x&&shore>-4.){
    float wet=1.-smoothstep(3.,20.,shore);
    vec3 albedo=mix(vec3(.33,.25,.17),vec3(.085,.062,.045),.35+.65*wet);
    albedo*=.8+.4*textureLod(noiseMap,vec3(m*.05,.3),0.).z;
    return albedo*(light*lit*max(0.,mu+.05)/PI+ambient*.32);
  }
  float v=max(.012,dot(n,-rd));
  vec3 half_=normalize(sun-rd);
  float nh=max(.02,dot(up,half_));
  // Beckmann slopes around the resolved wave slope.
  vec2 slope_=vec2(-dot(half_,east),-dot(half_,north))/nh-s.yz;
  float tight=.0016+rough*.10,s2=dot(slope_,slope_);
  float D=(.62*exp(-s2/rough)/rough+.38*exp(-s2/tight)/tight)/(PI*sq(sq(nh)));
  float F=.02+.98*pow(1.-sat(dot(sun,half_)),5.);
  float gv=sqrt(rough)*1.2,mask=1./((1.+gv/max(.03,grazing*2.))*(1.+gv/max(.05,mu*2.+.04)));
  vec3 glint=light*lit*D*F*mask/(4.*max(.045,grazing))*smoothstep(-.02,.01,mu)*(1.+1.6*(1.-smoothstep(4.,14.,height)));
  float fresnel=.02+.98*pow(1.-v,5.)/(1.+22.*sqrt(rough));
  vec3 mirror=reflect(rd,n);mirror=normalize(mirror-up*min(0.,dot(mirror,up)-.03)+up*sqrt(rough)*.55);
  vec3 sky=height<25.?skyGlow(p+up*.002,mirror):ambient*.9;
  sky*=mix(vec3(1.),vec3(.72,.66,.62),1.-smoothstep(.02,.2,dot(mirror,up)));
  vec3 body=vec3(.0018,.0105,.021)*(light*lit*max(0.,mu)*1.3+ambient*1.35);
  float foam=smoothstep(-7.,-1.,shore)*smoothstep(.45,.7,textureLod(noiseMap,vec3(m*.035,seaTime*.02),0.).x+.2*sin(shore*.8+seaTime));
  vec3 result=mix(body,sky,fresnel)+glint;
  return mix(result,(light*lit*.3+ambient)*.35,foam*.55);
}

// ---------------------------------------------------------------- film
vec3 film(vec3 x){
  // Saturated highlights roll toward white as they do on a sensor.
  // Compress by the brightest channel to keep the hue of the glitter path,
  // then blend in a little per-channel response.
  // Camera primaries. Single-scattered blue otherwise lands on violet.
  x=max(vec3(0.),vec3(x.r-.085*x.b,x.g-.015*x.b,x.b));
  x=max(vec3(0.),mix(vec3(dot(x,vec3(.25,.6,.15))),x,1.1));
  float peak=max(1.e-5,max(x.r,max(x.g,x.b)));
  #define SHOULDER(v) (v*(2.35*v+.05))/(v*(2.2*v+.62)+.13)
  vec3 hue=mix(x/peak,vec3(1.),smoothstep(10.,50.,peak))*min(1.,SHOULDER(peak));
  vec3 each=clamp(SHOULDER(x),0.,1.);
  return pow(mix(hue,each,.72),vec3(1./2.2));
}
void main(){
  vec2 xy=(gl_FragCoord.xy/resolution*2.-1.)*lens;
  vec3 rd=normalize(axes*vec3(xy,1.));
  pixel=2.*lens.y/resolution.y;
  jitter=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
  vec2 surface=shell(eye,rd,0.),air=shell(eye,rd,AIR);
  bool hit=surface.x>0.&&surface.y>=surface.x&&dot(rd,zenith(eye))<0.;
  float end=hit?surface.x:max(0.,air.y);
  vec3 color=vec3(0.);
  if(hit)color=sea(eye,rd,end);
  float edge=length(rd-sun);
  if(!hit)color+=SUNLIGHT*160.*(1.-smoothstep(.0044,.0049,edge));
  if(air.y>0.||hit){
    Clouds c=march(eye,rd,end);
    ice(c,eye,rd,end);
    Air a=atmosphere(eye,rd,end,c,hit);
    if(!hit)color*=a.trans;else color*=a.trans*SUNLIGHT;
    color=color*c.trans+(c.light*a.near+a.light)*SUNLIGHT;
  }
  // Scatter within the lens. It follows the visible part of the solar disk.
  vec3 tint=mix(vec3(1.,.93,.86),vec3(1.,.97,.94),smoothstep(0.,20.,height));
  vec3 beam=solarDisk*SUNLIGHT*sqrt(solar(height,dot(zenith(eye),sun)))*tint;
  color+=beam*(1.1*exp(-sq(edge/.0165))+.10*exp(-sq(edge/.036))+.014*exp(-edge/.055));
  color*=exp2(exposure);
  color=film(color);
  vec3 graded=pow(clamp(response*pow(color,vec3(2.2)),0.,1.),vec3(1./2.2));
  color=mix(graded,color,smoothstep(.72,1.,min(color.r,min(color.g,color.b))));
  // Break up 8-bit contours in the smooth upper sky.
  color+=(jitter-.5)/255.;
  frag=vec4(color,1.);
}
