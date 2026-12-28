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
uniform int mode,isolate;
uniform float lag;
// Horizontal displacement per km of height for the reference camera,
// followed by low-level displacement over the scan interval, east/north.
uniform vec4 registration;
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
    int base=start>=32 ? 0 : start;
    vec2 p=uv*float(count);
    ivec2 cell=ivec2(floor(p));
    int id=base+4*(cell.y&3)+(cell.x&3);
    vec3 meta=slots[id];
    if(meta.z<=0. || any(notEqual(ivec2(meta.xy),cell)))return old;
    vec2 f=fract(p);
    vec2 coord=(f*678.+4.)/686.;
    float mixIn=meta.z;
    if(f.x<.12)mixIn=min(mixIn,ready(cell-ivec2(1,0),base)+smoothstep(0.,.12,f.x));
    if(f.y<.12)mixIn=min(mixIn,ready(cell-ivec2(0,1),base)+smoothstep(0.,.12,f.y));
    if(f.x>.88)mixIn=min(mixIn,ready(cell+ivec2(1,0),base)+smoothstep(0.,.12,1.-f.x));
    if(f.y>.88)mixIn=min(mixIn,ready(cell+ivec2(0,1),base)+smoothstep(0.,.12,1.-f.y));
    vec4 tile=textureLod(tiles,vec3(coord,float(id+start-base)),0.);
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
vec4 neighborhood(vec2 uv,float foot,float mean) {
    vec2 d=vec2(3.5/21696.,0.);
    vec4 ring=vec4(abi(uv+d,foot).g,abi(uv-d,foot).g,abi(uv+d.yx,foot).g,abi(uv-d.yx,foot).g);
    return vec4(dot(ring,vec4(.25)),.72*localContrast(mean,ring),ring.xz-ring.yw);
}

vec3 cloudCaps(vec3 p,vec3 light,vec3 w,vec3 warp,vec3 fine,float foot) {
    vec3 cap=vec3(0.);
    if(w.x>.001)cap+=w.x*billows(p.yz,light.yz,warp.yz,fine.yz,foot,false,vec2(0.));
    if(w.y>.001)cap+=w.y*billows(p.zx,light.zx,warp.zx,fine.zx,foot,false,vec2(0.));
    if(w.z>.001)cap+=w.z*billows(p.xy,light.xy,warp.xy,fine.xy,foot,false,vec2(0.));
    return cap/max(.98,w.x+w.y+w.z);
}

// 2 km ABI grid. Red stores sqrt(B04), green sqrt(B05), blue and
// alpha the displacement of the cirrus-band signal over ten minutes.
vec4 strata(vec2 uv) {
    return finer(uv,vec4(0.,0.,128./255.,128./255.),8,32,1.);
}

vec4 profileAt(vec2 uv) {
    vec4 a=finer(uv,vec4(.28,.58,.5,.5),8,48,1.);
    return vec4(a.r*5.,a.g*18.,2.*a.ba-1.);
}

vec2 layerUV(vec3 n,float height,vec2 drift) {
    vec2 offset=registration.xy*height-lag*drift;
    return goes(n+(n*height+axes[0]*offset.x+axes[1]*offset.y)/R).xy;
}

vec2 motion(vec4 data) {
    return (data.ba*255.-128.)*.125;
}

// Empirical display opacity. A faint return should transmit the lower
// cloud almost entirely. Deep anvils approach opaque white.
float transmissionLoss(float cirrus) {
    return ramp(.04,.121,cirrus)*sat(cirrus*(.694+.567*cirrus));
}

// Integrate noise along the local flow. Sampling from fixed coordinates
// keeps the strands continuous where the motion curves.
float brushed(vec2 p,vec2 dir,float km) {
    float value=0.;
    for(int j=-4;j<=4;j++) {
        float t=float(j)*.25;
        vec2 q=p+km*t*dir;
        value+=(1.-.75*t*t)*swell(vec3(q*1.92,19.));
    }
    return .253*value;
}

