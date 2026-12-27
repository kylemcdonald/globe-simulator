#version 300 es
precision highp float;
precision highp sampler2DArray;
precision highp sampler3D;
in vec2 uv;
out vec4 color;

uniform sampler2DArray controls;
uniform sampler3D field;
uniform highp sampler2D columns;
uniform highp sampler2D residual;
uniform vec3 seed;
uniform vec3 light;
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
vec2 advect(vec2 p) {
    if(seconds==0.) return p;
    vec2 mps=(lookup(4,p).xy*255.-128.)*.4;
    return p-seconds*.001*mps;
}

vec3 ocean(float brightness) {
    float blue=1.-smoothstep(.12,.49,brightness);
    return max(vec3(.006),vec3(brightness)+vec3(-.033,-.005,.038)*blue);
}

// Reusable, trilinearly filtered, zero-centered noise with unit RMS.
vec4 noise3(vec3 p) {
    return (texture(field,(p+seed)/64.)-.5)*6.365;
}
vec2 turn(vec2 p) { return mat2(.8,.6,-.6,.8)*p; }

// Voronoi cells with rounded tops and narrow clefts, perturbed at a
// smaller scale. Return a height field and a ridge field.
vec2 cells(vec2 p, float octave) {
    vec2 base=floor(p);
    vec2 f=p-base;
    vec2 first=vec2(5.);
    for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++) {
        vec2 d=vec2(i,j);
        vec2 rnd=texture(field,(vec3(base+d,octave)+floor(seed)+.5)/64.).rg;
        vec2 v=d+.1+.8*rnd-f;
        float r=dot(v,v);
        first=vec2(min(first.x,r),min(first.y,max(first.x,r)));
    }
    float ridge=first.y-first.x;
    return vec2(clamp((.197-first.x)*7.,-3.,1.6),
                .65-2.7*exp(-ridge*9.));
}

float textureField(vec2 p,vec4 state,vec4 layer,vec2 axis,float stepKm) {
    float stretch=min(1.,length(axis));
    float angle=.5*atan(axis.y,axis.x+.00001);
    vec2 dir=vec2(cos(angle),sin(angle));
    vec2 shortAxis=vec2(-dir.y,dir.x);
    float anisotropy=1.-stretch*(.48+.4*layer.b);
    float fine=smoothstep(.30,.68,state.b);
    vec4 drift=noise3(vec3(turn(p)*1.32,11.));
    vec2 q=p+.086*(dir*dot(dir,drift.xy)+shortAxis*dot(shortAxis,drift.xy)*anisotropy);
    vec4 n=noise3(vec3(turn(q)*5.,31.));
    vec4 n2=noise3(vec3(q*12.,16.));
    q+=.027*n.xz+.012*n2.xy;
    vec2 big=cells(turn(q)*1.36,41.);
    vec2 small=cells(q*3.7,37.);
    float cracks=(1.-smoothstep(.33,.48,state.a))*smoothstep(.2,.6,layer.a);
    float large=.81*big.x+.32*big.y;
    float medium=.62*small.x+.51*small.y;
    float softened=mix(1.,.63,fine);
    float z=drift.z*.64+softened*(.81*large+.52*medium);
    z+=cracks*(big.y*.34+small.y*.12);
    z+=softened*(.52*n.g+.35*n2.z);
    // In thin, high cloud favor elongated, diffuse ripples over cells.
    vec2 wind=dir*stretch*.21;
    float streak=noise3(vec3(3.1*(q+wind),5.)).r+noise3(vec3(3.1*(q-wind),5.)).r;
    z=mix(z,.79*drift.z+.41*streak+.46*n.g+.26*n2.z,.92*layer.b);
    if(stepKm<.09) {
        vec4 tiny=noise3(vec3(turn(q)*24.,53.));
        z+=tiny.b*mix(.19,.33,fine)*(1.-smoothstep(.028,.09,stepKm));
        q=turn(q+tiny.rg*.006);
        z+=noise3(vec3(q*46.,21.)).a*mix(.12,.34,fine)*(1.-smoothstep(.014,.045,stepKm));
        if(stepKm<.024)
            z+=noise3(vec3(turn(q)*90.,37.)).g*mix(.075,.27,fine)*(1.-smoothstep(.007,.024,stepKm));
    }
    return z;
}

