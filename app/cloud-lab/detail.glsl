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

// Gently cupped tops and narrower gaps between adjacent marine cells.
// Jitter is stable in world space. Edges soften at distance.
float clefts(vec2 p,float pixel,vec2 shift) {
    vec2 uv=(p+shift)*.421;
    uv+=.131*sin(uv.yx*2.82+sin(uv.xy*1.1));
    uv+=.039*sin(uv.yx*7.4+sin(uv.xy*4.7));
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
    float w=.071+pixel*.45;
    return .48-.96*radii.x-2.58*.092/w*exp((radii.x-radii.y)/w);
}

float cellsInDeck(float skew,float ice,float cover) {
    return (1.-ice)*(1.-smoothstep(-.46,-.16,skew))*smoothstep(.48,.92,cover);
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
