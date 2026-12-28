// Four periodic fields synthesized from random noise by matching distributions
// of projected training patches. Each texel spans 10 m before the local warp.
uniform highp sampler2D structure;

vec4 pattern(vec2 km, float pixel, vec2 shift) {
    // Low-frequency displacements hide the periodic boundary.
    vec2 p=km*.72+shift;
    p+=.45*sin(p.yx*vec2(.37,.41)+sin(p*.17));
    p+=.08*sin(p.yx*vec2(1.45,1.1)+sin(p*.87));
    float lod=max(0.,log2(max(.001,pixel)*100.)-.14);
    vec4 a=textureLod(structure,p/10.24,lod);
    vec4 b=textureLod(structure,(mat2(.68,.73,-.73,.68)*p*.87+shift)/10.24,max(0.,lod-.30));
    vec2 w=vec2(1.,.39+.21*sin(dot(p,vec2(.69,.38))));
    w=normalize(w);
    vec4 field=((a*255.-128.)*w.x+(b*255.-128.)*w.y)/28.;
    return field;
}

float swell(vec3 p);

// Marine surface grain. Retain a little directional swell under the most
// transparent wisps. Fade the shorter bands before the pixel grid aliases.
float oceanGrain(vec3 p,float pixel) {
    float bend=.71*swell(p*.45)+.17*swell(p*2.1);
    vec3 q=vec3(1.93*p.x,2.43*p.y,14.1*p.z+.69*bend);
    float broad=swell(q);
    float wind=swell(q*vec3(2.31,2.52,3.14)+broad*.39);
    float ripple=swell(p*58.+wind*.315);
    return (.0048*broad+.00865*wind*(1.-smoothstep(.013,.037,pixel))
            +.0061*ripple*(1.-smoothstep(.01,.027,pixel)))*(1.-smoothstep(.033,.095,pixel));
}

// Streamwise distances span kilometers. Crosswise widths fall to tens of
// meters, with a common bend for all the strands of the same plume.
float fibers(vec2 p,vec2 dir,float pixel,float focus) {
    vec2 q=vec2(dot(p,dir),dot(p,vec2(-dir.y,dir.x)));
    float t=q.x;
    float bend=.41*swell(vec3(q*.082,5.))+.093*swell(vec3(q*.38,6.))+.025*swell(vec3(q*.97,7.));
    float u=q.y+bend*(1.-.52*focus)+.065*focus*swell(vec3(t*.15,q.y*.81,8.));
    float mainStrand=swell(vec3(t*.086,u*.79,12.));
    float veil=swell(vec3(t*.18,u*2.06,15.));
    float streak=swell(vec3(t*.214,u*4.29,16.));
    float threads=swell(vec3(t*.52,u*10.6,18.));
    float feather=(.49+.425*focus)*max(veil,0.)+(.214+.45*focus)*streak*(1.-smoothstep(.032,.13,pixel))
                  +(.085+.155*focus)*threads*(1.-smoothstep(.011,.045,pixel));
    return .51*mainStrand+.48*max(mainStrand,0.)+feather-.24*focus;
}

// Dispersion around the center using four nearby visible samples.
float localContrast(float middle,vec4 ring) {
    return .5*length(ring-middle);
}

// Orient a cell with a doubled-angle vector. Weak measurements keep it round.
// Transform local distances, so a change of direction never moves the centers.
vec2 cellAxis(vec2 direction,float floorPower) {
    vec2 d=direction;
    return vec2(d.x*d.x-d.y*d.y,2.*d.x*d.y)/(floorPower+dot(d,d));
}

