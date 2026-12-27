#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp sampler3D;

out vec4 color;
uniform sampler2D earth,water,relief;
uniform sampler2D disk,thermal,world;
uniform sampler2DArray tiles;
uniform sampler3D grain;
uniform mat3 axes;
uniform vec3 sun;
uniform vec2 size,offsetKm;
uniform float pixel, generation;
uniform vec3 slots[32];
uniform int mode;
uniform vec2 shift;
const float PI=3.14159265359;
const float R=6371.;
#include <detail>

float sat(float x){return clamp(x,0.,1.);}
float ramp(float a,float b,float x){return smoothstep(a,b,x);}
float noise(vec3 p){return (textureLod(grain,p/64.,0.).r-.5)*6.36;}

// Forward ABI fixed-grid projection of geodetic longitude and latitude.
// The East axis follows the instrument's positive x scan angle.
vec3 goes(vec3 n) {
    const vec3 origin=vec3(-.7313537016,-.6819983601,0.);
    float g=dot(n,origin),e=dot(n,vec3(-origin.y,origin.x,0.));
    float a=inversesqrt(1.-.00669438*n.z*n.z);
    float x=6.61073288-g*a,y=e*a,z=.99330562*n.z*a;
    vec2 scan=vec2(atan(y,length(vec2(x,z))),-atan(z,x));
    return vec3(.5+scan/.303744,ramp(.20,.37,g));
}

// When a neighboring tile is still arriving, feather down to the same
// parent level along their common edge. The gutter holds real neighbor pixels.
float ready(ivec2 cell,int start) {
    int id=start+4*(cell.y&3)+(cell.x&3);
    vec3 meta=slots[id];
    return all(equal(ivec2(meta.xy),cell))?meta.z:0.;
}
vec4 finer(vec2 uv,vec4 old,int count,int start,float weight) {
    vec2 p=uv*float(count);
    ivec2 cell=ivec2(floor(p));
    int id=start+4*(cell.y&3)+(cell.x&3);
    vec3 meta=slots[id];
    if(meta.z<=0. || any(notEqual(ivec2(meta.xy),cell)))return old;
    vec2 f=fract(p);
    vec2 coord=(f*678.+4.)/686.;
    float mixIn=meta.z;
    if(f.x<.12)mixIn=min(mixIn,ready(cell-ivec2(1,0),start)+smoothstep(0.,.12,f.x));
    if(f.y<.12)mixIn=min(mixIn,ready(cell-ivec2(0,1),start)+smoothstep(0.,.12,f.y));
    if(f.x>.88)mixIn=min(mixIn,ready(cell+ivec2(1,0),start)+smoothstep(0.,.12,1.-f.x));
    if(f.y>.88)mixIn=min(mixIn,ready(cell+ivec2(0,1),start)+smoothstep(0.,.12,1.-f.y));
    vec4 tile=textureLod(tiles,vec3(coord,float(id)),0.);
    return mix(old,tile,weight*mixIn);
}

vec4 abi(vec2 uv,float footprint) {
    vec4 a=textureLod(disk,uv,max(0.,log2(footprint*.25)));
    if(pixel<3.7)a=finer(uv,a,8,0,1.-ramp(1.1,3.7,pixel));
    if(pixel<1.15)a=finer(uv,a,32,16,1.-ramp(.28,1.15,pixel));
    return a;
}

// Use the same normalized detail statistics as Cloud lab. Crossfade three
// fixed Cartesian planes on the sphere so neither poles nor a longitude
// seam can stretch or restart the texture.
vec4 samples(vec3 p,vec3 w,float footprint) {
    return w.x*pattern(p.yz,footprint,shift)+w.y*pattern(p.zx,footprint,shift.yx)
          +w.z*pattern(p.xy,footprint,shift*1.3);
}
// A smooth random field measured in Earth-fixed kilometers. Evaluate it
// at several wavelengths to vary the spacing of cloud masses.
float swell(vec3 v){
    vec3 f=fract(v);
    return noise(floor(v)+.5+f*f*(3.-2.*f))*.83;
}

// Average a ring of neighboring ABI samples at 1.75 km radius at nadir.
// A bright pixel surrounded by ocean needs a smaller cloud footprint than
// one at the same brightness along the edge of a large cloud.
float neighborhood(vec2 uv,float foot) {
    vec2 d=vec2(3.5/21696.,0.);
    return .25*(abi(uv+d,foot).g+abi(uv-d,foot).g+abi(uv+d.yx,foot).g+abi(uv-d.yx,foot).g);
}

