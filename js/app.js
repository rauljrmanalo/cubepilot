/* =====================================================================
   CubePilot — scan a real cube with the webcam, solve it with Kociemba
   (cubejs, in js/vendor/), and follow the solution on an animated 3D cube.
   Everything runs locally in the browser, no server round-trips.
   ===================================================================== */
'use strict';
const $ = id => document.getElementById(id);

/* ---------- solver init ----------
   Building the move/pruning tables takes a second or two of synchronous
   work, so it's kicked off after a short setTimeout instead of at parse
   time -- that lets the browser paint the page first instead of showing
   a frozen tab while the tables build. */
let solverReady = false;
setTimeout(() => {
  Cube.initSolver();
  solverReady = true;
  setPill('solver ready', true);
}, 60);
function setPill(t, ok){ const p=$('statusPill'); p.textContent=t; p.classList.toggle('ok',!!ok); }

/* ---------- theme toggle ---------- */
(function initTheme(){
  const btn = $('themeToggle');
  const apply = theme => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cubepilot-theme', theme);
    btn.textContent = theme === 'dark' ? '🌙' : '☀️';
  };
  apply(document.documentElement.getAttribute('data-theme') || 'light');
  btn.addEventListener('click', () => {
    apply(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
})();

/* ---------- capture plan ----------
   Facelet string order is U R F D L B (9 each). We scan in a hand-friendly
   order and write into the right slot. With the grips below, the camera sees
   each face exactly in facelet order 1..9, row-major, top-left first. */
const PLAN = [
  { slot:18, key:'F', instr:'<b>GREEN</b> center faces the camera',  sub:'Hold with the WHITE center on top. This is your home grip.' },
  { slot:9,  key:'R', instr:'<b>RED</b> center faces the camera',    sub:'Spin the cube left (keep WHITE on top).' },
  { slot:45, key:'B', instr:'<b>BLUE</b> center faces the camera',   sub:'Keep spinning the same way (WHITE stays on top).' },
  { slot:36, key:'L', instr:'<b>ORANGE</b> center faces the camera', sub:'One more spin (WHITE stays on top).' },
  { slot:0,  key:'U', instr:'<b>WHITE</b> center faces the camera',  sub:'Back to home grip, then tilt the cube back so GREEN points at the floor.' },
  { slot:27, key:'D', instr:'<b>YELLOW</b> center faces the camera', sub:'From home grip, tilt forward so GREEN points at the ceiling.' },
];
const KEYCOLOR = { U:'#F2F4F6', R:'#E5484D', F:'#37C871', D:'#F7D344', L:'#F5872B', B:'#3B82F6' };
const KEYNAME  = { U:'white', R:'red', F:'green', D:'yellow', L:'orange', B:'blue' };

const samples = new Array(54).fill(null);   // raw [r,g,b] per facelet
let stickers  = new Array(54).fill(null);   // classified face letters
let scanIdx = 0;

/* ---------- camera + guide overlay ---------- */
const video=$('video'), cam=$('camCanvas'), cctx=cam.getContext('2d');
let stream=null, rafId=null;

$('btnCam').onclick = async () => {
  try{
    stream = await navigator.mediaDevices.getUserMedia({ video:{ width:960, height:720 } });
    video.srcObject = stream; await video.play();
    $('btnCam').style.display='none';
    $('btnCapture').style.display='inline-block';
    $('camHint').textContent='Fill the square with the face, then press Capture';
    setPill(solverReady ? 'solver ready' : 'loading solver…', solverReady);
    loop();
  }catch(e){
    $('camHint').textContent='Camera blocked — allow access and try again (needs localhost or https)';
  }
};

// The square guide overlay: centered, 62% of the shorter camera dimension.
function guideRect(){
  const s = Math.min(cam.width, cam.height)*0.62;
  return { x:(cam.width-s)/2, y:(cam.height-s)/2, s };
}
// Pixel center of guide cell (row r, col c), 0-indexed.
function cellCenter(r,c){
  const g=guideRect();
  return { x: g.x + g.s*(c+0.5)/3, y: g.y + g.s*(r+0.5)/3 };
}
function loop(){
  cctx.drawImage(video,0,0,cam.width,cam.height);
  const g=guideRect();
  // dim everything outside the guide square so the player's eye goes
  // straight to the 3x3 area that's actually being read
  cctx.fillStyle='rgba(6,10,14,.55)';
  cctx.beginPath(); cctx.rect(0,0,cam.width,cam.height); cctx.rect(g.x,g.y,g.s,g.s);
  cctx.fill('evenodd');
  // grid lines over the guide square
  cctx.strokeStyle='rgba(232,237,242,.85)'; cctx.lineWidth=2;
  for(let i=0;i<=3;i++){
    cctx.beginPath(); cctx.moveTo(g.x+g.s*i/3,g.y); cctx.lineTo(g.x+g.s*i/3,g.y+g.s); cctx.stroke();
    cctx.beginPath(); cctx.moveTo(g.x,g.y+g.s*i/3); cctx.lineTo(g.x+g.s,g.y+g.s*i/3); cctx.stroke();
  }
  // Live preview dots showing exactly what colour each cell would read
  // right now. Resampling on every frame is wasted work (nothing changes
  // that fast to the eye), so only refresh every 5th frame.
  frameN++;
  if(frameN%5===0||!dotCache) dotCache=Array.from({length:9},(_,i)=>sampleCell((i/3)|0,i%3));
  for(let r=0;r<3;r++)for(let c=0;c<3;c++){
    const p=cellCenter(r,c), col=dotCache[r*3+c];
    cctx.beginPath(); cctx.arc(p.x,p.y,10,0,7);
    cctx.fillStyle=`rgb(${col[0]|0},${col[1]|0},${col[2]|0})`; cctx.fill();
    cctx.strokeStyle='rgba(0,0,0,.5)'; cctx.lineWidth=2; cctx.stroke();
  }
  rafId=requestAnimationFrame(loop);
}
let frameN=0, dotCache=null;
// Average pixel colour in a small square around (x,y).
function sampleAt(x,y){
  const R=7, d=cctx.getImageData(x-R,y-R,R*2,R*2).data;
  let r=0,g=0,b=0,n=0;
  for(let i=0;i<d.length;i+=4){ r+=d[i];g+=d[i+1];b+=d[i+2];n++; }
  return [r/n,g/n,b/n];
}
/* Real cubes have black (or very dark) plastic between the stickers, and
   a badly-lit or tilted cube can put that plastic anywhere inside a cell.
   So each cell is probed at 9 spots; near-black spots (mx<=60, almost
   certainly plastic, not sticker) are thrown away, and the rest are
   averaged. If fewer than 3 spots come back non-black (cell mostly
   plastic, e.g. a corner sticker viewed at an angle), fall back to
   whichever single spot looked most like a lit-up colour -- brightest
   and most saturated wins, since that beats picking a stray dark pixel. */
function sampleCell(r,c){
  const g=guideRect(), x0=g.x+g.s*c/3, y0=g.y+g.s*r/3, cs=g.s/3;
  const offs=[0.24,0.5,0.76];
  let best=null,bestScore=-1,acc=[0,0,0],n=0;
  for(const fy of offs)for(const fx of offs){
    const p=sampleAt(x0+cs*fx,y0+cs*fy);
    const mx=Math.max(p[0],p[1],p[2]), mn=Math.min(p[0],p[1],p[2]);
    const score=mx+(mx-mn)*1.5;                 // bright + saturated beats dark plastic
    if(score>bestScore){bestScore=score;best=p;}
    if(mx>60){acc[0]+=p[0];acc[1]+=p[1];acc[2]+=p[2];n++;}   // skip near-black samples
  }
  return n>=3 ? [acc[0]/n,acc[1]/n,acc[2]/n] : best;
}
// Sample all 9 cells from the RAW frame (not the dimmed/gridded overlay
// canvas the player sees), called once per face when they hit Capture.
function captureSamples(){
  cctx.drawImage(video,0,0,cam.width,cam.height);  // clean frame, no overlay
  const out=[];
  for(let r=0;r<3;r++)for(let c=0;c<3;c++) out.push(sampleCell(r,c));
  dotCache=null; // force the live overlay to resample next frame
  return out;
}

/* ---------- scan flow ---------- */
function renderScanUI(){
  $('faceNum').textContent = scanIdx+1;
  $('faceInstr').innerHTML = PLAN[scanIdx].instr;
  $('faceSub').textContent = PLAN[scanIdx].sub;
  $('dots').innerHTML = PLAN.map((_,i)=>`<span class="${i<scanIdx?'done':i===scanIdx?'now':''}"></span>`).join('');
  $('btnRedo').style.display = scanIdx>0 ? 'inline-block' : 'none';
}
$('btnCapture').onclick = () => {
  const nine = captureSamples();
  const slot = PLAN[scanIdx].slot;
  for(let i=0;i<9;i++) samples[slot+i]=nine[i];
  scanIdx++;
  if(scanIdx < PLAN.length){ renderScanUI(); return; }
  stopCamera(); classify(); showStep('stepReview'); renderNet();
};
$('btnRedo').onclick = () => { if(scanIdx>0){ scanIdx--; renderScanUI(); } };
function stopCamera(){ if(rafId)cancelAnimationFrame(rafId); if(stream)stream.getTracks().forEach(t=>t.stop()); stream=null; }
renderScanUI();

/* ---------- colour classification ----------
   The six captured CENTERS are ground truth for this cube + this lighting.
   Every sticker is matched to the nearest center in a chroma-weighted space
   (chromaticity is lighting-robust; brightness helps split white/yellow). */
// Convert [r,g,b] to a lighting-robust "feature": normalized red and green
// ratios (chromaticity -- stays put as ambient brightness/white-balance
// shifts) plus overall brightness (needed to tell white from yellow, which
// have similar chromaticity but very different lightness).
function feat([r,g,b]){ const s=r+g+b+1e-6; return [r/s, g/s, (r+g+b)/765]; }
function classify(){
  const refs = PLAN.map(p => ({ key:p.key, f:feat(samples[p.slot+4]) }));
  stickers = samples.map(rgb=>{
    const f=feat(rgb); let best=null, bd=1e9;
    for(const R of refs){
      // weight chromaticity (colour) 6x harder than brightness, since
      // brightness varies a lot with camera angle/lighting across a face
      // but chromaticity barely moves for the same sticker colour
      const d = 6*(f[0]-R.f[0])**2 + 6*(f[1]-R.f[1])**2 + (f[2]-R.f[2])**2;
      if(d<bd){bd=d;best=R.key;}
    }
    return best;
  });
  for(const p of PLAN) stickers[p.slot+4]=p.key;   // centers are fixed by definition
}

/* ---------- review net ---------- */
const NETPOS = { U:[2,1], L:[1,2], F:[2,2], R:[3,2], B:[4,2], D:[2,3] };
const CYCLE = ['U','R','F','D','L','B'];
function renderNet(){
  const net=$('net'); net.innerHTML='';
  for(let row=1;row<=3;row++)for(let col=1;col<=4;col++){
    const face = Object.keys(NETPOS).find(k=>NETPOS[k][0]===col&&NETPOS[k][1]===row);
    const cell=document.createElement('div');
    cell.style.gridColumn=col; cell.style.gridRow=row;
    if(!face){ cell.className='slot'; net.appendChild(cell); continue; }
    cell.className='facegrid';
    const base = {U:0,R:9,F:18,D:27,L:36,B:45}[face];
    for(let i=0;i<9;i++){
      const st=document.createElement('div');
      const idx=base+i;
      st.style.background = KEYCOLOR[stickers[idx]];
      if(i===4) st.classList.add('center');
      else st.onclick = () => {
        stickers[idx] = CYCLE[(CYCLE.indexOf(stickers[idx])+1)%6];
        st.style.background = KEYCOLOR[stickers[idx]];
        setReviewMsg('Tap any sticker to cycle its colour. Centers (marked ◎) define each face.');
      };
      cell.appendChild(st);
    }
    net.appendChild(cell);
  }
}
function setReviewMsg(t,err){ const m=$('reviewMsg'); m.textContent=t; m.classList.toggle('err',!!err); }
$('btnRescan').onclick = () => { scanIdx=0; renderScanUI(); showStep('stepScan'); $('btnCam').style.display='inline-block'; $('btnCapture').style.display='none'; };

/* ---------- validate + solve ---------- */
let solution=[], moveIdx=0, viewCube=null;
$('btnSolve').onclick = () => {
  // 1) nine of each colour
  const counts={}; stickers.forEach(k=>counts[k]=(counts[k]||0)+1);
  for(const k of CYCLE) if(counts[k]!==9)
    return setReviewMsg(`Colour check failed: ${KEYNAME[k]} appears ${counts[k]||0} times (needs exactly 9). Tap stickers to fix.`, true);
  // 2) the 54 stickers must describe a real, physically assemblable cube
  //    (not just "9 of each colour" -- e.g. a corner could still be
  //    impossible to twist into the position it was read in)
  const scanState = stickers.join('');
  let c;
  try { c = Cube.fromString(scanState); } catch(e){ return setReviewMsg('That arrangement isn’t a possible cube — a sticker is misread. Tap to fix and try again.', true); }
  if (c.asString() !== scanState)
    return setReviewMsg('That arrangement isn’t a possible cube — one or two stickers are misread. Compare with your cube and fix them.', true);
  if (!solverReady) return setReviewMsg('Solver is still warming up — try again in a second.', true);
  if (c.isSolved()){ setReviewMsg('This cube is already solved! 🎉'); return; }
  const sol = c.solve();
  if (!sol) return setReviewMsg('No solution found — a sticker is likely misread. Fix and retry.', true);
  solution = sol.trim().split(/\s+/);
  moveIdx = 0;
  viewCube = Cube.fromString(scanState);
  showStep('stepSolve');
  initThree(); applyState(viewCube.asString()); renderMoveUI();
};

/* ---------- 3D cube (Three.js) ---------- */
let scene, cameraP, renderer, cubeGroup, cubies=[], animating=false, faceletDefs=[];
const BASE=0x151B23; // colour for faces that aren't on the outside (inner plastic)
/* Maps each of the 54 facelet-string positions (U R F D L B, 9 each,
   row-major) to the little cube ("cubie") that shows it and which of its
   6 box materials (0=+x/R,1=-x/L,2=+y/U,3=-y/D,4=+z/F,5=-z/B, i.e.
   Three.js's default BoxGeometry material order) faces outward. This is
   what applyState() below needs to paint a facelet string onto the 3x3x3
   grid of little cubes actually sitting in the scene. */
function buildFaceletDefs(){
  const d=[];
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x:c-1,y: 1,z:r-1,mat:2}); // U
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x: 1,y:1-r,z:1-c,mat:0}); // R
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x:c-1,y:1-r,z: 1,mat:4}); // F
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x:c-1,y:-1,z:1-r,mat:3}); // D
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x:-1,y:1-r,z:c-1,mat:1}); // L
  for(let r=0;r<3;r++)for(let c=0;c<3;c++)d.push({x:1-c,y:1-r,z:-1,mat:5}); // B
  return d;
}
function initThree(){
  if(renderer) return;
  faceletDefs=buildFaceletDefs();
  const canvas=$('three');
  renderer=new THREE.WebGLRenderer({canvas, antialias:true});
  scene=new THREE.Scene(); scene.background=new THREE.Color(0x0F161E);
  cameraP=new THREE.PerspectiveCamera(32, 4/3, 0.1, 100);
  cameraP.position.set(4.6,4.2,6.4); cameraP.lookAt(0,0,0);
  scene.add(new THREE.AmbientLight(0xffffff,0.75));
  const dl=new THREE.DirectionalLight(0xffffff,0.55); dl.position.set(5,8,6); scene.add(dl);
  cubeGroup=new THREE.Group(); scene.add(cubeGroup);
  const geo=new THREE.BoxGeometry(0.94,0.94,0.94);
  for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
    const mats=Array.from({length:6},()=>new THREE.MeshLambertMaterial({color:BASE}));
    const m=new THREE.Mesh(geo,mats);
    m.position.set(x,y,z); m.userData.home={x,y,z};
    cubeGroup.add(m); cubies.push(m);
  }
  cubeGroup.rotation.set(0.32,-0.55,0);
  // drag to orbit the whole cube
  let drag=false,px=0,py=0;
  canvas.addEventListener('pointerdown',e=>{drag=true;px=e.clientX;py=e.clientY;canvas.setPointerCapture(e.pointerId);});
  canvas.addEventListener('pointermove',e=>{ if(!drag)return;
    cubeGroup.rotation.y += (e.clientX-px)*0.008;
    cubeGroup.rotation.x = Math.max(-1.2,Math.min(1.2,cubeGroup.rotation.x+(e.clientY-py)*0.008));
    px=e.clientX;py=e.clientY;});
  canvas.addEventListener('pointerup',()=>drag=false);
  resize3(); window.addEventListener('resize',resize3);
  (function tick(){ renderer.render(scene,cameraP); requestAnimationFrame(tick); })();
}
function resize3(){
  const c=$('three'), w=c.clientWidth, h=c.clientWidth*0.75;
  renderer.setSize(w,h,false); renderer.setPixelRatio(Math.min(devicePixelRatio,2));
  cameraP.aspect=w/h; cameraP.updateProjectionMatrix();
}
function cubieAt(x,y,z){ return cubies.find(m=>m.userData.home.x===x&&m.userData.home.y===y&&m.userData.home.z===z); }
function applyState(str){
  for(const m of cubies){
    m.position.set(m.userData.home.x,m.userData.home.y,m.userData.home.z);
    m.quaternion.identity();
    m.material.forEach(mt=>mt.color.setHex(BASE));
  }
  for(let i=0;i<54;i++){
    const d=faceletDefs[i];
    cubieAt(d.x,d.y,d.z).material[d.mat].color.set(KEYCOLOR[str[i]]);
  }
}

