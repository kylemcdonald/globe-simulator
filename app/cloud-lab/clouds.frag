#version 300 es
precision highp float;
precision highp sampler2DArray;
precision highp sampler3D;
in vec2 uv;
layout(location=0) out vec4 color;
layout(location=1) out vec4 lowerColumn;
uniform highp sampler2D lowerColumns;

uniform sampler2DArray controls;
uniform highp sampler2D topSurfaces;
uniform sampler3D field;
uniform highp sampler2D columns;
uniform highp sampler2D residual;
uniform vec3 seed;
uniform vec3 light;
uniform vec3 iceFlow;
// Median top in km, estimated east/south velocity in m/s, motion validity.
uniform vec4 lowProfile, iceProfile;
uniform vec2 center;
uniform vec2 angles;
uniform float widthKm;
uniform float pixelKm;
uniform float focusZ;
uniform float seconds;
uniform float ceiling;
uniform int pass;
uniform int channel;
uniform float detail;

// Map coordinates are kilometers east and south of the center of the crop.
// The 4 km collar keeps the same weather on either side of the comparison frame.
vec4 lookup(int layer,vec2 p) {
    return texture(controls,vec3(p/40.+.5,float(layer)));
}

// Inverse, short-range drift of a frozen weather field. Reuse the prepared
// optical columns so animation does not require re-baking them.
vec2 advect(vec2 p,float z) {
    if(seconds==0.) return p;
    vec2 mps=(lookup(4,p).xy*255.-128.)*.4;
    // Only constrain the volume. Keep the overhead view on its local
    // measured B02 flow. Without evidence of shear both follow that field.
    if(z>=0.) {
        float high=smoothstep(3.1,6.3,z);
        float low=1.-smoothstep(2.7,3.1,z);
        mps=mix(mps,lowProfile.yz,.68*low*lowProfile.w);
        mps=mix(mps,iceProfile.yz,high*iceProfile.w);
    }
    return p-seconds*.001*mps;
}

vec3 ocean(float brightness) {
    float blue=1.-smoothstep(.12,.49,brightness);
    return max(vec3(.006),vec3(brightness)+vec3(-.028,-.009,.037)*(.17+.83*blue));
}

// Reusable, trilinearly filtered, zero-centered noise with unit RMS.
vec4 noise3(vec3 p) {
    return (texture(field,(p+seed)/64.)-.5)*6.365;
}
#include <detail>

float swell(vec3 p) {
    vec3 v=p+seed;
    vec3 f=fract(v);
    return (textureLod(field,(floor(v)+.5+f*f*(3.-2.*f))/64.,0.).r-.5)*5.28;
}

// Keep the form overlay and simulation driven by the same GOES samples.
vec4 formsAt(vec2 p,vec4 state,vec4 layer) {
    float sigma=state.g*.20;
    vec2 d=vec2(1.,0.);
    vec4 ring=vec4(lookup(2,p+d).a,lookup(2,p-d).a,lookup(2,p+d.yx).a,lookup(2,p-d.yx).a);
    float contrast=localContrast(lookup(2,p).a,ring);
    vec4 shapes=cloudForms(state.r,sigma,(state.a-.5)*4.,layer.b,layer.a,layer.r*18.,contrast);
    vec4 abi=lookup(3,p);
    // Use nearby ice with a cirrus-band signal or an aligned visible tail
    // to continue a thin filament beyond the phase retrieval.
    if(state.r<.38 && sigma<.026 && shapes.z<.999) {
        float near=max(lookup(1,p-3.*iceFlow.xy).b,lookup(1,p+3.*iceFlow.xy).b);
        float far=max(lookup(1,p-6.*iceFlow.xy).b,lookup(1,p+6.*iceFlow.xy).b);
        float tail=max(.94*near,.77*far)*smoothstep(.002,.012,abi.r);
        float line=smoothstep(.16,.23,lookup(2,p).a)*smoothstep(.35,.61,iceFlow.z);
        tail=max(tail,.94*line*max(near,far));
        shapes.z=max(shapes.z,tail*(1.-smoothstep(.011,.026,sigma))*(1.-smoothstep(.24,.38,state.r)));
    }
    // A warm infrared return and bright shortwave reflection can reveal
    // lower cloud through thin ice. Keep an underlying bank when supported.
    float below=layer.b*smoothstep(.54,.74,abi.a)*smoothstep(.11,.295,abi.g)
               *(1.-smoothstep(.073,.23,abi.r))*smoothstep(.31,.71,layer.a);
    shapes.y=max(shapes.y,.94*below*(1.-smoothstep(.032,.062,sigma)));
    float aligned=smoothstep(.31,.72,iceFlow.z);
    float stripe=layer.b*aligned*(1.-smoothstep(.22,.38,state.r))*(1.-smoothstep(.020,.043,sigma));
    shapes.z=max(shapes.z,stripe)*(.15+.85*smoothstep(.14,.53,iceFlow.z));
    return shapes;
}

