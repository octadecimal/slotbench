# The trial's player and simulation

The source that produced the player and particle figures in [results.md](results.md), copied from the owner's laptop on Dec 26, 2026. It is trial code: read it for the method, and do not copy it into the product. The foundation plan says what the product's own version must do.

## `rig-pose.mjs`

```js
const radians=Math.PI/180;
function local(x,y,theta,sx=1,sy=1) {
  const cos=Math.cos(theta*radians), sin=Math.sin(theta*radians);
  return [cos*sx,sin*sx,-sin*sy,cos*sy,x,y];
}
export function apply([a,b,c,d,x,y],px,py) {
  return [a*px+c*py+x,b*px+d*py+y];
}
function compose(parent,child) {
  const [a,b,c,d] = parent;
  const [e,f,g,h,x,y] = child;
  return [a*e+c*f,b*e+d*f,a*g+c*h,b*g+d*h,...apply(parent,x,y)];
}

export function sample(clip, t, bones) {
  const right = clip.frames.findIndex(frame => frame.at >= t);
  const a = clip.frames[Math.max(0,right-1)];
  const b = clip.frames[right];
  const f = a === b ? 0 : (t-a.at)/(b.at-a.at);
  const eased = f*f*(3-2*f);
  const blend = (start,end) => start+(end-start)*eased;
  const [dx,dy,angle,sx,sy] = a.root.map((start,i)=>blend(start,b.root[i]));
  const poses = {};
  for (const [name,parent,x,y] of bones) {
    if (!parent) {
      poses[name] = local(x+dx,y+dy,angle,sx,sy);
      continue;
    }
    const [,,px,py] = bones.find(bone=>bone[0]===parent);
    poses[name] = compose(poses[parent],local(x-px,y-py,blend(a.angles[name]??0,b.angles[name]??0)));
  }
  return poses;
}


```

## `rig-mesh.mjs`

```js
export const size = 768;
const step = 16;

export function silhouette(alpha) {
  const vertexIds = new Map();
  const coords = [];
  const indices = [];
  function vertex(x,y) {
    const key = y*(size+1)+x;
    if (!vertexIds.has(key)) {
      vertexIds.set(key,coords.length/2);
      coords.push(x,y);
    }
    return vertexIds.get(key);
  }
  for (let y=0; y<size; y+=step) {
    for (let x=0; x<size; x+=step) {
      let covered = false;
      for (let py=y; py<y+step && !covered; py++) {
        for (let px=x; px<x+step; px++) {
          if (alpha[4*(py*size+px)+3] > 0) {
            covered = true;
            break;
          }
        }
      }
      if (!covered) continue;
      const a=vertex(x,y), b=vertex(x+step,y), c=vertex(x,y+step), d=vertex(x+step,y+step);
      indices.push(a,b,c,b,d,c);
    }
  }
  return {coords,indices};
}

function segmentDistance(x,y,sx,sy,ex,ey) {
  const dx=ex-sx, dy=ey-sy;
  const projection=Math.min(1,Math.max(0,((x-sx)*dx+(y-sy)*dy)/(dx*dx+dy*dy || 1)));
  return Math.hypot(x-sx-projection*dx,y-sy-projection*dy);
}

export function rigMesh(alpha,rig,boneNames,shape=silhouette(alpha)) {
  const {coords,indices}=shape;
  const eligible = rig.bones.filter(([name]) => boneNames.includes(name));
  const weights = [];
  for (let index=0; index<coords.length; index+=2) {
    const distances = eligible.map(([name,,x,y]) => segmentDistance(coords[index],coords[index+1],x,y,...rig.tips[name]));
    const nearest = Math.min(...distances);
    const weightsAtVertex = distances.map(distance => Math.exp(-(distance*distance-nearest*nearest)/(51*51)));
    const total = weightsAtVertex.reduce((sum,weight) => sum+weight,0);
    weights.push(weightsAtVertex.map(weight => weight/total));
  }
  if (!coords.length || weights.some(row => Math.abs(row.reduce((a,b)=>a+b,0)-1)>1e-6)) {
    throw Error('Invalid silhouette or skinning weights');
  }
  return {coords,indices,weights,eligible};
}



```

## `part-geodesic.mjs`

```js
const S=768;
export const step=4;
const dim=S/step,length=dim*dim;
const xy=i=>[i%dim,Math.floor(i/dim)];
const pixel=i=>xy(i).map(v=>v*step+step/2);
const index=(x,y)=>y*dim+x;
function neighbors(i) {
  const [x,y]=xy(i), out=[];
  if(x>0)out.push(i-1);
  if(x<dim-1)out.push(i+1);
  if(y>0)out.push(i-dim);
  if(y<dim-1)out.push(i+dim);
  return out;
}
const near=Array.from({length},(_,i)=>neighbors(i));
function nearest(cells,x,y) {
  let best=cells[0],dist=Infinity;
  for(const c of cells){
    const [a,b]=pixel(c), d=(x-a)**2+(y-b)**2;
    if(d<dist){best=c;dist=d;}
  }
  return best;
}
function distances(mask,cells,a,b) {
  const seeds=new Set();
  for(let t=0;t<=1.001;t+=.04) seeds.add(nearest(cells,a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])));
  const queue=[...seeds];
  const d=new Int32Array(length).fill(-1);
  for(const c of queue)d[c]=0;
  for(let j=0;j<queue.length;j++)for(const n of near[queue[j]])if(mask[n]&&d[n]<0){
    d[n]=d[queue[j]]+1;
    queue.push(n);
  }
  return d;
}
export function skin(mesh,mask,cells,points) {
  const [a,b,c]=points;
  const one=distances(mask,cells,a,b),two=distances(mask,cells,b,c);
  return Array.from({length:mesh.coords.length/2},(_,i)=>{
    const x=mesh.coords[i*2],y=mesh.coords[i*2+1];
    let cell=index(Math.min(dim-1,Math.floor(x/step)),Math.min(dim-1,Math.floor(y/step)));
    if(one[cell]<0||two[cell]<0)cell=nearest(cells,x,y);
    const da=one[cell],db=two[cell];
    if(da<0||db<0)return da>=0?1:db>=0?0:.5;
    const span=Math.max(3,Math.hypot(c[0]-a[0],c[1]-a[1])/step*.24);
    return Math.round(10000/(1+Math.exp((da*da-db*db)/(span*span))))/10000;
  });
}

```

