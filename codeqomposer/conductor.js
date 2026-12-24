// ExtraHighEffort Labs · Effort the Conductor · case and glove paths shared with EffortKit.
(function(){
'use strict';
const Path2D=window.Path2D;
const C={ink:'#151412',paper:'#fff9e9',white:'#fffdf6',yellow:'#ffda42',orange:'#f59a32',amber:'#d4851b',pink:'#ffa9d6',hot:'#ff7d99',red:'#e54253',
  lilac:'#b9abff',purple:'#895cfa',grape:'#6846cd',mint:'#88ddb7',green:'#62dba1',sky:'#98e4ff',blush:'#ffa8d5'};
const clamp=(v,a=0,b=1)=>v<a?a:v>b?b:v, lerp=(a,b,u)=>a+(b-a)*u, TAU=Math.PI*2, D=Math.PI/180;
const P=s=>new Path2D(s);
const STAR=P('M20 0v40M0 20h40M6 6l28 28M6 34 34 6'), GLINT=P('M0-34Q3-3 25 0Q3 3 0 34Q-4 3-25 0Q-3-3 0-34Z');
function glint(c,x,y,s,fill=C.yellow,rot=0){if(s<=.01)return;c.save();c.translate(x,y);c.rotate(rot);c.scale(s,s);c.fillStyle=fill;c.strokeStyle=C.ink;c.lineWidth=5;c.lineJoin='round';c.fill(GLINT);c.stroke(GLINT);c.restore()}
/** The site's stamped coin, face on, so it can roll. */
function coin(c,x,y,r,rot=0,o={}){
  c.save();c.translate(x,y);c.scale((o.sx??1)*r/36,(o.sy??1)*r/36);
  const face=o.face??C.yellow,edge=o.edge??C.orange;
  c.strokeStyle=C.ink;c.lineWidth=(o.lw??6)*36/r;c.lineJoin='round';
  c.beginPath();c.arc(-3.4,3.4,36,0,TAU);c.fillStyle=edge;c.fill();c.stroke();
  c.beginPath();c.arc(0,0,36,0,TAU);c.fillStyle=face;c.fill();c.stroke();
  c.beginPath();c.arc(0,0,27.5,0,TAU);c.strokeStyle=o.ringc??C.amber;c.lineWidth=2.6;c.stroke();
  c.save();c.rotate(rot);
  {c.scale(.8,.8);c.translate(-20,-20);c.strokeStyle=C.ink;c.lineWidth=6;c.lineCap='butt';c.stroke(STAR)}
  c.restore();
  c.beginPath();c.arc(0,0,31.5,Math.PI*1.06,Math.PI*1.42);c.strokeStyle=C.paper;c.lineWidth=3.6;c.lineCap='round';c.stroke();
  c.restore();
}
const BX=261,BY=303,LW=5.6,K=1/.65; // K converts the 240-box art to case units.
const A={
  body:P('M127 105Q127 79 154 77L307 66Q324 64 345 78L383 103L350 288L185 303L136 280Q125 275 125 255Z'),
  side:P('M127 105Q127 100 129 95L186 120V301L136 280Q125 275 125 255Z'),
  seam:P('M128 96L181 113'),vents:P('M141 134v46m12-41v46m12-41v46'),
  cheeks:P('M226 203l-6 10m17-10-6 10m124-10-6 10m17-10-6 10'),slot:P('M301 277h69'),
  shoe1:P('M-24-10Q-21-27-8-24L12-21Q25-53 56-51Q96-48 91 20L-22 23Q-31 16-24-10Z'),shoe2:P('M43 19Q43-41 67-48Q97-40 91 20Z'),
  shoe3:P('M-27-19Q-10-35 8-23L4 6Q-16 10-28 1Z'),shoe4:P('M19-25l13 9m-4-19 12 8'),
  open:P('M-21-3Q-41 7-32 33Q-25 44-15 39Q-4 49 5 40Q28 44 23 18Q44 28 38 10Q35-4 19-4Z'),openL:P('M-15 39l-3-13M5 40V27'),
  thumb:P('M-19-7Q-42-33-19-52Q-8-63-10-87Q-7-104 7-93Q22-82 12-56H34Q52-54 43-39Q52-30 41-22Q45-7 25-7Z'),thumbL:P('M43-39H26m15 17H27M12-56Q4-45 1-32'),
  point:P('M20-22Q17-41 31-41Q43-40 45-26L84-25Q99-24 99-13Q99-2 84-2L56-2Q66 2 62 12Q60 17 53 17Q60 23 55 31Q51 36 44 34Q43 43 33 43Q14 43 6 24V-16Q12-23 20-22Z'),pointL:P('M45-26Q46-14 36-12M56-2H42M53 17L40 14M44 34L34 29'),
  type:P('M55 195Q44 175 67 169Q90 156 104 183Q114 201 96 200Q90 209 79 203Q65 211 55 195Z'),typeL:P('M79 203l-4-11m21 8-5-11'),
  grip:P('M137 331Q144 311 174 310L194 314Q207 319 203 332Q218 336 211 351Q219 365 205 372Q206 387 188 388L154 384Q137 381 136 366Z'),
  gripL:P('M202 332L181 329M210 351L185 348M205 372L183 369'),gripT:P('M143 341Q177 320 181 329Q186 340 167 352'),
  hold:P('M108 231Q80 235 76 221Q65 213 73 203Q68 191 80 189Q81 176 95 181Q111 185 116 201L120 222Z'),holdL:P('M80 189l11 5m-18 9 12 4m-9 14 9-1'),
  pinch:P('M178 150Q186 139 198 144Q213 143 216 158Q219 171 205 177Q193 181 184 172Q174 164 178 150Z'),pinchL:P('M182 157l13 3m-11 6 11 2'),
  keyTop:P('M23 222l13-29h168l13 29v10H23Z'),keyL:P('M24 222h192M43 214l4-9m146 0 4 9m-103-1h52m-33-12h14M61 213h7m104 0h7'),
  calc:P('M34 225l13-41h104l13 41v9H34Z'),calcL:P('M34 225h130'),calcS:P('M56 189h86l3 10H53Z'),
  calcKeys:['M53 204h17l-1.5 6H51Z','M76 204h17v6H75Z','M99 204h17l1 6H99Z','M49 214h18.5l-1.5 7H47Z','M74 214h19v7H73Z','M99 214h18.5l1 7H99Z'].map(P),calcBig:P('M123 204h17.5l5.5 17h-21Z'),
};
const DOTS=(()=>{const p=new Path2D();for(let y=91;y<305;y+=7)for(let x=121;x<190;x+=7){p.moveTo(x+3.1,y+2);p.arc(x+2,y+2,1.1,0,TAU)}return p})();
const SCREEN=[196,116,182,139,26];

function face(c,o){
  const e=o.eyes||{},gx=clamp(e.gx??0,-1,1)*17,gy=clamp(e.gy??0,-1,1)*15,open=clamp(e.open??1,0,1.3),wide=e.wide??0;
  c.save();c.translate(gx*.35,gy*.3);
  c.strokeStyle=C.blush;c.lineWidth=4;if(o.cheeks!==0)c.stroke(A.cheeks);
  // Mouth: curve>0 smiles, <0 worries, o opens a small round mouth.
  const m=o.mouth||{},cv=m.curve??1,mw=36*(m.w??1),my=211+(m.y??0);c.strokeStyle=C.paper;c.lineWidth=6;c.lineCap='round';
  if((m.o??0)>.02){c.beginPath();c.ellipse(295,my+13,lerp(16,13,m.o)*(m.w??1),lerp(4,16,m.o),0,0,TAU);c.stroke()}
  else if(m.grin){c.beginPath();c.moveTo(295-mw,my);c.quadraticCurveTo(295,my+58*m.grin,295+mw,my);c.closePath();c.fillStyle=C.paper;c.lineJoin='round';c.fill();c.stroke()}
  else{c.beginPath();c.moveTo(295-mw,my+(1-cv)*7);c.quadraticCurveTo(295,my+40*cv+(1-cv)*7,295+mw,my+(1-cv)*7);c.stroke()}
  c.restore();
  c.save();c.translate(gx+(e.tx??0),gy);
  for(const [i,x] of[[0,268],[1,322]]){
    if(e.happy){c.strokeStyle=C.paper;c.lineWidth=8;c.lineCap='round';c.beginPath();c.moveTo(x-15,180);c.quadraticCurveTo(x,146,x+15,180);c.stroke();continue}
    const op=open*((i===0?e.l:e.r)??1),ry=Math.max(2.6,(27+5*wide)*op),rx=11+2.5*wide+(op<.3?2:0);
    c.fillStyle=C.paper;c.beginPath();c.ellipse(x,173+(1-op)*5,rx,ry,0,0,TAU);c.fill();
    if(e.brow){const s=i===0?1:-1;c.fillStyle=C.ink;c.beginPath();c.moveTo(x-24,128);c.lineTo(x+24,128);c.lineTo(x+24,150+s*e.brow*11);c.lineTo(x-24,150-s*e.brow*11);c.closePath();c.fill()}
  }
  c.restore();
}
function drawCase(c,o){
  c.lineJoin='round';c.lineCap='round';c.strokeStyle=C.ink;c.lineWidth=LW;
  c.fillStyle=C.yellow;c.fill(A.body);c.stroke(A.body);
  c.save();c.clip(A.side);c.fillStyle=C.ink;c.fill(DOTS);c.restore();
  c.lineWidth=3;c.stroke(A.seam);c.lineWidth=6;c.stroke(A.vents);
  c.lineWidth=LW;c.fillStyle=C.paper;c.beginPath();c.roundRect(177,98,220,205,26);c.fill();c.stroke();
  c.fillStyle=C.ink;c.beginPath();c.roundRect(...SCREEN);c.fill();c.stroke();
  c.save();c.beginPath();c.roundRect(...SCREEN);c.clip();
  if(o.screen)o.screen(c);else face(c,o);
  c.restore();
  c.fillStyle=o.led??C.green;c.strokeStyle=C.ink;c.lineWidth=LW;c.beginPath();c.arc(206,278,7,0,TAU);c.fill();c.stroke();
  c.lineWidth=9;c.lineCap='round';c.stroke(A.slot);
}
/** Hands. Each is normalised: wrist at the origin, fingers along +x. prop(c) draws under the fingers. */
const HANDS={
  open(c){c.rotate(-90*D);c.translate(0,20);cuff(c,-22,-20,44,18,8);fs(c,A.open,A.openL)},
  thumb(c){c.rotate(90*D);c.translate(0,-12);cuff(c,-25,-7,53,19,8);fs(c,A.thumb,A.thumbL)},
  point(c){cuff(c,-14,-25,22,48,8);fs(c,A.point,A.pointL)},
  type(c){c.scale(K,K);c.translate(-43,-186);c.save();c.translate(49,182);c.rotate(-25*D);cuff(c,-9,-16,19,32,7,LW/K);c.restore();fs(c,A.type,A.typeL,LW/K)},
  grip(c,p){c.translate(-112,-350);p&&p(c);c.save();c.translate(128,350);c.rotate(5*D);cuff(c,-16,-26,31,53,10);c.restore();fs(c,A.grip,A.gripL);c.fillStyle=C.paper;c.fill(A.gripT);c.stroke(A.gripT)},
  hold(c,p){c.scale(-K,K);c.translate(-126,-212);p&&p(c);fs(c,A.hold,A.holdL,LW/K);c.save();c.translate(118,214);c.rotate(-10*D);c.fillStyle=C.hot;c.beginPath();c.roundRect(-7,-17,15,34,6);c.fill();c.stroke();c.restore()},
  pinch(c,p){c.scale(-K,K);c.translate(-206,-162);p&&p(c);fs(c,A.pinch,A.pinchL,LW/K)},
};
function cuff(c,x,y,w,h,r,lw=LW){c.lineWidth=lw;c.strokeStyle=C.ink;c.fillStyle=C.paper;c.beginPath();c.roundRect(x,y,w,h,r);c.fill();c.stroke()}
function fs(c,p,l,lw=LW){c.lineWidth=lw;c.strokeStyle=C.ink;c.fillStyle=C.paper;c.lineJoin='round';c.lineCap='round';c.fill(p);c.stroke(p);c.stroke(l)}
function hose(c,pts,w){c.strokeStyle=C.ink;c.lineWidth=w;c.lineCap='round';c.beginPath();c.moveTo(...pts[0]);c.bezierCurveTo(...pts[1],...pts[2],...pts[3]);c.stroke()}

/**
 * Draw one Effort. (x,y) is the bottom centre of the case, s the scale, rot in degrees, q squash (+ flattens).
 * L/R: {x,y,a,hand,flip,prop,hs,rest,back,out}: wrist position in unrotated case units, a = finger direction in degrees.
 * feet: [[x,y,rot],[x,y,rot]] in the same units, soles on y+31.
 */
function effort(c,p){
  const s=p.s??1,q=p.q??0,rot=(p.rot??0)*D;
  c.save();c.translate(p.x,p.y);c.scale(s,s);
  const sx=1+q*.55,sy=1-q;
  const tf=([x,y])=>{const X=(x-BX)*sx,Y=(y-BY)*sy+(p.lift??0);return[X*Math.cos(rot)-Y*Math.sin(rot),X*Math.sin(rot)+Y*Math.cos(rot)]};
  const arm=(h,left)=>{if(!h)return null;const S=tf(h.sh??(left?[137,216]:[393,211])),W=[h.x,h.y],a=(h.a??0)*D,rest=h.rest??165,d=Math.hypot(W[0]-S[0],W[1]-S[1]),sl=Math.max(0,rest-d);
    const o=(h.out??(left?172:8))*D+rot,k1=.33*d+.75*sl,k2=.3*d+.45*sl;return[S,[S[0]+Math.cos(o)*k1,S[1]+Math.sin(o)*k1],[W[0]-Math.cos(a)*k2,W[1]-Math.sin(a)*k2],W]};
  const hand=h=>{c.save();c.translate(h.x,h.y);c.rotate((h.a??0)*D);c.scale(h.hs??1,(h.flip?-1:1)*(h.hs??1));HANDS[h.hand??'open'](c,h.prop);c.restore()};
  const La=arm(p.L,true),Ra=arm(p.R,false);
  if(p.feet){const hips=[tf([237,284]),tf([299,281])];p.feet.forEach((f,i)=>{const H=hips[i],F=[f[0],f[1]],k=Math.max(20,(F[1]-H[1])*.55);
      hose(c,[H,[H[0]+(f[3]??0),H[1]+k],[F[0]-(f[4]??0),F[1]-k*.55],F],25)});
    p.feet.forEach((f,i)=>{c.save();c.translate(f[0],f[1]);c.scale(i===0?-.8:.8,.8);c.rotate((f[2]??0)*D);c.lineWidth=LW/.8;c.strokeStyle=C.ink;c.lineJoin=c.lineCap='round';c.fillStyle=C.yellow;c.fill(A.shoe1);c.stroke(A.shoe1);c.fillStyle=C.paper;c.fill(A.shoe2);c.stroke(A.shoe2);
      c.beginPath();c.roundRect(-30,15,125,16,7);c.fill();c.stroke();c.fill(A.shoe3);c.stroke(A.shoe3);c.stroke(A.shoe4);c.restore()})}
  if(La&&p.L.back)hose(c,La,23);if(Ra&&p.R.back)hose(c,Ra,23);
  c.save();c.rotate(rot);c.translate(0,p.lift??0);c.scale(sx,sy);c.translate(-BX,-BY);drawCase(c,p);costumeOver(c,p);c.restore();
  p.front&&p.front(c);
  if(La&&!p.L.back)hose(c,La,23);if(Ra&&!p.R.back)hose(c,Ra,23);
  if(p.L)hand(p.L);if(p.R)hand(p.R);
  p.over&&p.over(c);
  c.restore();
}
/** Natural blink track: returns the lid opening at time t. */
function blink(t,times){for(const b of times){const d=t-b;if(d>-.07&&d<.11)return clamp(Math.abs(d)/(d<0?.07:.11),.06,1)}return 1}
function shadow(c,x,y,w,h=.1){c.fillStyle=C.ink;c.beginPath();c.ellipse(x,y,w,w*h,0,0,TAU);c.fill()}
// Effort the Conductor. The case, face and shoes use the Labs family drawing.
const ink=C.ink,pink='#ff8eae',butter='#ffda42',purple='#b9abff',mint='#8de3b6';
function path(c,d,fill,sw=5.6,stroke=ink){
 const p=new Path2D(d);if(fill){c.fillStyle=fill;c.fill(p)}
 if(sw){c.lineCap='round';c.lineJoin='round';c.lineWidth=sw;c.strokeStyle=stroke;c.stroke(p)}
}
function dot(c,x,y,r,col,lw=0){c.beginPath();c.arc(x,y,r,0,TAU);c.fillStyle=col;c.fill();if(lw){c.lineWidth=lw;c.strokeStyle=ink;c.stroke()}}
function plate(c,x,y,w,h,r,col,sw=5){
 c.beginPath();c.roundRect(x,y,w,h,r);c.fillStyle=col;c.fill();c.lineWidth=sw;c.strokeStyle=ink;if(sw)c.stroke()
}
function costumeOver(c,o){
 c.save();c.translate(289,289);c.rotate(-.08+(o.lag||0)*D);
 path(c,'M-86 -4L-54 -15L0 4L53 -12L82 0L62 17L76 23L13 64L-65 28L-48 15Z','#24212a');
 path(c,'M-40 3L0 50L39 3L0 -3Z',C.white,4.2);
 dot(c,0,28,3,ink);
 for(const k of [-1,1]){c.save();c.scale(k,1);
 path(c,'M2 -7Q52 -42 54 -20L57 9Q60 30 37 21L5 6Z',pink);
 path(c,'M10 0L30 -4M10 2L25 8',null,3.4);c.restore()}
 plate(c,-11,-13,24,26,7,butter,5);
 c.restore()
}
function wand(c){
 path(c,'M167 379L183 379L182 322L177 141Q175 120 170 141L164 321Z',C.white,5);
 plate(c,163,311,21,77,8,butter,5);dot(c,174,137,8,butter,4);
}
function tip(t){
 const phase=t*3.2,a=Math.sin(phase),b=Math.sin(phase*2+.6),k=Math.pow(Math.max(0,Math.sin(phase+.6)),4);
 const x=166+10*a,y=-102+18*b+28*k,deg=7+11*a+14*k;
 return {x,y,deg,b,a,k};
}
function maestro(c,t,ox,oy,size=1,gaze=[0,0],joy=false){
 c.save();c.translate(ox,oy);c.scale(size,size);
 const {x,y,deg,b,a,k}=tip(t);
 c.save();c.translate(-2,1);c.rotate(.022*a);
 path(c,'M-95 -68Q-111 21 -184 46L-148 44L-172 72Q-91 69 -36 5L29 24L68 0L167 62L148 39L169 41Q121 23 96 -51Z','#252233',6);
 path(c,'M-146 57Q-100 50 -73 17M126 31L92 5',null,4,'#5c5667');c.restore();
 const rot=-6+2.6*a+3.5*k;
 effort(c,{x:0,y:0,s:1,rot,q:k*.031-.008*b,lift:4*k-6,lag:5*a,feet:[[-70,87,-3,-12,6],[68,87,2,6,-8]],
 L:{x:-187+16*b,y:-80-26*a-14*k,a:-141+14*a,hand:'open',hs:1.14,flip:true,back:true,rest:177},
 R:{x,y,a:deg,hand:'grip',prop:wand,hs:.94,back:true,rest:180},
 eyes:{gx:clamp(.32+.28*a+gaze[0],-1,1),gy:clamp(-.3+.27*b+gaze[1],-1,1),open:blink(t%6,[1.37,3.96,4.21]),happy:joy},
 mouth:joy?{grin:.68}:{curve:.98}});
 c.restore()
}
function windowIcon(c,x,y,col,rot,kind,t,k=1){
 c.save();c.translate(x,y);c.scale(k,k);c.rotate(rot);plate(c,-59,-48,132,101,15,ink,5);
 plate(c,-65,-55,132,101,15,C.paper,5);
 path(c,'M-65 -26V-41Q-65 -55 -50 -55H52Q67 -55 67 -40V-26Z',col,5);
 for(let i=0;i<3;i++)dot(c,-48+14*i,-40,3.4,ink);
 if(kind===0)path(c,'M-21 -8L-41 9L-21 25M22 -8L42 9L22 25M7 -11L-6 28',null,7)
 if(kind===1){path(c,'M-12 -3Q-12 -19 5 -16Q22 -13 13 1Q11 4 4 7Q0 10 0 15',null,8);dot(c,0,29,4.9,ink)}
 if(kind===2)path(c,'M-24 8L-5 25L27 -8',null,9)
 if(kind===3)for(let i=0;i<3;i++)dot(c,24*(i-1),10-7*Math.sin(t*4-i*.9),7,ink)
 c.restore()
}
function art(c,t,F={}){
 const dx=F.x||0,dy=F.y||0,u=Math.sin(t*2),{k}=tip(t)
 c.save();c.lineCap=c.lineJoin='round';
 if(!F.clear){
 c.fillStyle=butter;c.fillRect(-140,-160,1120,900);
 path(c,'M-200 377Q185 482 448 401T1040 409V800H-200Z','#ffadd6',5);
 c.save();c.globalAlpha=.36;
 for(let i=0;i<5;i++)path(c,'M-120 '+(282+i*14)+' q246 -175 544 -58 t530 -111',null,2.7,'#a47218');c.restore();
 }
 c.save();c.translate(dx*16,dy*12);
 windowIcon(c,146+u*6,116+Math.sin(t*2.1)*11,C.sky,-.18+.045*u,0,t,.99);
 windowIcon(c,372+u*14,64+Math.cos(t*2.5)*4,C.pink,.11-.04*u,1,t,.73+.04*k);
 windowIcon(c,748-u*6,343+u*9,mint,.15+.04*u,2,t,.84+.04*k);
 glint(c,279,89,.58+.12*u,C.paper,-.1);glint(c,763,98,.8+.17*u,C.white,.14);
 glint(c,62,293,.8-.14*u,C.paper,.1);glint(c,595,411,.48+.13*u,C.white,-.16);
 coin(c,106,425+12*u,37,t*.42,{sx:Math.cos(t*1.3)*.22+.78,lw:4.2});
 coin(c,752,473-12*u,29,-t*.39,{sx:.9-.1*u,lw:4.4});
 c.restore();
 shadow(c,421,527,226,.096);
 plate(c,245,484,348,47,18,'#9880ee',6);plate(c,241,470,356,38,17,purple,6);
 for(let i=0;i<7;i++)dot(c,271+i*49,489,6,butter,3);
 shadow(c,406,469,147,.07);
 maestro(c,t,399,361,.965,[dx*.64,dy*.5],F.joy||false);
 c.restore()
}


for(const el of document.querySelectorAll('canvas[data-conductor]')){
 const ctx=el.getContext('2d');if(!ctx||!ctx.roundRect)continue;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let targetX=0,targetY=0,x=0,y=0,raf=0,visible=true,paused=false,last=-100;
 const stage=el.parentElement;
 const move=e=>{if(e.pointerType==='touch'||reduced.matches||paused)return;
 const rect=stage.getBoundingClientRect();targetX=clamp((e.clientX-rect.left)/rect.width*2-1,-1,1);targetY=clamp((e.clientY-rect.top)/rect.height*2-1,-1,1)};
 stage.addEventListener('pointermove',move,{passive:true});
 stage.addEventListener('pointerleave',()=>{targetX=targetY=0});
 function paint(stamp){
   const anim=!reduced.matches&&!paused&&visible&&!document.hidden;
   if(!anim||stamp-last>=31){
    last=stamp;x+=(targetX-x)*.18;y+=(targetY-y)*.18;
    ctx.setTransform(el.width/840,0,0,el.height/570,0,0);
    ctx.clearRect(0,0,840,570);
    art(ctx,anim ? .84+stamp/1000:.84,{x:anim?x:0,y:anim?y:0});
    el.style.visibility='visible';
   }
   if(anim)raf=requestAnimationFrame(paint);
 }
 function restart(){cancelAnimationFrame(raf);last=-100;paint(performance.now())}
 const toggle=stage.querySelector('[data-motion]');
 if(toggle){toggle.hidden=false;toggle.addEventListener('click',()=>{paused=!paused;toggle.textContent=paused?'Play motion':'Pause motion';restart()})}
 reduced.addEventListener('change',restart);document.addEventListener('visibilitychange',restart);
 if('IntersectionObserver' in window)new IntersectionObserver(entries=>{visible=entries[0].isIntersecting;restart()}).observe(el);
 restart()
}
})();