float luminance(vec2 p,float footprint,vec4 state,vec4 layer,vec4 shapes,out float v) {
    vec2 axis=lookup(2,p).xy*2.-1.;
    float sigma=state.g*.20;
    float skew=(state.a-.5)*4.;
    vec4 drift=noise3(vec3(p*.66,21.));
    vec4 patches=pattern(p+.038*drift.xy,footprint,seed.xy);
    vec2 oriented=mat2(axis.x,axis.y,axis.y,-axis.x)*drift.zw;
    vec3 pos=vec3(p+.16*drift.xy+.045*patches.yw+.13*oriented,12.+.19*drift.z);
    float body=.65*swell(pos*.81)+.57*swell(pos.yzx*1.53)+.39*swell(pos.zxy*3.30);
    float small=weatherDetail(patches,state.r,sigma,layer.b,skew,layer.a);
    float lum=cloudLight(state.r,sigma,layer.b,layer.a,skew,body,small,detail,layer.r*18.);
    float side=swell(pos*.81)-swell((pos+.46*light)*.81);
    v=detail*(body+.48*small);
    lum+=.054*detail*side*smoothstep(.22,.47,lum)*(1.-.76*layer.b);
    vec2 dir=light.xy/max(.35,length(light.xy));
    vec2 bend=drift.xy+.37*oriented;
    if(shapes.x>.001) {
        vec3 cap=billows(p+seed.xy,dir,bend,patches.yw,footprint,false,vec2(0.));
        float y=roundedLight(state.r,body,small,cap,lum);
        lum=mix(lum,y,detail*shapes.x);
        v=mix(v,detail*3.*(cap.x-.75),shapes.x);
    }
    if(shapes.y>.001) {
        float large=max(largeCells(layer.r*18.,skew),.79*layer.b);
        vec2 wind=lookup(4,p).xy*255.-128.;
        vec2 stretch=.27*axis+.18*cellAxis(wind,9.);
        vec3 cap=marineBank(p+seed.xy,dir,bend,patches.yw,footprint,large,stretch);
        lum=mix(lum,bankLight(state.r,sigma,body,small,cap,large),detail*shapes.y);
        v=mix(v,detail*1.9*(cap.x-.75),shapes.y);
    }
    if(shapes.w>.001) {
        float sunlit=smallCumulus(state.r,sigma,layer.a,body,small,mix(pos,vec3(p,12.),.5),lum);
        lum=mix(lum,sunlit,detail*shapes.w);
    }
    if(shapes.z>.001) {
        vec2 crossWind=vec2(-iceFlow.y,iceFlow.x);
        float band=lookup(3,p).r;
        float focus=smoothstep(.37,.77,iceFlow.z)*(1.-smoothstep(.31,.57,state.b));
        float thread=fibers(p,iceFlow.xy,footprint,focus);
        float signal=smoothstep(.001,.051,band);
        float vis=lookup(2,p).w;
        float edge=vis-.5*(lookup(2,p+crossWind*1.33).w+lookup(2,p-crossWind*1.33).w);
        float core=smoothstep(-.007,.033,edge);
        float transmission=1.-smoothstep(.21,.36,state.r);
        float plume=.038*signal+.037*core+.009*smoothstep(.22,.73,core);
        float veil=state.r+transmission*plume+(.011+.019*signal)*thread+.0034*body+.002*small;
        float narrow=state.r+.794*edge+.053*thread+.35*(state.r-.18);
        veil=mix(veil,narrow,focus);
        float coreLine=smoothstep(.18,.235,state.r)*smoothstep(.43,.62,iceFlow.z)
                       *(1.-smoothstep(.008,.014,sigma));
        veil=mix(veil,state.r+.029*signal+.91*edge+.012*thread,coreLine);
        veil+=shapes.y*(lum-state.r);
        lum=mix(lum,max(.135,veil),detail*shapes.z);
        v=mix(v,detail*thread,shapes.z);
    }
    // Aligned, translucent water clouds retain the shape of the red band.
    // Their elongated texture alone is insufficient evidence of ice.
    float linear=smoothstep(.20,.66,length(axis))*(1.-layer.b)*(1.-smoothstep(.029,.052,sigma))
                *smoothstep(.165,.255,state.r)*(1.-smoothstep(.47,.68,state.r));
    linear*=smoothstep(.44,1.02,layer.r*18.)*smoothstep(-.25,.06,skew)
           *(1.-smoothstep(.31,.74,layer.a));
    if(linear>.001){
        float angle=.5*atan(axis.y,axis.x);
        vec2 along=vec2(cos(angle),sin(angle));
        float haze=0.;
        for(int j=-4;j<=4;j++) {
            float t=float(j)*.25;
            haze+=(1.-.75*t*t)*swell(vec3((p+t*along)*2.84,19.));
        }
        float filaments=mix(state.r,lookup(2,p).a-.036,.62)+.017*haze+1.43*sigma*small;
        filaments+=sigma*(.75*body+.38*side);
        lum=mix(lum,filaments,detail*.59*linear);
    }
    return lum;
}

