// Four periodic fields synthesized from random noise by matching distributions
// of projected training patches. Each texel spans 10 m before the local warp.
uniform highp sampler2D structure;

vec4 pattern(vec2 km, float pixel, vec2 shift) {
    // A slowly varying warp removes tiling without stretching the cloud edges.
    vec2 p=km*.86+shift;
    p+=.45*sin(p.yx*vec2(.37,.41)+sin(p*.17));
    p+=.08*sin(p.yx*vec2(1.45,1.1)+sin(p*.87));
    float lod=max(0.,log2(max(.001,pixel)*100.)-.14);
    vec4 a=textureLod(structure,p/10.24,lod);
    vec4 b=textureLod(structure,(mat2(.68,.73,-.73,.68)*p*.87+shift)/10.24,max(0.,lod-.30));
    vec2 w=vec2(1.,.39+.21*sin(dot(p,vec2(.69,.38))));
    w=normalize(w);
    return ((a*255.-128.)*w.x+(b*255.-128.)*w.y)/28.;
}

// Gently cupped tops and narrower gaps between adjacent marine cells.
// Jitter is stable in world space. Edges soften at distance.
float clefts(vec2 p,float pixel,vec2 shift) {
    vec2 uv=(p+shift)*1.12;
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
    return .64-.79*radii.x-1.85*.096/w*exp((radii.x-radii.y)/w);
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

float cloudLight(float mean, float rms, float ice, float cover, float detailValue, float strength) {
    float broken=smoothstep(.019,.057,rms)*(1.-smoothstep(.42,.91,cover));
    float strengthRms=1.07+.31*broken+.16*smoothstep(.035,.10,rms);
    strengthRms*=1.-.28*ice*smoothstep(.47,.90,mean);
    float value=mean+detailValue*rms*strengthRms;
    // Limit thin haze over dark water and bring out small bright cloud cores.
    float mass=smoothstep(.203,.49,value);
    float sea=.154;
    float cloud=mix(sea,.24+.74*value,mass);
    return clamp(mix(value,cloud,broken*strength*.72),.118,.997);
}