// Strengths of rounded tops, cellular layers, thin ice and scattered tufts.
// Less distinctive or ambiguous observations keep the continuous field.
vec4 cloudForms(float mean,float rms,float skew,float ice,float cover,float height,float contrast) {
    float water=1.-smoothstep(.13,.78,ice);
    float dense=smoothstep(.57,.90,cover)*smoothstep(.32,.54,mean);
    float deck=dense*water*(1.-smoothstep(-.23,-.055,skew))*(1.-smoothstep(.042,.075,rms));
    // A smooth, bright sheet offers little evidence for a network of seams.
    // Favor cellular texture for broken low decks and taller water clouds.
    float tall=smoothstep(1.6,3.5,height);
    float gaps=1.-smoothstep(-.44,-.19,skew);
    deck*=mix(.15,1.,max(tall,gaps))*(1.-smoothstep(.755,.858,mean));
    // The same negative skew occurs in smooth sheets and cellular banks.
    // Only resolve pronounced individual cells where the neighborhood has relief.
    deck*=mix(.305+.282*gaps*(1.-tall),1.,smoothstep(.010,.053-.011*tall,contrast));
    float flanks=smoothstep(.024,.057,rms);
    float top=.76*smoothstep(.48,.66,mean)*smoothstep(.013,.036,rms)
             *(1.-smoothstep(.71,.86,mean))*smoothstep(-.31,.005,skew);
    float heap=water*(1.-deck)*max(flanks,top)*smoothstep(.224,.385,mean);
    heap*=1.-.61*dense*(1.-smoothstep(.023,.064,rms))*(1.-smoothstep(-.31,-.03,skew));
    heap*=.72+.28*smoothstep(.29,.56,mean);
    float diffuse=smoothstep(.23,.59,cover)*(1.-smoothstep(.031,.065,rms))
                 *smoothstep(.56,1.10,height)*(1.-smoothstep(.070,.138,contrast));
    heap*=1.-.68*diffuse;
    float thin=smoothstep(.10,.75,ice)*smoothstep(2.4,6.,height)
             *(1.-smoothstep(.30,.51,mean))*(1.-smoothstep(.019,.045,rms));
    // Positive skew with little bright area suggests isolated cumulus.
    // Constrain these to locally textured water clouds, leaving the ocean clear.
    float sparse=water*smoothstep(.168,.346,skew)*smoothstep(.012,.027,rms)
                *(1.-smoothstep(.056,.285,cover))*(1.-smoothstep(.26,.409,mean))
                *smoothstep(.009,.026,contrast+.46*rms);
    return vec4(heap,deck,thin,sparse);
}

float smallCumulus(float mean,float rms,float cover,float body,float fine,vec3 p,float old) {
    // Smaller lobes share a common body instead of punching holes in the bank.
    float band=swell(p*3.16);
    float crest=swell(p.yzx*6.14);
    float curl=swell(p.zxy*12.75);
    float mass=.468*body+.68*band+.401*crest+.228*curl+.30*fine;
    float threshold=2.10-.736*smoothstep(.012,.050,rms)-.405*smoothstep(.0,.152,cover);
    float top=mass-threshold;
    float base=clamp(.148+.19*(mean-.165),.127,.207);
    float peak=.437+.158*top+.050*fine+.065*body+.041*crest;
    float cloud=mix(base,clamp(peak,.32,.845),smoothstep(-.84,.62,top));
    return max(cloud,.89*old);
}

float largeCells(float height,float skew) {
    return (1.-smoothstep(1.,2.8,height))*(1.-smoothstep(-.46,-.18,skew));
}

// Height and sun-facing slope of overlapping rounded caps. The gap between
// the two nearest surfaces controls soft contact shading at their junction.
vec3 capSurface(vec2 q,vec2 sunDir,float footprint,bool billow,vec2 axis) {
    vec2 tile=floor(q);
    vec2 st=fract(q);
    float near=8.,second=8.,sunward=8.;
    vec2 normal=vec2(0.),adjacent=vec2(0.);
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
        vec2 cell=vec2(i,j);
        vec2 id=mod(tile+cell,4096.);
        vec3 h=fract(id.xyx*vec3(.1031,.103,.0973));
        h+=dot(h,h.yzx+33.33);
        h=fract((h.xxy+h.yzz)*h.zyx);
        vec2 v=(st-cell-.07-.86*h.xy)/(.735+.505*h.z);
        if(!billow){
            v=(st-cell-.018-.964*h.xy)/(.618+.741*h.z);
            v-=mat2(axis.x,axis.y,axis.y,-axis.x)*v;
        }
        float r=dot(v,v);
        vec2 up=v+.215*sunDir;
        sunward=min(sunward,dot(up,up));
        if(r<near){
            second=near; adjacent=normal;
            near=r; normal=v;
        } else if(r<second){
            second=r; adjacent=v;
        }
    }
    if(billow) {
        // Smooth minimum of the two distances keeps one continuous surface.
        // A soft bump avoids sharp cracks in the middle of a cumulus top.
        float seam=.161+1.04*footprint;
        float h=max(0.,1.-(second-near)/seam);
        float radius=near-.25*seam*h*h;
        float z=1.121*exp(-2.28*radius)-.031;
        normal=mix(normal,adjacent,.5*h);
        return vec3(z,(1.14+z)*dot(sunDir,normal)-.44*smoothstep(.021,.206,near-sunward),.17*h);
    }
    float seam=second-near;
    float soft=.215+.88*footprint;
    float h=max(0.,1.-seam/soft);
    normal=mix(normal,adjacent,.5*h);
    float radius=near-.25*soft*h*h;
    float z=1.074*exp(-1.83*radius);
    // Shallow contacts merge. Only the deeper valleys make long dark seams.
    float crease=exp(-seam*seam/(.017+.087*footprint))
                *smoothstep(.049,.29,near)/(1.+3.3*footprint);
    float shade=smoothstep(.035,.23,near-sunward);
    return vec3(z,(.82+.69*z)*dot(sunDir,normal)-.35*shade,crease);
}

