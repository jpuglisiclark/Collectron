import { useRef } from 'react';
import { MAX_SIDE, shrink, toJpeg } from './api.ts';
import { crop, draw, useCamera } from './camera.ts';

/** Takes one picture of a card, or picks one already on the device. */
export default function TakePhoto({ side, onPhoto, onClose }: { side: 'front' | 'back'; onPhoto: (get: () => Promise<Blob>) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null), guide = useRef<HTMLDivElement>(null), pick = useRef<HTMLInputElement>(null), native = useRef<HTMLInputElement>(null);
  const cam = useCamera(video);
  function take() {
    const v = video.current!;
    if (!v.videoWidth) return;
    const a = crop(v, guide.current!, 0.04), k = Math.min(1, MAX_SIDE / a.h), { c } = draw(v, a.w * k, a.h * k, a);
    onPhoto(() => toJpeg(c));
  }
  const chosen = (e: React.ChangeEvent<HTMLInputElement>) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPhoto(() => shrink(f)); };
  return (
    <div className="take" role="group" aria-label={`Take a photo of the ${side}`}>
      <div className={`view ${cam}`}>
        <video ref={video} playsInline muted />
        {cam === 'on' && <><div className="guide" ref={guide}><i /><i /><i /><i /></div><p className="tip">Line up the {side} of the card, then tap the button.</p></>}
        {cam === 'starting' && <p className="msg">Starting the camera…</p>}
        {cam === 'off' && <div className="msg"><h2>Camera not available</h2><p>{window.isSecureContext ? 'Allow camera access for this site in your browser settings, or use one of these.' : 'The live camera needs a secure https address. On a phone, you can use its own camera app.'}</p><button onClick={() => native.current!.click()}>Open camera app</button></div>}
      </div>
      <div className="ctl">
        <button onClick={onClose}>Cancel</button>
        {cam === 'on' ? <button className="shutter" aria-label="Take photo" onClick={take} /> : <span />}
        <button onClick={() => pick.current!.click()}>Photos</button>
        <input ref={pick} type="file" accept="image/*" hidden onChange={chosen} />
        <input ref={native} type="file" accept="image/*" capture="environment" hidden onChange={chosen} />
      </div>
    </div>
  );
}