// Both views use the same optical depth, top altitude, thickness and albedo.
vec4 cloud(vec2 p,float footprint,out vec4 lower) {
    vec4 state=lookup(0,p);
    vec4 layer=lookup(1,p);
    float v;
    vec4 shapes=formsAt(p,state,layer);
    float lum=luminance(p,footprint,state,layer,shapes,v);
    // Subtract drift in the random field at the scale resolved by ABI.
    vec2 t=p/40.+.5;
    vec4 moments=textureLod(residual,t,4.28);
    float bias=moments.r-128./255.;
    float rms=sqrt(max(.001,moments.w-moments.b*moments.b))*.57;
    float gain=clamp((state.g*.2*1.22+.009)/(rms+.009),.64,1.22);
    float bright=state.r;
    float sharpen=smoothstep(.20,.36,state.g);
    bright+=detail*.058*sharpen*(bright-.38);
    float highContrast=smoothstep(.015,.05,state.g*.2);
    float keep=max(.11,1.-dot(shapes.xyz,vec3(.50,.33,.89)));
    lum=bright+(lum-state.r-1.06*keep*bias)*mix(1.,gain,detail*keep*(.14+.37*highContrast));
    lum=clamp(lum,.127,.997);
    float ice=layer.b;
    float thick=layer.g;
    float cover=layer.a;
    float albedo=mix(.89,1.,smoothstep(.38,.82,thick));
    // At normal incidence Beer-Lambert attenuation reproduces the inferred
    // brightness between a dark marine background and a bright cloud core.
    float opacity=clamp((lum*lum-.016)/albedo,0.,.998);
    float tau=-log(1.-opacity);
    float altitude=max(.32,layer.r*18.);
    float billow=smoothstep(.18,.83,lum);
    float lift=(.38*billow-.16*cover+v*.043)*min(1.8,altitude*.67)*(1.-.65*ice);
    float top=max(.14,altitude+lift);
    float depth=min(top-.04,.08+(.24+thick*thick*1.9)*sqrt(top)*(.36+.64*billow));
    // A warm B13 return plus B05 in excess of the B04 signal supports
    // a low cloud seen through ice. Use nearby unobstructed tops when
    // available, with a marine prior for scenes without a lower retrieval.
    vec4 bands=lookup(3,p);
    float mixed=ice*smoothstep(4.2,7.,altitude)*smoothstep(.50,.82,bands.a)
               *smoothstep(.019,.115,bands.g-.54*bands.r)
               *(1.-smoothstep(.115,.48,bands.r))*smoothstep(.002,.032,bands.r);
    lower=vec4(0.);
    if(mixed>.001) {
        vec3 pos=vec3(p,3.5);
        float pile=.72*swell(pos*1.38)+.45*swell(pos.yzx*3.7)+.31*swell(pos.zxy*7.3);
        float veil=fibers(p,iceFlow.xy,footprint,.30);
        float upperTau=max(.003,.56*bands.r*(1.+.21*detail*veil));
        float lowTau=max(0.,tau-upperTau);
        float variation=clamp(1.+detail*.46*pile,.04,2.97);
        float lowTop=1.14+.77*billow+.35*detail*pile;
        if(lowProfile.x>0.) {
            lowTop=lowProfile.x+.39*(billow-.5)+.22*detail*pile;
        }
        lowTop=clamp(lowTop,.25,3.05);
        lower=vec4(mixed*lowTau*variation,lowTop,min(lowTop-.035,.41+.39*billow),albedo);
        tau-=mixed*lowTau;
        depth=mix(depth,.58+.52*thick,mixed);
    }
    // On the tilted view keep thin ice aloft across gaps in the height
    // retrieval. Crossfade optical depths instead of stretching a thin
    // cloud from its retrieved top down to the water.
    if(pass==2){
        vec2 tops=textureLod(topSurfaces,p/40.+.5,0.).rg*vec2(3.1,18.);
        float sheet=ice*(1.-smoothstep(.28,.63,thick))*smoothstep(.003,.023,bands.r);
        float part=tau*(1.-sheet)*(1.-smoothstep(2.65,5.4,top));
        // Across an overlap the ACHA height can jump by 10 km. Change
        // the mass in each cloud, keeping the two surfaces continuous.
        bool separate=iceProfile.x>0.;
        if(separate) {
            float upper=max(sheet,ice*smoothstep(2.8,5.8,top));
            upper=max(upper,smoothstep(4.4,7.9,top));
            part=tau*(1.-upper);
            float measuredLow=lowProfile.x>0. ? lowProfile.x : 1.45;
            lower.y=clamp(lower.y+(tops.x-measuredLow),.22,3.05);
            lower.z=min(lower.z,lower.y-.03);
        }
        float share=lower.x/max(.0001,lower.x+part);
        float lowTop=clamp(top,.15,3.05);
        if(separate)lowTop=clamp(tops.x+.21*clamp(altitude-tops.x,-.6,.6)+lift*.65,.22,3.05);
        vec2 profile=vec2(lowTop,min(depth,lowTop-.04));
        lower=vec4(lower.x+part,mix(profile,lower.yz,share),albedo);
        tau-=part;
        if(separate) {
            top=tops.y+.18*clamp(altitude-tops.y,-.8,.8)+.41*lift;
            // Modulate the ice alone, so its filaments can cross the
            // independently moving low cloud without texturing its surface.
            float thin=ice*(1.-smoothstep(.20,.60,thick));
            if(thin>.001) {
                float alignment=smoothstep(.09,.66,iceFlow.z);
                float thread=fibers(p,iceFlow.xy,footprint,.22+.42*alignment);
                tau*=clamp(1.+detail*thin*(.127+.126*alignment)*(thread-.33),.54,1.7);
            }
        } else {
            float high=mix(7.6,altitude,smoothstep(5.4,8.4,altitude));
            top=mix(max(3.22,top),high,sheet);
        }
        depth=min(top-3.12,mix(depth,.54+.18*billow,sheet));
    }
    return vec4(tau,top,depth,albedo);
}