// Coordinates and pixel spacing are in km. Small caps ride on one larger
// envelope. A bank has narrower cells with more visible seams.
vec3 billows(vec2 q,vec2 sunDir,vec2 warp,vec2 fine,float pixel,bool deck,vec2 axis) {
    float scale=deck ? .427 : 1.548;
    vec2 p=q/scale+(deck ? .164 : .084)*warp+(deck ? .052 : .025)*fine;
    if(deck) {
        mat2 turn=mat2(.924,.383,-.383,.924);
        p=turn*p;
        sunDir=turn*sunDir;
        axis=mat2(.707,.707,-.707,.707)*axis;
    }
    float px=pixel/scale;
    vec3 a=capSurface(p,sunDir,px,!deck,axis);
    mat2 turn=mat2(.80,.60,-.60,.80);
    vec2 smaller=turn*p*2.49+.16*warp+.05*fine+19.;
    if(!deck)smaller+=vec2(.17,-.12)*a.x-.147*warp;
    vec3 b=capSurface(smaller,turn*sunDir,px*2.49,!deck,mat2(.28,.96,-.96,.28)*axis);
    vec3 c=capSurface(p*6.17+.10*fine+42.,sunDir,px*6.17,!deck,axis);
    float nested=deck ? .26+.36*smoothstep(-1.2,1.2,warp.y) : .50+.218*a.x;
    vec3 z=a+nested*(b-vec3(.77,0.,.16))*(1.-smoothstep(.07,.27,px))
            +(deck ? .157 : .39)*(c-vec3(.77,0.,.16))*(1.-smoothstep(.025,.12,px));
    return z;
}

// Blend fixed wavelengths. Changing the coordinates with cloud type
// would stretch the pattern along gradients of height or skewness.
vec3 marineBank(vec2 q,vec2 dir,vec2 warp,vec2 fine,float pixel,float large,vec2 axis) {
    if(large<.001)return billows(q,dir,warp,fine,pixel,true,axis);
    vec2 p=q/1.75+.123*warp+.037*fine;
    vec3 macro=capSurface(p,dir,pixel/1.75,false,axis);
    macro+=(.49+.103*warp.y)*(capSurface(p*2.85+.068*fine,dir,pixel*1.63,false,axis)-vec3(.76,0.,.17));
    if(large>.999)return macro;
    return mix(billows(q,dir,warp,fine,pixel,true,axis),macro,large);
}

float roundedLight(float mean,float body,float small,vec3 cap,float old) {
    float relief=cap.x-.742+.483*cap.y-.048*cap.z;
    float buildup=.11*body+.215*(cap.x-.75)+.049*small;
    float base=mean+buildup*(1.-smoothstep(.32,.765,mean));
    float shade=.545+.299*smoothstep(.35,.89,mean)+.093*body+.311*relief+.021*small;
    shade-=.041*(1.-smoothstep(-.81,-.13,cap.y));
    shade+=.097*(old-.72);
    // Roll off sunlit highlights so the lobes remain visible inside a bright top.
    if(shade>.868)shade=.868+.117*(1.-exp(-8.55*(shade-.868)));
    float fill=smoothstep(.225,.539,base);
    return mix(min(.207,old),max(shade,.402),fill);
}

