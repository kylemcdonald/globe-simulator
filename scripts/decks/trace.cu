// Multiple scattering reference for the globe. Adapted from Kyle McDonald's
// fast-clouds offline/cloud.cu (MIT, see LICENSE). Distances in km.
#include <cuda_runtime.h>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>

#define CUDA(call) do { cudaError_t rc = call; if (rc != cudaSuccess) { \
    fprintf(stderr, "%d: %s\n", __LINE__, cudaGetErrorString(rc)); exit(1); } } while(0)
constexpr int N = 512, H = 144;
constexpr float dx = .048f, dy = .032f, width = N*dx, top = H*dy, majorant = 20.8f;
constexpr float pi = 3.14159265f;
using V = float3;
#define D __device__ __forceinline__
D V v(float x, float y, float z) { return make_float3(x,y,z); }
D V operator+(V a, V b) { return v(a.x+b.x,a.y+b.y,a.z+b.z); }
D V operator*(V a, float s) { return v(a.x*s,a.y*s,a.z*s); }
D float dot(V a, V b) { return a.x*b.x+a.y*b.y+a.z*b.z; }
D V unit(V a) { return a * rsqrtf(dot(a,a)); }
D V cross(V a, V b) { return v(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x); }
D unsigned hash(unsigned a) {
    a ^= a >> 16; a *= 0x7feb352du;
    a ^= a >> 15; a *= 0x846ca68bu;
    return a ^ (a >> 16);
}
D float random(unsigned &s) {
    s ^= s << 13; s ^= s >> 17; s ^= s << 5;
    return float(s >> 8)*0x1p-24f;
}
D float hg(float cosine, float g) {
    float d = 1+g*g-2*g*cosine;
    return (1-g*g)*rsqrtf(d)/d;
}
D float phase(float c) { return (.9f*hg(c,.78f)+.1f*hg(c,-.24f))/(4*pi); }
D V scatter(V axis, unsigned &rng) {
    float g = random(rng)<.9f ? .78f : -.24f;
    float s = (1-g*g)/(1-g+2*g*random(rng));
    float mu = (1+g*g-s*s)/(2*g);
    float phi = 2*pi*random(rng);
    V u = unit(cross(axis,fabsf(axis.y)<.9f?v(0,1,0):v(0,0,1)));
    return axis*mu+(u*cosf(phi)+cross(axis,u)*sinf(phi))*sqrtf(fmaxf(0,1-mu*mu));
}
struct Scene {
    cudaTextureObject_t density, depth;
    V sun;
    D float sample(cudaTextureObject_t grid, V p) const {
        return tex3D<float>(grid, p.x/width+.5f,p.z/width+.5f,p.y/top);
    }
};

// Integrate the unscattered solar beam on the density grid for next-event estimation.
__global__ void sunlight(Scene s, float *out) {
    int i = blockIdx.x*blockDim.x+threadIdx.x;
    V p = v(((i%N)+.5f)*dx-width*.5f,((i/(N*N))+.5f)*dy,((i/N%N)+.5f)*dx-width*.5f);
    float tau=0;
    for(float t=.008f; p.y+t*s.sun.y<top && tau<16; t+=.016f)
        tau+=s.sample(s.density,p+s.sun*t)*(.016f*majorant);
    out[i]=tau;
}

