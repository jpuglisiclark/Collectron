import { useEffect, useState, type RefObject } from 'react';

/** Runs the back camera in a video element for as long as the component is shown. */
export function useCamera(video: RefObject<HTMLVideoElement>, enabled = true) {
  const [cam, setCam] = useState<'starting' | 'on' | 'off'>('starting');
  useEffect(() => {
    let stream: MediaStream | null = null, gone = false;
    const start = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.current!.srcObject = s;
        await video.current!.play();
        if (!gone) setCam('on');
      } catch { if (!gone) setCam('off'); }
    };
    if (enabled && 'mediaDevices' in navigator) start(); else setCam('off');
    // iOS stops the camera when the app is in the background.
    const back = () => { if (document.visibilityState === 'visible' && stream?.getVideoTracks()[0]?.readyState === 'ended') start(); else if (document.visibilityState === 'visible') video.current?.play().catch(() => {}); };
    document.addEventListener('visibilitychange', back);
    return () => { gone = true; document.removeEventListener('visibilitychange', back); stream?.getTracks().forEach((t) => t.stop()); };
  }, [enabled, video]);
  return cam;
}

export interface Area { x: number; y: number; w: number; h: number }
/** The part of the camera picture inside the guide, plus a margin (a share of the guide's width). */
export function crop(v: HTMLVideoElement, guide: HTMLElement, margin: number): Area {
  const b = v.getBoundingClientRect(), g = guide.getBoundingClientRect();
  const k = Math.max(b.width / v.videoWidth, b.height / v.videoHeight), pad = g.width * margin;
  const ox = (v.videoWidth * k - b.width) / 2, oy = (v.videoHeight * k - b.height) / 2;
  const x = Math.max(0, (g.left - b.left - pad + ox) / k), y = Math.max(0, (g.top - b.top - pad + oy) / k);
  return { x, y, w: Math.min(v.videoWidth - x, (g.width + pad * 2) / k), h: Math.min(v.videoHeight - y, (g.height + pad * 2) / k) };
}
export function draw(v: HTMLVideoElement, w: number, h: number, a: Area) {
  const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h);
  const g = c.getContext('2d', { willReadFrequently: w < 100 })!;
  g.drawImage(v, a.x, a.y, a.w, a.h, 0, 0, c.width, c.height);
  return { c, g };
}
