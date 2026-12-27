// Shared by every pass. Positions are in km in a local frame: x right, y up and
// z ahead of an anchor at sea level, so single precision resolves millimeters there.
// The matrix `world` turns local directions into the globe's own axes.
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp sampler2DArray;
const float R=6371., PI=3.14159265, AIR=100.;
const float SUN_RADIUS=.00465;
const float LOWEST=.2; // No cloud base lies below this altitude.
const float MIDDLE=6.; // Stored heights are relative, for finer half floats.
const int LEVELS=6;
uniform mat3 world;
uniform vec4 levels[LEVELS]; // center x, center z, size, texel
// Layer of each level in the texture arrays, and the map that it is replacing.
uniform float layers[LEVELS],fade[LEVELS],oldLayer[LEVELS];
uniform vec4 old[LEVELS];
uniform sampler2DArray fieldMap, peakMap, shadeMap;
uniform sampler2D transMap, bounceMap;
uniform sampler3D noiseMap;
uniform vec3 sun;
uniform float haze;
vec3 place(int l,vec2 m){return vec3((m-levels[l].xy)/levels[l].z+.5,layers[l]);}
float sat(float x){return clamp(x,0.,1.);}
float sq(float x){return x*x;}
float altitude(vec3 p){
  return (dot(p,p)+2.*R*p.y)/(length(p+vec3(0.,R,0.))+R);
}
// Stereographic map of the globe around the anchor. It covers a hemisphere without
// a seam, and keeps circles round. `stretch` is map kilometers per real kilometer.
vec2 ground(vec3 p){
  float y=p.y+R;
  return p.xz*(2.*R/(length(vec3(p.x,y,p.z))+y));
}
float stretch(vec2 m){return 1.+dot(m,m)/(4.*R*R);}
vec3 normalAt(vec2 m){
  float k=dot(m,m)/(4.*R*R);
  return vec3(m.x/R,1.-k,m.y/R)/(1.+k);
}
vec2 project(vec3 n){return n.xz*(2.*R/(1.+n.y));}
vec3 zenith(vec3 p){return normalize(p+vec3(0.,R,0.));}
// Distances to a shell h km above the sea, in a form that stays accurate at wave height.
vec2 shell(vec3 o,vec3 d,float h){
  float b=dot(o,d)+R*d.y;
  float c=dot(o,o)+2.*R*o.y-h*(2.*R+h);
  float q=b*b-c;
  if(q<0.)return vec2(1e7,-1.);
  q=sqrt(q);
  float s=b<0.?-b+q:-b-q;
  float r=c/s;
  return s<r?vec2(s,r):vec2(r,s);
}
vec3 rayleigh(float h){return vec3(.0058,.0135,.030)*exp(-h/8.);}
// A boundary layer, a dilute high-altitude tail and the sulfate layer.
float aerosol(float h){
  return haze*(.018*exp(-h/1.15)+.00095*exp(-h/3.0)+.000125*exp(-sq((h-15.5)/2.6)));
}
vec3 absorb(float h){return vec3(.00082,.00103,.00014)*max(0.,1.-abs(h-25.)/15.);}
vec3 lookup(sampler2D map,float h,float mu){
  return texture(map,vec2(.5+.5*sign(mu)*sqrt(abs(mu)),sqrt(clamp(h/AIR,0.,1.)))).rgb;
}
vec3 solar(float h,float mu){return lookup(transMap,h,mu);}
