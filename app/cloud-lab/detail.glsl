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

// Streamwise distances span kilometers. Crosswise widths fall to tens of
// meters, with a common bend for all the strands of the same plume.
float fibers(vec2 p,vec2 dir,float pixel) {
    vec2 q=vec2(dot(p,dir),dot(p,vec2(-dir.y,dir.x)));
    float t=q.x;
    float u=q.y+.41*swell(vec3(q*.082,5.))+.093*swell(vec3(q*.38,6.))+.025*swell(vec3(q*.97,7.));
    float mainStrand=swell(vec3(t*.086,u*.79,12.));
    float veil=swell(vec3(t*.18,u*2.06,15.));
    float streak=swell(vec3(t*.35,u*6.6,16.));
    float threads=swell(vec3(t*.74,u*18.,18.));
    float feather=.44*max(veil,0.)+.18*streak*(1.-smoothstep(.032,.13,pixel))
                  +.077*threads*(1.-smoothstep(.011,.045,pixel));
    return .54*mainStrand+.56*max(mainStrand,0.)+feather;
}

// Blend between rounded heaps, cellular layers and thin ice. The remainder
// uses the continuous field for less distinctive or ambiguous observations.
vec3 cloudForms(float mean,float rms,float skew,float ice,float cover,float height) {
    float water=1.-smoothstep(.13,.78,ice);
    float dense=smoothstep(.57,.90,cover)*smoothstep(.32,.54,mean);
    float deck=dense*water*(1.-smoothstep(-.23,-.055,skew))*(1.-smoothstep(.042,.075,rms));
    // A smooth, bright sheet offers little evidence for a network of seams.
    // Favor cellular texture for broken low decks and taller water clouds.
    float tall=smoothstep(1.6,3.5,height);
    float gaps=1.-smoothstep(-.44,-.19,skew);
    deck*=mix(.20,1.,max(tall,gaps))*(1.-smoothstep(.71,.86,mean));
    float flanks=smoothstep(.024,.057,rms);
    float top=.76*smoothstep(.48,.66,mean)*smoothstep(.013,.036,rms)
             *(1.-smoothstep(.71,.86,mean))*smoothstep(-.31,.005,skew);
    float heap=water*(1.-deck)*max(flanks,top)*smoothstep(.224,.385,mean);
    heap*=.72+.28*smoothstep(.29,.56,mean);
    float thin=smoothstep(.10,.75,ice)*smoothstep(2.4,6.,height)
             *(1.-smoothstep(.30,.51,mean))*(1.-smoothstep(.019,.045,rms));
    return vec3(heap,deck,thin);
}

float largeCells(float height,float skew) {
    return (1.-smoothstep(1.,2.8,height))*(1.-smoothstep(-.46,-.18,skew));
}

// Height and sun-facing slope of overlapping rounded caps. The gap between
// the two nearest surfaces controls soft contact shading at their junction.
vec3 capSurface(vec2 q,vec2 sunDir,float footprint,bool billow) {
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
        float seam=.148+1.07*footprint;
        float h=max(0.,1.-(second-near)/seam);
        float radius=near-.25*seam*h*h;
        float z=1.135*exp(-2.35*radius)-.04;
        normal=mix(normal,adjacent,.5*h);
        return vec3(z,(1.14+z)*dot(sunDir,normal)-.44*smoothstep(.021,.206,near-sunward),.17*h);
    }
    float z=sqrt(max(.025,1.-2.03*near));
    float join=.139+.96*footprint;
    normal=mix(.5*(normal+adjacent),normal,smoothstep(0.,join,second-near));
    float crease=exp((near-second)/(.066+.46*footprint))/(1.+6.*footprint);
    float shade=smoothstep(.018,.245,near-sunward);
    return vec3(z,1.56*dot(sunDir,normal)-.34*shade,crease);
}