// Solve for the underlying brightness at the original viewing angle.
// B05 helps retain bright low cloud where the visible band sees both
// decks. No lower structure can be recovered inside an opaque anvil.
void lowerLayer(inout vec4 met,inout float ice,inout float mask,vec4 data,float weight) {
    float a=transmissionLoss(data.r);
    float b=weight*ramp(.042,.125,data.r);
    float water=max(.145,(met.g-.825*a)/max(.17,1.-a));
    water+=.065*ramp(.055,.235,met.r-data.r-.15)*ramp(.055,.22,met.b);
    float support=ramp(.027,.173,data.g-.54*data.r);
    float beneath=mix(.149,water,.14+.86*support);
    float scattered=ramp(.04,.112,data.r)*(1.-ramp(.29,.52,data.r))
             *ramp(.041,.128,met.b)*ramp(.026,.117,data.g-.50*data.r);
    beneath+=.029*scattered;
    met.a=mix(met.a,.593,scattered*b);
    met.b=max(met.b,.277*scattered*b);
    beneath=mix(beneath,.16,ramp(.27,.56,data.r));
    met.g=mix(met.g,beneath,b);
    met.b*=1.-b*(1.-support)*.69;
    ice*=1.-weight*ramp(.013,.075,data.r);
    mask=mix(mask,ramp(.26,.63,beneath),b);
}