// Woodcock tracking. The first event, subsequent bounces and diffuse
// sky/ocean escape are recorded separately. Clear rays contribute zero.
__global__ void trace(Scene s, int side, float slope, float height, float lens, int paths, float4 *out) {
    int x=blockIdx.x, y=blockIdx.y;
    unsigned rng=hash((x+side*y)*blockDim.x+threadIdx.x+93711u)|1;
    float4 sum={};
    float st=sinf(slope),ct=cosf(slope);
    for(int k=threadIdx.x;k<paths;k+=blockDim.x) {
        float u=((x+random(rng))/side-.5f)*lens, r=(.5f-(y+random(rng))/side)*lens;
        V ray=unit(v(u,r*st-ct,r*ct+st));
        V p=v(0,height,0)+ray*((top-height)/ray.y);
        float weight=1;
        for(int j=0;j<1024;j++){
            bool escaped=false;
            for(;;){
                p=p+ray*(-logf(1-random(rng))/majorant);
                if(p.y<0 || p.y>top || fabsf(p.x)>width*.5f || fabsf(p.z)>width*.5f){
                    escaped=true;
                    break;
                }
                if(random(rng)<s.sample(s.density,p))break;
            }
            if(escaped){
                if(j>0)sum.z+=weight*(ray.y>0?.26f+.16f*ray.y:.085f)/(4*pi);
                break;
            }
            weight*=.9996f;
            float event=phase(dot(ray,s.sun))*expf(-s.sample(s.depth,p))*weight;
            if(j==0){sum.x+=event;sum.w+=1;}else sum.y+=event;
            ray=scatter(ray,rng);
            if(j>=192) {
                if(random(rng)<.004f)break;
                weight/=.996f;
            }
        }
    }
    for(int i=16;i;i/=2){
        sum.x+=__shfl_down_sync(0xffffffff,sum.x,i);
        sum.y+=__shfl_down_sync(0xffffffff,sum.y,i);
        sum.z+=__shfl_down_sync(0xffffffff,sum.z,i);
        sum.w+=__shfl_down_sync(0xffffffff,sum.w,i);
    }
    if((threadIdx.x&31)==0){
        float4 *q=out+x+side*y;
        atomicAdd(&q->x,sum.x/paths); atomicAdd(&q->y,sum.y/paths);
        atomicAdd(&q->z,sum.z/paths); atomicAdd(&q->w,sum.w/paths);
    }
}

template <class T>
cudaTextureObject_t grid(T *pixels, cudaMemcpyKind kind){
    cudaArray_t array;
    auto desc=cudaCreateChannelDesc<T>();
    cudaExtent ext=make_cudaExtent(N,N,H);
    CUDA(cudaMalloc3DArray(&array,&desc,ext));
    cudaMemcpy3DParms p{};
    p.srcPtr=make_cudaPitchedPtr(pixels,N*sizeof(T),N,N);
    p.dstArray=array; p.extent=ext; p.kind=kind;
    CUDA(cudaMemcpy3D(&p));
    cudaResourceDesc r{};
    r.resType=cudaResourceTypeArray; r.res.array.array=array;
    cudaTextureDesc td{};
    td.filterMode=cudaFilterModeLinear;
    td.normalizedCoords=1;
    td.readMode=sizeof(T)==1?cudaReadModeNormalizedFloat:cudaReadModeElementType;
    for(int i=0;i<3;i++)td.addressMode[i]=cudaAddressModeBorder;
    cudaTextureObject_t tex;
    CUDA(cudaCreateTextureObject(&tex,&r,&td,nullptr));
    return tex;
}

int main(int argc,char **argv) {
    if(argc!=10){fprintf(stderr,"trace grid.u8 out.f32 side paths azimuth elevation tilt height sensor\n");return 1;}
    std::vector<unsigned char> field(N*N*H);
    FILE *f=fopen(argv[1],"rb");
    if(!f || fread(field.data(),1,field.size(),f)!=field.size())return 2;
    fclose(f);
    int side=atoi(argv[3]), paths=atoi(argv[4]);
    float az=atof(argv[5])*pi/180, el=atof(argv[6])*pi/180;
    Scene s={grid(field.data(),cudaMemcpyHostToDevice),0,{sinf(az)*cosf(el),sinf(el),cosf(az)*cosf(el)}};
    float *tau;
    CUDA(cudaMalloc(&tau,N*N*H*sizeof(float)));
    sunlight<<<N*N*H/256,256>>>(s,tau);
    CUDA(cudaGetLastError());
    s.depth=grid(tau,cudaMemcpyDeviceToDevice);
    float4 *result;
    size_t bytes=side*side*sizeof(float4);
    CUDA(cudaMalloc(&result,bytes));CUDA(cudaMemset(result,0,bytes));
    trace<<<dim3(side,side),128>>>(s,side,atof(argv[7])*pi/180,atof(argv[8]),atof(argv[9]),paths,result);
    CUDA(cudaGetLastError());
    std::vector<float4> image(side*side);
    CUDA(cudaMemcpy(image.data(),result,bytes,cudaMemcpyDeviceToHost));
    f=fopen(argv[2],"wb");
    if(!f || fwrite(image.data(),1,bytes,f)!=bytes)return 3;
    return fclose(f);
}