float tone(vec4 c) { return sqrt(.016+c.w*(1.-exp(-c.x))); }

vec3 overhead(vec2 p) {
    vec4 below;
    vec4 c=cloud(p,pixelKm,below);
    // Both columns use the same albedo. Their transmissions multiply.
    c.x+=below.x;
    float y=tone(c);
    // Bright rims on the sunward side of water clouds.
    vec2 slope=vec2(dFdx(c.y),-dFdy(c.y))/pixelKm;
    float side=dot(normalize(vec3(-slope,1.)).xy,light.xy);
    y+=detail*.021*side*smoothstep(.17,.55,y)*(1.-lookup(1,p).b);
    // A soft detached shadow. The displacement follows the Sun and top height.
    vec2 offset=light.xy/max(.25,light.z)*min(8.,c.y);
    float upSun=smoothstep(.24,.73,textureLod(residual,(p+offset)/40.+.5,1.7).g);
    y-=detail*.063*upSun*(1.-smoothstep(.15,.42,y));
    // Residual marine surface grain and sensor-scale variation.
    if(y<.284 && pixelKm<.095) {
        vec2 q=mat2(.929,-.37,.37,.929)*p;
        float wave=oceanGrain(vec3(q.x,1.57*q.x+.33*q.y,q.y),pixelKm);
        y+=detail*wave*(1.-smoothstep(.154,.284,y));
    }
    return ocean(y)+vec3(-.049,-.009,.047)*side*detail*smoothstep(.28,.55,y);
}