/* ---------- move animation ---------- */
// Per-face rotation axis (ax), which coordinate identifies "this cubie is
// in that face's layer" (c/v), and the turn direction a clockwise (as
// looking at that face) turn corresponds to on that axis (s).
const MOVEDEF={ R:{ax:new THREE.Vector3(1,0,0),c:'x',v: 1,s:-1}, L:{ax:new THREE.Vector3(1,0,0),c:'x',v:-1,s: 1},
                U:{ax:new THREE.Vector3(0,1,0),c:'y',v: 1,s:-1}, D:{ax:new THREE.Vector3(0,1,0),c:'y',v:-1,s: 1},
                F:{ax:new THREE.Vector3(0,0,1),c:'z',v: 1,s:-1}, B:{ax:new THREE.Vector3(0,0,1),c:'z',v:-1,s: 1} };
function animateMove(move, done){
  const def=MOVEDEF[move[0]];
  const suffix=move.slice(1);
  // quarter turn by default, reversed for ', doubled for 2
  const total = def.s * (Math.PI/2) * (suffix==="'"?-1:1) * (suffix==='2'?2:1);
  const layer = cubies.filter(m=>Math.round(m.position[def.c])===def.v);
  const dur = suffix==='2'?520:340; const t0=performance.now();
  animating=true; let last=0;
  (function step(now){
    const t=Math.min(1,(now-t0)/dur), e=t<0.5?2*t*t:1-((-2*t+2)**2)/2; // easeInOutQuad
    // rotate by just the delta since last frame (not the full angle each
    // time), since position/quaternion already carry the earlier frames
    const ang=total*e, dAng=ang-last; last=ang;
    const q=new THREE.Quaternion().setFromAxisAngle(def.ax,dAng);
    for(const m of layer){ m.position.applyAxisAngle(def.ax,dAng); m.quaternion.premultiply(q); }
    if(t<1) requestAnimationFrame(step);
    else { animating=false; done(); }
  })(t0);
}

