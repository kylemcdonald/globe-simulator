// Shared by every descent pass. Positions are in km relative to sea level
// under the end of the path, so single precision resolves millimeters there.
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
precision highp sampler2DArray;
const float R=6371., PI=3.14159265, AIR=100., BASE=.75;
const float MIDDLE=6.; // Stored heights are relative, for finer half floats.
const int LEVELS=5;
uniform vec4 levels[LEVELS]; // center x, center z, size, texel
uniform sampler2DArray fieldMap, peakMap, shadeMap;
uniform sampler2D transMap, bounceMap;
uniform sampler3D noiseMap;
uniform vec3 sun;
uniform float haze;
float sat(float x){return clamp(x,0.,1.);}
float sq(float x){return x*x;}
float altitude(vec3 p){
  return (dot(p,p)+2.*R*p.y)/(length(p+vec3(0.,R,0.))+R);
}
// Arc lengths along and across the track.
vec2 ground(vec3 p){
  float y=p.y+R;
  return R*vec2(asin(p.x/length(vec3(p.x,y,p.z))),atan(p.z,y));
}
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
vec3 rayleigh(float h){return vec3(.0054,.0137,.0331)*exp(-h/8.);}
float aerosol(float h){return haze*(.0190*exp(-h/1.1)+.0009*exp(-h/6.));}
vec3 absorb(float h){return vec3(.00070,.00165,.00008)*max(0.,1.-abs(h-25.)/15.);}
vec3 lookup(sampler2D map,float h,float mu){
  return texture(map,vec2(.5+.5*sign(mu)*sqrt(abs(mu)),sqrt(clamp(h/AIR,0.,1.)))).rgb;
}
vec3 solar(float h,float mu){return lookup(transMap,h,mu);}