// The two height ranges meet at a fixed plane, so a ray needs only
// one optical texture lookup per step.
vec4 columnAt(vec2 p,float z) {
    vec2 coord=p/40.+.5;
    return z<3.1 ? textureLod(lowerColumns,coord,0.) : textureLod(columns,coord,0.);
}

// Oblique orthographic view. Integrate the analytical vertical profile over
// each ray segment, so even a layer thinner than one step still contributes.
vec3 oblique() {
    vec2 across=vec2(cos(angles.x),sin(angles.x));
    vec2 north=vec2(across.y,-across.x);
    float ct=cos(angles.y), st=sin(angles.y);
    vec2 q=uv-.5;
    vec2 p=center+widthKm*(q.x*across-q.y*north/ct);
    vec2 slope=north*st/ct;
    vec2 ground=p+slope*focusZ;
    float trans=1.,rad=0.;
    // Sunlight intercepted by an upper deck also shades the water
    // clouds beneath it. Trace this extra segment only in mixed scenes.
    float iceTop=iceProfile.x;
    float lowTop=lowProfile.x>0. ? lowProfile.x : 1.45;
    vec2 sunward=light.xy/max(light.z,.25);
    const int steps=112;
    float dz=ceiling/float(steps);
    for(int k=0;k<steps;k++) {
        float z=ceiling-(float(k)+.5)*dz;
        vec2 point=ground-slope*z;
        vec2 s=advect(point,z);
        if(max(abs(s.x),abs(s.y))>19.9) continue;
        vec4 c=columnAt(s,z);
        float below=c.y-z;
        if(below<-.5*dz||below>c.z+.5*dz||c.x<.006)continue;
        float w=max(c.z,.04);
        vec2 f=clamp((below+vec2(-.5,.5)*dz)/w,0.,1.);
        f=1.-(1.-f)*(1.-f);
        f=f*f*(3.-2.*f);
        float depth=clamp(below/w,0.,1.);
        float n=noise3(vec3(s*4.,z*5.)).x+.54*noise3(vec3(s*11.,z*9.)).z;
        float grain=.46-.32*smoothstep(4.,7.,z)*(1.-smoothstep(.6,1.65,w));
        float density=max(.05,1.+detail*grain*n*sin(depth*3.14159));
        float alpha=1.-exp(-c.x*density*(f.y-f.x)/ct);
        vec4 oc=columnAt(s+light.xy*.28,z+.28*light.z);
        float shadow=smoothstep(0.,.38,oc.y-z-light.z*.28)*(1.-exp(-oc.x));
        float lighting=(1.-.67*depth)*(1.-.58*shadow);
        if(z<3.1 && iceTop>0.) {
            vec2 high=advect(point+sunward*(iceTop-z),iceTop);
            if(max(abs(high.x),abs(high.y))<19.9)
                lighting*=.44+.56*exp(-columnAt(high,iceTop).x/max(.25,light.z));
        }
        rad+=trans*alpha*lighting*c.w;
        trans*=1.-alpha;
        if(trans<.009)break;
    }
    vec2 low=advect(ground+sunward*lowTop,lowTop);
    float shadow=max(abs(low.x),abs(low.y))<19.9 ? columnAt(low,lowTop).x : 0.;
    float higher=iceTop>0. ? iceTop : max(3.2,focusZ);
    vec2 block=advect(ground+sunward*higher,higher);
    if(max(abs(block.x),abs(block.y))<19.9)shadow+=columnAt(block,higher).x;
    return ocean(sqrt(rad+.016*mix(1.,exp(-.6*shadow),trans)));
}