float bankLight(float mean,float rms,float body,float small,vec3 cap,float large) {
    float relief=.78*(cap.x-.74)+.23*cap.y-.66*(cap.z-.118);
    float cleft=smoothstep(.10,.66,cap.z)*smoothstep(.0,.54,.86-cap.x);
    relief-=cleft*(.25+.324*large);
    relief*=1.065+.191*large;
    float strength=(.075+1.49*rms)*clamp(1.-(.522-.25*large)*body,.235,1.77);
    float breakup=(.005+.26*rms+.025*cleft)*small;
    return mean+strength*relief+breakup+.77*rms*body;
}

// With the same parameters on both renderers, a coherent billow contributes
// to the whole mass. High spatial frequencies mostly affect its boundary.
float cloudLight(float mean,float rms,float ice,float cover,float skew,
                 float body,float textureValue,float strength,float height) {
    float gray=smoothstep(.12,.42,mean);
    float water=1.-ice;
    float broken=water*smoothstep(.03,.34,skew)*(1.-smoothstep(.44,.95,cover));
    float sheet=water*(1.-smoothstep(-.42,-.02,skew))*smoothstep(.44,.89,cover);
    float support=smoothstep(.146,.214,mean+.49*rms);
    float core=smoothstep(.31,.64,mean);
    float edge=smoothstep(.014,.077,rms);
    float shape=body*(1.04+.33*edge)+.49*(body*body-.86)*(.61*broken-.25*sheet);
    float spread=(rms+.016*gray)*(1.-.30*ice*core);
    // Preserve the envelope of broad overcast and bright convective tops.
    float dense=smoothstep(.64,.96,cover)*(1.-smoothstep(.038,.071,rms));
    spread*=1.-.24*dense;
    shape*=1.-.32*dense;
    // A smooth partially covered layer should remain translucent.
    float haze=smoothstep(.21,.36,mean)*(1.-smoothstep(.48,.68,mean))
              *(1.-smoothstep(.04,.072,rms))*smoothstep(-.33,-.01,skew)
              *(1.-smoothstep(.165,.38,skew))*water*smoothstep(.53,1.125,height);
    spread*=1.-.28*haze;
    float bulk=mean+shape*spread;
    float gate=mix(.55,1.,smoothstep(.16,.31,bulk));
    float relief=mix(.95,.76,core)*(.67+.39*edge)*gate;
    float y=bulk+textureValue*spread*relief;
    float base=clamp(.147+.32*(mean-.165),.135,.186);
    float puff=base+(.334+.54*clamp(y,0.,1.)-base)*smoothstep(.21,.445,y);
    float weight=broken*(1.-smoothstep(.385,.68,mean));
    y=mix(y,puff,weight*.85);
    float dry=(1.-.64*haze)*water*(1.-smoothstep(.34,.64,mean))*(1.-sheet);
    float shade = smoothstep(.18,.42,y);
    y=mix(y,mix(.148,.24+.79*y,shade),.48*dry);
    float thin=(1.-smoothstep(.189,.265,mean))*smoothstep(.009,.024,rms)*broken;
    float mist=max(0.,body*.73+.66*textureValue-.48);
    y=mix(y,base+(.071+rms*1.95)*mist*smoothstep(.0,.96,mist),thin*.52);
    // Return clear water where the coarse observation offers little support.
    y=mix(base,y,mix(1.,support,water));
    return mix(mean,clamp(y,.118,.997),strength);
}

// Stable weights for broken water clouds, continuous marine deck, deep
// convective cloud and translucent ice. The vector norm controls variance.
float weatherDetail(vec4 patches, float mean, float rms, float ice, float skew, float cover) {
    float heap=smoothstep(-.32,.38,skew+.15)*(1.-smoothstep(.62,.97,cover));
    float high=ice*(1.-smoothstep(.025,.064,rms))*(1.-smoothstep(.37,.72,mean));
    float tower=smoothstep(.36,.73,mean)*.81+.19*ice;
    vec4 weights=vec4((1.-tower)*(1.-high)*vec2(heap,1.-heap),tower*(1.-high),high);
    return dot(normalize(weights),patches);
}