float luminance(vec2 p,float footprint,vec4 state,vec4 layer,out float v) {
    vec2 axis=lookup(2,p).xy*2.-1.;
    v=textureField(p,state,layer,axis,footprint)*detail;
    float sigma=state.g*.20;
    float lum=state.r + v*sigma*(1.01-.17*layer.b-.12*layer.a);
    // Unresolved marine cumulus tends to be either dark water or a
    // compact sunlit core. Collapse the intermediate tones near its edge.
    float broken=smoothstep(.014,.068,sigma)*(1.-smoothstep(.57,.88,layer.a));
    float sea=.145;
    float condense=smoothstep(.215,.515,lum);
    float core=.255+.74*lum;
    lum=mix(lum,mix(sea,core,condense),detail*broken);
    return clamp(lum,.13,.997);
}

// Both views use the same optical depth, top altitude, thickness and albedo.
vec4 cloud(vec2 p,float footprint) {
    vec4 state=lookup(0,p);
    vec4 layer=lookup(1,p);
    float v;
    float lum=luminance(p,footprint,state,layer,v);
    // Subtract drift in the random field at the scale resolved by ABI.
    vec2 t=p/40.+.5;
    float bias=textureLod(residual,t,4.15).r-128./255.;
    lum=clamp(lum-1.86*bias,.127,.997);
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
    return vec4(tau,top,depth,albedo);
}

float tone(vec4 c) { return sqrt(.016+c.w*(1.-exp(-c.x))); }

vec3 overhead(vec2 p) {
    vec4 c=cloud(p,pixelKm);
    float y=tone(c);
    // Bright rims on the sunward side of water clouds.
    vec2 slope=vec2(dFdx(c.y),-dFdy(c.y))/pixelKm;
    float side=dot(normalize(vec3(-slope,1.)).xy,light.xy);
    y+=detail*.051*side*smoothstep(.17,.55,y)*(1.-lookup(1,p).b);
    // A soft detached shadow. The displacement follows the Sun and top height.
    vec2 offset=light.xy/max(.25,light.z)*min(8.,c.y);
    float upSun=smoothstep(.24,.73,textureLod(residual,(p+offset)/40.+.5,1.7).g);
    y-=detail*.059*upSun*(1.-smoothstep(.15,.42,y));
    return ocean(y);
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
    const int steps=112;
    float dz=ceiling/float(steps);
    for(int k=0;k<steps;k++) {
        float z=ceiling-(float(k)+.5)*dz;
        vec2 s=advect(ground-slope*z);
        if(max(abs(s.x),abs(s.y))>19.9) continue;
        vec4 c=textureLod(columns,s/40.+.5,0.);
        float below=c.y-z;
        if(below<-.5*dz||below>c.z+.5*dz||c.x<.006)continue;
        float w=max(c.z,.04);
        vec2 f=clamp((below+vec2(-.5,.5)*dz)/w,0.,1.);
        f=1.-(1.-f)*(1.-f);
        f=f*f*(3.-2.*f);
        float depth=clamp(below/w,0.,1.);
        float n=noise3(vec3(s*4.,z*5.)).x+.54*noise3(vec3(s*11.,z*9.)).z;
        float density=max(.05,1.+detail*.46*n*sin(depth*3.14159));
        float alpha=1.-exp(-c.x*density*(f.y-f.x)/ct);
        vec4 oc=textureLod(columns,(s+light.xy*.28)/40.+.5,0.);
        float shadow=smoothstep(0.,.38,oc.y-z-light.z*.28)*(1.-exp(-oc.x));
        float lighting=(1.-.67*depth)*(1.-.58*shadow);
        rad+=trans*alpha*lighting*c.w;
        trans*=1.-alpha;
        if(trans<.009)break;
    }
    float shadow=textureLod(columns,advect(ground+light.xy*focusZ/light.z)/40.+.5,0.).x;
    return ocean(sqrt(rad+.016*mix(1.,exp(-.6*shadow),trans)));
}

void main() {
    vec2 p=center+widthKm*(uv-.5);
    if(pass==4) {
        p=(vec2(uv.x,1.-uv.y)-.5)*40.;
        vec4 state=lookup(0,p);
        float v;
        float diff=luminance(p,.01,state,lookup(1,p),v)-state.r;
        color=vec4(128./255.+.5*diff,state.r+diff,0.,1.);
    } else if(pass==1) {
        vec4 a=lookup(2,p), b=lookup(3,p), c=lookup(1,p);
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
        color=cloud((vec2(uv.x,1.-uv.y)-.5)*40.,40./1536.);
    } else if(pass==3) {
        color=vec4(oblique(),1.);
    } else {
        color=vec4(overhead(advect(p)),1.);
    }
}