float upperLayer(vec3 n,float foot) {
    // Intersect the line of sight at the high layer, including its parallax.
    vec2 probe=layerUV(n,10.,vec2(0.));
    vec2 at=probe-lag*motion(strata(probe))/5424.;
    float h=profileAt(at).g;
    vec2 lifted=layerUV(n,h,vec2(0.));
    vec2 src=lifted-lag*motion(strata(at))/5424.;
    vec4 sampleHigh=strata(src);
    float center=sampleHigh.r;
    if(center<.007)return 0.;
    float alpha=transmissionLoss(center);
    float visible=abi(src,foot).r;
    float local=max(.0,visible-.18);
    alpha+=.45*(local/.82-alpha)*ramp(.36,.74,center);
    vec2 km=(src-.5)*10848.+shift;
    vec2 wind=motion(sampleHigh);
    vec2 d=vec2(3.6/10848.,0.);
    vec4 ring=vec4(strata(src+d).r,strata(src-d).r,strata(src+d.yx).r,strata(src-d.yx).r);
    float edge=length(ring.xz-ring.yw);
    vec2 flow=wind/max(.1,length(wind));
    // Estimate a strand axis over the footprint the plume travels through.
    // Work in double angles so that opposite ends of the same strand agree.
    vec2 features=.445*profileAt(src).ba+.555*profileAt(src+.334*wind/5424.).ba;
    vec2 fallback=vec2(flow.x*flow.x-flow.y*flow.y,2.*flow.x*flow.y);
    vec2 axis2=features+.14*fallback*(1.-ramp(.045,.21,length(features)));
    float angle=length(axis2)>.0001 ? .5*atan(axis2.y,axis2.x) : 0.;
    vec2 dir=vec2(cos(angle),sin(angle));
    if(dot(flow,dir)<0.)dir=-dir;
    vec2 bend=vec2(swell(vec3(.41*km,6.)),swell(vec3(.44*km,12.)));
    km+=.11*bend;
    float thread=brushed(km,dir,1.38);
    float body=.69*swell(vec3(.74*km,6.))+.51*swell(vec3(1.40*km,9.));
    float puff=.54*swell(vec3(km*2.65,11.))+.39*swell(vec3(km*6.4,13.));
    float opaque=ramp(.41,.83,alpha);
    float streak=.054*thread+.013*body+.015*puff;
    float envelope=alpha*(1.-.82*alpha);
    float opacity=alpha+envelope*streak;
    opacity+=min(.27,edge)*(.068*body+.070*puff+.073*thread);
    // The outer strands of a small outflow fan away from a compact source.
    vec2 e=vec2(7./10848.,0.);
    float surround=.25*(strata(src+e).r+strata(src-e).r+strata(src+e.yx).r+strata(src-e.yx).r);
    float smallPlume=(1.-ramp(.106,.32,surround))*ramp(1.2,4.,length(wind));
    smallPlume*=ramp(.008,.077,center);
    if(smallPlume>.001) {
        float trail=0.;
        for(int j=1;j<=3;j++) {
            vec2 sampleUV=src-float(j)*dir*(2.1/10848.);
            trail=max(trail,strata(sampleUV).r*(1.-.21*float(j)));
        }
        float sharp=brushed(1.32*km,dir,1.49);
        float strand=.47*sharp+.32*brushed(km*2.55,dir,1.42)+.18*brushed(km*5.,dir,1.0)+.26*thread;
        float plume=(.46*opacity+.54*max(.0,visible-.178))*(1.074+.225*strand+.078*body+.044*puff)
                   +.143*ramp(.06,.36,trail)*ramp(-.42,1.28,strand);
        opacity=mix(opacity,plume,smallPlume);
    }
    // The boundary of a deep anvil has a translucent fringe spilling
    // outwards along the flow. Keep the bright core intact.
    float fringe=ramp(.08,.44,edge)*ramp(.22,.46,surround)*(1.-ramp(.6,.9,alpha));
    if(fringe>.001) {
        vec2 d=wind/max(.65,length(wind));
        float feather=.56*brushed(2.35*km,d,1.8)+.33*brushed(km*4.5,d,1.85);
        float brightness=mix(alpha,max(.015,(visible-.173)/.822),.7);
        float veil=brightness+.023+.078*ramp(.04,.48,alpha);
        float glow=mix(opacity+.133,veil,.20);
        opacity=mix(opacity,glow+.036*feather+.023*puff,fringe);
        opacity=mix(opacity,.61*opacity+.38*alpha+.054,fringe*ramp(.51,.87,alpha));
    }
    opacity=mix(opacity,alpha,.37*opaque);
    opacity+=opaque*(.004*body+.012*puff+.004);
    opacity*=.94+.06*ramp(.25,.49,alpha);
    return sat(opacity);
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
    vec4 context=coarse<.999 ? neighborhood(uv,foot,met.g) : vec4(mean,0.,0.,0.);
    float vicinity=context.x;
    float sparse=(1.-ramp(.177,.32,vicinity))*(1.-ramp(.34,.59,mean))*(1.-coarse)*(1.-ice);
    float edge=ramp(.012,.046,sigma)*(1.-coarse);
    // Preserve a continuous core for isolated puffs.
    float cluster=body;
    body=mix(body,.70*body+.54*swell(pos*3.8)+.33*small,sparse);
    small*=1.+.25*edge*sparse;
    vec4 local=textureLod(thermal,uv,0.);
    float height=local.b*18.;
    vec4 shapes=cloudForms(mean,sigma,skew,ice,cover,height,context.y)*(1.-coarse);
    // Maintain rounded tops through the center of dense, isolated banks.
    float capWeight=ramp(.39,.61,mean)*ramp(.015,.034,sigma)*(1.-ramp(.61,.74,vicinity))
                   *(1.-ice)*(1.-coarse)*(1.-shapes.y);
    shapes.x=max(shapes.x,capWeight*.79);
    // Outside visible coverage, let broader swells carry the structure.
    if (coarse>.002) {
        float low=.77*swell(pos*.34)+.52*swell(pos.yzx*.76)+.19*swell(pos.zxy*1.59);
        body=mix(body,low,.84*coarse);
        small*=1.-.45*coarse;
    }
    float cut=.075*ramp(.18,.31,mean)*sparse;
    float lum=cloudLight(mean-cut,sigma,ice,cover,skew,body,small,fine,height*(1.-coarse));
    lum+=cut*(1.-fine);
    vec3 dir=sun-dot(p/R,sun)*p/R;
    dir/=max(.35,length(dir));
    if(shapes.x>.001) {
        vec3 cap=cloudCaps(q,dir,w,warp,patches.yzw,foot);
        float y=roundedLight(mean,body,small,cap,lum);
        lum=mix(lum,y,fine*shapes.x);
    }
    if(shapes.y>.001) {
        // Continuous overlapping swells avoid a network of dark cell edges.
        vec3 q0=q+.072*warp+.035*patches.yzw;
        float m=.56*swell(q0*1.92)+.44*swell(q0.yzx*3.89)+.27*swell(q0.zxy*7.4);
        float side=m-.65*swell((q0+.12*dir)*1.92);
        float cap=mean-.082+(.058+1.17*sigma)*(.95*body+.60*m+.18*side+.46*small);
        lum=mix(lum,cap,fine*shapes.y);
    }
    if(shapes.w>.001) {
        float sunlit=smallCumulus(mean,sigma,cover,.88*cluster,.82*small,.715*mix(q,pos,.19),lum);
        lum=mix(lum,sunlit,.925*fine*shapes.w);
    }
    // Low isolated piles have gradual, sun-facing lobes across the whole top.
    float scatter=ramp(.17,.314,mean)*(1.-ramp(.62,.83,mean))*(1.-ramp(1.,2.65,height))
                  *(1.-ice)*(1.-coarse)*(1.-ramp(.27,.51,vicinity));
    if(scatter>.001) {
        vec3 p0=q+.083*warp+.018*patches.yzw;
        float mass=.68*cluster+.48*swell(p0*2.22)+.27*swell(p0.yzx*5.67)+.28*small;
        float soft=mean+(.071+.94*sigma)*mass+.039*small;
        float slope=mass-.62*swell((p0+dir*.23)*.81);
        soft=.138+.704*ramp(.165,.906,soft)+.041*slope;
        lum=mix(lum,soft,.91*fine*scatter);
    }
    // Elongated translucent clouds can be low. Preserve the red-band
    // filaments even where the ice retrieval is weak.
    float linear=ramp(.48,1.36,height)*(1.-ramp(2.72,3.83,height))*(1.-ramp(.041,.074,sigma))*(1.-ice)
                *ramp(.185,.34,met.r)*(1.-ramp(.47,.70,met.r))*(1.-coarse);
    // At regional zoom, where a low sheet spans many pixels, keep the
    // visible-band gradients until the smaller puffs can be resolved.
    float regional=ramp(.032,.102,foot)*(1.-ramp(.24,.50,foot));
    float sheet=regional*(1.-coarse)*(1.-ice)*ramp(.18,.42,met.r)
              *(1.-ramp(.68,.84,met.r))*(1.-ramp(.044,.076,sigma))
              *(1.-ramp(2.82,4.22,height))*ramp(.17,.38,vicinity);
    linear=max(linear,sheet);
    if(linear>.001){
        vec2 along=vec2(context.w,-context.z)/max(.031,length(context.zw));
        vec2 plane=(uv-.5)*10848.+shift;
        float wisp=.84*brushed(plane,along,1.08)+.36*brushed(plane*2.56,along,1.10);
        float filament=.39*mean+.61*(met.r-.037)+(.020+.34*sigma)*wisp
                    +.37*sigma*cluster+.43*sigma*small;
        lum=mix(lum,filament,.94*linear*fine);
    }
    float through=.44*ramp(3.,6.0,height)*ramp(.009,.037,sigma)*(1.-ramp(.26,.5,mean))*(1.-ice)*(1.-coarse);
    if(through>.001) {
        vec3 drift=q+.04*warp+.012*patches.yzw;
        float mass=.73*swell(drift*2.23)+.49*swell(drift*4.11)+.28*swell(drift*7.7)+.16*small;
        float tuft=ramp(.69,2.20,mass+.69*cluster+3.10*(mean-.21));
        float sunlit=max(.15,lum-.072*through)+(.282+.044*small)*tuft;
        lum=mix(lum,min(.846,sunlit),through*fine);
    }
    // Sunlit low cloud can remain visible below weak ice even where
    // the top retrieval describes only the higher of the two layers.
    if(height>2. && coarse<.999) {
        vec2 bands=strata(uv).rg;
        float window=ramp(.031,.067,bands.r)*(1.-ramp(.22,.385,bands.r))*
                  (1.-ramp(.195,.39,local.r))*ramp(.042,.118,bands.g-.56*bands.r)
                  *ramp(2.,4.,height)*(1.-coarse);
        if(window>.001) {
            vec3 u=q+.055*warp+.011*patches.yzw;
            vec3 top=cloudCaps(q*1.50,dir,w,.78*warp,.72*patches.yzw,foot*1.50);
            float slope=top.x-.74+.36*top.y;
            float base=.62*cluster+.49*swell(u*1.92)+.20*swell(u.zxy*4.72);
            float hill=base+.139*small+1.32*slope;
            float excess=met.r-.19-.78*bands.r;
            float strength=clamp(5.87*excess+2.65*(bands.g-.19)+.46*(mean-.2),-.50,1.95);
            float mound=hill+strength;
            float crest=.63*slope+.04*hill;
            float puff=.176+.468*ramp(.45,2.27,mound)+.173*ramp(1.8,3.28,mound);
            puff+=(.034*small+.154*crest)*ramp(.16,.49,puff);
            float faint=(1.-ramp(.078,.165,bands.r))*(1.-ramp(.188,.283,local.r));
            float puffWeight=.61+.22*faint;
            float keep=ramp(.137,.28,excess)*ramp(.0,.29,mean-.2);
            float result=mix(lum,puff,puffWeight);
            result=mix(result,max(.16,lum*.99),.88*keep);
            result+=faint*.028*(1.-ramp(.13,.26,excess));
            lum=mix(lum,result,window*fine);
        }
    }
    float side=(swell(pos*.81)-swell((pos+.46*sun)*.81))*.061;
    return lum+side*fine*ramp(.22,.47,lum)*(1.-ice*.76)*(1.-shapes.x-shapes.y);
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
    float separate=g*day*(1.-ramp(.27,1.05,foot))*generation;
    float upper=0.;
    vec2 lowerUV=fixedGrid.xy;
    float lowerHeight=max(.35,aux.b*18.);
    vec2 displacement=vec2(0.);
    float upperHeight=0.;
    vec3 lowShift=vec3(0.);
    if(separate>.001){
        float before=met.g;
        // Each layer has its own line of sight and motion. Displace
        // the model inputs together, including those that cast shadows.
        vec2 heights=profileAt(fixedGrid.xy).rg;
        float low=heights.x;
        upperHeight=heights.y;
        vec2 lowPos=layerUV(n,low,registration.zw);
        // Move small lobes and their shadows with the parent cloud.
        // Project the low top back along the GOES line to sea level.
        vec3 sight=6.61073288*vec3(-.7313537016,-.6819983601,0.)-n;
        vec2 delta=registration.xy*low-lag*registration.zw;
        lowShift=separate*(axes[0]*delta.x+axes[1]*delta.y+
                          low*(n-sight/max(.45,dot(n,sight))));
        lowerUV=mix(fixedGrid.xy,lowPos,separate);
        displacement=lowerUV-fixedGrid.xy;
        met=mix(met,abi(lowerUV,foot),separate);
        vec4 lowAux=textureLod(thermal,lowerUV,0.);
        mask=mix(mask,lowAux.g,separate);
        ice=mix(ice,lowAux.a,separate);
        vec4 bands=strata(lowerUV);
        lowerHeight=mix(lowerHeight,low,separate*max(ramp(.026,.125,bands.r),1.-ramp(3.,5.,lowerHeight)));
        lowerLayer(met,ice,mask,bands,separate);
        level+=met.g-before;
        float fog=separate*ramp(.060,.14,bands.r)*(1.-ramp(.27,.44,bands.r));
        met.b+=.028*fog*ramp(.08,.20,bands.g-.53*bands.r);
        met.a=mix(met.a,.595,fog*(1.-ramp(.39,.66,met.g)));
        if(isolate!=1)upper=upperLayer(n,foot)*separate;
    }
    float synthetic=0.;
    if(generation>.001 && foot<5.){
        float y=formation(n*R+lowShift,foot,met,ice,mask,1.-g*day,lowerUV);
        synthetic=generation*(y-met.g);
    }
    float y=clamp(level+synthetic,.09,1.);
    if(isolate==2 && generation>.001)y=.148;
    float opacity=sat((y-.148)/.852);
    float zoom=1.-ramp(.18,6.,foot);
    // Daylight color composite on the Earth albedo map. Closer to the
    // surface, transition to the marine palette used by the reference study.
    float h=pow(max(0.,dot(n,normalize(axes[2]+sun))),265.);
    vec3 ocean=mix(vec3(.023,.090,.172),vec3(.17,.188,.231),zoom);
    ocean+=vec3(.11,.127,.14)*h*(1.-.77*zoom);
    // Broader sun glint from wave facets, strongest over clear ocean.
    float glint=pow(max(.0,dot(n,normalize(axes[2]+sun))),28.);
    ocean+=glint*zoom*vec3(.069,.056,.037);
    ocean+=max(vec3(0.),ground-vec3(.14,.25,.48))*vec3(.26,.42,.31);
    vec3 land=ground*vec3(.85,.86,.86)*(1.+.47*dot(props.rg-.5,vec2(.56,-.83)));
    vec3 base=mix(land,ocean,sea);
    if(foot<1.){
        vec3 p=n*R+vec3(shift,9.);
        float fineGround=(.004*noise(p*1.6)+.003*noise(p*12.))*(1.-ramp(.03,.8,foot));
        base+=fineGround*mix(2.,.46,sea);
        if(foot<.095 && sea>.02 && y<.48)
            base+=oceanGrain(p,foot)*sea*(1.-ramp(.14,.48,y));
        base+=.005*(1.-sea)*noise(p*57.)*(1.-ramp(.012,.056,foot));
    }
    float cap=ramp(.78,1.,y);
    vec3 white=mix(vec3(.984,.984,.994),vec3(1.),cap);
    // Approximate cloud relief with the directional slope and a shadow
    // displaced down-Sun by the retrieved top height.
    vec2 gradient=vec2(dFdx(y),dFdy(y));
    vec2 light=vec2(dot(sun,axes[0]),dot(sun,axes[1]));
    float ridge=dot(light,gradient)/max(.033,foot);
    float height=mix(1.4+ice*7.,lowerHeight,g);
    vec3 sunward=normalize(n+(sun-n*mu)*min(.004,height/(R*max(.3,mu))));
    vec3 shadowUV=goes(sunward);
    shadowUV.xy+=displacement;
    float up=abi(shadowUV.xy,foot).g;
    if(separate>.001)up-=separate*.81*transmissionLoss(strata(shadowUV.xy).r);
    float shade=g*day*ramp(.21,.76,up)*(1.-ramp(.15,.58,y));
    if(foot<.24 && generation*day*g>.01 && y<.64) {
        // Keep small shadows attached to the same procedurally generated cloud.
        vec3 toward=sun-n*mu;
        float h0=clamp(height,.93,2.3);
        vec3 lowSun=normalize(n+toward*h0/(R*max(.3,mu)));
        vec2 st=goes(lowSun).xy+displacement;
        vec4 above=abi(st,foot);
        vec4 properties=textureLod(thermal,st,0.);
        lowerLayer(above,properties.a,properties.g,strata(st),separate);
        float weight=ramp(.148,.195,above.g)*(1.-ramp(.27,.74,properties.a));
        float mixIn=(1.-ramp(.045,.24,foot))*generation*day*g;
        float local=0.;
        if(weight>.005) {
            float blocker=formation(lowSun*R+lowShift,foot,above,properties.a,properties.g,0.,st);
            local=weight*ramp(.21,.68,blocker)*(1.-ramp(.15,.61,y));
        }
        shade=mix(shade,max(.68*local,.40*shade),mixIn*(1.-ramp(.43,.64,y))*(1.-ice));
    }
    float upperShadow=0.;
    if(foot<1.05 && separate>.001 && isolate!=1){
        float high=upperHeight;
        vec3 toward=sun-n*mu;
        vec3 uplift=normalize(n+toward*high/(R*max(.3,mu)));
        vec2 sunUV=layerUV(uplift,high,vec2(0.));
        float lightBlock=strata(sunUV-lag*motion(strata(sunUV))/5424.).r;
        float shadow=ramp(.29,.84,lightBlock);
        shade=1.-(1.-shade*(1.-.56*ramp(.04,.25,upper)))*(1.-.915*shadow*separate);
        // Low clouds can lie in the shadow of a displaced upper sheet.
        vec2 lowUV=layerUV(normalize(n+toward*max(0.,high-height)/(R*max(.3,mu))),high,vec2(0.));
        upperShadow=.56*separate*ramp(.32,.82,strata(lowUV-lag*motion(strata(lowUV))/5424.).r);
    }
    if(isolate==2 && generation>.001)shade=0.;
    base*=1.-.72*shade;
    if (foot<1. && day>.01 && generation>.01 && isolate!=2){
        vec3 lightDir=sun-n*mu;
        vec2 uvA=goes(normalize(n+lightDir*.0010)).xy;
        vec2 delta=uvA-fixedGrid.xy;
        float ahead=abi(lowerUV+.20*delta,foot).g;
        float behind=abi(lowerUV-.20*delta,foot).g;
        float slope=clamp(behind-ahead,-.38,.38);
        float edge=(1.-ramp(.09,1.,foot))*day*g*generation;
        white+=vec3(1.,.92,.87)*(.306*slope*edge);
        base*=1.-.14*edge*ramp(.38,.72,ahead)*(1.-ramp(.16,.42,y));
    }
    vec3 rgb=mix(base,white*(1.-upperShadow),opacity);
    ridge=ridge*inversesqrt(1.+ridge*ridge);
    rgb-=.039*ridge*ramp(.14,.55,y);
    // Warm sunlit slopes and blue diffuse skylight in shaded folds.
    rgb+=vec3(-.055,-.011,.047)*clamp(ridge,-1.,1.)*ramp(.24,.62,y);
    // Composite the two layers in back-to-front order.
    float veil=ramp(.058,.17,upper)*(1.-ramp(.203,.53,upper));
    // Diffuse fill limits the contrast seen through thin ice.
    rgb=mix(rgb,vec3(.18,.20,.24),.173*veil*(1.-ramp(.50,.84,y)));
    rgb=mix(rgb,vec3(.979,.98,.998),upper*(1.-.149*veil));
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