void main() {
    lowerColumn=vec4(0.);
    vec2 p=center+widthKm*(uv-.5);
    if(pass==4) {
        p=(vec2(uv.x,1.-uv.y)-.5)*40.;
        vec4 state=lookup(0,p);
        float v;
        vec4 layer=lookup(1,p);
        float diff=luminance(p,.01,state,layer,formsAt(p,state,layer),v)-state.r;
        float z=clamp(.5+1.6*diff,.01,.99);
        color=vec4(128./255.+.5*diff,state.r+diff,z,z*z);
    } else if(pass==1) {
        vec4 a=lookup(2,p), b=lookup(3,p), c=lookup(1,p);
        if(channel==11) {
            vec4 state=lookup(0,p);
            vec4 forms=formsAt(p,state,c);
            vec3 rgb=vec3(.065,.095,.142)+.13*state.r;
            rgb=mix(rgb,vec3(1.,.65,.28),forms.x);
            rgb=mix(rgb,vec3(.28,.86,.71),forms.y);
            rgb=mix(rgb,vec3(1.,.91,.53),forms.w);
            rgb=mix(rgb,vec3(.65,.58,1.),forms.z);
            color=vec4(rgb,1.);
            return;
        }
        float x=sqrt(a.b);
        if(channel==1)x=a.a;
        if(channel==2)x=sqrt(b.r);
        if(channel==3)x=sqrt(b.g);
        if(channel==4)x=1.-b.b;
        if(channel==5)x=1.-b.a;
        if(channel==6)x=c.r;
        if(channel==7)x=c.g;
        if(channel==8)x=c.b;
        if(channel==9)x=sqrt(lookup(4,p).b);
        if(channel==10)x=lookup(4,p).a;
        color=vec4(vec3(x),1.);
    } else if(pass==2) {
        color=cloud((vec2(uv.x,1.-uv.y)-.5)*40.,40./1536.,lowerColumn);
    } else if(pass==3) {
        color=vec4(oblique(),1.);
    } else {
        color=vec4(overhead(advect(p,-1.)),1.);
    }
}