/* ---------- guided-solve UI ---------- */
const FACEWORD={R:'Right face',L:'Left face',U:'Top face',D:'Bottom face',F:'Front face',B:'Back face'};
const TURNWORD={'':'clockwise ¼ turn',"'":'counter-clockwise ¼ turn','2':'half turn (180°)'};
const invert=mv=>mv.endsWith('2')?mv:mv.endsWith("'")?mv[0]:mv+"'";
function renderMoveUI(){
  const done = moveIdx>=solution.length;
  $('moveNow').textContent = done ? '✓' : solution[moveIdx];
  $('moveDesc').textContent = done ? 'All moves done — cube solved' : `${FACEWORD[solution[moveIdx][0]]} — ${TURNWORD[solution[moveIdx].slice(1)]}`;
  $('moveCount').textContent = `move ${Math.min(moveIdx+1,solution.length)} / ${solution.length}`;
  $('chips').innerHTML = solution.map((m,i)=>`<span class="chip ${i<moveIdx?'done':i===moveIdx?'now':''}">${m}</span>`).join('');
  $('doneCard').style.display = done?'block':'none';
  $('btnPrev').disabled = moveIdx===0;
  $('btnNext').disabled = done;
}
$('btnNext').onclick=()=>{ if(animating||moveIdx>=solution.length)return;
  const mv=solution[moveIdx];
  animateMove(mv,()=>{ viewCube.move(mv); applyState(viewCube.asString()); moveIdx++; renderMoveUI(); });
};
$('btnPrev').onclick=()=>{ if(animating||moveIdx===0)return;
  const mv=invert(solution[moveIdx-1]);
  animateMove(mv,()=>{ viewCube.move(mv); applyState(viewCube.asString()); moveIdx--; renderMoveUI(); });
};
$('btnRestart').onclick=()=>location.reload();

/* ---------- step switcher ---------- */
function showStep(id){ document.querySelectorAll('.step').forEach(s=>s.classList.toggle('active',s.id===id)); }