float formation(vec3 p,float foot,vec4 met,float ice,float mask,float coarse,vec2 uv) {
    float mean=met.g,sigma=met.b*.20,skew=(met.a-.5)*4.;
    float cover=mix(ramp(.17,.62,mean),mask,.26);
    vec3 q=p+vec3(shift,shift.x*.7);
    float amount=1.-ramp(.8,5.,foot);
    float broad=.87*swell(q*.104)+.56*swell(q*.291);
    float fullness=ramp(.13,.37,mean)*(1.-ramp(.70,1.,mean));
    mean+=broad*(.048*coarse+.005)*fullness*amount;
    float fine=1.-ramp(.095,.51,foot);
    if(fine<.001)return mean;
    vec3 a=abs(p/R);
    vec3 w=normalize(a*a*a*a);
    vec4 patches=samples(p,w,foot);
    float small=weatherDetail(patches,mean,sigma,ice,skew,cover);
    vec3 warp=vec3(swell(q*.67),swell(q.zxy*.57),swell(q.yzx*.62));
    vec3 pos=q+.16*warp+.045*patches.yzw;
    float body=.65*swell(pos*.81)+.57*swell(pos.yzx*1.53)+.39*swell(pos.zxy*3.30);
    float vicinity=coarse<.999 ? neighborhood(uv,foot) : mean;
    float sparse=(1.-ramp(.177,.32,vicinity))*(1.-ramp(.34,.59,mean))*(1.-coarse)*(1.-ice);
    float edge=ramp(.012,.046,sigma)*(1.-coarse);
    body=mix(body,.58*body+.56*swell(pos*4.4)+.45*small,sparse);
    small*=1.+.25*edge*sparse;
    float deck=cellsInDeck(skew,ice,cover)*(1.-coarse);
    if(deck>.01) {
        vec3 a=pos+.156*warp+.056*patches.zxy;
        vec3 cells=vec3(clefts(a.yz,foot,shift),clefts(a.zx,foot,shift.yx),clefts(a.xy,foot,shift*1.3));
        body=mix(body,.39*body+1.25*dot(w,cells),deck);
    }
    // Outside visible coverage, let broader swells carry the structure.
    if (coarse>.002) {
        float low=.77*swell(pos*.34)+.52*swell(pos.yzx*.76)+.19*swell(pos.zxy*1.59);
        body=mix(body,low,.84*coarse);
        small*=1.-.45*coarse;
    }
    float cut=.059*ramp(.18,.31,mean)*sparse;
    float lum=cloudLight(mean-cut,sigma,ice,cover,skew,body,small,fine);
    lum+=cut*(1.-fine);
    // Preserve opacity inside large clouds. Shading on the cloud tops
    // lets adjacent lobes stay connected even in the darker folds.
    float mass=ramp(.29,.57,mean)*(1.-ramp(.78,1.,mean))*edge;
    vec3 puff=q+.084*warp+.018*patches.yzw;
    vec3 dir=sun-dot(p/R,sun)*p/R;
    float a0=swell(puff*1.72),a1=swell(puff.yzx*3.44);
    float b0=swell((puff+dir*.50)*1.72),b1=swell((puff+dir*.25).yzx*3.44);
    float top=.71*a0+.44*a1+.26*small;
    float face=clamp((a0-b0)*.55+(a1-b1)*.51,-.94,1.);
    float lobe=ramp(-.91,.58,top+.23*body);
    lobe-=.23*(1.-ramp(0.,.55,abs(top+.23*body+.52)));
    float thick=.82*mean+.077*body;
    float fill=mix(lum,max(thick,lum),.84);
    float lit=fill*(.831+.249*lobe)+.043*face;
    lit=mix(lit,.846+.086*lobe+.041*face,.58*ramp(.66,.95,lit));
    float textureLight=.62*swell(puff.zxy*4.8)+.37*swell(puff.yzx*7.65)+.32*small;
    lit+=.053*clamp(textureLight,-1.8,1.6);
    lum=mix(lum,lit,mass*fine);
    lum+=.058*face*fine*edge*ramp(.28,.49,lum)*(1.-mass);
    // Reduce the frequency of broad white saturation over broken clouds.
    float broken=ramp(.009,.065,sigma)*(1.-ramp(.33,.58,mean))*(1.-ice);
    lum=mix(lum,.689+.68*(lum-.689),broken*fine*ramp(.65,.76,lum));
    float off=swell((pos+.46*sun)*.81);
    float side=(swell(pos*.81)-off)*.066*(1.-.58*deck);
    return lum + fine*side*ramp(.22,.47,lum)*(1.-ice*.76);
}

