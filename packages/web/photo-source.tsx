import { useEffect, useRef, useState } from 'react';
import { translate } from './i18n';
import { Button, ErrorNote, Sheet } from './ui';

export function PhotoSource({ onPhoto, disabled, compact }: { compact?:boolean; onPhoto: (photo: File) => void; disabled?: boolean }) {
  const gallery = useRef<HTMLInputElement>(null);
  const capture = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const pick = (input: HTMLInputElement) => {
    const photo = input.files?.[0];
    if (photo) onPhoto(photo);
    input.value = '';
  };
  return <>
    <div className="photo-source-actions">
      <Button type="button" icon="camera" disabled={disabled} onClick={() =>
        typeof navigator.mediaDevices?.getUserMedia === "function" ? setOpen(true) : capture.current?.click()}>{translate("Take photo")}</Button>
      <Button type="button" icon="upload" disabled={disabled} onClick={() => gallery.current?.click()}>{translate(compact?"Gallery":"Choose from gallery")}</Button>
    </div>
    <input hidden ref={gallery} type="file" accept="image/*" onChange={e => pick(e.currentTarget)} />
    <input hidden ref={capture} type="file" accept="image/*" capture="user" onChange={e => pick(e.currentTarget)} />
    {open && <PhotoCamera close={() => setOpen(false)} deviceCamera={() => { setOpen(false); capture.current?.click(); }}
      onPhoto={photo => { setOpen(false); onPhoto(photo); }} />}
  </>;
}

function PhotoCamera({ close, deviceCamera, onPhoto }: { close: () => void; deviceCamera: () => void; onPhoto: (photo: File) => void }) {
  const preview = useRef<HTMLVideoElement>(null);
  const live = useRef(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    live.current = true;
    let stream: MediaStream | undefined;
    let mounted = true;
    void navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 900 } }, audio: false })
      .then(media => {
        stream = media;
        if (!mounted || !preview.current) media.getTracks().forEach(track => track.stop());
        else preview.current.srcObject = media;
      }).catch(() => { if (mounted) setError(true); });
    return () => { mounted = false; live.current = false; stream?.getTracks().forEach(track => track.stop()); };
  }, []);
  const take = () => {
    const video = preview.current;
    if (!video?.videoWidth || !video.videoHeight) return;
    const factor = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * factor);
    canvas.height = Math.round(video.videoHeight * factor);
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (!live.current) return;
      if (blob) onPhoto(new File([blob], 'profile.jpg', { type: 'image/jpeg' }));
      else setError(true);
    }, 'image/jpeg', .9);
  };
  return <Sheet title={translate("Take photo")} onClose={close} size="sm">
    <div className="stack">
      <video className="profile-camera-preview" ref={preview} autoPlay playsInline muted hidden={error}
        onLoadedData={() => setReady(true)} />
      {error ? <><ErrorNote error={translate("Camera unavailable. Open your device camera or choose a photo from the gallery.")} />
        <Button type="button" icon="camera" onClick={deviceCamera}>{translate("Open device camera")}</Button></>
        : <Button type="button" tone="primary" icon="camera" disabled={!ready} onClick={take}>{translate("Use photo")}</Button>}
    </div>
  </Sheet>;
}
