// Four periodic fields synthesized from random noise by matching distributions
// of projected training patches. Each texel spans 10 m before the local warp.
uniform highp sampler2D structure;

// Vary the footprints and heights of neighboring cumulus turrets.
float cores(vec2 uv){
    vec2 base=floor(uv);
    vec2 f=fract(uv);
    float v=0.;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
        vec2 d=vec2(i,j);
        vec2 id=mod(base+d,2048.);
        vec3 value=fract(id.xyx*vec3(.1131,.103,.0973));
        value+=dot(value,value.yzx+33.33);
        vec3 rnd=fract((value.xxy+value.yzz)*value.zyx);
        vec2 delta=d-f+.08+.84*rnd.xy;
        float h=rnd.z;
        v=max(v,(.24+.76*h)*exp(-dot(delta,delta)*(14.-6.*h)));
    }
    return (v-.16)*4.7;
}
float scattered(float skew, float rms, float ice) {
    return (1.-ice)*smoothstep(.10,.39,skew)*smoothstep(.006,.022,rms);
}

vec4 pattern(vec2 km, float pixel, vec2 shift, float broken) {
    // Low-frequency displacements hide the periodic boundary.
    vec2 p=km*.86+shift;
    p+=.45*sin(p.yx*vec2(.37,.41)+sin(p*.17));
    p+=.08*sin(p.yx*vec2(1.45,1.1)+sin(p*.87));
    float lod=max(0.,log2(max(.001,pixel)*100.)-.14);
    vec4 a=textureLod(structure,p/10.24,lod);
    vec4 b=textureLod(structure,(mat2(.68,.73,-.73,.68)*p*.87+shift)/10.24,max(0.,lod-.30));
    vec2 w=vec2(1.,.39+.21*sin(dot(p,vec2(.69,.38))));
    w=normalize(w);
    vec4 field=((a*255.-128.)*w.x+(b*255.-128.)*w.y)/28.;
    if (broken>.001) {
        float bump=cores(1.74*p+.073*field.yw);
        field.x=mix(field.x,.76*field.x+.69*bump,broken);
    }
    return field;
}

// Gently cupped tops and narrower gaps between adjacent marine cells.
// Jitter is stable in world space. Edges soften at distance.
float clefts(vec2 p,float pixel,vec2 shift) {
    vec2 uv=(p+shift)*.87;
    vec2 b=floor(uv);
    vec2 f=fract(uv);
    vec2 radii=vec2(6.);
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
        vec2 d=vec2(i,j);
        vec2 id=mod(b+d,2048.);
        vec3 value=fract(id.xyx*vec3(.1031,.103,.0973));
        value+=dot(value,value.yzx+33.33);
        vec2 v=d-f+.10+.80*fract((value.xx+value.yz)*value.zy);
        float r=dot(v,v);
        radii=vec2(min(r,radii.x),min(max(r,radii.x),radii.y));
    }
    float w=.075+pixel*.92;
    return .64-.79*radii.x-2.04*.096/w*exp((radii.x-radii.y)/w);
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

float cloudLight(float mean, float rms, float ice, float cover, float detailValue, float strength, float heaps) {
    float broken=smoothstep(.019,.057,rms)*(1.-smoothstep(.42,.91,cover));
    float strengthRms=1.07+.31*broken+.16*smoothstep(.035,.10,rms);
    strengthRms*=1.-.28*ice*smoothstep(.47,.90,mean);
    float value=mean+detailValue*rms*strengthRms;
    // Limit thin haze over dark water and bring out small bright cloud cores.
    float mass=smoothstep(.203,.49,value);
    float sea=.154;
    float cloud=mix(sea,.24+.74*value,mass);
    float lum=mix(value,cloud,broken*strength*.72);
    // Scattered water clouds occupy a small fraction of a dark pixel.
    // Tilt the distribution towards isolated, brighter cores and clear gaps.
    float sparse=(1.-smoothstep(.19,.29,mean))*heaps;
    float water=clamp(.153+.46*(mean-.18),.135,.198);
    float edge=detailValue+6.*(mean-.20);
    float puff=smoothstep(.75,2.22,edge);
    float light=water+puff*(.079+rms*(1.80+detailValue*1.14));
    lum=mix(lum,light,strength*.91*sparse);
    return clamp(lum,.118,.997);
}