vec3 space(vec2 frag,float r) {
    vec2 t=frag/2.4;
    vec3 v=fract(floor(t).xyx*vec3(.1031,.103,.0973));
    v+=dot(v,v.yzx+33.33);
    float light=fract((v.x+v.y)*v.z);
    float star=ramp(.9973,.9999,light)*exp(-11.*dot(fract(t)-.5,fract(t)-.5));
    return vec3(.010,.020,.036)+vec3(.013,.029,.051)*exp(-max(r-1.,0.)*2.3)+.29*star;
}

void main() {
    vec2 xy=((gl_FragCoord.xy-size*.5)*pixel+offsetKm)/R;
    float r=length(xy);
    float edge=pixel/R;
    float z=sqrt(max(0.,1.-r*r));
    vec3 n=normalize(axes*vec3(xy,z));
    float mu=dot(sun,n);
    float scatter=.32+.68*ramp(-.25,.22,mu);
    vec3 sky=space(gl_FragCoord.xy,r);
    sky+=scatter*vec3(.19,.49,.89)*(.64*exp(-max(0.,r-1.)*196.)+.18*exp(-max(0.,r-1.)*53.));
    if(r>1.+edge){color=vec4(sky,1.);return;}

    float cosLat=max(.02,length(n.xy));
    float foot=pixel/max(.18,z);
    vec2 uv=vec2(.5+atan(n.y,n.x)/(2.*PI),.5-atan(n.z,length(n.xy))/PI);
    float lod=max(0.,log2(foot/(9.77*cosLat)));
    vec4 other=textureLod(world,uv,lod);
    vec3 fixedGrid=goes(n);
    vec4 obs=abi(fixedGrid.xy,foot);
    vec4 aux=textureLod(thermal,fixedGrid.xy,max(0.,log2(foot*.25)));
    float g=fixedGrid.z;
    float day=ramp(.12,.36,mu);
    float infrared=mix(other.b,aux.r,g);

    if(mode!=0){
        float red=mode==1 ? mix(other.b,obs.r*day,g) : infrared;
        color=vec4(mix(sky,vec3(red),1.-smoothstep(1.-edge,1.+edge,r)),1.);
        return;
    }
    vec3 ground=textureLod(earth,uv,lod+1.).rgb;
    float sea=textureLod(water,uv,lod+1.).r;
    vec3 props=textureLod(relief,uv,lod).rgb;
    float clear=.19+.21*(1.-sea);
    float ice=mix(other.g,aux.a,g);
    float mask=mix(ramp(.03,.39,other.r),aux.g,g);
    // Over the sunlit disk the overview follows measured red reflectance.
    // At night retain the thermal estimate. The rest of Earth uses GridSat
    // infrared and the GFS cloud layer estimates for missing coverage.
    float albedo=max(0.,(obs.r-clear)/(1.-clear));
    albedo=mix(albedo,albedo*mask,.69*(1.-sea));
    float measured=mix((obs.g-.13)/.87,albedo,day);
    vec4 fallback=vec4(0.,.13+.87*other.r,.015+.108*sin(PI*other.r),.59-.23*other.r);
    vec4 met=mix(fallback,obs,g);
    float distant=mix(other.r,measured,g);
    float fine=1.-ramp(.36,1.97,foot);
    float level=mix(.13+.87*distant,met.g,fine*.96);
    float synthetic=0.;
    if(generation>.001 && foot<5.){
        float y=formation(n*R,foot,met,ice,mask,1.-g*day,fixedGrid.xy);
        synthetic=generation*(y-met.g);
    }
    float y=clamp(level+synthetic,.09,1.);
    float opacity=sat((y-.148)/.852);
    float zoom=1.-ramp(.18,6.,foot);
    // Daylight color composite on the Earth albedo map. Closer to the
    // surface, transition to the marine palette used by the reference study.
    float h=pow(max(0.,dot(n,normalize(axes[2]+sun))),265.);
    vec3 ocean=mix(vec3(.023,.090,.172),vec3(.164,.181,.224),zoom);
    ocean+=vec3(.11,.127,.14)*h*(1.-.77*zoom);
    ocean+=max(vec3(0.),ground-vec3(.14,.25,.48))*vec3(.26,.42,.31);
    vec3 land=ground*vec3(.85,.86,.86)*(1.+.47*dot(props.rg-.5,vec2(.56,-.83)));
    vec3 base=mix(land,ocean,sea);
    if(foot<1.){
        vec3 p=n*R+vec3(shift,9.);
        float fineGround=(.004*noise(p*1.6)+.003*noise(p*12.))*(1.-ramp(.03,.8,foot));
        base+=fineGround*mix(2.,.46,sea);
        base+=.005*noise(p*57.)*(1.-ramp(.012,.056,foot));
    }
    float cap=ramp(.78,1.,y);
    vec3 white=mix(vec3(.984,.984,.994),vec3(1.),cap);
    // Approximate cloud relief with the directional slope and a shadow
    // displaced down-Sun by the retrieved top height.
    vec2 gradient=vec2(dFdx(y),dFdy(y));
    vec2 light=vec2(dot(sun,axes[0]),dot(sun,axes[1]));
    float ridge=dot(light,gradient)/max(.033,foot);
    float height=mix(1.4+ice*7.,max(.35,aux.b*18.),g);
    vec3 sunward=normalize(n+(sun-n*mu)*min(.004,height/(R*max(.3,mu))));
    vec3 shadowUV=goes(sunward);
    float up=abi(shadowUV.xy,foot).g;
    float shade=g*day*ramp(.21,.76,up)*(1.-ramp(.15,.58,y));
    if(foot<.24 && generation*day*g>.01 && y<.64) {
        // Keep small shadows attached to the same procedurally generated cloud.
        vec3 toward=sun-n*mu;
        float h0=clamp(height,.93,2.3);
        vec3 lowSun=normalize(n+toward*h0/(R*max(.3,mu)));
        vec2 st=goes(lowSun).xy;
        vec4 above=abi(st,foot);
        vec4 properties=textureLod(thermal,st,0.);
        float weight=ramp(.153,.22,above.g)*(1.-ramp(.27,.74,properties.a));
        float mixIn=(1.-ramp(.045,.24,foot))*generation*day*g;
        float local=0.;
        if(weight>.005) {
            float blocker=formation(lowSun*R,foot,above,properties.a,properties.g,0.,st);
            local=weight*ramp(.21,.68,blocker)*(1.-ramp(.15,.61,y));
        }
        shade=mix(shade,max(.49*local,.40*shade),mixIn*(1.-ramp(.43,.64,y))*(1.-ice));
    }
    base*=1.-.63*shade;
    if (foot<1. && day>.01 && generation>.01){
        vec3 lightDir=sun-n*mu;
        vec2 uvA=goes(normalize(n+lightDir*.0010)).xy;
        vec2 delta=uvA-fixedGrid.xy;
        float ahead=abi(fixedGrid.xy+.20*delta,foot).g;
        float behind=abi(fixedGrid.xy-.20*delta,foot).g;
        float slope=clamp(behind-ahead,-.38,.38);
        float edge=(1.-ramp(.09,1.,foot))*day*g*generation;
        white+=vec3(1.,.92,.87)*(.306*slope*edge);
        base*=1.-.14*edge*ramp(.38,.72,ahead)*(1.-ramp(.16,.42,y));
    }
    vec3 rgb=mix(base,white,opacity);
    rgb-=.053*clamp(ridge,-1.,1.)*ramp(.14,.55,y);
    // Warm sunlit slopes and blue diffuse skylight in shaded folds.
    rgb+=vec3(-.055,-.011,.047)*clamp(ridge,-1.,1.)*ramp(.24,.62,y);
    // Night coverage remains legible in cool reflected light.
    float sunlight=ramp(-.20,.38,mu);
    vec3 ambient=mix(vec3(.44,.54,.69),vec3(1.),sunlight);
    rgb*=ambient*mix(.87,1.,ramp(.02,.63,mu));
    rgb+=vec3(.018,.036,.074)*ramp(.28,1.,foot)*(1.-opacity);
    float limb=pow(1.-z,2.8);
    vec3 air=mix(vec3(.15,.28,.49),vec3(.52,.76,.98),scatter);
    rgb=mix(rgb,air,limb*.76);
    rgb+=vec3(.16,.26,.35)*exp(-z*26.)*scatter;
    color=vec4(mix(sky,rgb,1.-smoothstep(1.-edge,1.+edge,r)),1.);
}