// Coordinates and pixel spacing are in km. Small caps ride on one larger
// envelope. A bank has narrower cells with more visible seams.
vec3 billows(vec2 q,vec2 sunDir,vec2 warp,vec2 fine,float pixel,bool deck) {
    float scale=deck ? .454 : 1.548;
    vec2 p=q/scale+(deck ? .18 : .126)*warp+(deck ? .05 : .025)*fine;
    float px=pixel/scale;
    vec3 a=capSurface(p,sunDir,px,!deck);
    mat2 turn=mat2(.80,.60,-.60,.80);
    vec3 b=capSurface(turn*p*2.49+.16*warp+.05*fine+19.,turn*sunDir,px*2.49,!deck);
    vec3 c=capSurface(p*6.17+.10*fine+42.,sunDir,px*6.17,!deck);
    vec3 z=a+(deck ? .42+.18*a.x : .465+.208*a.x)*(b-vec3(.77,0.,.16))*(1.-smoothstep(.07,.27,px))
            +(deck ? .135 : .32)*(c-vec3(.77,0.,.16))*(1.-smoothstep(.025,.12,px));
    return z;
}

// Blend fixed wavelengths. Changing the coordinates with cloud type
// would stretch the pattern along gradients of height or skewness.
vec3 marineBank(vec2 q,vec2 dir,vec2 warp,vec2 fine,float pixel,float large) {
    if(large<.001)return billows(q,dir,warp,fine,pixel,true);
    vec2 p=q/1.82+.114*warp+.039*fine;
    vec3 macro=capSurface(p,dir,pixel/1.82,false);
    macro+=.31*(capSurface(p*2.9+.056*fine,dir,pixel*1.59,false)-vec3(.76,0.,.17));
    if(large>.999)return macro;
    return mix(billows(q,dir,warp,fine,pixel,true),macro,large);
}

float roundedLight(float mean,float body,float small,vec3 cap,float old) {
    float relief=cap.x-.76+.48*cap.y-.078*cap.z;
    float buildup=.108*body+.23*(cap.x-.744)+.053*small;
    float base=mean+buildup*(1.-smoothstep(.32,.765,mean));
    float shade=.545+.299*smoothstep(.35,.89,mean)+.094*body+.319*relief+.020*small;
    shade-=.041*(1.-smoothstep(-.81,-.13,cap.y));
    shade+=.097*(old-.72);
    // Roll off sunlit highlights so the lobes remain visible inside a bright top.
    if(shade>.868)shade=.868+.117*(1.-exp(-8.55*(shade-.868)));
    float fill=smoothstep(.225,.539,base);
    return mix(min(.207,old),max(shade,.402),fill);
}

float bankLight(float mean,float rms,float body,float small,vec3 cap,float large) {
    float relief=.72*(cap.x-.74)+.31*cap.y-.455*(cap.z-.21);
    relief-=1.08*smoothstep(.50,1.02,cap.z)*(1.-smoothstep(.1,.66,cap.x));
    relief+=large*(.41*(cap.x-.72)-.52*(cap.z-.18));
    return mean+(.091+1.50*rms)*relief+(.004+.14*rms)*small+.87*rms*body;
}

// With the same parameters on both renderers, a coherent billow contributes
// to the whole mass. High spatial frequencies mostly affect its boundary.
float cloudLight(float mean,float rms,float ice,float cover,float skew,
                 float body,float textureValue,float strength) {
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
    float bulk=mean+shape*spread;
    float gate=mix(.55,1.,smoothstep(.16,.31,bulk));
    float relief=mix(.95,.76,core)*(.67+.39*edge)*gate;
    float y=bulk+textureValue*spread*relief;
    float base=clamp(.147+.32*(mean-.165),.135,.186);
    float puff=base+(.334+.54*clamp(y,0.,1.)-base)*smoothstep(.21,.445,y);
    float weight=broken*(1.-smoothstep(.385,.68,mean));
    y=mix(y,puff,weight*.85);
    float dry=water*(1.-smoothstep(.34,.64,mean))*(1.-sheet);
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
