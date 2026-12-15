"use client"
import { useEffect, useRef, useState } from "react"

type Star = { x: number; y: number; z: number; tint: number }
const reset = (initial = false): Star => ({ x: Math.random()*2-1, y: Math.random()*2-1, z: initial ? .12+Math.random()*.88 : 1, tint: Math.random() })

export function SpaceField({ paused, speed }: { paused: boolean; speed: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const settings = useRef({ paused, speed })
  const syncRef = useRef<() => void>(() => {})
  useEffect(() => { settings.current = { paused, speed }; syncRef.current() }, [paused, speed])
  useEffect(() => {
    const canvas = ref.current
    const root = canvas?.parentElement
    const ctx = canvas?.getContext("2d")
    if (!canvas || !root || !ctx) return
    const motion = matchMedia("(prefers-reduced-motion: reduce)")
    const mobile = matchMedia("(max-width: 850px)")
    let stars: Star[] = [], w=0, h=0, cw=0, ch=0, left=0, scale=1, frame=0, last=0
    let disposed=false
    let ready=false
    let draws=0
    let startupFrame=0
    const brand=root.querySelector<HTMLImageElement>(".luxe-brand img")
    let isWide=false
    const allowed = () => ready && !disposed && !settings.current.paused && !motion.matches && !document.hidden
    function draw(dt: number) {
      if (!ctx || !canvas || !cw || !ch) return
      canvas.dataset.drawCount=String(++draws)
      ctx.clearRect(0,0,cw,ch)
      const f=Math.min(w,h)*.69,cx=w*.45-left,cy=h*.29
      for(let i=0;i<stars.length;i++){
        let s=stars[i], old=s.z
        s.z-=dt*.00019*settings.current.speed
        if(s.z<.07){s=stars[i]=reset();old=s.z}
        const x=cx+s.x*f/s.z,y=cy+s.y*f/s.z
        if(x< -left-30||x>cw+30||y< -30||y>h+30){stars[i]=reset();continue}
        if(x<0||y<0||y>ch)continue
        const lower=mobile.matches?ch:ch*(.68+.20*Math.min(1,x/cw))
        const edge=mobile.matches?0:Math.max(0,w*.15*(1-y/ch))
        if(x<edge||y>lower)continue
        const fade=Math.min(1,(x-edge+1)/Math.max(1,cw*.06),(lower-y)/Math.max(1,ch*.23))
        const r=.35+(1-s.z)*1.25,a=(.22+(1-s.z)*.65)*fade
        ctx.strokeStyle=s.tint>.92?`rgba(236,193,125,${a})`:`rgba(220,230,245,${a})`
        ctx.fillStyle=ctx.strokeStyle;ctx.lineWidth=r;ctx.beginPath()
        if(dt&&s.z<.7){const trail=Math.min(1,s.z+Math.max(.006,old-s.z)*4);ctx.moveTo(cx+s.x*f/trail,cy+s.y*f/trail);ctx.lineTo(x,y);ctx.stroke()}
        else{ctx.arc(x,y,Math.max(r*.6,.5/scale),0,Math.PI*2);ctx.fill()}
      }
    }
    function resize(){
      if(!root||!canvas||!ctx)return
      const rect=root.getBoundingClientRect()
      if(!rect.width||!rect.height)return
      w=rect.width;h=rect.height;left=mobile.matches?0:w*.32;cw=w-left;ch=h*(mobile.matches?.55:.60)
      isWide=w>=2560
      scale=Math.min(1,Math.sqrt((isWide?200000:320000)/(cw*ch)),(isWide?720:900)/cw)
      canvas.style.left=left+"px";canvas.style.width=cw+"px";canvas.style.height=ch+"px"
      canvas.width=Math.max(1,Math.floor(cw*scale));canvas.height=Math.max(1,Math.floor(ch*scale))
      ctx.setTransform(scale,0,0,scale,0,0)
      stars=Array.from({length:mobile.matches?75:isWide?90:125},()=>reset(true));if(ready)draw(0)
    }
    function tick(t: number){
      frame=0
      // Media preferences may change between frames before the change event arrives.
      if(!allowed()) {
        canvas!.dataset.running = "false"
        last = 0
        return
      }
      if(last&&t-last<(mobile.matches?30:isWide?24:15)){frame=requestAnimationFrame(tick);return}
      const dt=last?Math.min(60,t-last):16;last=t;draw(dt);frame=requestAnimationFrame(tick)
    }
    function sync(){
      if(frame)cancelAnimationFrame(frame)
      frame=0;last=0
      if(canvas)canvas.dataset.running=String(allowed())
      if(allowed())frame=requestAnimationFrame(tick)
    }
    const observer=new ResizeObserver(resize);observer.observe(root)
    motion.addEventListener("change",sync);mobile.addEventListener("change",resize)
    window.addEventListener("focus",sync)
    document.addEventListener("visibilitychange",sync)
    syncRef.current=sync
    resize();sync()
    // Let the critical brand image paint before starting decorative animation.
    function startAfterBrand(){
      if(disposed||ready||startupFrame)return
      startupFrame=requestAnimationFrame(()=>{
        startupFrame=requestAnimationFrame(()=>{
          startupFrame=0
          if(disposed)return
          ready=true;draw(0);sync()
        })
      })
    }
    brand?.addEventListener("load",startAfterBrand)
    brand?.addEventListener("error",startAfterBrand)
    if(!brand||brand.complete)startAfterBrand()
    return ()=>{
      disposed=true;cancelAnimationFrame(startupFrame);sync();observer.disconnect()
      brand?.removeEventListener("load",startAfterBrand)
      brand?.removeEventListener("error",startAfterBrand)
      motion.removeEventListener("change",sync);mobile.removeEventListener("change",resize)
      document.removeEventListener("visibilitychange",sync);window.removeEventListener("focus",sync);syncRef.current=()=>{}
    }
  },[])
  return <canvas ref={ref} className="luxe-stars" aria-hidden="true" data-testid="luxe-stars" />
}

export function SpaceControls({ paused, speed, onPause, onSpeed }: { paused: boolean; speed: number; onPause: () => void; onSpeed: (v:number) => void }) {
  const [reduced,setReduced]=useState(false)
  useEffect(()=>{const m=matchMedia("(prefers-reduced-motion: reduce)");const update=()=>setReduced(m.matches);update();m.addEventListener("change",update);return()=>m.removeEventListener("change",update)},[])
  return <div className="luxe-controls">
    <button type="button" aria-pressed={paused||reduced} disabled={reduced} onClick={onPause}>{paused||reduced?"Запустить":"Пауза"}</button>
    <label htmlFor="luxe-speed">Скорость</label><input id="luxe-speed" type="range" min=".25" max="2.5" step=".25" value={speed} onChange={e=>onSpeed(Number(e.target.value))} disabled={reduced}/>
  </div>
}