## `particles.mjs`

```js
const mix=(a,b,t)=>a+(b-a)*t;
function sample(seed,index,channel){
  let n=(seed^Math.imul(index+1,0x9e3779b1)^Math.imul(channel+1,0x85ebca6b))>>>0;
  n=Math.imul(n^(n>>>16),0x7feb352d);
  n=Math.imul(n^(n>>>15),0x846ca68b);
  return ((n^(n>>>16))>>>0)/4294967296;
}
function ramp(keys,life){
  const index=keys.findIndex(([t])=>t>=life);
  if(index<=0)return keys[index===0?0:keys.length-1][1];
  const [t,a]=keys[index-1], [end,b]=keys[index];
  const f=(life-t)/(end-t);
  if(typeof a==='number')return mix(a,b,f);
  return a.map((color,i)=>Math.round(mix(color,b[i],f)));
}
export function particles(recipe,seed,time){
  const first=recipe.rate?Math.max(0,Math.ceil((time-recipe.life[1])*recipe.rate)):0;
  const last=recipe.burst?recipe.burst-1:Math.floor(Math.min(time,recipe.emitFor)*recipe.rate);
  const out=[];
  for(let i=first;i<=last;i++){
    const birth=recipe.rate?i/recipe.rate:0,age=time-birth;
    const range=(values,channel)=>mix(...values,sample(seed,i,channel));
    const lifetime=range(recipe.life,0);
    if(age<0||age>=lifetime)continue;
    const life=age/lifetime,speed=range(recipe.speed,1),angle=range(recipe.angle,2)*Math.PI/180;
    const drag=recipe.drag,d=drag?-Math.expm1(-drag*age)/drag:age;
    const g=drag?(age-d)/drag:age*age/2;
    const gravity=recipe.gravity;
    const tint=ramp(recipe.tint,life);
    out.push({id:i,x:recipe.origin[0]+(sample(seed,i,5)-.5)*recipe.spread+speed*Math.cos(angle)*d,
      y:recipe.origin[1]+speed*Math.sin(angle)*d+gravity*g,
      spin:range(recipe.spin,3)*age,size:ramp(recipe.size,life)*range([.7,1.3],4),
      alpha:ramp(recipe.alpha,life),tint:(tint[0]<<16)|(tint[1]<<8)|tint[2],
      frame:Math.min(1e9,Math.floor(age*recipe.fps))});
  }
  return out;
}


```

## `own-player.js`

```js
import {Application,Assets,Mesh,MeshGeometry,Container} from 'pixi.js';
import {sample,apply} from './rig-pose.mjs';
export async function ownPlayer(app,rig,asset,atlas){
  const stage=new Container();
  stage.scale.set(.72);
  stage.position.set(768*.14,768*.20);
  app.stage.addChild(stage);
  const layers=await Promise.all(rig.parts.map(async (part,i)=>{
    const texture=await Assets.load(atlas??asset(part.name+'.png'));
    const positions=Float32Array.from(part.coords);
    const uvs=Float32Array.from(part.coords,(n,j)=>atlas?
      (j%2?(n+2)/772:(n+2+i*772)/1544):n/768);
    const geometry=new MeshGeometry({positions,uvs,indices:Uint32Array.from(part.indices)});
    const mesh=new Mesh({texture,geometry});
    const bones=part.bones.map(name=>rig.bones.find(([id])=>id===name));
    return {...part,positions,geometry,bones,mesh};
  }));
  for(const layer of layers)stage.addChild(layer.mesh);
  return {draw(clip,t){
    const poses=sample(rig.clips[clip],t,rig.bones);
    for(const {coords,weights,positions,geometry,bones} of layers){
      for(let i=0;i<coords.length;i+=2){
        let x=0,y=0;
        for(let j=0;j<bones.length;j++){
          const [name,,bx,by]=bones[j];
          const [px,py]=apply(poses[name],coords[i]-bx,coords[i+1]-by);
          x+=px*weights[i/2][j];y+=py*weights[i/2][j];
        }
        positions[i]=x;positions[i+1]=y;
      }
      geometry.getBuffer('aPosition').update();
    }
    app.render();
  },destroy(){stage.destroy({children:true});}};
}
export async function openOwn(holder,rig,asset,atlas){
  const app=new Application();
  await app.init({width:768,height:768,resolution:.5,antialias:true,backgroundAlpha:0,autoStart:false,preference:'webgl'});
  holder.append(app.canvas);
  const player=await ownPlayer(app,rig,asset,atlas);
  return {...player,canvas:app.canvas,close(){app.destroy({removeView:true},{children:true});}};
}



```

